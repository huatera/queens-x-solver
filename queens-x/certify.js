'use strict';

// Certify that a "deep, unsolved" candidate is SETUP (a real winning line exists from it)
// rather than a GAMBLE (it merely scored well).
//
// WHY THIS EXISTS
// The freeze guard (search.js `baseCap`) solved one half of the problem: extra budget can no
// longer replace the base plan with a deep heuristic pick, so raising the cap stops losing
// games (13/13 restored, zero W->L). But it also forfeits 6 of the 8 games the bigger cap
// legitimately wins, because those wins need a deep non-solved move as PREPARATION:
//
//   1505#1 at cap 4000: plan depths 9 -> 17 -> 17 -> 9*(SOLVED)
//
// The last plan is solved only because the earlier deep picks set up the position. The guard
// forbids those picks, so that position is never reached.
//
// The distinction between setup and gamble is not a scoring question, it is an existence
// question: does a winning line exist from this node? A single `search()` cannot answer it,
// because the horizon is 2 turns. So this module answers it by RUNNING THE POLICY IN A CLONE
// and continuing across multiple planning windows until it either reaches `isWin()` (a
// certificate) or runs out of budget (UNKNOWN).
//
// THREE OUTCOMES, AND WHY THE THIRD MATTERS
//   WIN_CERTIFIED  a full action string from the candidate to `isWin()` was executed in a
//                  clone, so the real game may adopt it. This is EVIDENCE.
//   LOSS_PROVED    the clone reached `isLose()` immediately from the candidate.
//   UNKNOWN        budget exhausted, or the internal search found nothing.
// UNKNOWN is NOT "gamble". Failure to find a proof in a bounded budget says nothing about
// whether one exists, so an UNKNOWN candidate keeps the frozen base plan. Treating UNKNOWN as
// gamble would silently reintroduce exactly the cap-4000 regressions the guard removed.
//
// ON NOT TRUSTING THE SCORE
// Inside the certifier the deep policy is allowed to pick unsolved deep nodes: that is what
// makes setup reachable at all. Re-applying the freeze rule inside would forbid the very
// moves under test. The score PROPOSES; only `isWin()` under the clone APPROVES.
const { performance } = require('node:perf_hooks');
const { search } = require('./search');
const { registerVerified } = require('./suffix-cache');

const POLICY = { maxExpanded: 4000, beam: 10, depth: 28, maxTurns: 2 };

