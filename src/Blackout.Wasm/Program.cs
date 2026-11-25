using System.Runtime.InteropServices.JavaScript;
using System.Text.Json.Nodes;
using Blackout.Checkout;
using Blackout.Core;
using Blackout.Data.Sqlite;

namespace Blackout.Wasm;

// The worker drives everything through the exports below.

public static partial class Engine
{
    /// <summary>Runs one universe. Takes a RunRequest, returns a RunReport, both described in schema.generated.ts.</summary>
    [JSExport]
    public static string Run(string requestJson) => Report(Execute(requestJson)).ToJsonString();

    /// <summary>The C# view of the world after an event, to cross-check the TypeScript reducer.</summary>
    [JSExport]
    public static string DescribeAll(string requestJson)
    {
        var state = new LogState();
        return Strings(Execute(requestJson).Log.Events.Select(e =>
        {
            state.Apply(e);
            return state.Describe();
        })).ToJsonString();
    }

    private static RunResult Execute(string requestJson)
    {
        var o = JsonNode.Parse(requestJson)!.AsObject();
        var input = new RunInput(
            Enum.Parse<Scenario>((string)o["scenario"]!),
            (Protections)(int)o["protections"]!,
            (long)o["seed"]!,
            [.. o["crashPlan"]!.AsArray().Select(x => (string)x!)]);
        using var db = new SqliteShopDatabase();
        return Universe.Run(input, db).Run;
    }

    private static JsonObject Report(RunResult r) => new()
    {
        ["runId"] = r.RunId,
        ["crashPlan"] = Strings(r.CrashPlan),
        ["planExhausted"] = r.PlanExhausted,
        ["verdict"] = r.Verdict.ToString(),
        ["violations"] = Findings(r.Violations),
        ["defects"] = Findings(r.Defects),
        ["points"] = new JsonArray([.. r.Points.Select(p => (JsonNode)new JsonObject
        {
            ["id"] = p.Id,
            ["scope"] = p.Scope,
            ["label"] = p.Label,
            ["occurrence"] = p.Occurrence,
            ["phase"] = CrashPoint.PhaseName(p.Phase),
            ["description"] = p.Description,
            ["source"] = new JsonObject { ["file"] = p.Source.File, ["line"] = p.Source.Line },
        })]),
        ["crashedAt"] = Ints(r.CrashedAt),
        ["events"] = r.Log.ToJsonArray(),
    };

    private static JsonArray Findings(IEnumerable<Finding> findings) => new([.. findings.Select(f => (JsonNode)new JsonObject
    {
        ["rule"] = f.Rule,
        ["message"] = f.Message,
        ["evidenceSeq"] = Ints(f.EvidenceSeq),
        ["evidenceRows"] = Strings(f.EvidenceRows),
    })]);

    private static JsonArray Strings(IEnumerable<string> values) => new([.. values.Select(v => (JsonNode)JsonValue.Create(v)!)]);

    private static JsonArray Ints(IEnumerable<int> values) => new([.. values.Select(v => (JsonNode)JsonValue.Create(v))]);
}

internal static class Entry
{
    private static void Main()
    {
        // nothing to do: the runtime stays alive for the exports
    }
}
