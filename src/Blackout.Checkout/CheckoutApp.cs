using System.Globalization;
using Blackout.Core;
using Blackout.Data;
using Microsoft.EntityFrameworkCore;

namespace Blackout.Checkout;

/// <summary>
/// The order server. One instance is one process lifetime: after a crash a new instance starts with empty memory.
/// Steps are virtual so tests can inject deliberate bugs and prove the checker catches them.
/// </summary>
public class CheckoutApp(AppRuntime rt, Protections protections)
{
    private const string Worker = "worker";
    private const string ChargeMessage = "Charge";
    private const string EmailMessage = "Email";
    private const int MaxConcurrencyRetries = 5;
    private const int MaxDeliveryAttempts = 6;

    private bool _workerRunning;

    protected AppRuntime Rt => rt;

    private bool UseTransaction => protections.HasFlag(Protections.Transaction);

    private bool UseIdempotency => protections.HasFlag(Protections.Idempotency);

    private bool UseOutbox => protections.HasFlag(Protections.Outbox);

    /// <summary>Runs once per process start. Unfinished outbox work resumes here.</summary>
    public virtual void Start()
    {
        if (UseOutbox)
        {
            WakeWorker();
        }
    }

    public async Task<Reply> HandleAsync(PurchaseRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        await rt.Point(request.Client, "receive", CrashPhase.After, "request received");
        await using var db = rt.OpenDb(request.Client);
        var reply = UseOutbox ? await AcceptWithOutbox(db, request) : await CheckoutInline(db, request);
        await rt.Point(request.Client, "reply", CrashPhase.Before, $"about to reply: {reply.Kind}");
        return reply;
    }

    protected virtual void ReserveStock(Product product, int quantity) => product.Stock -= quantity;

    protected virtual void AddOrder(ShopDbContext db, Order order) => db.Orders.Add(order);

    protected virtual Task<ChargeOutcome> ChargeCard(string scope, string intentId, string? key, long amountMinor) =>
        rt.ChargeAsync(scope, intentId, key, amountMinor);

    protected virtual Task SendConfirmation(string scope, Order order, string messageKey) =>
        rt.SendMailAsync(scope, messageKey, EmailOf(order.IntentId));

    protected virtual async Task ReportDeclined(ShopDbContext db, PurchaseRequest request)
    {
        await CompleteKey(db, request, new Reply(ReplyKind.Declined, null));
        await rt.SaveAsync(db, request.Client, "restore-stock");
    }

    // ---- without Outbox: everything happens while the client waits ----

    private async Task<Reply> CheckoutInline(ShopDbContext db, PurchaseRequest request)
    {
        if (UseTransaction)
        {
            await rt.BeginAsync(db, request.Client);
        }

        if (await ClaimKey(db, request) is { } known)
        {
            return await Abandon(db, request, known);
        }

        var product = await TryReserve(db, request);
        if (product is null)
        {
            return await Abandon(db, request, new Reply(ReplyKind.SoldOut, null));
        }

        var amount = product.PriceMinor * request.Quantity;
        var outcome = await ChargeCard(request.Client, request.IntentId, ProviderKey(request.IntentId), amount);
        if (outcome != ChargeOutcome.Charged)
        {
            return await UndoReservation(db, request, outcome);
        }

        var order = NewOrder(request, product, OrderStatus.Paid);
        AddOrder(db, order);
        var reply = new Reply(ReplyKind.Paid, order.Id);
        await CompleteKey(db, request, reply);
        await rt.SaveAsync(db, request.Client, "create-order");
        if (UseTransaction)
        {
            await rt.CommitAsync(db, request.Client, "checkout");
        }

        await SendConfirmation(request.Client, order, OrderKey(order.Id));
        return reply;
    }