// Run the certified policy from `node` inside a clone, chaining 2-turn searches until the
// game ends or the budget runs out. Every step goes through the original engine.
//
// Returns the SUFFIX (actions from `node` to the win), plus counters that make a failure
// diagnosable: how many searches ran, how many expansions they used, and why it stopped.
// Counting only the outcome would make "policy did not reproduce" and "certificate needed
// more time" indistinguishable, which is the difference between a bug and a budget limit.
function certify(adapter, node, limits = {}) {
  const deadline = performance.now() + (limits.ms ?? 30000);
  const maxSearches = limits.maxSearches ?? 12;
  const maxActions = limits.maxActions ?? 600;
  const suffix = [];
  const searches = [];
  let current = node;

  if (current.state.isWin()) return { kind: 'WIN_CERTIFIED', suffix, searches, reason: 'already-won' };
  if (current.state.isLose()) return { kind: 'LOSS_PROVED', suffix, searches, reason: 'candidate-is-lost' };

  // ── Verified-suffix cache -----------------------------------------------------------------
  // A state that was already proven to lead to `isWin()` does not need to be re-searched. The
  // key is `adapter.key`, the same identity the search uses for dedup, so a hit claims exactly
  // what dedup already claims ("same future"). Registration happens only on a real certificate,
  // never on a plan or a guess.
  const cache = limits.cache ?? null;
  let cacheHits = 0;
  const cacheLookup = () => {
    if (!cache) return null;
    const cached = cache.lookup(adapter.key(current));
    if (cached) cacheHits += 1;
    return cached;
  };
  const win = reason => {
    if (cache) registerVerified(adapter, node, suffix, cache);
    return { kind: 'WIN_CERTIFIED', suffix, searches, reason, cacheHits };
  };

  // A cached suffix is relative to the state it was registered at, exactly like the one we build.
  const cachedAtRoot = cacheLookup();
  if (cachedAtRoot) return { kind: 'WIN_CERTIFIED', suffix: cachedAtRoot, searches, reason: 'cache-hit', cacheHits };

  for (let round = 0; round < maxSearches; round++) {
    if (performance.now() >= deadline) {
      return { kind: 'UNKNOWN', suffix, searches, reason: 'wall-clock-budget' };
    }
    if (suffix.length >= maxActions) {
      return { kind: 'UNKNOWN', suffix, searches, reason: 'action-limit' };
    }
    const remaining = deadline - performance.now();
    // Before searching: has this exact state already been proven to win?
    const cached = cacheLookup();
    if (cached) {
      suffix.push(...cached);
      return win('cache-hit-mid');
    }
    const result = search(adapter, current, {
      ...POLICY,
      ms: Math.min(limits.searchMs ?? 45000, remaining),
      // Deliberately NO baseCap: the certifier must be free to commit to deep setup moves,
      // otherwise it could never reach the positions those moves set up.
      maxExpanded: limits.maxExpanded ?? POLICY.maxExpanded
    });
    searches.push({ planned: result.path.length, solved: !!result.solved,
      expanded: result.expanded, ms: result.elapsedMs });

    if (result.solved) {
      // The plan already ends in a win; its own path IS the remaining certificate.
      suffix.push(...result.path);
      return win('solved-in-search');
    }
    if (!result.path.length) {
      return { kind: 'UNKNOWN', suffix, searches, reason: 'search-returned-empty' };
    }
    // Execute the planned actions in the clone through the engine, exactly as play() does.
    let applied = 0;
    for (const action of result.path) {
      if (current.state.isGameEnd()) break;
      if (suffix.length >= maxActions) break;
      const before = adapter.key(current);
      const next = adapter.apply(current, action);
      if (!next || adapter.key(next) === before) break;
      current = next;
      suffix.push(action);
      applied++;
      if (current.state.isWin()) {
        return win('reached-win');
      }
      if (current.state.isLose()) {
        // The clone died. That does NOT prove no winning line exists from the candidate --
        // it only proves this policy's line died -- so the honest verdict is UNKNOWN.
        return { kind: 'UNKNOWN', suffix, searches, reason: 'clone-died' };
      }
    }
    if (!applied) return { kind: 'UNKNOWN', suffix, searches, reason: 'plan-not-applicable' };
  }
  return { kind: 'UNKNOWN', suffix, searches, reason: 'search-count-limit' };
}

// ── Failure-trace backtracking ──────────────────────────────────────────────────────────
//
// WHY THIS EXISTS
// Chaining 2-turn searches reaches later turns, but it only ever follows the ONE line the
// policy liked. When that line dies (`clone-died`) the certifier learns something new --
// the trajectory from the root is wrong -- and yet it throws that information away, because
// it never goes back to try the alternative the policy rejected EARLIER.
//
// A concrete case: on turn k the policy prefers "play the card"; only at turn k+3 does a
// line appear that needs that card HELD. A 2-turn search cannot see that, so the policy
// plays it, and at k+3 the position is already lost. The missing move is "hold" at k --
// which was a legal, unexplored sibling at a decision point the failing line passed through.
//
// So: walk the failing trajectory, and at EVERY decision point register the legal actions
// that were not taken. Then explore those alternatives breadth-first by how many deliberate
// deviations they required (`d`). Small `d` first, FIFO within a level. Each task runs at
// most one 2-turn search, so no single sibling can monopolise the budget.
//
// What this is NOT: it does not claim a deal is unwinnable. If the queue is exhausted within
// `maxDeviations`, the verdict stays UNKNOWN with a reason that says how deep it got, because
// "I searched d<=2 and failed" is not "no line exists".

