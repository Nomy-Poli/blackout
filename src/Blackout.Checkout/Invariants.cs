using System.Globalization;
using Blackout.Core;
using Blackout.Data;

namespace Blackout.Checkout;

/// <summary>The rules of section "Correctness". Each is checked on durable state only, after everything settled.</summary>
public static class Invariants
{
    public const string NoChargeWithoutOrder = "no-charge-without-order";
    public const string AtMostOneCharge = "at-most-one-charge";
    public const string PaidMeansChargedExactly = "paid-means-charged-exactly";
    public const string StockConserved = "stock-conserved";
    public const string NoDuplicateOrder = "no-duplicate-order";
    public const string NoStuckOrder = "no-stuck-order";
    public const string SuccessMeansPaid = "success-means-paid";
    public const string NoEmailWithoutPaidOrder = "no-email-without-paid-order";

    public const string DuplicateEmail = "duplicate-email";
    public const string MissingEmail = "missing-email";
    public const string LostRequest = "lost-request";
    public const string CustomerNeverTold = "customer-never-told";

    public static IReadOnlyList<string> AllRules { get; } =
    [
        NoChargeWithoutOrder, AtMostOneCharge, PaidMeansChargedExactly, StockConserved,
        NoDuplicateOrder, NoStuckOrder, SuccessMeansPaid, NoEmailWithoutPaidOrder,
    ];

    public static IReadOnlyList<Finding> Violations(FinalState state, EventLog log)
    {
        ArgumentNullException.ThrowIfNull(state);
        ArgumentNullException.ThrowIfNull(log);
        var found = new List<Finding>();

        foreach (var charge in state.Charges)
        {
            if (!state.Orders.Any(o => o.IntentId == charge.IntentId && o.Status != OrderStatus.Failed))
            {
                found.Add(new Finding(NoChargeWithoutOrder, $"{Money(charge.AmountMinor)} charged. No order.",
                    [charge.EventSeq], [ChargeRow(charge)]));
            }
        }

        foreach (var group in state.Charges.GroupBy(c => c.IntentId).Where(g => g.Count() > 1))
        {
            found.Add(new Finding(AtMostOneCharge, $"{group.Key} was charged {group.Count()} times.",
                [.. group.Select(c => c.EventSeq)], [.. group.Select(ChargeRow)]));
        }

        foreach (var order in state.Orders.Where(o => o.Status == OrderStatus.Paid))
        {
            var charges = state.Charges.Where(c => c.IntentId == order.IntentId).ToList();
            if (charges.Count != 1 || charges[0].AmountMinor != order.AmountMinor)
            {
                found.Add(new Finding(PaidMeansChargedExactly,
                    $"Order {order.Id} is paid for {Money(order.AmountMinor)}, charges add up to {Money(charges.Sum(c => c.AmountMinor))} in {charges.Count}.",
                    [.. charges.Select(c => c.EventSeq)], [OrderRow(order), .. charges.Select(ChargeRow)]));
            }
        }

        foreach (var product in state.Products)
        {
            var held = state.Orders.Where(o => o.ProductId == product.Id && o.Status != OrderStatus.Failed).Sum(o => o.Quantity);
            if (product.Stock < 0 || product.Stock + held != state.InitialStock)
            {
                found.Add(new Finding(StockConserved,
                    $"Started with {state.InitialStock}, {product.Stock} left, {held} in orders.",
                    [.. log.Events.Where(e => e.Type == EventTypes.RowsWritten && e.DbDelta!.Any(r => r.Table == "Products")).Select(e => e.Seq)],
                    [string.Create(CultureInfo.InvariantCulture, $"Products/{product.Id}")]));
            }
        }

        foreach (var group in state.Orders.GroupBy(o => o.IntentId).Where(g => g.Count() > 1))
        {
            found.Add(new Finding(NoDuplicateOrder, $"{group.Key} produced {group.Count()} orders.",
                WritesOf(log, "Orders"), [.. group.Select(OrderRow)]));
        }

        foreach (var order in state.Orders.Where(o => o.Status == OrderStatus.Pending))
        {
            found.Add(new Finding(NoStuckOrder, $"Order {order.Id} is stuck in Pending.", WritesOf(log, "Orders"), [OrderRow(order)]));
        }

        foreach (var client in state.Clients.Where(c => c.LastReply?.Kind == ReplyKind.Paid))
        {
            if (!state.Orders.Any(o => o.IntentId == client.Request.IntentId && o.Id == client.LastReply!.OrderId && o.Status == OrderStatus.Paid))
            {
                found.Add(new Finding(SuccessMeansPaid, $"Client {client.Request.Client} was told success without a paid order.",
                    [client.LastReplySeq!.Value], []));
            }
        }

        foreach (var email in state.Emails)
        {
            if (!state.Orders.Any(o => o.Status == OrderStatus.Paid && MessageKey(o) == email.MessageKey))
            {
                found.Add(new Finding(NoEmailWithoutPaidOrder, "A confirmation was sent without a paid order.", [email.EventSeq], [EmailRow(email)]));
            }
        }

        return found;
    }

    /// <summary>Not a financial error, but a customer would notice.</summary>
    public static IReadOnlyList<Finding> Defects(FinalState state)
    {
        ArgumentNullException.ThrowIfNull(state);
        var found = new List<Finding>();
        foreach (var group in state.Emails.GroupBy(e => e.MessageKey).Where(g => g.Count() > 1))
        {
            found.Add(new Finding(DuplicateEmail, $"{group.Count()} identical confirmations.", [.. group.Select(e => e.EventSeq)], [.. group.Select(EmailRow)]));
        }

        foreach (var order in state.Orders.Where(o => o.Status == OrderStatus.Paid && !state.Emails.Any(e => e.MessageKey == MessageKey(o))))
        {
            found.Add(new Finding(MissingEmail, $"Order {order.Id} is paid, no confirmation was sent.", [], [OrderRow(order)]));
        }

        foreach (var client in state.Clients.Where(c => !c.KnowsTheResult))
        {
            var orders = state.Orders.Where(o => o.IntentId == client.Request.IntentId).ToList();
            if (orders.Count == 0)
            {
                found.Add(new Finding(LostRequest, $"Client {client.Request.Client}'s request vanished.", [], []));
            }
            else if (!orders.Any(o => state.Emails.Any(e => e.MessageKey == MessageKey(o))))
            {
                found.Add(new Finding(CustomerNeverTold, $"Client {client.Request.Client} never learned the result.", [], [.. orders.Select(OrderRow)]));
            }
        }

        return found;
    }

    private static string MessageKey(Order order) => string.Create(CultureInfo.InvariantCulture, $"order-{order.Id}");

    private static string Money(long minor) =>
        minor % 100 == 0
            ? string.Create(CultureInfo.InvariantCulture, $"${minor / 100}")
            : string.Create(CultureInfo.InvariantCulture, $"${minor / 100}.{minor % 100:D2}");

    private static string ChargeRow(Charge c) => string.Create(CultureInfo.InvariantCulture, $"Charges/{c.ChargeId}");

    private static string OrderRow(Order o) => string.Create(CultureInfo.InvariantCulture, $"Orders/{o.Id}");

    private static string EmailRow(Email e) => string.Create(CultureInfo.InvariantCulture, $"Emails/{e.EmailId}");

    private static List<int> WritesOf(EventLog log, string table) =>
        [.. log.Events.Where(e => e.Type == EventTypes.RowsWritten && e.DbDelta!.Any(r => r.Table == table)).Select(e => e.Seq)];
}
