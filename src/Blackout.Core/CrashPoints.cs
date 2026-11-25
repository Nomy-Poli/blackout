using System.Runtime.CompilerServices;

namespace Blackout.Core;

public enum CrashPhase
{
    /// <summary>The side effect has not happened.</summary>
    Before,

    /// <summary>The outside world changed, the App does not know yet.</summary>
    AfterEffectBeforeAck,

    /// <summary>The App knows.</summary>
    After,
}

/// <summary>A place where power can be lost. The id is stable for identical input.</summary>
public sealed record CrashPoint(
    string Id,
    string Scope,
    string Label,
    int Occurrence,
    CrashPhase Phase,
    string Description,
    SourceRef Source)
{
    public static string PhaseName(CrashPhase phase) => phase switch
    {
        CrashPhase.Before => "before",
        CrashPhase.AfterEffectBeforeAck => "after-effect-before-ack",
        _ => "after",
    };
}

/// <summary>Caller information, captured at the business call site.</summary>
public readonly record struct CallSite(string File, int Line)
{
    public static CallSite Here([CallerFilePath] string file = "", [CallerLineNumber] int line = 0) => new(file, line);

    public SourceRef ToSourceRef() => new(File[(File.AsSpan().LastIndexOfAny('/', '\\') + 1)..], Line);
}