// Explore alternative branches of a failing line, smallest deviation count first.
//
// `origin` is the node the current line started from; `firstLine` is the action list the
// plain policy produced (already known to fail or to be unpromising). The function returns
// the SUFFIX from `origin` to a verified win, or a description of how far it got.
function backtrack(adapter, origin, limits = {}) {
  const deadline = performance.now() + (limits.ms ?? 30000);
  const maxDeviations = limits.maxDeviations ?? 2;
  const maxTasks = limits.maxTasks ?? 200;
  const maxActions = limits.maxActions ?? 600;
  const cache = limits.cache ?? null;
  // A verified certificate is registered for every state along it; a cache hit is not a new
  // certificate, so it must not re-register (that would make the hit count unreadable).
  const win = (suffix, reason) => {
    if (cache) registerVerified(adapter, origin, suffix, cache);
    return { kind: 'WIN_CERTIFIED', suffix, stats, reason };
  };

  // pending[d] holds tasks needing exactly d deliberate deviations so far.
  const pending = [];
  for (let d = 0; d <= maxDeviations + 1; d++) pending.push([]);
  const stats = { generated: 0, run: 0, exhaustedD: -1, pendingMinD: null,
    cacheHits: 0, stop: null };

  // Register every legal action at `node` that differs from the one actually taken.
  //
  // PARENT-POINTER REPLAY (measured optimisation, 2026-11-27): the old version called
  // `replay(path)` here, re-applying every action of the prefix from `origin` -- and each apply
  // is a full engine transition plus a key computation. On 3201#1 that registration phase alone
  // cost 21-35 s against a 12 s budget (`run: 0`, nothing left for tasks). Callers now hand in the
  // node they already hold, so registration costs one `actions()` call instead of O(prefix)
  // transitions. The certificate is still built from the action list, so no result can change.
  const registerAlternatives = (path, node, taken, d) => {
    if (!node || node.state.isGameEnd()) return;
    if (d + 1 > maxDeviations) return;
    for (const action of adapter.actions(node)) {
      if (taken && sameAction(action, taken)) continue;
      pending[d + 1].push({ path, node, action, d: d + 1 });
      stats.generated++;
    }
  };

  // The first line: run the plain policy to see where it dies, then mine that trajectory.
  //
  // 60% OF THE BUDGET FOR THE WHOLE PHASE. Two measured fixes are folded in here:
  //
  //   1. A single first-line search was allowed `min(searchMs, remaining)` -- the WHOLE
  //      budget -- and used it. The certificates that matter come from the deviation tasks
  //      ('alternative-plus-policy'), so `stats.run` stayed 0 with hundreds of alternatives
  //      located and no clock to try any.
  //   2. Capping each search was not enough: the loop runs round after round (one per decision
  //      point), so a per-search cap still let the phase consume everything. Measured at
  //      ms=12000: run=0 every time. The whole PHASE needs a sub-deadline.
  //
  // 60% is enough to trace the failing line (in practice it stops on maxExpanded long before)
  // and guarantees the task loop gets a usable slice of the same budget.
  const t0 = performance.now();
  const total = deadline - t0;
  const firstLineDeadline = Math.min(deadline, t0 + Math.floor(total * 0.6));
  let node = origin;
  const line = [];
  const steps = [];
  for (let round = 0; round < (limits.maxSearches ?? 12); round++) {
    if (performance.now() >= firstLineDeadline) { stats.stop = 'wall-clock-first-line'; break; }
    if (node.state.isGameEnd() || line.length >= maxActions) break;
    if (cache) {
      const cached = cache.lookup(adapter.key(node));
      if (cached) {
        stats.cacheHits += 1;
        return { kind: 'WIN_CERTIFIED', suffix: line.concat(cached), stats, reason: 'cache-hit' };
      }
    }
    const result = search(adapter, node, { ...POLICY,
      ms: Math.min(limits.searchMs ?? 45000, firstLineDeadline - performance.now()),
      maxExpanded: limits.maxExpanded ?? POLICY.maxExpanded });
    if (result.solved) {
      return win(line.concat(result.path), 'first-line-solved');
    }
    if (!result.path.length) { stats.stop = 'first-line-empty'; break; }
    let applied = 0;
    for (const action of result.path) {
      if (node.state.isGameEnd() || line.length >= maxActions) break;
      const before = adapter.key(node);
      const next = adapter.apply(node, action);
      if (!next || adapter.key(next) === before) break;
      steps.push({ at: line.slice(), node, taken: action });
      node = next; line.push(action); applied++;
      if (node.state.isWin()) {
        return win(line, 'first-line-won');
      }
      if (node.state.isLose()) break;
    }
    if (!applied) { stats.stop = 'first-line-not-applicable'; break; }
    if (node.state.isLose()) break;
  }

  // Mine the failing trajectory: every decision point becomes a set of alternatives.
  //
  // CLOCK GUARD (measured, not defensive): registering alternatives replays each decision
  // point's whole path from the origin, so its cost is O(steps * pathLength). On a long game
  // that is hundreds of replayed paths, and it ran WITHOUT any clock check. Measured on
  // 3201#1, a backtrack given ms=12000 spent 21-35 s (2-3x over) before ever reaching the
  // task loop, with `run: 0` -- i.e. the entire overspend was this registration phase, and
  // it then ate the headroom of a game that needs 77-86 s of its 90 s budget. That is the
  // mechanism behind 3201#1's TIMEOUTs.
  //
  // Truncating registration when the clock is gone cannot lose a win: if the budget is
  // already spent, the task loop below would not run a single task anyway (its condition is
  // also clock-bounded), so the alternatives registered after the deadline were never going
  // to be tried. It only stops paying for work that cannot be used.
  let registeredAll = true;
  for (const step of steps) {
    if (performance.now() >= deadline) { registeredAll = false; break; }
    registerAlternatives(step.at, step.node, step.taken, 0);
  }
  stats.registeredAll = registeredAll;
  stats.stop = stats.stop || (node.state.isLose() ? 'first-line-died' : 'first-line-stalled');

  // Breadth-first over deviation counts.
  while (performance.now() < deadline && stats.run < maxTasks) {
    let picked = null;
    for (let d = 1; d < pending.length && !picked; d++) {
      if (pending[d].length) { picked = pending[d].shift(); stats.exhaustedD = d - 1; }
    }
    if (!picked) break;
    stats.pendingMinD = Math.min(...pending.map((q, d) => q.length ? d : Infinity));
    stats.run++;

    // Parent pointer: the task already carries the node its prefix ends at, so no replay.
    const base = picked.node;
    if (!base || base.state.isGameEnd()) continue;
    const before = adapter.key(base);
    const seeded = adapter.apply(base, picked.action);
    if (!seeded || adapter.key(seeded) === before) continue;
    const prefix = picked.path.concat(picked.action);

    if (seeded.state.isWin()) {
      return win(prefix, 'alternative-won');
    }
    if (cache) {
      // Bounded, safe shortcut: this exact state was already proven to win, so its suffix is a
      // certificate. Registered only from a real WIN_CERTIFIED, and looked up by the same key the
      // search uses for dedup.
      const cached = cache.lookup(adapter.key(seeded));
      if (cached) {
        stats.cacheHits += 1;
        return { kind: 'WIN_CERTIFIED', suffix: prefix.concat(cached), stats, reason: 'cache-hit' };
      }
    }
    if (seeded.state.isLose()) {
      // Try further deviations along this branch too, so a second wrong pick is recoverable.
      // Clock-guarded like every other registration: a task can start just before the deadline,
      // and registering from inside it used to run unclocked (measured: 406 ms over a 5.9 s
      // budget, which is the remaining-budget case where the overrun matters most).
      if (performance.now() < deadline) registerAlternatives(prefix, seeded, null, picked.d);
      continue;
    }
    // Continue with the plain policy from the deviated state, chaining searches as certify().
    const tail = continuePolicy(adapter, seeded, deadline, limits, prefix.length, stats);
    if (tail.kind === 'WIN_CERTIFIED') {
      return win(prefix.concat(tail.suffix), 'alternative-plus-policy');
    }
    // Chip away along this branch: register its own alternatives at d+1. Also clock-guarded for
    // the same reason as above -- this loop is inside the task body, so the task's entry check
    // cannot bound it.
    for (const step of tail.steps) {
      if (performance.now() >= deadline) break;
      registerAlternatives(prefix.concat(step.at), step.node, step.taken, picked.d);
    }
  }

  if (!stats.stop) stats.stop = performance.now() >= deadline ? 'wall-clock' : 'tasks-or-queue';
  if (node.state.isLose() && stats.run === 0 && stats.generated === 0) {
    return { kind: 'LOSS_PROVED', suffix: [], stats, reason: 'no-alternatives-exist' };
  }
  return { kind: 'UNKNOWN', suffix: [], stats,
    reason: `backtrack d<=${stats.exhaustedD >= 0 ? stats.exhaustedD : 0} (${stats.stop})` };
}

