using System.Text.RegularExpressions;
using Blackout.Checkout;
using Blackout.Core;
using Blackout.Data;
using Blackout.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace Blackout.Tests;

internal static class Lab
{
    public const Protections All = (Protections)15;

    public static UniverseResult Run(Scenario s, Protections p, long seed = 1, IReadOnlyList<string>? plan = null,
        Func<AppRuntime, Protections, CheckoutApp>? app = null, int maxSteps = 5_000)
    {
        using var db = new SqliteShopDatabase();
        return Universe.Run(new RunInput(s, p, seed, plan ?? []), db, app, maxSteps);
    }

    public static IEnumerable<RunResult> Explore(Scenario s, Protections p, long seed = 1, bool pairs = false) =>
        Explorer.Explore(plan => Run(s, p, seed, plan).Run, pairs);
}

public class GoldenTests
{
    public static TheoryData<Scenario, int> Cells()
    {
        var data = new TheoryData<Scenario, int>();
        foreach (var s in Enum.GetValues<Scenario>())
        {
            for (var p = 0; p < 16; p++)
            {
                data.Add(s, p);
            }
        }

        return data;
    }

    [Theory]
    [MemberData(nameof(Cells))]
    public void Every_configuration_matches_its_reasoned_prediction(Scenario scenario, int protections)
    {
        var p = (Protections)protections;
        var results = Enumerable.Range(1, 4).SelectMany(seed => Lab.Explore(scenario, p, seed)).ToList();
        var (expected, because) = Predictions.For(scenario, p);
        var actual = Explorer.Worst(results.Select(r => r.Verdict));
        var evidence = results.Where(r => r.Verdict == actual).Take(3)
            .Select(r => $"{r.RunId}: {string.Join(" / ", r.Violations.Concat(r.Defects).Select(f => f.Message))}");
        Assert.True(expected == actual, $"expected {expected} because {because}\ngot {actual}\n{string.Join('\n', evidence)}");
        Assert.DoesNotContain(results, r => r.Verdict == Verdict.Inconclusive);
    }

    [Theory]
    [InlineData(Protections.Retry | Protections.Idempotency | Protections.Outbox)]
    [InlineData(Lab.All)]
    public void Outbox_with_idempotency_and_retry_survives_every_pair_of_crashes(Protections p)
    {
        foreach (var scenario in Enum.GetValues<Scenario>())
        {
            var results = Lab.Explore(scenario, p, pairs: true).ToList();
            Assert.Contains(results, r => r.CrashPlan.Count == 2);
            Assert.All(results, r => Assert.True(r.Verdict is Verdict.Green or Verdict.Orange,
                $"{r.RunId} {r.Verdict}: {string.Join(" / ", r.Violations.Select(v => v.Message))}"));
        }
    }

    [Fact]
    public void Retry_alone_makes_things_worse()
    {
        var without = Lab.Explore(Scenario.HappyCheckout, Protections.None).SelectMany(r => r.Violations);
        var with = Lab.Explore(Scenario.HappyCheckout, Protections.Retry).SelectMany(r => r.Violations);
        Assert.DoesNotContain(without, v => v.Rule == Invariants.AtMostOneCharge);
        Assert.Contains(with, v => v.Rule == Invariants.AtMostOneCharge);
    }

    [Fact]
    public void A_calm_day_is_green_everywhere_it_should_be()
    {
        for (var p = 0; p < 16; p++)
        {
            foreach (var s in new[] { Scenario.HappyCheckout, Scenario.LastItem, Scenario.PaymentDeclined })
            {
                var r = Lab.Run(s, (Protections)p).Run;
                Assert.True(r.Verdict == Verdict.Green, $"{r.RunId} {r.Verdict}: {string.Join(" / ", r.Violations.Concat(r.Defects).Select(f => f.Message))}");
            }
        }
    }
}

