using System.Diagnostics;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Blackout.Checkout;
using Blackout.Core;
using Blackout.Data.Sqlite;

const string Usage = """
    blackout run     [scenario] [protections 0-F] [seed] [crash-point ...]   one run, with its log
    blackout explore [scenario] [protections 0-F] [seed] [--pairs]           every crash point
    blackout matrix  [--pairs]                                               all 16 configurations x scenarios
    blackout types                                                           TypeScript schema

    protections are a bit mask: 1 Transaction, 2 Retry, 4 Idempotency, 8 Outbox
    """;

Console.OutputEncoding = Encoding.UTF8;
var pairs = args.Contains("--pairs");
var rest = args.Where(a => a != "--pairs").ToArray();
try
{
    switch (rest.FirstOrDefault())
    {
        case "run":
            RunOne();
            return 0;
        case "explore":
            ExploreOne();
            return 0;
        case "types":
            Console.Write(Blackout.Cli.TypeScriptSchema.Generate());
            return 0;
        case "matrix":
            Matrix();
            return 0;
        default:
            Console.WriteLine(Usage);
            return rest.Length == 0 ? 0 : 2;
    }
}
catch (FormatException e)
{
    Console.Error.WriteLine(e.Message);
    return 2;
}

Scenario ScenarioArg() => rest.Length < 2 ? Scenario.HappyCheckout
    : Enum.TryParse<Scenario>(rest[1], ignoreCase: true, out var s) && Enum.IsDefined(s) ? s
    : throw new FormatException($"Unknown scenario '{rest[1]}'. One of: {string.Join(", ", Enum.GetNames<Scenario>())}");

Protections ProtectionsArg() => rest.Length < 3 ? Protections.None
    : int.TryParse(rest[2], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var n) && n is >= 0 and <= 15 ? (Protections)n
    : throw new FormatException($"Protections must be 0-F, got '{rest[2]}'.");

long SeedArg() => rest.Length < 4 ? 1
    : long.TryParse(rest[3], CultureInfo.InvariantCulture, out var n) ? n
    : throw new FormatException($"Seed must be a number, got '{rest[3]}'.");

static RunResult Run(RunInput input)
{
    using var db = new SqliteShopDatabase();
    return Universe.Run(input, db).Run;
}

void RunOne()
{
    var r = Run(new RunInput(ScenarioArg(), ProtectionsArg(), SeedArg(), rest.Skip(4).ToArray()));
    var log = r.Log.ToJsonLines();
    Console.Write(log);
    Console.Error.WriteLine($"{r.Verdict}  sha256 {Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(log)))}");
    Print(r);
}

void ExploreOne()
{
    var (scenario, protections, seed) = (ScenarioArg(), ProtectionsArg(), SeedArg());
    var results = Explorer.Explore(plan => Run(new RunInput(scenario, protections, seed, plan)), pairs).ToList();
    foreach (var r in results)
    {
        Console.WriteLine($"{r.Verdict,-12} {(r.CrashPlan.Count == 0 ? "(no crash)" : string.Join(" + ", r.CrashPlan))}");
        Print(r);
    }

    Console.WriteLine(string.Join("  ", results.GroupBy(r => r.Verdict).OrderBy(g => g.Key).Select(g => $"{g.Key}: {g.Count()}")));
}

void Matrix()
{
    var clock = Stopwatch.StartNew();
    var total = 0;
    Console.WriteLine($"{"T R I O",-10}{string.Concat(Enum.GetNames<Scenario>().Select(n => n.PadRight(30)))}");
    for (var i = 0; i < 16; i++)
    {
        var p = (Protections)i;
        var flags = string.Join(' ', Enumerable.Range(0, 4).Select(b => (i & (1 << b)) != 0 ? "x" : "."));
        var row = flags.PadRight(10);
        foreach (var scenario in Enum.GetValues<Scenario>())
        {
            var results = Explorer.Explore(plan => Run(new RunInput(scenario, p, 1, plan)), pairs).ToList();
            total += results.Count;
            row += $"{Explorer.Worst(results.Select(r => r.Verdict))} g{Count(Verdict.Green)} o{Count(Verdict.Orange)} r{Count(Verdict.Red)} ?{Count(Verdict.Inconclusive)}".PadRight(30);

            int Count(Verdict v) => results.Count(r => r.Verdict == v);
        }

        Console.WriteLine(row);
    }

    Console.WriteLine($"{total} universes in {clock.Elapsed.TotalSeconds:F1} s");
}

static void Print(RunResult r)
{
    foreach (var f in r.Violations.Concat(r.Defects))
    {
        Console.Error.WriteLine($"    {f.Rule}: {f.Message}");
    }
}
