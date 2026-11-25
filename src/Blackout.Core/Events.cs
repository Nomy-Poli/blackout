using System.Text;
using System.Text.Json.Nodes;

namespace Blackout.Core;

/// <summary>Event type names. Part of the versioned log schema.</summary>
public static class EventTypes
{
    public const string RequestSent = "request.sent";
    public const string RequestReceived = "request.received";
    public const string StepReached = "step.reached";
    public const string Sql = "db.sql";
    public const string RowsWritten = "db.rows";
    public const string RowsInMemory = "db.memory";
    public const string TxBegin = "tx.begin";
    public const string TxCommitted = "tx.committed";
    public const string TxRolledBack = "tx.rolledback";
    public const string Charged = "payment.charged";
    public const string ChargeDeduplicated = "payment.deduplicated";
    public const string ChargeDeclined = "payment.declined";
    public const string ReplyLost = "payment.replylost";
    public const string EmailSent = "mail.sent";
    public const string Crash = "app.crash";
    public const string Restart = "app.restart";
    public const string Retry = "client.retry";
    public const string NoReply = "client.noreply";
    public const string Reply = "client.reply";
    public const string Violation = "verdict.violation";
    public const string Defect = "verdict.defect";
}

/// <summary>Where in the business source an event came from. File is a base name so logs match across machines.</summary>
public sealed record SourceRef(string File, int Line);

/// <summary>One changed row. Before is null for inserts, After is null for deletes.</summary>
public sealed record RowChange(string Table, string Key, JsonObject? Before, JsonObject? After);

public sealed record SimEvent(
    int Seq,
    long Tick,
    string RunId,
    string Actor,
    string Type,
    string? CorrelationId,
    SourceRef? Source,
    JsonObject? Payload,
    IReadOnlyList<RowChange>? DbDelta);

/// <summary>Append-only log of everything that happened in a run.</summary>
public sealed class EventLog(string runId, SimClock clock)
{
    public const int SchemaVersion = 1;

    private readonly List<SimEvent> _events = [];

    public string RunId { get; } = runId;

    public IReadOnlyList<SimEvent> Events => _events;

    public SimEvent Append(
        string actor,
        string type,
        string? correlationId = null,
        SourceRef? source = null,
        JsonObject? payload = null,
        IReadOnlyList<RowChange>? dbDelta = null)
    {
        var e = new SimEvent(_events.Count, clock.Tick, RunId, actor, type, correlationId, source, payload, dbDelta);
        _events.Add(e);
        return e;
    }

    /// <summary>Canonical JSON lines. Two runs are the same run if and only if these strings are equal.</summary>
    public string ToJsonLines()
    {
        var sb = new StringBuilder();
        foreach (var e in _events)
        {
            sb.Append(ToJson(e).ToJsonString()).Append('\n');
        }

        return sb.ToString();
    }

    public JsonArray ToJsonArray() => new([.. _events.Select(e => (JsonNode)ToJson(e))]);

    private static JsonObject ToJson(SimEvent e)
    {
        var o = new JsonObject
        {
            ["v"] = SchemaVersion,
            ["seq"] = e.Seq,
            ["tick"] = e.Tick,
            ["runId"] = e.RunId,
            ["actor"] = e.Actor,
            ["type"] = e.Type,
        };
        if (e.CorrelationId is not null)
        {
            o["correlationId"] = e.CorrelationId;
        }

        if (e.Source is not null)
        {
            o["sourceRef"] = new JsonObject { ["file"] = e.Source.File, ["line"] = e.Source.Line };
        }

        if (e.Payload is not null)
        {
            o["payload"] = e.Payload.DeepClone();
        }

        if (e.DbDelta is not null)
        {
            var rows = new JsonArray();
            foreach (var r in e.DbDelta)
            {
                rows.Add((JsonNode)new JsonObject
                {
                    ["table"] = r.Table,
                    ["key"] = r.Key,
                    ["before"] = r.Before?.DeepClone(),
                    ["after"] = r.After?.DeepClone(),
                });
            }

            o["dbDelta"] = rows;
        }

        return o;
    }
}