public class DeterminismTests
{
    [Fact]
    public void Same_input_gives_the_same_bytes_and_rewind_equals_replay()
    {
        var random = new Random(20261125);
        for (var i = 0; i < 60; i++)
        {
            var s = (Scenario)random.Next(4);
            var p = (Protections)random.Next(16);
            var seed = random.NextInt64();
            var points = Lab.Run(s, p, seed).Run.Points;
            var plan = new List<string> { points[random.Next(points.Count)].Id };
            var first = Lab.Run(s, p, seed, plan).Run;
            var second = Lab.Run(s, p, seed, plan).Run;
            Assert.Equal(first.Log.ToJsonLines(), second.Log.ToJsonLines());
            Assert.True(first.PlanExhausted);

            // Rewind to t from a keyframe equals replaying everything up to t.
            var t = random.Next(first.Log.Events.Count);
            var keyframeAt = random.Next(t + 1);
            var rewound = LogState.Fold(first.Log.Events, keyframeAt).Clone();
            foreach (var e in first.Log.Events.Skip(keyframeAt + 1).Take(t - keyframeAt))
            {
                rewound.Apply(e);
            }

            Assert.Equal(LogState.Fold(second.Log.Events, t).Describe(), rewound.Describe());
        }
    }

    [Fact]
    public void The_log_alone_reconstructs_the_real_database()
    {
        for (var p = 0; p < 16; p++)
        {
            foreach (var s in Enum.GetValues<Scenario>())
            {
                foreach (var plan in Lab.Run(s, (Protections)p).Run.Points.Select(x => new[] { x.Id }).Prepend([]))
                {
                    var result = Lab.Run(s, (Protections)p, 1, plan);
                    var folded = LogState.Fold(result.Run.Log.Events);
                    var orders = result.State.Orders.Select(o => $"{o.Id} {o.IntentId} {o.Status} {o.AmountMinor}");
                    Assert.Equal(orders, Rows("Orders").Select(r => $"{r["Id"]} {r["IntentId"]} {r["Status"]} {r["AmountMinor"]}"));
                    Assert.Equal(result.State.Products.Select(x => $"{x.Stock} {x.RowVersion}"), Rows("Products").Select(r => $"{r["Stock"]} {r["RowVersion"]}"));
                    Assert.Equal(result.State.OutboxMessages.Select(m => $"{m.Id} {m.ProcessedAtTick}"), Rows("OutboxMessages").Select(r => $"{r["Id"]} {r["ProcessedAtTick"]}"));
                    Assert.Equal(result.State.IdempotencyRecords.Select(k => $"{k.Key} {k.State} {k.Response}"), Rows("IdempotencyRecords").Select(r => $"{r["Key"]} {r["State"]} {r["Response"]}"));
                    Assert.Equal(result.State.Charges.Select(c => c.ChargeId), folded.Charges);
                    Assert.Equal(result.State.Emails.Select(e => e.EmailId), folded.Emails);
                    Assert.Empty(folded.Uncommitted);

                    IEnumerable<System.Text.Json.Nodes.JsonObject> Rows(string table) =>
                        folded.Durable.Where(d => d.Key.StartsWith(table + "/", StringComparison.Ordinal)).Select(d => d.Value);
                }
            }
        }
    }

    [Fact]
    public void Random_generator_matches_the_published_splitmix64_sequence()
    {
        // Reference output for seed 0: e220a8397b1dcdaf, 6e789e6aa1b965f4, 06c45d188009454f.
        var r = new SimRandom(0);
        Assert.Equal((int)(0xe220a8397b1dcdafUL % 1_000_003), r.Next(1_000_003));
        Assert.Equal((int)(0x6e789e6aa1b965f4UL % 1_000_003), r.Next(1_000_003));
        Assert.Equal((int)(0x06c45d188009454fUL % 1_000_003), r.Next(1_000_003));
    }

    [Fact]
    public void A_run_that_never_settles_is_inconclusive_not_green()
    {
        Assert.Equal(Verdict.Inconclusive, Lab.Run(Scenario.HappyCheckout, Lab.All, maxSteps: 5).Run.Verdict);
        Assert.Equal(Verdict.Inconclusive, Lab.Run(Scenario.HappyCheckout, Lab.All, plan: ["no/such-point:before#1"]).Run.Verdict);
    }
}

public class CrashTests
{
    private sealed class Witness
    {
        public int Finally { get; set; }

        public int Catch { get; set; }

