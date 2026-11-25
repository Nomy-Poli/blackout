using Blackout.Checkout;
using Blackout.Core;

namespace Blackout.Tests;

/// <summary>
/// The worst verdict expected over the baseline and every single crash, for seeds 1 to 4, with the argument for it.
/// First committed before the engine had ever run a scenario. Later corrections must say what the argument missed.
/// </summary>
internal static class Predictions
{
    public static (Verdict Worst, string Because) For(Scenario scenario, Protections p)
    {
        var tx = p.HasFlag(Protections.Transaction);
        var retry = p.HasFlag(Protections.Retry);
        var key = p.HasFlag(Protections.Idempotency);
        var outbox = p.HasFlag(Protections.Outbox);

        if (scenario == Scenario.PaymentDeclined)
        {
            // No money can move here: every card is declined.
            return (outbox, tx, retry, key) switch
            {
                (true, _, false, _) => (Verdict.Orange, "a crash before the commit loses the request, and nobody asks again"),
                (true, _, true, false) => (Verdict.Red, "the order commits, the reply is cut, the retry creates a second order"),
                (true, _, true, true) => (Verdict.Green, "the retry gets the stored answer, the worker finishes"),
                (false, false, _, _) => (Verdict.Red, "stock is saved as taken; a crash before it is given back leaks it"),
                (false, true, false, _) => (Verdict.Orange, "rollback leaves no damage but the request is lost"),
                (false, true, true, _) => (Verdict.Green, "rollback leaves nothing, so asking again is harmless"),
            };
        }

        if (outbox)
        {
            return key
                ? (Verdict.Orange, "money is safe; at worst a request is lost or a confirmation is sent twice")
                : (Verdict.Red, "the worker repeats a charge the provider cannot recognise");
        }

        if (!tx)
        {
            return (Verdict.Red, "a crash right after the stock was saved leaks it; no later step knows");
        }

        if (!(retry && key))
        {
            return (Verdict.Red, "rollback undoes the order, not the charge, and a retry without a key charges again");
        }

        return scenario == Scenario.LastItem
            ? (Verdict.Red, "A is charged, the crash rolls A back, B may take the last item first, so A paid for nothing")
            : (Verdict.Orange, "the retry reuses the charge; a crash after the commit loses only the confirmation mail");
    }
}
