using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace Blackout.Data;

public enum OrderStatus
{
    Pending,
    Paid,
    Failed,
}

public enum IdempotencyState
{
    InProgress,
    Completed,
}

public sealed class Product
{
    public int Id { get; set; }

    public string Name { get; set; } = "";

    public int Stock { get; set; }

    public long PriceMinor { get; set; }

    /// <summary>Optimistic concurrency token. A counter on SQLite, a native rowversion on SQL Server.</summary>
    public long RowVersion { get; set; }
}

public sealed class Order
{
    public int Id { get; set; }

    public string IntentId { get; set; } = "";

    public int ProductId { get; set; }

    public int Quantity { get; set; }

    public long AmountMinor { get; set; }

    public OrderStatus Status { get; set; }

    public long CreatedAtTick { get; set; }
}

public sealed class IdempotencyRecord
{
    public string Key { get; set; } = "";

    public string RequestHash { get; set; } = "";

    public int? OrderId { get; set; }

    public string? Response { get; set; }

    public IdempotencyState State { get; set; }
}

public sealed class OutboxMessage
{
    public int Id { get; set; }

    public string Type { get; set; } = "";

    public string Payload { get; set; } = "";

    public string MessageKey { get; set; } = "";

    public int Attempts { get; set; }

    public long? ProcessedAtTick { get; set; }
}

public abstract class ShopDbContext(DbContextOptions options) : DbContext(options)
{
    public DbSet<Product> Products => Set<Product>();

    public DbSet<Order> Orders => Set<Order>();

    public DbSet<IdempotencyRecord> IdempotencyRecords => Set<IdempotencyRecord>();

    public DbSet<OutboxMessage> OutboxMessages => Set<OutboxMessage>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        ArgumentNullException.ThrowIfNull(modelBuilder);
        modelBuilder.Entity<Product>(e =>
        {
            e.Property(x => x.Id).ValueGeneratedNever();
            ConfigureRowVersion(e.Property(x => x.RowVersion));
        });
        modelBuilder.Entity<Order>(e =>
        {
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Status).HasConversion<string>();
        });
        modelBuilder.Entity<IdempotencyRecord>(e =>
        {
            e.HasKey(x => x.Key);
            e.Property(x => x.State).HasConversion<string>();
        });
        modelBuilder.Entity<OutboxMessage>(e => e.Property(x => x.Id).ValueGeneratedNever());
    }

    protected abstract void ConfigureRowVersion(
        Microsoft.EntityFrameworkCore.Metadata.Builders.PropertyBuilder<long> property);
}

/// <summary>A durable store that can lose power. All provider differences live behind this interface.</summary>
public interface IShopDatabase : IDisposable
{
    /// <summary>Opens a context on its own connection. <paramref name="onSql"/> receives every command that executes.</summary>
    ShopDbContext Open(Action<string>? onSql = null);

    /// <summary>
    /// True if a write would block on somebody else's transaction. The App waits in virtual time instead of
    /// blocking the only thread.
    /// </summary>
    bool WouldBlock(ShopDbContext context);

    /// <summary>Every open connection dies without committing. Committed data stays.</summary>
    void PowerLoss();
}

/// <summary>Reports the SQL that really runs.</summary>
public sealed class SqlTap(Action<string> onSql) : DbCommandInterceptor
{
    public override InterceptionResult<DbDataReader> ReaderExecuting(
        DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result)
    {
        Report(command);
        return result;
    }

    public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
    {
        Report(command);
        return new(result);
    }

    public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        Report(command);
        return new(result);
    }

    private void Report(DbCommand command) =>
        onSql(command.CommandText.Replace("\r\n", "\n", StringComparison.Ordinal));
}
