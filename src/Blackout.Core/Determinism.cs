namespace Blackout.Core;

public sealed class SimClock
{
    public long Tick { get; internal set; }
}

/// <summary>Sequential identifiers. Counters belong to the universe, not to the App, so they survive a crash.</summary>
public sealed class IdSource
{
    private readonly SortedDictionary<string, int> _next = new(StringComparer.Ordinal);

    public string Next(string prefix) => $"{prefix}-{NextNumber(prefix)}";

    public int NextNumber(string prefix)
    {
        var n = _next.GetValueOrDefault(prefix) + 1;
        _next[prefix] = n;
        return n;
    }
}

/// <summary>SplitMix64. Implemented here so the sequence cannot change with the runtime.</summary>
public sealed class SimRandom(long seed)
{
    private ulong _state = unchecked((ulong)seed);

    public int Next(int maxExclusive)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(maxExclusive);
        unchecked
        {
            _state += 0x9E3779B97F4A7C15UL;
            var z = _state;
            z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9UL;
            z = (z ^ (z >> 27)) * 0x94D049BB133111EBUL;
            z ^= z >> 31;
            return (int)(z % (ulong)maxExclusive);
        }
    }
}
