using System.Runtime.CompilerServices;
using System.Text.Json.Nodes;

namespace Blackout.Core;

/// <summary>
/// One universe: a single-threaded, virtual-time scheduler with a plan of where to cut the power.
/// Actors either belong to the App (and die with it) or live outside it.
/// </summary>
public sealed class Simulation
{
    private readonly PriorityQueue<Work, (long Tick, long Order)> _queue = new();
    private readonly Queue<string> _plan;
    private readonly List<CrashPoint> _reached = [];
    private readonly List<int> _crashedAt = [];
    private readonly Dictionary<string, int> _occurrences = new(StringComparer.Ordinal);
    private readonly int _maxSteps;
    private long _order;
    private int _steps;
    private Exception? _failure;

    public Simulation(string runId, long seed, IEnumerable<string> crashPlan, int maxSteps = 5_000)
    {
        Random = new SimRandom(seed);
        Log = new EventLog(runId, Clock);
        _plan = new Queue<string>(crashPlan);
        _maxSteps = maxSteps;
    }

    public SimClock Clock { get; } = new();

    public IdSource Ids { get; } = new();

    public SimRandom Random { get; }

    public EventLog Log { get; }

    /// <summary>Every crash point met, in order. This is how points are discovered.</summary>
    public IReadOnlyList<CrashPoint> Reached => _reached;

    /// <summary>How many points had been met at each crash, so recovery-only points can be told apart.</summary>
    public IReadOnlyList<int> CrashedAt => _crashedAt;

    public int Generation { get; private set; }

    public bool AppIsUp { get; private set; } = true;

    public bool HitStepLimit { get; private set; }

    public int PendingCrashes => _plan.Count;

    /// <summary>Invoked once per crash, after the dying call stack has unwound.</summary>
    public Action? OnCrash { get; set; }

    /// <summary>Starts an actor outside the App, such as a client.</summary>
    public void SpawnOutside(Func<Task> body) => Enqueue(0, () => Observe(body()), null);

    /// <summary>Starts work inside the App. It is dropped if the App dies first.</summary>
    public void SpawnInApp(Func<Task> body) => Enqueue(0, () => Observe(body()), Generation);

    public void Schedule(long delay, Action action) => Enqueue(delay, action, null);

    public SimAwaitable DelayOutside(long ticks) => new(this, ticks, null, dead: false);

    public SimAwaitable DelayInApp(long ticks) => new(this, ticks, Generation, dead: false);

    /// <summary>
    /// Declares a crash point. If the plan says so, power is lost here: the returned awaitable never resumes,
    /// so nothing after it runs, including catch and finally blocks.
    /// </summary>
    public SimAwaitable CrashPointAsync(string scope, string label, CrashPhase phase, string description, CallSite site)
    {
        var name = $"{scope}/{label}:{CrashPoint.PhaseName(phase)}";
        var n = _occurrences.GetValueOrDefault(name) + 1;
        _occurrences[name] = n;
        var point = new CrashPoint($"{name}#{n}", scope, label, n, phase, description, site.ToSourceRef());
        _reached.Add(point);
        Log.Append("App", EventTypes.StepReached, scope, point.Source, Describe(point));

        if (_plan.TryPeek(out var target) && target == point.Id)
        {
            _plan.Dequeue();
            Crash(point);
            return new SimAwaitable(this, 0, null, dead: true);
        }

        return DelayInApp(1);
    }

    public void MarkRestarted()
    {
        AppIsUp = true;
        Log.Append("App", EventTypes.Restart);
    }

    /// <summary>Runs until nothing is left to do, or the step limit is hit.</summary>
    public void Run()
    {
        var ambient = SynchronizationContext.Current;
        SynchronizationContext.SetSynchronizationContext(null);
        try
        {
            while (_queue.TryDequeue(out var work, out var at))
            {
                if (work.Generation is { } g && g != Generation)
                {
                    continue;
                }

                if (++_steps > _maxSteps)
                {
                    HitStepLimit = true;
                    return;
                }

                Clock.Tick = at.Tick;
                work.Run();
                if (_failure is not null)
                {
                    throw new InvalidOperationException("The simulated system threw an unhandled exception.", _failure);
                }
            }
        }
        finally
        {
            SynchronizationContext.SetSynchronizationContext(ambient);
        }
    }

    internal void Enqueue(long delay, Action run, int? generation) =>
        _queue.Enqueue(new Work(run, generation), (Clock.Tick + delay, _order++));

    private static JsonObject Describe(CrashPoint point) => new()
    {
        ["point"] = point.Id,
        ["description"] = point.Description,
    };

    private void Crash(CrashPoint point)
    {
        _crashedAt.Add(_reached.Count);
        Generation++;
        AppIsUp = false;
        Log.Append("App", EventTypes.Crash, point.Scope, point.Source, Describe(point));
        Enqueue(0, () => OnCrash?.Invoke(), null);
    }

    private async void Observe(Task task)
    {
        try
        {
            await task;
        }
#pragma warning disable CA1031 // any escape is rethrown by Run
        catch (Exception e)
        {
            _failure ??= e;
        }
#pragma warning restore CA1031
    }

    private readonly record struct Work(Action Run, int? Generation);
}

/// <summary>Resumes on the simulation's queue, or never.</summary>
public readonly struct SimAwaitable(Simulation sim, long ticks, int? generation, bool dead) : ICriticalNotifyCompletion
{
    public bool IsCompleted => false;

    public SimAwaitable GetAwaiter() => this;

    public void GetResult()
    {
        // nothing to return
    }

    public void OnCompleted(Action continuation) => UnsafeOnCompleted(continuation);

    public void UnsafeOnCompleted(Action continuation)
    {
        // A dead awaitable drops its continuation: nobody references the state machine, so the GC takes it.
        if (!dead)
        {
            sim.Enqueue(ticks, continuation, generation);
        }
    }
}

/// <summary>A one-shot value an outside actor waits for. Completes through the scheduler, never inline.</summary>
public sealed class SimPromise<T>(Simulation sim) : ICriticalNotifyCompletion
{
    private Action? _continuation;
    private T? _value;

    public bool IsCompleted { get; private set; }

    public SimPromise<T> GetAwaiter() => this;

    public T? GetResult() => _value;

    public bool TrySet(T? value)
    {
        if (IsCompleted)
        {
            return false;
        }

        IsCompleted = true;
        _value = value;
        if (_continuation is { } c)
        {
            sim.Enqueue(0, c, null);
        }

        return true;
    }

    public void OnCompleted(Action continuation) => UnsafeOnCompleted(continuation);

    public void UnsafeOnCompleted(Action continuation)
    {
        if (IsCompleted)
        {
            sim.Enqueue(0, continuation, null);
        }
        else
        {
            _continuation = continuation;
        }
    }
}
