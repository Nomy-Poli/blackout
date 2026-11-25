using System.Text.Json.Nodes;
using Blackout.Core;

namespace Blackout.Checkout;

public enum ChargeOutcome
{
    Charged,
    Declined,

    /// <summary>The provider may or may not have charged. The caller cannot know.</summary>
    NoAnswer,
}

/// <summary>Simulated. Keeps its own durable state, so it survives every App crash.</summary>
public sealed class PaymentProvider(Simulation sim, bool declineAll, bool loseFirstReply)
{
    private readonly List<Charge> _charges = [];
    private bool _loseNext = loseFirstReply;

    public IReadOnlyList<Charge> Charges => _charges;

    public ChargeOutcome Charge(string intentId, string? idempotencyKey, long amountMinor)
    {
        if (declineAll)
        {
            sim.Log.Append("PaymentProvider", EventTypes.ChargeDeclined, intentId);
            return ChargeOutcome.Declined;
        }

        if (idempotencyKey is not null && _charges.Find(c => c.IdempotencyKey == idempotencyKey) is { } existing)
        {
            sim.Log.Append("PaymentProvider", EventTypes.ChargeDeduplicated, intentId,
                payload: new JsonObject { ["chargeId"] = existing.ChargeId });
            return ChargeOutcome.Charged;
        }

        var id = sim.Ids.NextNumber("charge");
        var e = sim.Log.Append("PaymentProvider", EventTypes.Charged, intentId, payload: new JsonObject
        {
            ["chargeId"] = id,
            ["idempotencyKey"] = idempotencyKey,
            ["amountMinor"] = amountMinor,
        });
        _charges.Add(new Charge(id, intentId, idempotencyKey, amountMinor, e.Seq));
        if (!_loseNext)
        {
            return ChargeOutcome.Charged;
        }

        _loseNext = false;
        sim.Log.Append("PaymentProvider", EventTypes.ReplyLost, intentId);
        return ChargeOutcome.NoAnswer;
    }
}

/// <summary>Simulated. A sent mail cannot be unsent, and duplicates are not filtered.</summary>
public sealed class MailProvider(Simulation sim)
{
    private readonly List<Email> _emails = [];

    public IReadOnlyList<Email> Emails => _emails;

    public void Send(string messageKey, string to, string correlationId)
    {
        var id = sim.Ids.NextNumber("email");
        var e = sim.Log.Append("MailProvider", EventTypes.EmailSent, correlationId, payload: new JsonObject
        {
            ["emailId"] = id,
            ["messageKey"] = messageKey,
            ["to"] = to,
        });
        _emails.Add(new Email(id, messageKey, to, e.Seq));
    }
}