    /// <summary>Takes stock, or returns null when there is none left.</summary>
    private async Task<Product?> TryReserve(ShopDbContext db, PurchaseRequest request)
    {
        for (var attempt = 1; ; attempt++)
        {
            var product = await db.Products.SingleAsync(p => p.Id == request.ProductId);
            await rt.Point(request.Client, "check-stock", CrashPhase.After, $"stock read: {product.Stock}");
            if (product.Stock < request.Quantity)
            {
                return null;
            }

            ReserveStock(product, request.Quantity);
            try
            {
                await rt.SaveAsync(db, request.Client, "reserve-stock");
                return product;
            }
            catch (DbUpdateConcurrencyException) when (attempt < MaxConcurrencyRetries)
            {
                db.ChangeTracker.Clear();
            }
        }
    }

    private async Task<Reply> UndoReservation(ShopDbContext db, PurchaseRequest request, ChargeOutcome outcome)
    {
        var declined = outcome == ChargeOutcome.Declined;
        if (UseTransaction)
        {
            await rt.RollbackAsync(db, request.Client);
        }
        else
        {
            await GiveStockBack(db, request, declined);
        }

        // A missing answer is reported as an error: the App does not know whether the card was charged.
        return new Reply(declined ? ReplyKind.Declined : ReplyKind.Error, null);
    }

    private async Task GiveStockBack(ShopDbContext db, PurchaseRequest request, bool declined)
    {
        for (var attempt = 1; ; attempt++)
        {
            var product = await db.Products.SingleAsync(p => p.Id == request.ProductId);
            product.Stock += request.Quantity;
            try
            {
                if (declined)
                {
                    await ReportDeclined(db, request);
                }
                else
                {
                    await rt.SaveAsync(db, request.Client, "restore-stock");
                }

                return;
            }
            catch (DbUpdateConcurrencyException) when (attempt < MaxConcurrencyRetries)
            {
                db.ChangeTracker.Clear();
            }
        }
    }

    private async Task<Reply> Abandon(ShopDbContext db, PurchaseRequest request, Reply reply)
    {
        if (db.Database.CurrentTransaction is not null)
        {
            await rt.RollbackAsync(db, request.Client);
        }

        return reply;
    }

    // ---- with Outbox: accept durably, work later ----

    private async Task<Reply> AcceptWithOutbox(ShopDbContext db, PurchaseRequest request)
    {
        // Required for the pattern itself, whether or not the Transaction switch is on.
        await rt.BeginAsync(db, request.Client);
        if (await ClaimKey(db, request) is { } known)
        {
            return await Abandon(db, request, known);
        }

        var product = await db.Products.SingleAsync(p => p.Id == request.ProductId);
        if (product.Stock < request.Quantity)
        {
            return await Abandon(db, request, new Reply(ReplyKind.SoldOut, null));
        }

        ReserveStock(product, request.Quantity);
        var order = NewOrder(request, product, OrderStatus.Pending);
        AddOrder(db, order);
        Enqueue(db, ChargeMessage, order);
        var reply = new Reply(ReplyKind.Accepted, order.Id);
        await CompleteKey(db, request, reply);
        try
        {
            await rt.SaveAsync(db, request.Client, "accept-order");
        }
        catch (DbUpdateException)
        {
            return await Abandon(db, request, new Reply(ReplyKind.Conflict, null));
        }

        await rt.CommitAsync(db, request.Client, "accept-order");
        WakeWorker();
        return reply;
    }

    protected virtual void WakeWorker()
    {
        if (_workerRunning)
        {
            return;
        }

        _workerRunning = true;
        rt.Sim.SpawnInApp(DrainOutbox);
    }

    private async Task DrainOutbox()
    {
        while (true)
        {
            await using var db = rt.OpenDb(Worker);
            await rt.Point(Worker, "outbox.fetch", CrashPhase.Before, "about to fetch the next outbox message");
            var message = await db.OutboxMessages.Where(m => m.ProcessedAtTick == null).OrderBy(m => m.Id).FirstOrDefaultAsync();
            if (message is null || message.Attempts >= MaxDeliveryAttempts)
            {
                // No await between the empty read and this line, so a wake-up cannot be missed.
                _workerRunning = false;
                return;
            }

            await rt.Point(Worker, "outbox.fetch", CrashPhase.After, $"fetched {message.Type} message");
            var orderId = int.Parse(message.Payload, CultureInfo.InvariantCulture);
            var order = await db.Orders.SingleAsync(o => o.Id == orderId);
            if (message.Type == ChargeMessage)
            {
                await DeliverCharge(db, message, order);
            }
            else
            {
                await SendConfirmation(Worker, order, message.MessageKey);
                message.ProcessedAtTick = rt.Sim.Clock.Tick;
                await rt.SaveAsync(db, Worker, "mark-email-sent");
            }
        }
    }