        public int Completed { get; set; }
    }

    private sealed class WitnessedApp(AppRuntime rt, Protections p, Witness w) : CheckoutApp(rt, p)
    {
        protected override async Task<ChargeOutcome> ChargeCard(string scope, string intentId, string? key, long amountMinor)
        {
            try
            {
                var r = await base.ChargeCard(scope, intentId, key, amountMinor);
                w.Completed++;
                return r;
            }
            catch (Exception)
            {
                w.Catch++;
                throw;
            }
            finally
            {
                w.Finally++;
            }
        }
    }

    [Fact]
    public void Nothing_runs_after_a_crash_and_uncommitted_rows_vanish()
    {
        var calm = new Witness();
        Lab.Run(Scenario.HappyCheckout, Protections.Transaction, app: (rt, p) => new WitnessedApp(rt, p, calm));
        Assert.Equal((1, 1), (calm.Completed, calm.Finally));

        var w = new Witness();
        var r = Lab.Run(Scenario.HappyCheckout, Protections.Transaction, plan: ["A/charge:after-effect-before-ack#1"],
            app: (rt, p) => new WitnessedApp(rt, p, w));
        GC.Collect();
        GC.WaitForPendingFinalizers();
        Assert.Equal((0, 0, 0), (w.Completed, w.Catch, w.Finally));
        Assert.Contains(r.Run.Log.Events, e => e.Type == EventTypes.RowsWritten && e.Payload?["tx"] is not null);
        Assert.Equal(10, Assert.Single(r.State.Products).Stock);
        Assert.Single(r.State.Charges);
        Assert.Equal(Verdict.Red, r.Run.Verdict);
        Assert.Contains(r.Run.Violations, v => v.Message == "$450 charged. No order.");
    }

    [Fact]
    public void Committed_rows_survive()
    {
        var r = Lab.Run(Scenario.HappyCheckout, Protections.Transaction, plan: ["A/checkout.commit:after#1"]);
        Assert.Equal(OrderStatus.Paid, Assert.Single(r.State.Orders).Status);
        Assert.Contains(r.Run.Defects, d => d.Rule == Invariants.MissingEmail);
    }

    [Fact]
    public void Discovered_points_cover_every_phase_and_have_unique_ids()
    {
        var points = Lab.Run(Scenario.HappyCheckout, Lab.All).Run.Points;
        Assert.Equal(points.Count, points.Select(p => p.Id).Distinct().Count());
        Assert.Equal(3, points.Select(p => p.Phase).Distinct().Count());
        foreach (var label in new[] { "accept-order.save", "accept-order.commit", "charge", "email", "reply", "outbox.fetch", "settle-order.commit", "mark-email-sent.save" })
        {
            Assert.Contains(points, p => p.Label == label);
        }

        Assert.All(points, p => Assert.True(p.Source.Line > 0 && p.Source.File.EndsWith(".cs", StringComparison.Ordinal)));
    }

