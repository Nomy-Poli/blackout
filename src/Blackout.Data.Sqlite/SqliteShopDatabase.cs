using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Blackout.Data.Sqlite;

public sealed class SqliteShopDbContext(DbContextOptions<SqliteShopDbContext> options) : ShopDbContext(options)
{
    public override Task<int> SaveChangesAsync(bool acceptAllChangesOnSuccess, CancellationToken cancellationToken = default)
    {
        foreach (var entry in ChangeTracker.Entries<Product>())
        {
            if (entry.State == EntityState.Modified)
            {
                entry.Entity.RowVersion = entry.Property(x => x.RowVersion).OriginalValue + 1;
            }
        }

        return base.SaveChangesAsync(acceptAllChangesOnSuccess, cancellationToken);
    }

    protected override void ConfigureRowVersion(PropertyBuilder<long> property)
    {
        ArgumentNullException.ThrowIfNull(property);
        property.IsConcurrencyToken();
    }
}

/// <summary>One SQLite file per universe. In the browser the file lives in MEMFS.</summary>
public sealed class SqliteShopDatabase : IShopDatabase
{
    private static readonly Lazy<byte[]> EmptySchema = new(BuildEmptySchema);
    private static int _counter;

    // Microsoft.Data.Sqlite keeps a small record for every connection string it has seen, so a fresh file
    // name per universe grew memory by about 700 bytes per run. Names of finished universes are reused.
    private static readonly System.Collections.Concurrent.ConcurrentBag<string> FreePaths = [];

    private readonly string _path = FreePaths.TryTake(out var reused) ? reused : NewPath();
    private readonly List<(SqliteShopDbContext Context, SqliteConnection Connection)> _open = [];

    public SqliteShopDatabase() => File.WriteAllBytes(_path, EmptySchema.Value);

    public ShopDbContext Open(Action<string>? onSql = null)
    {
        _open.RemoveAll(x => x.Connection.State == System.Data.ConnectionState.Closed);
        var connection = Connect(_path);
        var builder = new DbContextOptionsBuilder<SqliteShopDbContext>().UseSqlite(connection, contextOwnsConnection: true);
        if (onSql is not null)
        {
            builder.AddInterceptors(new SqlTap(onSql));
        }

        var context = new SqliteShopDbContext(builder.Options);
        _open.Add((context, connection));
        return context;
    }

    // SQLite allows one writer per file. The provider would sleep while waiting, so the wait is modelled here.
    public bool WouldBlock(ShopDbContext context) =>
        _open.Any(x => !ReferenceEquals(x.Context, context)
            && x.Connection.State == System.Data.ConnectionState.Open
            && x.Context.Database.CurrentTransaction is not null);

    public void PowerLoss()
    {
        foreach (var (_, connection) in _open)
        {
            connection.Dispose();
        }

        _open.Clear();
    }

    public void Dispose()
    {
        PowerLoss();
        File.Delete(_path);
        File.Delete(_path + "-journal");
        FreePaths.Add(_path);
    }

    private static string NewPath() =>
        Path.Combine(Path.GetTempPath(), $"blackout-{Environment.ProcessId}-{Interlocked.Increment(ref _counter)}.db");

    private static SqliteConnection Connect(string path)
    {
        var connection = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = path,
            Pooling = false,
        }.ToString());
        connection.Open();

        // Process crash only: lost disk writes are outside the crash model (docs/crash-model.md).
        using var pragma = connection.CreateCommand();
        pragma.CommandText = "PRAGMA synchronous=OFF";
        pragma.ExecuteNonQuery();
        return connection;
    }

    private static byte[] BuildEmptySchema()
    {
        var path = NewPath();
        using (var connection = Connect(path))
        using (var context = new SqliteShopDbContext(
            new DbContextOptionsBuilder<SqliteShopDbContext>().UseSqlite(connection).Options))
        {
            context.Database.EnsureCreated();
        }

        var bytes = File.ReadAllBytes(path);
        File.Delete(path);
        return bytes;
    }
}
