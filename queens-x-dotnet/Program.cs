using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.ClearScript.V8;

internal static class Program
{
    private const string ExpectedBundleSha256 = "8f2925ca09ca47a8fdd404bb2d0fb7c825a8a35acda1db5a1abb93252c461b21";
    private const string ExpectedAdapterSha256 = "6de0839cc80577c372d6fc83eb4605ec5bdd006e39982aa0cf3c2e0ecf51672a";
    private const string ExpectedSearchSha256 = "28b84b18815cee6011e7c23ae991c0dc7a2f9015242eec6c26971671a0fdc0c6";
    private const string ExpectedCertifySha256 = "a56306ac0e9c70beb17a999ad777c9de05d97462d6787550bbce1fde02a7e30b";
    private const string ExpectedSuffixCacheSha256 = "1e5a94361286053c9f25c7b78ca5994f91cec12d162e96ae44588d3f42e3adfc";
    private const string ExpectedExactSha256 = "be7afc57c33bd42b235e5933bc82d6053d40c561f8893504573c75dc83d5ac66";
    private const string ExpectedRunnerSha256 = "3ad492b8eeecac603f75687bccdd2da0f46db101a9cacc0e76cb86bd2cb55bb9";
    private const string ExpectedParitySha256 = "ced3eb8627d355abd4bb56d01ac1dfdf87d8fb71000eb314694b78093d78eed6";
    private const string StartMarker = "\nclass State {";
    private const string EndMarker = "\nconst _sfc_main$1K = {";
    private const string Policy = "Original V1.20 JS adapter/search hosted by ClearScript V8; .NET cross-platform runner, not a C# rule rewrite";

    private static readonly string[] ExportNames =
    [
        "Masterdata", "Masterdata$1", "Savedata", "State", "Controller", "Card", "Field", "Member",
        "Stack", "SkillFacade", "FieldEffect", "BreakCondition", "Buff", "BuffState", "PhaseStateMachine",
        "PhaseSetup", "PhasePlayerSelect", "PhaseEnemySkill", "PhaseTurnStart", "PhaseTurnEnd", "PhaseInterrupt",
        "Achievement", "AchievementState", "FragmentManager", "Pokatoro", "FantasyPoker", "Judge",
        "createPinia", "setActivePinia", "store"
    ];

    public static int Main(string[] args)
    {
        try
        {
            var options = ParseArgs(args);
            var bundlePath = ResolveBundlePath(options);
            var source = File.ReadAllText(bundlePath, Encoding.UTF8);
            var sha256 = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(source))).ToLowerInvariant();
            if (!StringComparer.Ordinal.Equals(sha256, ExpectedBundleSha256))
                throw new InvalidOperationException($"Unrecognized Queens X renderer bundle SHA-256: {sha256}");

            var start = source.IndexOf(StartMarker, StringComparison.Ordinal);
            var end = start < 0 ? -1 : source.IndexOf(EndMarker, start, StringComparison.Ordinal);
            if (start < 0 || end < 0)
                throw new InvalidOperationException("Original engine extraction boundaries were not found.");

            var engineSource = source[..end];
            var classNames = Regex.Matches(engineSource, "^class ([A-Za-z_$][\\w$]*)\\b", RegexOptions.Multiline)
                .Select(match => match.Groups[1].Value)
                .Distinct(StringComparer.Ordinal)
                .ToArray();
            var export = "\nglobalThis.__QX_ENGINE__ = {" + string.Join(',', ExportNames)
                + ",__classes:{" + string.Join(',', classNames) + "}};";

            if (options.Mode == "batch")
            {
                var batch = RunBatch(options, engineSource, export, sha256);
                Console.WriteLine(JsonSerializer.Serialize(batch, new JsonSerializerOptions { WriteIndented = true }));
                return 0;
            }

            using var worker = CreateWorker(engineSource, export, sha256);
            var engine = worker.Engine;
            var clock = worker.Clock;
            if (options.Mode == "serve")
            {
                while (Console.ReadLine() is { } line)
                {
                    try
                    {
                        var requestClock = Stopwatch.StartNew();
                        var reply = ExecuteRequest(engine, line);
                        requestClock.Stop();
                        using var replyDoc = JsonDocument.Parse(reply);
                        Console.WriteLine(JsonSerializer.Serialize(new
                        {
                            status = "ok",
                            runtime = "ClearScript V8 7.5.1.1 / .NET 8",
                            bundleSha256 = sha256,
                            hostExecutionMs = Math.Round(requestClock.Elapsed.TotalMilliseconds, 3),
                            referenceSha256 = new { adapter = ExpectedAdapterSha256, search = ExpectedSearchSha256,
                                certify = ExpectedCertifySha256, suffixCache = ExpectedSuffixCacheSha256,
                                exact = ExpectedExactSha256, runner = ExpectedRunnerSha256 },
                            state = replyDoc.RootElement
                        }));
                    }
                    catch (Exception requestError)
                    {
                        Console.WriteLine(JsonSerializer.Serialize(new { status = "error", error = requestError.Message }));
                    }
                }
                return 0;
            }

