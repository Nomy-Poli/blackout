namespace Blackout.Core;

public enum Verdict
{
    Green,
    Orange,
    Red,
    Inconclusive,
}

/// <summary>A broken rule or tolerated defect, with the log events and rows that prove it.</summary>
public sealed record Finding(
    string Rule,
    string Message,
    IReadOnlyList<int> EvidenceSeq,
    IReadOnlyList<string> EvidenceRows);

public sealed record RunResult(
    string RunId,
    IReadOnlyList<string> CrashPlan,
    bool PlanExhausted,
    Verdict Verdict,
    IReadOnlyList<Finding> Violations,
    IReadOnlyList<Finding> Defects,
    IReadOnlyList<CrashPoint> Points,
    IReadOnlyList<int> CrashedAt,
    EventLog Log);

/// <summary>Cuts the power everywhere: a baseline, then one run per discovered point, optionally per pair.</summary>
public static class Explorer
{
    public static IEnumerable<RunResult> Explore(Func<IReadOnlyList<string>, RunResult> run, bool pairs = false)
    {
        ArgumentNullException.ThrowIfNull(run);
        var baseline = run([]);
        yield return baseline;
        foreach (var point in baseline.Points)
        {
            var single = run([point.Id]);
            yield return single;
            if (!pairs || single.CrashedAt.Count == 0)
            {
                continue;
            }

            foreach (var second in single.Points.Skip(single.CrashedAt[0]))
            {
                yield return run([point.Id, second.Id]);
            }
        }
    }

    /// <summary>The worst verdict. An undecided run never hides a proven violation, and is never better than one.</summary>
    public static Verdict Worst(IEnumerable<Verdict> verdicts) =>
        verdicts.DefaultIfEmpty(Verdict.Inconclusive).MaxBy(v => v switch
        {
            Verdict.Red => 3,
            Verdict.Inconclusive => 2,
            Verdict.Orange => 1,
            _ => 0,
        });
}