    private async Task DeliverCharge(ShopDbContext db, OutboxMessage message, Order order)
    {
        var outcome = await ChargeCard(Worker, order.IntentId, ProviderKey(order.IntentId), order.AmountMinor);
        if (outcome == ChargeOutcome.NoAnswer)
        {
            message.Attempts++;
            await rt.SaveAsync(db, Worker, "charge-attempt");
            await rt.Sim.DelayInApp(20);
            return;
        }

        await rt.BeginAsync(db, Worker);
        message.ProcessedAtTick = rt.Sim.Clock.Tick;
        if (outcome == ChargeOutcome.Charged)
        {
            order.Status = OrderStatus.Paid;
            Enqueue(db, EmailMessage, order);
        }
        else
        {
            order.Status = OrderStatus.Failed;
            var product = await db.Products.SingleAsync(p => p.Id == order.ProductId);
            product.Stock += order.Quantity;
        }

        await rt.SaveAsync(db, Worker, "settle-order");
        await rt.CommitAsync(db, Worker, "settle-order");
    }

    // ---- idempotency ----

    /// <summary>Returns the stored answer if this key already finished, or null if the caller should proceed.</summary>
    private async Task<Reply?> ClaimKey(ShopDbContext db, PurchaseRequest request)
    {
        if (!UseIdempotency || request.IdempotencyKey is not { } key)
        {
            return null;
        }

        var hash = request.Hash();
        var record = await db.IdempotencyRecords.FindAsync(key);
        if (record is null)
        {
            db.IdempotencyRecords.Add(new IdempotencyRecord { Key = key, RequestHash = hash, State = IdempotencyState.InProgress });
            if (!UseOutbox)
            {
                await rt.SaveAsync(db, request.Client, "claim-key");
            }

            return null;
        }

        if (record.RequestHash != hash)
        {
            return new Reply(ReplyKind.KeyMismatch, null);
        }

        // An unfinished claim belongs to an attempt that died, so this attempt runs the steps again.
        return record.State == IdempotencyState.Completed
            ? new Reply(Enum.Parse<ReplyKind>(record.Response!), record.OrderId)
            : null;
    }

    private async Task CompleteKey(ShopDbContext db, PurchaseRequest request, Reply reply)
    {
        if (UseIdempotency && request.IdempotencyKey is { } key && await db.IdempotencyRecords.FindAsync(key) is { } record)
        {
            record.State = IdempotencyState.Completed;
            record.Response = reply.Kind.ToString();
            record.OrderId = reply.OrderId;
        }
    }

    private string? ProviderKey(string intentId) => UseIdempotency ? "key-" + intentId : null;

    // ---- small helpers ----

    private Order NewOrder(PurchaseRequest request, Product product, OrderStatus status) => new()
    {
        Id = rt.Sim.Ids.NextNumber("order"),
        IntentId = request.IntentId,
        ProductId = product.Id,
        Quantity = request.Quantity,
        AmountMinor = product.PriceMinor * request.Quantity,
        Status = status,
        CreatedAtTick = rt.Sim.Clock.Tick,
    };

    private void Enqueue(ShopDbContext db, string type, Order order) => db.OutboxMessages.Add(new OutboxMessage
    {
        Id = rt.Sim.Ids.NextNumber("message"),
        Type = type,
        Payload = order.Id.ToString(CultureInfo.InvariantCulture),
        MessageKey = OrderKey(order.Id),
    });

    private static string OrderKey(int orderId) => "order-" + orderId.ToString(CultureInfo.InvariantCulture);

    private static string EmailOf(string intentId) => intentId + "@example.test";
}