// Continue the plain policy from `start`, recording decision points so a caller can mine
// them. Returns WIN_CERTIFIED (relative to `start`) or the steps that were explored.
function continuePolicy(adapter, start, deadline, limits, used, stats) {
  let node = start;
  const suffix = [];
  const steps = [];
  const maxSearches = limits.maxSearches ?? 12;
  for (let round = 0; round < maxSearches; round++) {
    if (performance.now() >= deadline) return { kind: 'UNKNOWN', suffix, steps, reason: 'clock' };
    if (node.state.isGameEnd() || used + suffix.length >= (limits.maxActions ?? 600)) break;
    const result = search(adapter, node, { ...POLICY, ms: Math.min(limits.searchMs ?? 45000,
      deadline - performance.now()), maxExpanded: limits.maxExpanded ?? POLICY.maxExpanded });
    if (result.solved) {
      return { kind: 'WIN_CERTIFIED', suffix: suffix.concat(result.path), steps, reason: 'solved' };
    }
    if (!result.path.length) return { kind: 'UNKNOWN', suffix, steps, reason: 'empty' };
    let applied = 0;
    for (const action of result.path) {
      if (node.state.isGameEnd()) break;
      const before = adapter.key(node);
      const next = adapter.apply(node, action);
      if (!next || adapter.key(next) === before) break;
      steps.push({ at: suffix.slice(), node, taken: action });
      node = next; suffix.push(action); applied++;
      if (node.state.isWin()) {
        return { kind: 'WIN_CERTIFIED', suffix, steps, reason: 'reached-win' };
      }
      if (node.state.isLose()) return { kind: 'UNKNOWN', suffix, steps, reason: 'died' };
    }
    if (!applied) return { kind: 'UNKNOWN', suffix, steps, reason: 'not-applicable' };
  }
  return { kind: 'UNKNOWN', suffix, steps, reason: 'search-count' };
}

// Action equality, mirroring the adapter's own notion (kind plus its identifying fields).
function sameAction(a, b) {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'play') return (a.cardId != null && a.cardId === b.cardId) || (a.idx === b.idx);
  if (a.kind === 'reward') return a.id === b.id;
  if (a.kind === 'skill' || a.kind === 'fe' || a.kind === 'focus') {
    return a.id === b.id && (a.targetId ?? null) === (b.targetId ?? null);
  }
  return true;
}

module.exports = { certify, backtrack, continuePolicy, sameAction, POLICY };
