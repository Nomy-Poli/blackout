using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Blackout.Checkout;

[Flags]
public enum Protections
{
    None = 0,
    Transaction = 1,
    Retry = 2,
    Idempotency = 4,
    Outbox = 8,
}

public enum Scenario
{
    HappyCheckout,
    LastItem,
    PaymentDeclined,
    LostReply,
}

public enum ReplyKind
{
    /// <summary>Success: the order is paid.</summary>
    Paid,

    /// <summary>The order is durably accepted and will be processed. Not a success claim.</summary>
    Accepted,
    Declined,
    SoldOut,
    KeyMismatch,
    Conflict,
    Error,
}

public sealed record Reply(ReplyKind Kind, int? OrderId)
{
    /// <summary>True if the client should not send the same intent again.</summary>
    public bool IsFinal => Kind is not (ReplyKind.Conflict or ReplyKind.Error);
}

public sealed record PurchaseRequest(string IntentId, string Client, int ProductId, int Quantity, string Email, string? IdempotencyKey)
{
    public string Hash()
    {
        var body = string.Create(CultureInfo.InvariantCulture, $"{IntentId}|{ProductId}|{Quantity}|{Email}");
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(body)));
    }
}

/// <summary>Everything that identifies a run. Equal inputs give byte-identical logs.</summary>
public sealed record RunInput(Scenario Scenario, Protections Protections, long Seed, IReadOnlyList<string> CrashPlan)
{
    public string RunId => string.Create(
        CultureInfo.InvariantCulture,
        $"{Scenario}/{(int)Protections:X1}/{Seed}/{string.Join('+', CrashPlan)}");
}

public sealed record Charge(int ChargeId, string IntentId, string? IdempotencyKey, long AmountMinor, int EventSeq);

public sealed record Email(int EmailId, string MessageKey, string To, int EventSeq);
