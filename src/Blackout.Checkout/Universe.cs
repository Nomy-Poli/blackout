using System.Text.Json.Nodes;
using Blackout.Core;
using Blackout.Data;
using Microsoft.EntityFrameworkCore;

namespace Blackout.Checkout;

/// <summary>What one client intended and the last answer it got.</summary>
public sealed class ClientOutcome(PurchaseRequest request)
{
    public PurchaseRequest Request { get; } = request;

    public Reply? LastReply { get; set; }

    public int? LastReplySeq { get; set; }

    public bool KnowsTheResult => LastReply is { IsFinal: true };
}

/// <summary>Durable truth after everything settled.</summary>
public sealed record FinalState(
    int InitialStock,
    IReadOnlyList<Product> Products,
    IReadOnlyList<Order> Orders,
    IReadOnlyList<IdempotencyRecord> IdempotencyRecords,
    IReadOnlyList<OutboxMessage> OutboxMessages,
    IReadOnlyList<Charge> Charges,
    IReadOnlyList<Email> Emails,
    IReadOnlyList<ClientOutcome> Clients);

public sealed record UniverseResult(RunResult Run, FinalState State);

/// <summary>Runs one input from first request to verdict: run, crash, restart, recover, quiesce, check.</summary>
public sealed class Universe
{
    public const int RestartDelay = 30;
    public const int MaxRetries = 3;
    public const long PriceMinor = 45_000;

    private readonly RunInput _input;
    private readonly IShopDatabase _database;
    private readonly Func<AppRuntime, Protections, CheckoutApp> _newApp;
    private readonly Simulation _sim;
    private readonly PaymentProvider _payments;
    private readonly MailProvider _mail;
    private readonly AppRuntime _runtime;
    private readonly List<SimPromise<Reply>> _waiting = [];
    private readonly List<ClientOutcome> _clients = [];
    private CheckoutApp _app;

    private Universe(RunInput input, IShopDatabase database, Func<AppRuntime, Protections, CheckoutApp>? newApp, int maxSteps)
    {
        _input = input;
        _database = database;
        _newApp = newApp ?? ((rt, p) => new CheckoutApp(rt, p));
        _sim = new Simulation(input.RunId, input.Seed, input.CrashPlan, maxSteps) { OnCrash = PowerLoss };
        _payments = new PaymentProvider(_sim, input.Scenario == Scenario.PaymentDeclined, input.Scenario == Scenario.LostReply);
        _mail = new MailProvider(_sim);
        _runtime = new AppRuntime(_sim, database, _payments, _mail);
        _app = _newApp(_runtime, input.Protections);
    }

    public static UniverseResult Run(
        RunInput input,
        IShopDatabase database,
        Func<AppRuntime, Protections, CheckoutApp>? newApp = null,
        int maxSteps = 5_000)
    {
        ArgumentNullException.ThrowIfNull(input);
        ArgumentNullException.ThrowIfNull(database);
        return new Universe(input, database, newApp, maxSteps).Run();
    }

    private UniverseResult Run()
    {
        var initialStock = _input.Scenario == Scenario.LastItem ? 1 : 10;
        Seed(initialStock);
        _app.Start();
        StartClient("A", 0);
        if (_input.Scenario == Scenario.LastItem)
        {
            StartClient("B", 1);
        }

        _sim.Run();
        var state = ReadFinalState(initialStock);
        var violations = Invariants.Violations(state, _sim.Log);
        var defects = Invariants.Defects(state);
        Report(EventTypes.Violation, violations);
        Report(EventTypes.Defect, defects);

        var verdict = _sim.HitStepLimit || _sim.PendingCrashes > 0 ? Verdict.Inconclusive
            : violations.Count > 0 ? Verdict.Red
            : defects.Count > 0 ? Verdict.Orange
            : Verdict.Green;
        return new UniverseResult(
            new RunResult(_input.RunId, _input.CrashPlan, _sim.PendingCrashes == 0, verdict, violations, defects,
                _sim.Reached, _sim.CrashedAt, _sim.Log),
            state);
    }

