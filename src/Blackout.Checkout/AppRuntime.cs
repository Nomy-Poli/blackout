using System.Runtime.CompilerServices;
using System.Text.Json.Nodes;
using Blackout.Core;
using Blackout.Data;
using CallSite = Blackout.Core.CallSite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Metadata;

namespace Blackout.Checkout;

/// <summary>
/// The only door through which business code causes side effects. Each effect declares its crash points here,
/// so points are discovered by running and never listed by hand.
/// </summary>
public sealed class AppRuntime(Simulation sim, IShopDatabase database, PaymentProvider payments, MailProvider mail)
{
    private readonly ConditionalWeakTable<ShopDbContext, string> _openTx = [];

    public Simulation Sim => sim;

    public ShopDbContext OpenDb(string scope) =>
        database.Open(sql => sim.Log.Append("App", EventTypes.Sql, scope, payload: new JsonObject { ["sql"] = sql }));

    public SimAwaitable Point(string scope, string label, CrashPhase phase, string description,
        [CallerFilePath] string file = "", [CallerLineNumber] int line = 0) =>
        sim.CrashPointAsync(scope, label, phase, description, new CallSite(file, line));

    public async Task BeginAsync(ShopDbContext db, string scope,
        [CallerFilePath] string file = "", [CallerLineNumber] int line = 0)
    {
        await WaitForWriter(db);
        await db.Database.BeginTransactionAsync();
        var id = sim.Ids.Next("tx");
        _openTx.AddOrUpdate(db, id);
        sim.Log.Append("App", EventTypes.TxBegin, scope, new CallSite(file, line).ToSourceRef(), Tx(id));
    }

    public async Task CommitAsync(ShopDbContext db, string scope, string label,
        [CallerFilePath] string file = "", [CallerLineNumber] int line = 0)
    {
        var site = new CallSite(file, line);
        await sim.CrashPointAsync(scope, label + ".commit", CrashPhase.Before, $"about to commit: {label}", site);
        await db.Database.CurrentTransaction!.CommitAsync();
        sim.Log.Append("App", EventTypes.TxCommitted, scope, site.ToSourceRef(), Tx(EndTx(db)));
        await sim.CrashPointAsync(scope, label + ".commit", CrashPhase.After, $"committed: {label}", site);
    }

    public async Task RollbackAsync(ShopDbContext db, string scope,
        [CallerFilePath] string file = "", [CallerLineNumber] int line = 0)
    {
        await db.Database.CurrentTransaction!.RollbackAsync();
        db.ChangeTracker.Clear();
        sim.Log.Append("App", EventTypes.TxRolledBack, scope, new CallSite(file, line).ToSourceRef(), Tx(EndTx(db)));
    }

    public async Task SaveAsync(ShopDbContext db, string scope, string label,
        [CallerFilePath] string file = "", [CallerLineNumber] int line = 0)
    {
        var site = new CallSite(file, line);
        var changes = Capture(db);
        sim.Log.Append("App", EventTypes.RowsInMemory, scope, site.ToSourceRef(), null, changes.ConvertAll(c => c.ToRow()));
        await sim.CrashPointAsync(scope, label + ".save", CrashPhase.Before, $"about to save: {label}", site);
        await WaitForWriter(db);
        await db.SaveChangesAsync();
        _openTx.TryGetValue(db, out var tx);
        sim.Log.Append("App", EventTypes.RowsWritten, scope, site.ToSourceRef(), tx is null ? null : Tx(tx),
            changes.ConvertAll(c => c.ToRow()));
        await sim.CrashPointAsync(scope, label + ".save", CrashPhase.After, $"saved: {label}", site);
    }

    public async Task<ChargeOutcome> ChargeAsync(string scope, string intentId, string? key, long amountMinor,
        [CallerFilePath] string file = "", [CallerLineNumber] int line = 0)
    {
        var site = new CallSite(file, line);
        await sim.CrashPointAsync(scope, "charge", CrashPhase.Before, "about to charge the card", site);
        var outcome = payments.Charge(intentId, key, amountMinor);
        await sim.CrashPointAsync(scope, "charge", CrashPhase.AfterEffectBeforeAck, "provider acted, answer on its way", site);
        await sim.CrashPointAsync(scope, "charge", CrashPhase.After, "provider answer handled", site);
        return outcome;
    }

    public async Task SendMailAsync(string scope, string messageKey, string to,
        [CallerFilePath] string file = "", [CallerLineNumber] int line = 0)
    {
        var site = new CallSite(file, line);
        await sim.CrashPointAsync(scope, "email", CrashPhase.Before, "about to send the confirmation mail", site);
        mail.Send(messageKey, to, scope);
        await sim.CrashPointAsync(scope, "email", CrashPhase.AfterEffectBeforeAck, "mail left, acknowledgement on its way", site);
        await sim.CrashPointAsync(scope, "email", CrashPhase.After, "mail acknowledged", site);
    }

    private static JsonObject Tx(string id) => new() { ["tx"] = id };

    private static List<CapturedRow> Capture(ShopDbContext db)
    {
        db.ChangeTracker.DetectChanges();
        return [.. db.ChangeTracker.Entries()
            .Where(e => e.State is EntityState.Added or EntityState.Modified or EntityState.Deleted)
            .Select(e => new CapturedRow(e))
            .OrderBy(r => r.Table, StringComparer.Ordinal)
            .ThenBy(r => r.Key, StringComparer.Ordinal)];
    }

    private string EndTx(ShopDbContext db)
    {
        _openTx.TryGetValue(db, out var id);
        _openTx.Remove(db);
        return id!;
    }

    private async Task WaitForWriter(ShopDbContext db)
    {
        while (database.WouldBlock(db))
        {
            await sim.DelayInApp(1);
        }
    }

    private sealed class CapturedRow
    {
        private readonly EntityEntry _entry;
        private readonly JsonObject? _before;
        private readonly bool _deleted;

        public CapturedRow(EntityEntry entry)
        {
            _entry = entry;
            _deleted = entry.State == EntityState.Deleted;
            _before = entry.State == EntityState.Added ? null : ToJson(entry.Metadata, p => entry.Property(p).OriginalValue);
            Table = entry.Metadata.GetTableName()!;
            Key = string.Join(',', entry.Metadata.FindPrimaryKey()!.Properties.Select(p => Json(entry.Property(p.Name).CurrentValue)?.ToString()));
        }

        public string Table { get; }

        public string Key { get; }

        public RowChange ToRow() =>
            new(Table, Key, _before, _deleted ? null : ToJson(_entry.Metadata, p => _entry.Property(p).CurrentValue));

        private static JsonObject ToJson(IEntityType type, Func<string, object?> value)
        {
            var o = new JsonObject();
            foreach (var p in type.GetProperties().OrderBy(p => p.Name, StringComparer.Ordinal))
            {
                o[p.Name] = Json(value(p.Name));
            }

            return o;
        }

        private static JsonValue? Json(object? v) => v switch
        {
            null => null,
            int i => JsonValue.Create(i),
            long l => JsonValue.Create(l),
            string s => JsonValue.Create(s),
            Enum e => JsonValue.Create(e.ToString()),
            _ => throw new NotSupportedException($"No canonical form for {v.GetType()}"),
        };
    }
}
