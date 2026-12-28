'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const config = require('./config');
const { createAdapter } = require('./adapter');
const { search, describeAction } = require('./search');
const { policyHash } = require('./audit-glasses');
const loadouts = require('./loadouts');
const { certify, backtrack } = require('./certify');
const { createSuffixCache } = require('./suffix-cache');
// The certified-by-default configuration. Kept as named constants so a reader can see the
// claim ("default = wide search + frozen base + certification") in one place.
const DEFAULT_CAP = 4000;
const DEFAULT_BASE_CAP = 400;

// Turn the equipment flags into a skill id list. Kept as a function so the error for an
// unknown --loadout name is raised in one place with the available names in the message.
function resolveSkills(flags) {
  if (flags.skills) {
    return String(flags.skills).split(',').filter(Boolean).map(Number);
  }
  if (flags.loadout) {
    const named = loadouts.LOADOUTS[String(flags.loadout)];
    if (!named) {
      throw new Error('unknown --loadout ' + flags.loadout + ' (available: ' +
        Object.keys(loadouts.LOADOUTS).join(', ') + ')');
    }
    return named.slice();
  }
  return [];
}

function parseArgs(args) {
  const positional = [], flags = {};
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('--')) { positional.push(args[i]); continue; }
    const key = args[i].slice(2);
    flags[key] = args[i + 1] && !args[i + 1].startsWith('--') ? args[++i] : true;
  }
  return { positional, flags };
}
function play(adapter, chapterId, options = {}) {
  let node = adapter.initial(chapterId, options);
  const initial = adapter.view(node), trace = [];
  const started = performance.now();
  let expanded = 0, failedTransitions = 0, status;
  // Diagnostics for the certify step: without counters, "no gain" cannot be told apart
  // from "certificate needed more time" or "policy did not reproduce".
  const certifications = [];
  // Consecutive UNKNOWN verdicts. Reset by a successful certificate, because a position that
  // once certified is worth trying again; a position that never does is not worth paying for.
  let certifyFails = 0;
  // Backtracking attempts and their outcome: same argument as `certifications`, a failed
  // search must not be indistinguishable from one that never ran.
  const backtracks = [];
  let backtrackFails = 0;
  // Total wall clock given to backtracking across the whole game, so it cannot compound into
  // a timeout one small slice at a time.
  let backtrackSpent = 0;
  // Verified-suffix cache for this game: a state already proven to reach `isWin()` can be reused
  // instead of re-searched. Per-run, so a certificate from one game's state graph can never be
  // applied to an unrelated one.
  const suffixCache = createSuffixCache({ limit: 2000 });
  const maxMs = options.budget ?? 20000;
  // This cap has now truncated two real games, both in FE54:
  //   5406 («星尘») needs 240 actions -> LIMIT at 200.
  //   5403 seed 6 needs 482 actions  -> LIMIT at 200 and still at 300/400.
  // Games that finish on their own are unaffected because the loop stops at
  // isGameEnd() first, so the cap only decides how long a *long* chapter may run.
  // Raising 200 -> 300 changed exactly one game (5406); raising 300 -> 600 changed
  // exactly one more (5403#6, WIN after 482 actions) and left all 89 real-save games
  // and all 267 100-life games byte-identical (longest were 240 and 175 actions).
  //
  // The cap is only a fuse, not a budget: a game that needs 482 actions still has to
  // fit inside its own `budget` wall clock (5403#6 took 78.2s of a 90s budget), so a
  // slow machine can still turn it into TIMEOUT. Kept at 600 so the fuse is no longer
  // the binding constraint; the time budget is.
  const maxActions = options.maxActions ?? 600;
  while (!node.state.isGameEnd() && trace.length < maxActions && node.state.turn <= (options.maxTurns ?? 25)) {
    if (performance.now() - started >= maxMs) { status = 'TIMEOUT'; break; }
    const remaining = maxMs - (performance.now() - started);
    const useExact = options.exact || (!options.noExact && node.state.chapter.puzzleLessonCategory != null);
    const result = useExact
      ? require('./exact').searchExact(adapter, node, { ms: remaining, depth: options.exactDepth ?? 45, strict: options.strict })
      : search(adapter, node, { ms: Math.min(options.ms ?? 400, remaining),
        beam: options.beam ?? 10, depth: options.depth ?? 28, turns: options.turns ?? 2,
        maxExpanded: options.maxExpanded, diverse: options.diverse,
        // Only extra budget ABOVE this cap is barred from replacing the base plan (see the
        // guard notes in search.js). Passing it here rather than hard-coding keeps the
        // default path byte-identical: `undefined` means "no guard".
        baseCap: options.baseCap,
        // Ask search() to keep the top beyond-prefix candidate as a PROPOSAL for
        // certification. Default ON: the proposal never executes on its own, it can only be
        // adopted after `certify()` proves a full win from it, so enabling it is safe.
        certifyProposal: true,
        strict: options.strict, onError: options.onError });
    expanded += result.expanded; failedTransitions += result.failedTransitions;
    if (useExact && !result.solved) { status = result.proof === 'budget-exhausted' ? 'TIMEOUT' : 'LIMIT'; break; }
    let planned = result.path;
    // ── Verified-setup adoption ───────────────────────────────────────────────────────
    // Beyond `baseCap`, `search()` may only PROPOSE a candidate (it does not get to replace
    // the base plan by score). Here the proposal is handed to the certifier, which runs the
    // policy in a CLONE across multiple planning windows; only a full line that actually
    // reaches `isWin()` may be adopted. Anything else (`UNKNOWN`) leaves the base plan
    // untouched, because failing to prove a win is not evidence that none exists.
    // `certify: false` reproduces the pre-certifier behaviour, which the tests need in order
    // to assert what the guard alone does.
    if (options.certify !== false && result.proposal && result.proposal.path.length) {
      let proposalNode = node;
      for (const action of result.proposal.path) {
        const before = adapter.key(proposalNode);
        const next = adapter.apply(proposalNode, action);
        if (!next || adapter.key(next) === before) { proposalNode = null; break; }
        proposalNode = next;
      }
      if (proposalNode && !proposalNode.state.isGameEnd()) {
        // ── Budget for certification must come from the GAME's remaining clock ────────
        //
        // A flat 30 s per certification is unsafe: measured on 5205#4, the new default made
        // 15 certifications and burned the whole 90 s game budget, turning a deterministic
        // LOSE (13.6 s under the old settings) into a TIMEOUT (92.1 s). A timeout is not a
        // win, and it also destroys the meaning of the result, so the certification share is
        // capped by what is actually left: at most a quarter of the remaining clock, and at
        // most `certifyMs`. When there is no room, we simply do not attempt it and keep the
        // frozen plan -- which is the documented safe fallback.
        const remainingMs = Math.max(0, maxMs - (performance.now() - started));
        const certifyBudget = Math.min(options.certifyMs ?? 30000, Math.floor(remainingMs / 4));
        // Below this the clone would almost certainly return UNKNOWN anyway, so spending it
        // only risks the clock. 1000 ms is roughly one full search at the base cap.
        //
        // Also stop after `certifyUnproductive` consecutive UNKNOWN verdicts: repeating a
        // failed certification is a statement about the POSITION, not about the budget.
        // Measured on 5205#4: 18 UNKNOWNs at 15-22 s each took the game to 76 s for zero wins.
        //
        // The limit must not be too small either. With 3, 1306#3 and 3201#2 regressed,
        // because they certify on the 4th and 6th attempt respectively; with 8 both win
        // again while 5205#4 still stops early (3 attempts, 29.6 s).
        if (certifyBudget >= 1000 && certifyFails < (options.certifyUnproductive ?? 8)) {
          const verdict = certify(adapter, proposalNode, {
            ms: certifyBudget,
            maxSearches: options.certifySearches ?? 12,
            cache: suffixCache,
            // Leave the certification's own searches unguarded too: they must be free to
            // commit to the very deep setup moves being tested.
            maxExpanded: options.maxExpanded
          });
          certifications.push({ kind: verdict.kind, reason: verdict.reason,
            proposalLen: result.proposal.path.length, suffixLen: verdict.suffix.length,
            searches: verdict.searches.length,
            cacheHits: verdict.cacheHits ?? 0,
            budgetMs: certifyBudget,
            expanded: verdict.searches.reduce((n, s2) => n + s2.expanded, 0) });
          if (verdict.kind === 'WIN_CERTIFIED') {
            // Adopt the WHOLE certified string: the setup prefix plus the verified suffix.
            planned = result.proposal.path.concat(verdict.suffix);
            certifyFails = 0;
          } else {
            certifyFails++;
          }
        }
      }
    }
    // ── Failure-trace backtracking ────────────────────────────────────────────────────
    // Certification follows ONE line. When that line dies, the useful information is which
    // legal alternatives the failing trajectory passed by -- a 2-turn search can never prefer
    // "hold this card" for a payoff that only appears two turns later. So when the frozen plan
    // did not solve and there is spare clock, walk the failing line and try its unexplored
    // siblings, cheapest deviation count first. Adoption is still gated on a full replay to
    // `isWin()`, so this can only ever add a verified win.
    //
    // Gated on `planned` not being a win, so it can never displace a winning plan, and capped
    // by a share of the remaining clock so it cannot starve the rest of the game.
    //
    // MEASURED FAILURE, and why the caps below are tight: with `spare/3` and up to 12
    // attempts, 3201#1 (a previously guaranteed WIN) became a TIMEOUT -- 4 backtracks ate the
    // whole 90 s. A regression like that is worse than the gains, because the sweep's promise
    // is "nothing that won may lose". So backtracking now gets a small fixed slice of the
    // remaining clock, a hard cap on how much of the total game it may consume, and a small
    // failure budget. If the position is genuinely hard, the frozen plan still plays out.
    if (options.backtrack !== false && certifications.every(c => c.kind !== 'WIN_CERTIFIED')) {
      const spent = performance.now() - started;
      const spareMs = Math.max(0, maxMs - spent);
      // ── Hard reserve: never gamble a game that is already close to the clock ──────────
      //
      // Measured: with a generous share (spare/3, 12 attempts), 3201#1 and 5403#6 became
      // TIMEOUTs. Both are games that ALREADY need most of the budget without any
      // backtracking (54.2 s and 45.9 s of 90 s). Adding speculative work to a game whose
      // outcome is decided by the clock is strictly bad: it can only convert a win into a
      // timeout, which is the one regression this project treats as unacceptable.
      //
      // So backtracking only runs while there is comfortable room left, defined relative to
      // the game's own budget rather than to what happens to be left right now.
      const reserve = options.backtrackReserveMs ?? Math.floor(maxMs * 0.55);
      const shareCap = Math.min(spareMs - reserve, Math.floor(maxMs * 0.20 - backtrackSpent));
      const backtrackBudget = Math.min(options.backtrackMs ?? 12000, Math.floor(shareCap));
      if (backtrackBudget >= 2000 && backtrackFails < (options.backtrackUnproductive ?? 2)) {
        const bt0 = performance.now();
        const found = backtrack(adapter, node, {
          ms: backtrackBudget,
          cache: suffixCache,
          maxDeviations: options.maxDeviations ?? 2,
          maxTasks: options.backtrackTasks ?? 24,
          maxActions: maxActions - trace.length
        });
        backtrackSpent += performance.now() - bt0;
        backtracks.push({ kind: found.kind, reason: found.reason,
          suffixLen: found.suffix.length, stats: found.stats, budgetMs: backtrackBudget,
          spentMs: Math.round(performance.now() - bt0) });
        if (found.kind === 'WIN_CERTIFIED' && found.suffix.length) {
          planned = found.suffix;
          backtrackFails = 0;
        } else if (found.kind !== 'WIN_CERTIFIED') {
          backtrackFails++;
        }
      }
    }
    if (!planned.length) {
      const available = adapter.actions(node);
      const fallback = available.find(a => a.kind === 'endTurn') || available[0];
      if (!fallback) { status = 'STUCK'; break; }
      planned = [fallback];
    }
    let changed = false;
    for (const action of planned) {
      if (node.state.isGameEnd() || trace.length >= maxActions) break;
      const description = describeAction(action, node, adapter.engine.md);
      const previousKey = adapter.key(node);
      const next = adapter.apply(node, action);
      if (!next || adapter.key(next) === previousKey) break;
      node = next; changed = true;
      trace.push({ action, description, state: adapter.view(node) });
      if (options.onStep) options.onStep(trace.at(-1));
    }
    if (!changed) { status = 'STUCK'; break; }
  }
  if (!status) status = node.state.isGameEnd() ? node.state.isLose() ? 'LOSE' : 'WIN' : 'LIMIT';
  return { chapterId, status, initial, final: adapter.view(node), actions: trace.length,
    certifications, backtracks, suffixCache: suffixCache.stats(),
    expanded, failedTransitions, elapsedMs: Math.round(performance.now() - started), trace };
}
async function main(args = process.argv.slice(2)) {
  const { positional, flags } = parseArgs(args);
  const command = positional[0];
  if (!['solve', 'test', 'next'].includes(command)) {
    console.log('Queens X 原版引擎求解器\n\nnode queens-x/cli.js solve 1101 [--seed 1] [--life 100] [--skills 101,102] [--ms 400] [--budget 20000]\nnode queens-x/cli.js test --all [--trials 1] [--budget 5000]\nnode queens-x/cli.js next saved-live-snapshot.json\n\n默认装备为空，不代表当前玩家配置；Puzzle Lesson 使用原版固定设置。');
    return;
  }
  const seedList = String(flags.seeds || flags.seed || 1).split(',').filter(Boolean).map(Number);
  if (!seedList.length || seedList.some(s => !Number.isSafeInteger(s))) {
    throw new Error('--seed/--seeds must be integers, comma separated for several seeds');
  }
  const options = { seed: seedList[0], life: Number(flags.life || 100),
    // Two ways to name the equipment, both explicit:
    //   --skills 501,510,203,514   an ad-hoc list
    //   --loadout best             a named reference configuration from loadouts.js
    // There is deliberately NO default loadout. A win rate is only meaningful together with
    // the loadout that produced it, and defaulting to one is how this project ended up
    // reporting a loadout-limited ceiling as if it were the solver's (see
    // docs/LOADOUT_BREAKTHROUGH.md).
    skills: resolveSkills(flags),
    ms: Number(flags.ms || 400), beam: Number(flags.beam || 10), depth: Number(flags.depth || 28),
    turns: Number(flags.turns || 2),
    budget: Number(flags.budget || 20000), maxTurns: Number(flags['max-turns'] || 25),
    maxActions: Number(flags['max-actions'] || 600), strict: !!flags.strict,
    exact: !!flags.exact, noExact: !!flags['no-exact'], exactDepth: Number(flags['exact-depth'] || 45),
    // DEFAULT: search wider than baseCap and let the certifier decide what may replace the
    // base plan. Measured on 89 chapters x 6 seeds: stability 64 -> 76, seed wins 469 -> 503,
    // zero regressions (docs/CERTIFIED_SETUP.md). A plain run without these defaults is the
    // historical behaviour, still available via --nodes 400.
    maxExpanded: flags.nodes ? Number(flags.nodes) : DEFAULT_CAP,
    // `--base-cap N` opts into the freeze rule: expansions beyond N may not replace the
    // plan N would have chosen, unless they reach a terminal win. Off unless asked for.
    baseCap: flags['base-cap'] ? Number(flags['base-cap']) : DEFAULT_BASE_CAP,
    // `--fast` trades the speculative verification work for wall clock: no certification, no
    // failure-trace backtracking. Measured cost of the two: a solve is seconds instead of up
    // to ~50 s, and the price is the games those mechanisms newly win (79 -> 64 stable
    // chapters at 6 seeds). Kept as one flag because the two always move together: both are
    // "spend clock to find wins the plain policy misses", and neither is useful alone.
    certify: flags.fast ? false : undefined,
    backtrack: flags.fast ? false : undefined,
    diverse: flags['no-diversity'] ? false : flags.diversity ? true : undefined };
  if (command === 'next') {
    const { decodeGraph } = require('./graph');
    const adapter = createAdapter(options);
    const saved = JSON.parse(fs.readFileSync(path.resolve(positional[1]), 'utf8'));
    if (saved.game !== 'QueensX' || saved.viewBound !== true) throw new Error('Expected a bound Queens X snapshot');
    const node = { state: decodeGraph(saved.graph, adapter.engine.X.__classes), rng: adapter.engine.getRng() };
    const result = search(adapter, node, options);
    console.log(JSON.stringify({ state: adapter.view(node), action: result.path[0] || null,
      description: describeAction(result.path[0], node, adapter.engine.md),
      warning: 'Future random outcomes are sampled; live suggestions must replan after each action.',
      expanded: result.expanded, failedTransitions: result.failedTransitions }, null, 2));
    return;
  }
  const summary = [];
  const tableEngine = createAdapter(options);
  const ids = flags.all ? tableEngine.engine.md.getAll('chapters').map(c => c.id) :
    String(positional[1] || '1101').split(',').map(Number);
  const trials = Number(flags.trials || 1);
  if (!Number.isInteger(trials) || trials < 1 || trials > 1000) throw new Error('trials must be 1..1000');
  if (flags.seeds && flags.trials) throw new Error('Use either --seeds or --trials, not both');
  const seeds = flags.seeds ? seedList : Array.from({ length: trials }, (_, i) => seedList[0] + i);
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  fs.mkdirSync(config.dataDir, { recursive: true });
  for (const chapterId of ids) {
    if (!tableEngine.engine.md.get('chapters', chapterId)) throw new Error('Unknown chapter: ' + chapterId);
    for (const seed of seeds) {
      try {
        const adapter = createAdapter({ ...options, seed });
        const result = play(adapter, chapterId, options);
        const { trace, initial, final, ...stats } = result;
        const row = { ...stats, seed, life: final.life, turn: final.turn, remaining: final.conds?.length };
        summary.push(row);
        console.log(JSON.stringify(row));
        if (command === 'solve') {
          const target = path.join(config.dataDir, `solve-${chapterId}-${runId}-${seed}.json`);
          fs.writeFileSync(target, JSON.stringify({ profile: options, ...result }, null, 2) + '\n');
          console.log('Trace: ' + target);
        }
      } catch (error) {
        const row = { chapterId, seed, status: 'ERROR', error: error.stack || String(error) };
        summary.push(row); console.error(JSON.stringify(row));
      }
    }
  }
  const counts = summary.reduce((acc, row) => { acc[row.status] = (acc[row.status] || 0) + 1; return acc; }, {});
  // Stamp the scoring build: without it a report cannot be told apart from one
  // produced by a since-reverted experiment (see audit-glasses.js).
  const report = { game: 'QueensX', at: new Date().toISOString(), scoringHash: policyHash(),
    profile: options, counts, results: summary };
  const target = path.join(config.dataDir, `report-${runId}.json`);
  fs.writeFileSync(target, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ counts, report: target }));
  if (counts.ERROR) process.exitCode = 1;
}
module.exports = { play, parseArgs, main };
if (require.main === module) main().catch(error => { console.error(error.stack); process.exitCode = 1; });
