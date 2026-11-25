using System.Text.Json.Nodes;
using Blackout.Core;

namespace Blackout.Checkout;

/// <summary>
/// What the world looked like after a given event. A pure function of the log: nothing else feeds the UI.
/// </summary>
public sealed class LogState
{
    /// <summary>Survives a crash.</summary>
    public SortedDictionary<string, JsonObject> Durable { get; } = new(StringComparer.Ordinal);

    /// <summary>Written inside an open transaction, by transaction.</summary>
    public SortedDictionary<string, List<RowChange>> Uncommitted { get; } = new(StringComparer.Ordinal);

    /// <summary>Only in the App's memory, by request.</summary>
    public SortedDictionary<string, IReadOnlyList<RowChange>> InMemory { get; } = new(StringComparer.Ordinal);

    public SortedSet<int> Charges { get; } = [];

    public SortedSet<int> Emails { get; } = [];

    public bool AppIsUp { get; private set; } = true;

    public int LastSeq { get; private set; } = -1;

    public static LogState Fold(IEnumerable<SimEvent> events, int untilSeq = int.MaxValue)
    {
        ArgumentNullException.ThrowIfNull(events);
        var state = new LogState();
        foreach (var e in events.TakeWhile(e => e.Seq <= untilSeq))
        {
            state.Apply(e);
        }

        return state;
    }

    public LogState Clone()
    {
        var copy = new LogState { AppIsUp = AppIsUp, LastSeq = LastSeq };
        foreach (var (k, v) in Durable) { copy.Durable[k] = v; }
        foreach (var (k, v) in Uncommitted) { copy.Uncommitted[k] = [.. v]; }
        foreach (var (k, v) in InMemory) { copy.InMemory[k] = v; }
        copy.Charges.UnionWith(Charges);
        copy.Emails.UnionWith(Emails);
        return copy;
    }

    public void Apply(SimEvent e)
    {
        ArgumentNullException.ThrowIfNull(e);
        LastSeq = e.Seq;
        var scope = e.CorrelationId ?? "";
        var tx = (string?)e.Payload?["tx"];
        switch (e.Type)
        {
            case EventTypes.RowsInMemory:
                InMemory[scope] = e.DbDelta!;
                break;
            case EventTypes.RowsWritten when tx is not null:
                InMemory.Remove(scope);
                Uncommitted[tx].AddRange(e.DbDelta!);
                break;
            case EventTypes.RowsWritten:
                InMemory.Remove(scope);
                ApplyRows(e.DbDelta!);
                break;
            case EventTypes.TxBegin:
                Uncommitted[tx!] = [];
                break;
            case EventTypes.TxCommitted:
                ApplyRows(Uncommitted[tx!]);
                Uncommitted.Remove(tx!);
                break;
            case EventTypes.TxRolledBack:
                Uncommitted.Remove(tx!);
                InMemory.Remove(scope);
                break;
            case EventTypes.Charged:
                Charges.Add((int)e.Payload!["chargeId"]!);
                break;
            case EventTypes.EmailSent:
                Emails.Add((int)e.Payload!["emailId"]!);
                break;
            case EventTypes.Crash:
                AppIsUp = false;
                Uncommitted.Clear();
                InMemory.Clear();
                break;
            case EventTypes.Restart:
                AppIsUp = true;
                break;
            default:
                break;
        }
    }

    /// <summary>Canonical text, for comparing states.</summary>
    public string Describe()
    {
        var lines = new List<string> { $"up={AppIsUp} charges={string.Join(',', Charges)} emails={string.Join(',', Emails)}" };
        lines.AddRange(Durable.Select(r => $"durable {r.Key} {r.Value.ToJsonString()}"));
        lines.AddRange(Uncommitted.SelectMany(t => t.Value.Select(r => $"tx {t.Key} {r.Table}/{r.Key} {r.After?.ToJsonString()}")));
        lines.AddRange(InMemory.SelectMany(t => t.Value.Select(r => $"memory {t.Key} {r.Table}/{r.Key} {r.After?.ToJsonString()}")));
        return string.Join('\n', lines);
    }

    private void ApplyRows(IEnumerable<RowChange> rows)
    {
        foreach (var r in rows)
        {
            var key = $"{r.Table}/{r.Key}";
            if (r.After is null)
            {
                Durable.Remove(key);
            }
            else
            {
                Durable[key] = r.After;
            }
        }
    }
}