    [Fact]
    public async Task A_database_really_loses_uncommitted_writes_on_power_loss()
    {
        using var db = new SqliteShopDatabase();
        await using (var setup = db.Open())
        {
            setup.Products.Add(new Product { Id = 1, Stock = 3 });
            await setup.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var dying = db.Open();
        await dying.Database.BeginTransactionAsync(TestContext.Current.CancellationToken);
        (await dying.Products.SingleAsync(TestContext.Current.CancellationToken)).Stock = 1;
        await dying.SaveChangesAsync(TestContext.Current.CancellationToken);
        db.PowerLoss();
        await using var after = db.Open();
        Assert.Equal(3, (await after.Products.SingleAsync(TestContext.Current.CancellationToken)).Stock);
    }
}

public class IdempotencyTests
{
    [Theory]
    [InlineData(Protections.Idempotency)]
    [InlineData(Protections.Idempotency | Protections.Transaction)]
    [InlineData(Protections.Idempotency | Protections.Outbox)]
    public void Same_key_same_body_returns_the_stored_answer_and_another_body_is_refused(Protections p)
    {
        using var db = new SqliteShopDatabase();
        using (var setup = db.Open())
        {
            setup.Products.Add(new Product { Id = 1, Stock = 10, PriceMinor = 100 });
            setup.SaveChanges();
        }

        var sim = new Simulation("t", 1, []);
        var payments = new PaymentProvider(sim, false, false);
        var app = new CheckoutApp(new AppRuntime(sim, db, payments, new MailProvider(sim)), p);
        var request = new PurchaseRequest("i", "A", 1, 1, "a@example.test", "key-i");
        Reply? first = null, again = null, tampered = null;
        sim.SpawnInApp(async () =>
        {
            first = await app.HandleAsync(request);
            again = await app.HandleAsync(request);
            tampered = await app.HandleAsync(request with { Quantity = 2 });
        });
        sim.Run();
        Assert.NotNull(first!.OrderId);
        Assert.Equal(first, again);
        Assert.Equal(ReplyKind.KeyMismatch, tampered!.Kind);
        Assert.Single(payments.Charges);
        using var check = db.Open();
        Assert.Single(check.Orders);
    }
}

public partial class ArchitectureTests
{
    [Fact]
    public void Core_depends_on_the_runtime_only()
    {
        Assert.All(typeof(Simulation).Assembly.GetReferencedAssemblies(), a => Assert.StartsWith("System.", a.Name, StringComparison.Ordinal));
    }

    [Fact]
    public void Business_code_does_not_know_the_provider()
    {
        Assert.DoesNotContain(typeof(CheckoutApp).Assembly.GetReferencedAssemblies(),
            a => a.Name!.Contains("Sqlite", StringComparison.OrdinalIgnoreCase) || a.Name.Contains("SqlServer", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public void Business_code_has_no_side_effect_outside_the_runtime_door()
    {
        var file = File.ReadAllText(Path.Combine(Root(), "src", "Blackout.Checkout", "CheckoutApp.cs"));
        Assert.DoesNotMatch(Forbidden(), file);
    }

    [GeneratedRegex(@"\.(SaveChanges(Async)?|CommitAsync\(\)|BeginTransaction(Async)?|ExecuteSql\w*|ExecuteUpdate\w*|ExecuteDelete\w*)\b(?!\(db)")]
    private static partial Regex Forbidden();

    [Fact]
    public void Checked_in_TypeScript_schema_matches_the_engine()
    {
        var file = Path.Combine(Root(), "web", "src", "app", "engine", "schema.generated.ts");
        Assert.Equal(Blackout.Cli.TypeScriptSchema.Generate(), File.ReadAllText(file).ReplaceLineEndings("\n"));
    }

    private static string Root()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (!File.Exists(Path.Combine(dir!.FullName, "Blackout.slnx")))
        {
            dir = dir.Parent;
        }

        return dir.FullName;
    }
}

/// <summary>Runs alone: process-wide memory means nothing while other tests allocate.</summary>
[CollectionDefinition(nameof(MemoryTests), DisableParallelization = true)]
public class MemoryTests
{
}

[Collection(nameof(MemoryTests))]
public class LeakTests
{
    [Fact]
    public void Abandoned_worlds_do_not_leak()
    {
        var apps = new List<WeakReference>();
        Batch(200);
        var samples = new List<long>();
        for (var i = 0; i < 4; i++)
        {
            Batch(300);
            samples.Add(GC.GetTotalMemory(true));
        }

        TestContext.Current.TestOutputHelper?.WriteLine(string.Join(", ", samples));
        GC.Collect();
        GC.WaitForPendingFinalizers();
        GC.Collect();
        Assert.True(apps.Count >= 2 * 1_400, "two process lifetimes per run");
        Assert.InRange(apps.Count(a => a.IsAlive), 0, 2);
        Assert.True(samples[^1] - samples[0] < 500_000, "managed memory after 300, 600, 900, 1200 runs: " + string.Join(", ", samples));

        void Batch(int n)
        {
            for (var i = 0; i < n; i++)
            {
                Lab.Run(Scenario.HappyCheckout, Lab.All, plan: ["worker/charge:after#1"], app: (rt, p) =>
                {
                    var app = new CheckoutApp(rt, p);
                    apps.Add(new WeakReference(app));
                    return app;
                });
            }
        }
    }
}
