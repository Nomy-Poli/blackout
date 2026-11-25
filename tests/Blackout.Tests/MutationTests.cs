using Blackout.Checkout;
using Blackout.Core;
using Blackout.Data;
using Xunit;

namespace Blackout.Tests;

/// <summary>Checks the checker: each rule must catch a bug injected on purpose, on a run with no crash at all.</summary>
public class MutationTests
{
    private const Protections Safe = Protections.Transaction | Protections.Retry | Protections.Idempotency;

    private static readonly Dictionary<string, (Scenario Scenario, Protections Protections, Func<AppRuntime, Protections, CheckoutApp> App)> Mutants = new()
    {
        [Invariants.NoChargeWithoutOrder] = (Scenario.HappyCheckout, Safe, (rt, p) => new ForgetsOrder(rt, p)),
        [Invariants.AtMostOneCharge] = (Scenario.HappyCheckout, Safe, (rt, p) => new ChargesTwice(rt, p)),
        [Invariants.PaidMeansChargedExactly] = (Scenario.HappyCheckout, Safe, (rt, p) => new ChargesOneCentMore(rt, p)),
        [Invariants.StockConserved] = (Scenario.HappyCheckout, Safe, (rt, p) => new NeverTakesStock(rt, p)),
        [Invariants.NoDuplicateOrder] = (Scenario.HappyCheckout, Safe, (rt, p) => new InsertsTwice(rt, p)),
        [Invariants.NoStuckOrder] = (Scenario.HappyCheckout, Lab.All, (rt, p) => new WorkerNeverWakes(rt, p)),
        [Invariants.SuccessMeansPaid] = (Scenario.HappyCheckout, Safe, (rt, p) => new ForgetsOrder(rt, p)),
        [Invariants.NoEmailWithoutPaidOrder] = (Scenario.HappyCheckout, Safe, (rt, p) => new MailsWrongOrder(rt, p)),
    };

    public static TheoryData<string> Rules() => [.. Invariants.AllRules];

    [Theory]
    [MemberData(nameof(Rules))]
    public void Each_rule_catches_its_mutant(string rule)
    {
        var (scenario, protections, app) = Mutants[rule];
        Assert.Equal(Verdict.Green, Lab.Run(scenario, protections).Run.Verdict);

        var mutant = Lab.Run(scenario, protections, app: app).Run;
        Assert.Equal(Verdict.Red, mutant.Verdict);
        var finding = Assert.Single(mutant.Violations, v => v.Rule == rule);
        Assert.True(finding.EvidenceSeq.Count + finding.EvidenceRows.Count > 0, "a verdict must point at evidence");
        Assert.All(finding.EvidenceSeq, s => Assert.InRange(s, 0, mutant.Log.Events.Count - 1));
    }

    private sealed class ForgetsOrder(AppRuntime rt, Protections p) : CheckoutApp(rt, p)
    {
        protected override void AddOrder(ShopDbContext db, Order order)
        {
            // the bug
        }
    }

    private sealed class ChargesTwice(AppRuntime rt, Protections p) : CheckoutApp(rt, p)
    {
        protected override async Task<ChargeOutcome> ChargeCard(string scope, string intentId, string? key, long amountMinor)
        {
            await base.ChargeCard(scope, intentId, null, amountMinor);
            return await base.ChargeCard(scope, intentId, key, amountMinor);
        }
    }

    private sealed class ChargesOneCentMore(AppRuntime rt, Protections p) : CheckoutApp(rt, p)
    {
        protected override Task<ChargeOutcome> ChargeCard(string scope, string intentId, string? key, long amountMinor) =>
            base.ChargeCard(scope, intentId, key, amountMinor + 1);
    }

    private sealed class NeverTakesStock(AppRuntime rt, Protections p) : CheckoutApp(rt, p)
    {
        protected override void ReserveStock(Product product, int quantity)
        {
            // the bug
        }
    }

    private sealed class InsertsTwice(AppRuntime rt, Protections p) : CheckoutApp(rt, p)
    {
        protected override void AddOrder(ShopDbContext db, Order order)
        {
            base.AddOrder(db, order);
            base.AddOrder(db, new Order
            {
                Id = order.Id + 100,
                IntentId = order.IntentId,
                ProductId = order.ProductId,
                Quantity = order.Quantity,
                AmountMinor = order.AmountMinor,
                Status = order.Status,
                CreatedAtTick = order.CreatedAtTick,
            });
        }
    }

    private sealed class WorkerNeverWakes(AppRuntime rt, Protections p) : CheckoutApp(rt, p)
    {
        protected override void WakeWorker()
        {
            // the bug
        }
    }

    private sealed class MailsWrongOrder(AppRuntime rt, Protections p) : CheckoutApp(rt, p)
    {
        protected override Task SendConfirmation(string scope, Order order, string messageKey) =>
            base.SendConfirmation(scope, order, "order-999");
    }
}