            var request = new
            {
                chapterId = options.ChapterId,
                skills = options.Skills,
                life = options.Life,
                seed = options.Seed,
                ms = options.Milliseconds,
                beam = options.Beam,
                depth = options.Depth,
                maxExpanded = options.MaxExpanded,
                baseCap = options.BaseCap,
                fast = options.Fast,
                budget = options.BudgetMilliseconds,
                mode = options.Mode
            };
            var json = JsonSerializer.Serialize(request);
            var output = ExecuteRequest(engine, json);
            using var doc = JsonDocument.Parse(output);
            var report = new
            {
                status = "ok",
                runtime = "ClearScript V8 7.5.1.1 / .NET 8",
                solverBackend = "pinned V1.20 JS adapter.js + search.js (V8-hosted by .NET)",
                policy = Policy,
                bundleSha256 = sha256,
                referenceSha256 = new { adapter = ExpectedAdapterSha256, search = ExpectedSearchSha256,
                    certify = ExpectedCertifySha256, suffixCache = ExpectedSuffixCacheSha256,
                    exact = ExpectedExactSha256, runner = ExpectedRunnerSha256 },
                chapterId = options.ChapterId,
                skills = options.Skills,
                seed = options.Seed,
                search = new { options.Milliseconds, options.Beam, options.Depth },
                elapsedWallMs = Math.Round(clock.Elapsed.TotalMilliseconds, 3),
                state = doc.RootElement
            };
            Console.WriteLine(JsonSerializer.Serialize(report, new JsonSerializerOptions { WriteIndented = true }));
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex);
            return 1;
        }
    }

    private static Worker CreateWorker(string engineSource, string export, string bundleHash)
    {
        var clock = Stopwatch.StartNew();
        var engine = new V8ScriptEngine();
        try
        {
            engine.Execute(CreatePrelude());
            engine.Execute(engineSource + export);
            engine.Execute("globalThis.__QX_ENGINE__.setActivePinia(globalThis.__QX_ENGINE__.createPinia());");
            engine.Execute(CreateHostShim(bundleHash));
            LoadJsModule(engine, "__qx_adapter", ReadReference("adapter.js"), new Dictionary<string, string> { ["./engine"] = "globalThis.__qx_engine_shim" });
            LoadJsModule(engine, "__qx_search", ReadReference("search.js"), new Dictionary<string, string> { ["node:perf_hooks"] = "globalThis.__qx_perf_shim" });
            LoadJsModule(engine, "__qx_suffix_cache", ReadReference("suffix-cache.js"), new Dictionary<string, string>());
            LoadJsModule(engine, "__qx_certify", ReadReference("certify.js"), new Dictionary<string, string> {
                ["node:perf_hooks"] = "globalThis.__qx_perf_shim", ["./search"] = "globalThis.__qx_search", ["./suffix-cache"] = "globalThis.__qx_suffix_cache" });
            LoadJsModule(engine, "__qx_exact", ReadReference("exact.js"), new Dictionary<string, string> {
                ["node:perf_hooks"] = "globalThis.__qx_perf_shim", ["./search"] = "globalThis.__qx_search" });
            engine.Execute(ReadReference("runner.js") + "\nglobalThis.__qx_runner = { play }; ");
            return new Worker(engine, clock);
        }
        catch
        {
            engine.Dispose();
            throw;
        }
    }

    private static object RunBatch(Options options, string engineSource, string export, string bundleHash)
    {
        if (options.BatchSeeds.Length == 0) throw new ArgumentException("batch mode requires --seeds 1,2,3,...");
        var workerCount = Math.Clamp(options.Workers > 0 ? options.Workers : Environment.ProcessorCount, 1, options.BatchSeeds.Length);
        var rows = new object[options.BatchSeeds.Length];
        var elapsed = Stopwatch.StartNew();

        Parallel.For(0, workerCount, workerIndex =>
        {
            using var worker = CreateWorker(engineSource, export, bundleHash);
            for (var i = workerIndex; i < options.BatchSeeds.Length; i += workerCount)
            {
                var seed = options.BatchSeeds[i];
                var request = new
                {
                    chapterId = options.ChapterId,
                    skills = options.Skills,
                    life = options.Life,
                    seed,
                    ms = options.Milliseconds,
                    beam = options.Beam,
                    depth = options.Depth,
                    maxExpanded = options.MaxExpanded,
                    mode = "solve"
                };
                var reply = ExecuteRequest(worker.Engine, JsonSerializer.Serialize(request));
                using var doc = JsonDocument.Parse(reply);
                var plan = doc.RootElement.GetProperty("plan");
                rows[i] = new
                {
                    seed,
                    action = plan.GetProperty("action").Clone(),
                    solved = plan.GetProperty("solved").GetBoolean(),
                    expanded = plan.GetProperty("expanded").GetInt32(),
                    failedTransitions = plan.GetProperty("failedTransitions").GetInt32(),
                    searchWallMs = doc.RootElement.GetProperty("searchWallMs").GetDouble()
                };
            }
        });

        return new
        {
            status = "ok",
            runtime = "ClearScript V8 7.5.1.1 / .NET 8",
            solverBackend = "pinned V1.20 JS adapter.js + search.js (V8-hosted by .NET)",
            policy = Policy,
            bundleSha256 = bundleHash,
            referenceSha256 = new { adapter = ExpectedAdapterSha256, search = ExpectedSearchSha256 },
            chapterId = options.ChapterId,
            skills = options.Skills,
            seeds = options.BatchSeeds,
            workers = workerCount,
            search = new { options.Milliseconds, options.Beam, options.Depth, maxExpanded = options.MaxExpanded },
            elapsedWallMs = Math.Round(elapsed.Elapsed.TotalMilliseconds, 3),
            seedsPerSecond = Math.Round(options.BatchSeeds.Length / Math.Max(elapsed.Elapsed.TotalSeconds, 0.001), 3),
            rows
        };
    }

    private sealed class Worker(V8ScriptEngine engine, Stopwatch clock) : IDisposable
    {
        public V8ScriptEngine Engine { get; } = engine;
        public Stopwatch Clock { get; } = clock;
        public void Dispose() => Engine.Dispose();
    }

    private static string ExecuteRequest(V8ScriptEngine engine, string requestJson)
    {
        var encoded = JsonSerializer.Serialize(requestJson);
        engine.Execute($"globalThis.hostRequestJson = {encoded};");
        engine.Execute("globalThis.__qx_request = Object.assign({ chapterId: 5106, skills: [501,101,110,104], life: 50, seed: 1, ms: 500, beam: 10, depth: 28, maxExpanded: 0, mode: 'solve' }, JSON.parse(hostRequestJson));");
        return engine.Evaluate("JSON.stringify(globalThis.__qx_run(globalThis.__qx_request))")?.ToString()
            ?? throw new InvalidOperationException("JavaScript solver returned an empty result.");
    }

    private static string ReadReference(string name)
    {
        var path = Path.Combine(AppContext.BaseDirectory, "reference", name);
        var source = File.ReadAllText(path, Encoding.UTF8);
        var actual = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(source))).ToLowerInvariant();
        var expected = name switch
        {
            "adapter.js" => ExpectedAdapterSha256,
            "search.js" => ExpectedSearchSha256,
            "certify.js" => ExpectedCertifySha256,
            "suffix-cache.js" => ExpectedSuffixCacheSha256,
            "exact.js" => ExpectedExactSha256,
            "runner.js" => ExpectedRunnerSha256,
            "parity.js" => ExpectedParitySha256,
            _ => throw new InvalidOperationException("Unrecognized JavaScript reference: " + name)
        };
        if (!StringComparer.Ordinal.Equals(actual, expected))
            throw new InvalidOperationException($"Unrecognized fork reference {name} SHA-256: {actual}");
        return source;
    }

    private static void LoadJsModule(V8ScriptEngine engine, string name, string source, IReadOnlyDictionary<string, string> modules)
    {
        var wrapped = $$"""
            globalThis.{{name}} = (function(module, require) {
            {{source}}
            return module.exports;
            })({ exports: {} }, function(name) {
              const modules = {{JsonSerializer.Serialize(modules)}};
              if (Object.prototype.hasOwnProperty.call(modules, name)) return (0, eval)(modules[name]);
              throw new Error('Unexpected module import: ' + name);
            });
            """;
        engine.Execute(wrapped);
    }

    private static string CreateHostShim(string bundleHash) => $$"""
        globalThis.__qx_expected_hash = '{{bundleHash}}';
        globalThis.__qx_engine_shim = {
          createEngine(seed) {
            globalThis.__qx_set_rng(seed);
            const X = globalThis.__QX_ENGINE__;
            X.setActivePinia(X.createPinia());
            return { X, md: X.Masterdata$1, sha256: globalThis.__qx_expected_hash, messages: [],
              getRng: () => globalThis.__qx_get_rng(), setRng: v => globalThis.__qx_set_rng(v) };
          }
        };
        globalThis.__qx_perf_shim = { performance: globalThis.performance };
        const __qx_bench_cache = new Map();
        globalThis.__qx_run = function(req) {
          const adapter = globalThis.__qx_adapter.createAdapter({ seed: req.seed, life: req.life, skills: req.skills });
          if (req.mode === 'bench') {
            const cacheKey = JSON.stringify([req.chapterId, req.seed, req.life, req.skills]);
            let cached = __qx_bench_cache.get(cacheKey);
            if (!cached) {
              const adapter = globalThis.__qx_adapter.createAdapter({ seed: req.seed, life: req.life, skills: req.skills });
              const node = adapter.initial(req.chapterId);
              cached = { adapter, node, view: adapter.view(node), actions: adapter.actions(node), key: adapter.key(node) };
              __qx_bench_cache.set(cacheKey, cached);
            }
            const plan = globalThis.__qx_search.search(cached.adapter, cached.node, { ms: req.ms, beam: req.beam,
              depth: req.depth, maxExpanded: req.maxExpanded > 0 ? req.maxExpanded : undefined });
            return { bench: { expanded: plan.expanded, failedTransitions: plan.failedTransitions,
              pathLength: plan.path.length, actionCount: cached.actions.length, semanticKeyLength: cached.key.length,
              phase: cached.view.phase, turn: cached.view.turn } };
          }
          if (req.mode === 'game') {
            const game = globalThis.__qx_runner.play(adapter, req.chapterId, {
              seed: req.seed, life: req.life, skills: req.skills, ms: req.ms, beam: req.beam, depth: req.depth,
              turns: 2, budget: req.budget, maxTurns: 25, maxActions: 600,
              maxExpanded: req.maxExpanded > 0 ? req.maxExpanded : 4000,
              baseCap: req.baseCap > 0 ? req.baseCap : 400,
              certify: req.fast ? false : undefined, backtrack: req.fast ? false : undefined,
              exact: false, noExact: false, strict: false
            });
            const brief = v => ({ phase: v.phase, turn: v.turn, life: v.life,
              mp: v.mp, enemyAtk: v.enemyAtk, handCount: v.hand?.length, boardCount: v.board?.length,
              conditions: v.conds });
            return { game: { chapterId: game.chapterId, status: game.status, actions: game.actions,
              expanded: game.expanded, failedTransitions: game.failedTransitions, elapsedMs: game.elapsedMs,
              initial: brief(game.initial), final: brief(game.final),
              trace: game.trace.map(step => ({ action: step.action, description: step.description,
                state: brief(step.state) })),
              certifications: game.certifications, backtracks: game.backtracks, suffixCache: game.suffixCache } };
          }
          const node = adapter.initial(req.chapterId);
          const view = adapter.view(node);
          const actions = adapter.actions(node);
          const result = { initial: { view, actions, rng: node.rng, semanticKeyLength: adapter.key(node).length } };
          if (req.mode === 'probe' && actions.length) {
            const next = adapter.apply(node, actions[0]);
            result.firstTransition = { action: actions[0], view: adapter.view(next), rng: next.rng,
              semanticKeyLength: adapter.key(next).length };
          }
          if (req.mode === 'solve') {
            const started = performance.now();
            const plan = globalThis.__qx_search.search(adapter, node, { ms: req.ms, beam: req.beam, depth: req.depth,
              maxExpanded: req.maxExpanded > 0 ? req.maxExpanded : undefined });
            result.plan = { action: plan.path[0] ?? null, description: globalThis.__qx_search.describeAction(plan.path[0], node, adapter.engine.md),
              solved: !!plan.solved, expanded: plan.expanded, failedTransitions: plan.failedTransitions, elapsedMs: plan.elapsedMs,
              pathLength: plan.path.length, finalScore: plan.value };
            result.searchWallMs = performance.now() - started;
          }
          return result;
        };
        """;

    private static string CreatePrelude() => """
        globalThis.console = { log(){}, info(){}, debug(){}, warn(){}, error(){} };
        const __memory = new Map();
        const __storage = {
          getItem(k){ return __memory.has(String(k)) ? __memory.get(String(k)) : null; },
          setItem(k,v){ __memory.set(String(k), String(v)); },
          removeItem(k){ __memory.delete(String(k)); }, clear(){ __memory.clear(); }
        };
        globalThis.localStorage = __storage;
        globalThis.sessionStorage = __storage;
        globalThis.setTimeout = () => 0;
        globalThis.clearTimeout = () => {};
        globalThis.setInterval = () => 0;
        globalThis.clearInterval = () => {};
        globalThis.requestAnimationFrame = () => 0;
        globalThis.cancelAnimationFrame = () => {};
        globalThis.performance = { now: () => Date.now() };
        globalThis.location = { protocol: 'file:', href: 'file:///queens-x-dotnet' };
        globalThis.navigator = { userAgent: 'QueensXDotNet', language: 'zh-CN' };
        globalThis.addEventListener = () => {};
        globalThis.removeEventListener = () => {};
        globalThis.dispatchEvent = () => {};
        globalThis.HTMLElement = class {};
        globalThis.Element = class {};
        globalThis.SVGElement = class {};
        globalThis.window = globalThis;
        globalThis.self = globalThis;
        let __rng = 1;
        globalThis.__qx_get_rng = () => __rng >>> 0;
        globalThis.__qx_set_rng = seed => { __rng = (Number(seed) >>> 0) || 1; };
        Math.random = () => { __rng ^= __rng << 13; __rng ^= __rng >>> 17; __rng ^= __rng << 5; return (__rng >>> 0) / 0x100000000; };
        """;

    private static string ResolveBundlePath(Options options)
    {
        if (options.BundlePath is not null) return Path.GetFullPath(options.BundlePath);
        for (var directory = new DirectoryInfo(Environment.CurrentDirectory); directory is not null; directory = directory.Parent)
        {
            var candidate = Path.Combine(directory.FullName, "queens-x", "upstream", "out", "renderer", "assets", "index-D0Mq3l6q.js");
            if (File.Exists(candidate)) return candidate;
        }
        throw new FileNotFoundException("Pass --bundle <path-to-original-renderer-bundle>.");
    }

    private static Options ParseArgs(string[] args)
    {
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        for (var i = 0; i < args.Length; i++)
        {
            if (!args[i].StartsWith("--", StringComparison.Ordinal)) continue;
            var pair = args[i][2..].Split('=', 2);
            if (pair.Length == 2) values[pair[0]] = pair[1];
            else if (i + 1 < args.Length && !args[i + 1].StartsWith("--", StringComparison.Ordinal)) values[pair[0]] = args[++i];
            else values[pair[0]] = "true";
        }
        return new Options(
            values.GetValueOrDefault("mode", "probe"),
            int.Parse(values.GetValueOrDefault("chapter", "5106")),
            ParseIds(values.GetValueOrDefault("skills", "501,101,110,104")),
            int.Parse(values.GetValueOrDefault("life", "50")),
            uint.Parse(values.GetValueOrDefault("seed", "1")),
            double.Parse(values.GetValueOrDefault("ms", "500"), System.Globalization.CultureInfo.InvariantCulture),
            int.Parse(values.GetValueOrDefault("beam", "10")),
            int.Parse(values.GetValueOrDefault("depth", "28")),
            int.Parse(values.GetValueOrDefault("nodes", "0")),
            double.Parse(values.GetValueOrDefault("budget", "20000"), System.Globalization.CultureInfo.InvariantCulture),
            int.Parse(values.GetValueOrDefault("base-cap", "400")),
            values.ContainsKey("fast"),
            ParseSeeds(values.GetValueOrDefault("seeds", "")),
            int.Parse(values.GetValueOrDefault("workers", "0")),
            values.GetValueOrDefault("bundle"));
    }

    private static uint[] ParseSeeds(string value) => value.Length == 0 ? [] : value.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Select(uint.Parse).ToArray();
    private static int[] ParseIds(string value) => value.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Select(int.Parse).ToArray();

    private sealed record Options(string Mode, int ChapterId, int[] Skills, int Life, uint Seed, double Milliseconds, int Beam, int Depth, int MaxExpanded, double BudgetMilliseconds, int BaseCap, bool Fast, uint[] BatchSeeds, int Workers, string? BundlePath);
}
