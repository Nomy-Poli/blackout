using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.JavaScript;
using System.Text.Json.Nodes;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;

Console.WriteLine("spike runtime ready");

public sealed class Product { public int Id { get; set; } public string Name { get; set; } = ""; public int Stock { get; set; } public long PriceMinor { get; set; } }

public sealed class ShopDb(DbContextOptions<ShopDb> o) : DbContext(o)
{
    public DbSet<Product> Products => Set<Product>();
}

/// <summary>Durable file plus the live, killable connection.</summary>
public sealed class World(string path)
{
    public string Path { get; } = path;
    public SqliteConnection? Connection;
    public int FinallyRan;
    public int CatchRan;

    public ShopDb Open()
    {
        Connection = new SqliteConnection($"Data Source={Path};Pooling=False");
        Connection.Open();
        return new ShopDb(new DbContextOptionsBuilder<ShopDb>().UseSqlite(Connection).Options);
    }

    public void Kill() { Connection?.Close(); Connection = null; }
}

public static partial class Engine
{
    [JSImport("globalThis.__emit")]
    internal static partial void Emit(string json);

    // never completes: the code after this await (incl. catch/finally) must not run
    static Task PowerLoss() => new TaskCompletionSource().Task;

    static async Task Business(World w, ShopDb db, bool crashBeforeCommit)
    {
        try
        {
            await using var tx = await db.Database.BeginTransactionAsync();
            var p = await db.Products.SingleAsync(x => x.Id == 1);
            p.Stock -= 1;
            await db.SaveChangesAsync();
            if (crashBeforeCommit) await PowerLoss();
            await tx.CommitAsync();
        }
        catch { w.CatchRan++; throw; }
        finally { w.FinallyRan++; }
    }

    static int Count(string path, string sql)
    {
        using var c = new SqliteConnection($"Data Source={path};Pooling=False");
        c.Open();
        using var cmd = c.CreateCommand();
        cmd.CommandText = sql;
        return Convert.ToInt32(cmd.ExecuteScalar());
    }

    static async Task<JsonObject> Scenario(int n, bool log)
    {
        var sw = Stopwatch.StartNew();
        var path = $"/tmp/world-{n}.db";
        File.Delete(path); File.Delete(path + "-journal");
        var w = new World(path);
        var db = w.Open();
        await db.Database.EnsureCreatedAsync();
        db.Products.Add(new Product { Id = 1, Name = "Lamp", Stock = 10, PriceMinor = 45000 });
        await db.SaveChangesAsync();
        if (log) Emit("""{"type":"db.inserted","stock":10}""");

        // committed work: 10 -> 9
        db.ChangeTracker.Clear();
        await Business(w, db, crashBeforeCommit: false);
        int finallyAfterCommit = w.FinallyRan;
        if (log) Emit("""{"type":"tx.committed","stock":9}""");

        // explicit rollback: stays 9
        db.ChangeTracker.Clear();
        await using (var tx = await db.Database.BeginTransactionAsync())
        {
            (await db.Products.SingleAsync()).Stock = 1;
            await db.SaveChangesAsync();
            await tx.RollbackAsync();
        }
        int afterRollback = Count(path, "select Stock from Products");
        if (log) Emit("""{"type":"tx.rolledback","stock":9}""");

        // crash between SaveChanges and Commit
        db.ChangeTracker.Clear();
        var dead = Business(w, db, crashBeforeCommit: true);
        bool suspended = !dead.IsCompleted;
        int insideTx; // the dying connection itself sees the uncommitted value
        using (var cmd = w.Connection!.CreateCommand())
        {
            cmd.CommandText = "select Stock from Products";
            cmd.Transaction = (SqliteTransaction)Microsoft.EntityFrameworkCore.Storage.DbContextTransactionExtensions.GetDbTransaction(db.Database.CurrentTransaction!);
            insideTx = Convert.ToInt32(cmd.ExecuteScalar());
        }
        bool hotJournal = File.Exists(path + "-journal");
        // Harsher proof: copy the raw bytes at the instant of death, connection still open.
        var copy = $"/tmp/copy-{n}.db";
        File.Delete(copy); File.Delete(copy + "-journal");
        File.Copy(path, copy);
        if (hotJournal) File.Copy(path + "-journal", copy + "-journal");
        w.Kill();
        if (log) Emit("""{"type":"crash"}""");

        int afterReopen = Count(path, "select Stock from Products");
        int afterCopy = Count(copy, "select Stock from Products");
        using (var db2 = w.Open())
        {
            var viaEf = await db2.Products.AsNoTracking().SingleAsync();
            if (viaEf.Stock != afterReopen) throw new InvalidOperationException("EF and raw SQL disagree");
        }
        w.Kill();
        if (log) Emit($$"""{"type":"reopened","stock":{{afterReopen}}}""");
        File.Delete(path); File.Delete(copy); File.Delete(path + "-journal"); File.Delete(copy + "-journal");
        sw.Stop();
        bool ok = finallyAfterCommit == 1 && afterRollback == 9 && suspended && insideTx == 8 && afterReopen == 9 && afterCopy == 9 && w.FinallyRan == 1 && w.CatchRan == 0;
        return new JsonObject
        {
            ["ok"] = ok, ["finallyAfterCommit"] = finallyAfterCommit, ["afterRollback"] = afterRollback,
            ["suspended"] = suspended, ["insideTx"] = insideTx, ["hotJournal"] = hotJournal,
            ["afterReopen"] = afterReopen, ["afterByteCopy"] = afterCopy,
            ["finallyRan"] = w.FinallyRan, ["catchRan"] = w.CatchRan, ["ms"] = sw.Elapsed.TotalMilliseconds
        };
    }

    [JSExport]
    public static async Task<string> RunOne()
    {
        var r = await Scenario(0, true);
        r["runtime"] = RuntimeInformation.FrameworkDescription;
        using var c = new SqliteConnection("Data Source=:memory:"); c.Open();
        r["sqlite"] = c.ServerVersion;
        return r.ToJsonString();
    }

    [JSExport]
    public static async Task<string> RunMany(int count)
    {
        var times = new List<double>(count); int failed = 0;
        for (int i = 1; i <= count; i++)
        {
            var r = await Scenario(i, false);
            times.Add(r["ms"]!.GetValue<double>());
            if (!r["ok"]!.GetValue<bool>()) failed++;
        }
        times.Sort();
        GC.Collect(); GC.WaitForPendingFinalizers(); GC.Collect();
        return new JsonObject
        {
            ["count"] = count, ["failed"] = failed, ["medianMs"] = times[count / 2], ["p95Ms"] = times[(int)(count * .95)],
            ["managedBytes"] = GC.GetTotalMemory(true), ["tmpFiles"] = Directory.GetFiles("/tmp").Length
        }.ToJsonString();
    }
}