    private void Seed(int stock)
    {
        using var db = _database.Open();
        db.Products.Add(new Product { Id = 1, Name = "Aurora Lamp", Stock = stock, PriceMinor = PriceMinor });
        db.SaveChanges();
        _sim.Log.Append("Database", EventTypes.RowsWritten, dbDelta:
        [
            new RowChange("Products", "1", null, new JsonObject
            {
                ["Id"] = 1, ["Name"] = "Aurora Lamp", ["PriceMinor"] = PriceMinor, ["RowVersion"] = 0L, ["Stock"] = stock,
            }),
        ]);
    }

    private void StartClient(string name, long delay)
    {
        var intent = "intent-" + name;
        var key = _input.Protections.HasFlag(Protections.Idempotency) ? "key-" + intent : null;
        var client = new ClientOutcome(new PurchaseRequest(intent, name, 1, 1, intent + "@example.test", key));
        _clients.Add(client);
        _sim.Schedule(delay, () => _sim.SpawnOutside(() => RunClient(client)));
    }

    private async Task RunClient(ClientOutcome client)
    {
        var name = client.Request.Client;
        var actor = "Client " + name;
        var retries = _input.Protections.HasFlag(Protections.Retry) ? MaxRetries : 0;
        for (var attempt = 0; attempt <= retries; attempt++)
        {
            if (attempt > 0)
            {
                // Always longer than a restart, so a retry meets a live App. Jitter comes from the seed.
                await _sim.DelayOutside((40L << (attempt - 1)) + _sim.Random.Next(10));
                _sim.Log.Append(actor, EventTypes.Retry, name, payload: new JsonObject { ["attempt"] = attempt });
            }

            _sim.Log.Append(actor, EventTypes.RequestSent, name, payload: new JsonObject { ["intentId"] = client.Request.IntentId });
            var reply = await Send(client.Request);
            if (reply is null)
            {
                _sim.Log.Append(actor, EventTypes.NoReply, name);
                continue;
            }

            client.LastReply = reply;
            client.LastReplySeq = _sim.Log.Append(actor, EventTypes.Reply, name, payload: new JsonObject
            {
                ["kind"] = reply.Kind.ToString(),
                ["orderId"] = reply.OrderId,
            }).Seq;
            if (reply.IsFinal)
            {
                return;
            }
        }
    }

    private SimPromise<Reply> Send(PurchaseRequest request)
    {
        var promise = new SimPromise<Reply>(_sim);
        if (!_sim.AppIsUp)
        {
            promise.TrySet(null);
            return promise;
        }

        _waiting.Add(promise);
        var app = _app;
        _sim.SpawnInApp(async () =>
        {
            _sim.Log.Append("App", EventTypes.RequestReceived, request.Client);
            var reply = await app.HandleAsync(request);
            promise.TrySet(reply);
            _waiting.Remove(promise);
            await _runtime.Point(request.Client, "reply", CrashPhase.After, "reply delivered");
        });
        return promise;
    }

    private void PowerLoss()
    {
        _database.PowerLoss();
        foreach (var promise in _waiting)
        {
            promise.TrySet(null);
        }

        _waiting.Clear();
        _sim.Schedule(RestartDelay, () =>
        {
            _app = _newApp(_runtime, _input.Protections);
            _sim.MarkRestarted();
            _app.Start();
        });
    }

    private FinalState ReadFinalState(int initialStock)
    {
        _database.PowerLoss();
        using var db = _database.Open();
        return new FinalState(
            initialStock,
            db.Products.AsNoTracking().OrderBy(x => x.Id).ToList(),
            db.Orders.AsNoTracking().OrderBy(x => x.Id).ToList(),
            db.IdempotencyRecords.AsNoTracking().OrderBy(x => x.Key).ToList(),
            db.OutboxMessages.AsNoTracking().OrderBy(x => x.Id).ToList(),
            _payments.Charges,
            _mail.Emails,
            _clients);
    }

    private void Report(string type, IReadOnlyList<Finding> findings)
    {
        foreach (var f in findings)
        {
            _sim.Log.Append("Checker", type, payload: new JsonObject
            {
                ["rule"] = f.Rule,
                ["message"] = f.Message,
                ["evidence"] = new JsonArray([.. f.EvidenceSeq.Select(s => (JsonNode?)JsonValue.Create(s))]),
                ["rows"] = new JsonArray([.. f.EvidenceRows.Select(s => (JsonNode?)JsonValue.Create(s))]),
            });
        }
    }
}
