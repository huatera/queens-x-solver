'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const config = require('./config');
const { CDP } = require('./cdp');
const { installBridge } = require('./bridge');
const { encodeGraph, decodeGraph } = require('./graph');
const { search, describeAction } = require('./search');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const hashFile = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const baselineDir = path.join(config.dataDir, 'public-baseline-1f3ba22f3b14');
function fairRunManifest({
  chapterId, worlds, seed, maxAttempts, maxActions, budget, delay,
  freshStart = false, allowFocus = true, benchmarkBaseline = false,
  fe151ObjectiveFirst = false, fe151MarginFirst = false,
  fe151Horizon = 6, fe151LifeSlack = 0, fe151SequenceSearch = false,
  fe151SequenceDepth = 12, fe151SequenceBeam = 2, fe151SequenceBudget = 2048,
  fe151PositiveMarginVeto = false, fe151PositiveMarginAllWorlds = false
}) {
  const sourceFiles = {
    live: __filename,
    adviser: path.join(benchmarkBaseline ? baselineDir : __dirname, 'belief-adviser.js'),
    adapter: path.join(benchmarkBaseline ? baselineDir : __dirname, 'adapter.js'),
    engine: path.join(__dirname, 'engine.js'),
    bridge: path.join(__dirname, 'bridge.js'),
    bundle: path.join(__dirname, 'upstream/out/renderer/assets/index-D0Mq3l6q.js')
  };
  return {
    type: 'run-start',
    policy: 'public-observation supported-field-effect belief adviser',
    chapterId,
    worlds,
    seed,
    maxAttempts,
    maxActions,
    budgetMs: budget,
    delayMs: delay,
    freshStart,
    allowFocus,
    posterior: [1503, 1504, 1505, 1506].includes(chapterId)
      ? 'visible FE151 enemy hand; hidden deck/discard partition is uniform; enemy-hand selection bias and prior draws are not conditioned'
      : 'unconditioned-uniform-remaining-multiset; public history is incomplete',
    immediateViolationVeto: true,
    missedStopVeto: true,
    fe151ObjectiveFirst,
    fe151MarginFirst,
    fe151Horizon,
    fe151LifeSlack,
    fe151SequenceSearch,
    fe151SequenceDepth,
    fe151SequenceBeam,
    fe151SequenceBudget,
    fe151PositiveMarginVeto,
    fe151PositiveMarginAllWorlds,
    sourceSha256: Object.fromEntries(Object.entries(sourceFiles).map(([name, file]) =>
      [name, hashFile(file)]))
  };
}
function compactView(view) {
  const { deck, board, discard, ...summary } = view;
  return { ...summary, deckCount: deck.length, boardCount: board.length, discardCount: discard.length };
}
async function connect() {
  const cdp = await CDP.connect();
  try {
    await cdp.evaluate(`(${installBridge.toString()})(${encodeGraph.toString()})`);
    return cdp;
  } catch (error) { cdp.close(); throw error; }
}
async function capture(cdp) {
  return cdp.evaluate('window.__qxBridge.snapshot()');
}
function hydrate(adapter, snapshot) {
  if (snapshot.game !== 'QueensX' || !snapshot.viewBound) throw new Error('Snapshot is not from a mounted Queens X battle');
  return { state: decodeGraph(snapshot.graph, adapter.engine.X.__classes), rng: adapter.engine.getRng() };
}
function advise(adapter, snapshot, options = {}) {
  const node = hydrate(adapter, snapshot);
  if (node.state.isGameEnd()) return { action: null, result: node.state.isWin() ? 'win' : 'lose', state: adapter.view(node) };
  if (node.state.uiState?.selectSkillTarget) {
    return { action: null, waitingForUser: 'skill-target', message: '请先完成或取消游戏中正在选择的技能目标。', state: adapter.view(node) };
  }
  if (!['player_select', 'level_up'].includes(node.state.phase)) {
    return { action: null, waiting: node.state.phase, state: adapter.view(node) };
  }
  const fixedLesson = node.state.chapter.puzzleLessonCategory != null;
  const result = fixedLesson
    ? require('./exact').searchExact(adapter, node, { ...options, ms: options.exactMs ?? 4000, depth: 45 })
    : search(adapter, node, options);
  const action = result.path[0] || (!fixedLesson && adapter.actions(node).find(a => a.kind === 'endTurn')) || null;
  return { action, description: describeAction(action, node, adapter.engine.md), state: adapter.view(node),
    guard: { chapterId: node.state.chapterId, epoch: node.state.epoch, actionCount: node.state.actionCount,
      phase: node.state.phase, turn: node.state.turn, life: node.state.player.life, mp: node.state.player.mp },
    expanded: result.expanded, failedTransitions: result.failedTransitions,
    sampledFutureRandomness: true,
    limitation: node.state.fieldEffect?.id === 51 ? 'Real-time flare damage continues while planning; exact wall-clock outcome is not predicted.' :
      'Future random effects are sampled; read the real state again after every action.' };
}
async function main(args = process.argv.slice(2), { benchmarkBaseline = false } = {}) {
  const { parseArgs } = require('./cli');
  const { positional, flags } = parseArgs(args);
  const command = positional[0] || 'status';
  if (command === 'launch') {
    try { const c = await CDP.connect(); c.close(); console.log('Queens X debugger already available.'); return; } catch {}
    const executable = path.join(config.appDir, 'xqueens.exe');
    if (!fs.existsSync(executable)) throw new Error('Game executable missing: ' + executable);
    const child = spawn(executable, [], { cwd: config.appDir, detached: true, stdio: 'ignore',
      env: { ...process.env, REMOTE_DEBUGGING_PORT: String(config.debugPort) } });
    child.on('error', error => { console.error(error.message); process.exitCode = 1; });
    child.unref();
    console.log(JSON.stringify({ launched: child.pid, debugPort: config.debugPort, archiveModified: false }));
    return;
  }
  const cdp = await connect();
  try {
    if (command === 'status') { console.log(JSON.stringify(await cdp.evaluate('window.__qxBridge.status()'), null, 2)); return; }
    if (command === 'observe') {
      console.log(JSON.stringify(await cdp.evaluate('window.__qxBridge.publicSnapshot()'), null, 2));
      return;
    }
    if (command === 'watch') {
      fs.mkdirSync(config.dataDir, { recursive: true });
      const runId = new Date().toISOString().replace(/[:.]/g, '-');
      const logPath = path.join(config.dataDir, `public-live-${runId}.jsonl`);
      const started = Date.now();
      const requestedBudget = Number(flags.budget || 600000);
      const requestedPoll = Number(flags.poll || 100);
      const budget = Number.isFinite(requestedBudget) && requestedBudget > 0 ? requestedBudget : 600000;
      const pollMs = Number.isFinite(requestedPoll) && requestedPoll > 0 ? Math.max(50, requestedPoll) : 100;
      let lastObservation = '', observations = 0, result = null;
      while (Date.now() - started < budget) {
        let observation;
        try {
          observation = await cdp.evaluate('window.__qxBridge.publicSnapshot()');
        } catch (error) {
          if (!/No mounted battle bound to window\.state|No mounted Queens X battle/.test(String(error.message))) throw error;
          await pause(pollMs);
          continue;
        }
        const { capturedAt, ...publicState } = observation;
        const fingerprint = JSON.stringify(publicState);
        if (fingerprint !== lastObservation) {
          fs.appendFileSync(logPath, JSON.stringify({ type: 'public-observation', observation }) + '\n');
          console.log(JSON.stringify({ observation: observations + 1,
            chapterId: observation.chapterId, phase: observation.phase, turn: observation.turn,
            life: observation.player?.life ?? null, result: observation.result }));
          lastObservation = fingerprint;
          observations++;
        }
        if (observation.result) {
          result = observation.result;
          break;
        }
        await pause(pollMs);
      }
      console.log(JSON.stringify({ log: logPath, observations,
        elapsedMs: Date.now() - started, result }));
      return;
    }
    if (command === 'fair-advise' || command === 'fair-step') {
      const { recommend } = require('./belief-adviser');
      const observation = await cdp.evaluate('window.__qxBridge.publicSnapshot()');
      const worlds = Number(flags.worlds || 16);
      let recommendation;
      try {
        recommendation = recommend(observation, {
          worlds,
          seed: Number(flags.seed || 0x51a770)
        });
      } catch (error) {
        console.log(JSON.stringify({
          action: null,
          reason: 'policy-abstain',
          message: String(error?.message || error),
          chapterId: observation.chapterId,
          phase: observation.phase,
          fieldEffectId: observation.fieldEffectId,
          enemyHandCount: observation.enemy?.handCount ?? null
        }, null, 2));
        return;
      }
      if (command === 'fair-advise' || !recommendation.action) {
        console.log(JSON.stringify(recommendation, null, 2));
        return;
      }
      const expectedPublicState = { ...observation };
      delete expectedPublicState.capturedAt;
      const dispatch = await cdp.evaluate(
        `window.__qxBridge.execPublic(${JSON.stringify(recommendation.action)},${JSON.stringify(expectedPublicState)})`);
      await pause(Number(flags.delay || 350));
      const after = await cdp.evaluate('window.__qxBridge.publicSnapshot()');
      console.log(JSON.stringify({ recommendation, dispatch, after }, null, 2));
      return;
    }
    if (command === 'fair-auto') {
      const recommend = benchmarkBaseline
        ? require(path.join(baselineDir, 'belief-adviser')).recommend
        : require('./belief-adviser').createAdviser();
      fs.mkdirSync(config.dataDir, { recursive: true });
      const runId = new Date().toISOString().replace(/[:.]/g, '-');
      const logPath = path.join(config.dataDir, `public-fair-${runId}.jsonl`);
      const requestedChapter = Number(flags.chapter || 1401);
      const requestedBudget = Number(flags.budget || 600000);
      const requestedActions = Number(flags['max-actions'] || 300);
      const requestedAttempts = Number(flags['max-attempts'] || 10);
      const worlds = Number(flags.worlds || 16);
      const seed = Number(flags.seed || 0x51a770);
      const delay = Math.max(0, Number(flags.delay ?? 250));
      const freshStart = flags.fresh === 'true';
      const allowFocus = flags['allow-focus'] !== 'false';
      const fe151ObjectiveFirst = flags['fe151-objective-first'] === 'true';
      const fe151MarginFirst = flags['fe151-margin-first'] === 'true';
      const requestedFe151Horizon = Number(flags['fe151-horizon'] || 6);
      const fe151Horizon = Number.isInteger(requestedFe151Horizon) &&
        requestedFe151Horizon >= 6 && requestedFe151Horizon <= 16
        ? requestedFe151Horizon : 6;
      const requestedFe151LifeSlack = Number(flags['fe151-life-slack'] ?? 0);
      const fe151LifeSlack = Number.isFinite(requestedFe151LifeSlack) &&
        requestedFe151LifeSlack >= 0 && requestedFe151LifeSlack <= 100
        ? requestedFe151LifeSlack : 0;
      const fe151SequenceSearch = flags['fe151-sequence-search'] === 'true';
      const requestedSequenceDepth = Number(flags['fe151-sequence-depth'] || 12);
      const fe151SequenceDepth = Number.isInteger(requestedSequenceDepth) &&
        requestedSequenceDepth >= 6 && requestedSequenceDepth <= 16
        ? requestedSequenceDepth : 12;
      const requestedSequenceBeam = Number(flags['fe151-sequence-beam'] || 2);
      const fe151SequenceBeam = Number.isInteger(requestedSequenceBeam) &&
        requestedSequenceBeam >= 1 && requestedSequenceBeam <= 8
        ? requestedSequenceBeam : 2;
      const requestedSequenceBudget = Number(flags['fe151-sequence-budget'] || 2048);
      const fe151SequenceBudget = Number.isInteger(requestedSequenceBudget) &&
        requestedSequenceBudget >= 64 && requestedSequenceBudget <= 20000
        ? requestedSequenceBudget : 2048;
      const fe151PositiveMarginVeto = flags['fe151-positive-margin-veto'] === 'true';
      const fe151PositiveMarginAllWorlds = flags['fe151-positive-margin-all-worlds'] === 'true';
      const budget = Number.isFinite(requestedBudget) && requestedBudget > 0
        ? requestedBudget : 600000;
      const maxActions = Number.isFinite(requestedActions) && requestedActions > 0
        ? requestedActions : 300;
      const maxAttempts = Number.isFinite(requestedAttempts) && requestedAttempts > 0
        ? requestedAttempts : 10;
      const started = Date.now();
      let attempts = 0, actions = 0, result = 'LIMIT';
      let previousPhase = '';
      const record = value => fs.appendFileSync(logPath, JSON.stringify(value) + '\n');
      record(fairRunManifest({ chapterId: requestedChapter, worlds, seed, maxAttempts,
        maxActions, budget, delay, freshStart, allowFocus, benchmarkBaseline, fe151ObjectiveFirst, fe151MarginFirst,
        fe151Horizon, fe151LifeSlack, fe151SequenceSearch, fe151SequenceDepth,
        fe151SequenceBeam, fe151SequenceBudget, fe151PositiveMarginVeto,
        fe151PositiveMarginAllWorlds }));
      if (freshStart) {
        const loaded = await cdp.evaluate(`window.__qxBridge.load(${requestedChapter})`);
        previousPhase = '';
        record({ type: 'initial-load', chapterId: requestedChapter, loaded });
      }
      while (Date.now() - started < budget && actions < maxActions) {
        const observation = await cdp.evaluate('window.__qxBridge.publicSnapshot()');
        if (observation.chapterId !== requestedChapter) {
          result = 'CHAPTER_MISMATCH';
          record({ type: 'stop', result, expectedChapter: requestedChapter, observation });
          break;
        }
        if (observation.result) {
          const preRunTerminal = attempts === 0;
          record({ type: preRunTerminal ? 'pre-run-terminal' : 'terminal',
            attempt: attempts, result: observation.result, observation });
          if (preRunTerminal && flags['require-new-game'] === 'true') {
            result = 'PRE_EXISTING_RESULT';
            break;
          }
          if (observation.result === 'win') {
            result = 'WIN';
            break;
          }
          if (preRunTerminal) {
            attempts = 1;
            const loaded = await cdp.evaluate(`window.__qxBridge.load(${requestedChapter})`);
            previousPhase = '';
            record({ type: 'retry', attempt: 1, chapterId: requestedChapter, loaded });
            continue;
          }
          if (attempts >= maxAttempts) {
            result = 'LOSE';
            break;
          }
          attempts++;
          const loaded = await cdp.evaluate(`window.__qxBridge.load(${requestedChapter})`);
          previousPhase = '';
          record({ type: 'retry', attempt: attempts, chapterId: requestedChapter, loaded });
          continue;
        }
        const isDecisionPhase = ['player_select', 'level_up'].includes(observation.phase);
        const enemyHandCount = Number(observation.enemy?.handCount || 0);
        const visibleEnemyHand = Array.isArray(observation.enemyHand) ? observation.enemyHand : [];
        if (isDecisionPhase &&
            (observation.fieldEffectId === 151
              ? visibleEnemyHand.length !== enemyHandCount
              : enemyHandCount > 0)) {
          result = 'POLICY_ABSTAIN';
          record({
            type: 'stop',
            result,
            attempt: attempts || 1,
            reason: observation.fieldEffectId === 151
              ? 'FE151 public enemy hand is incomplete'
              : 'public observation contains hidden enemy hand state',
            observation
          });
          break;
        }
        if (!['player_select', 'level_up'].includes(observation.phase)) {
          if (observation.phase !== previousPhase) {
            record({ type: 'phase-wait', attempt: attempts || 1, phase: observation.phase,
              turn: observation.turn, playerLife: observation.player?.life ?? null });
            previousPhase = observation.phase;
          }
          await pause(Math.max(50, Math.min(delay || 100, 500)));
          continue;
        }
        previousPhase = '';
        if (attempts === 0) {
          attempts = 1;
          record({ type: 'attempt-start', attempt: attempts, observation });
        }
        let recommendation;
        try {
          recommendation = recommend(observation, { worlds, seed, allowFocus, immediateViolationVeto: true,
            missedStopVeto: true, fe151ObjectiveFirst, fe151MarginFirst,
            fe151Horizon, fe151LifeSlack, fe151SequenceSearch, fe151SequenceDepth,
            fe151SequenceBeam, fe151SequenceBudget, fe151PositiveMarginVeto,
            fe151PositiveMarginAllWorlds });
        } catch (error) {
          result = 'POLICY_ABSTAIN';
          record({
            type: 'stop',
            result,
            attempt: attempts,
            reason: String(error?.message || error),
            observation
          });
          break;
        }
        if (!recommendation.action) {
          result = 'POLICY_ABSTAIN';
          record({ type: 'stop', result, attempt: attempts, recommendation, observation });
          break;
        }
        const expectedPublicState = { ...observation };
        delete expectedPublicState.capturedAt;
        const dispatch = await cdp.evaluate(
          `window.__qxBridge.execPublic(${JSON.stringify(recommendation.action)},${JSON.stringify(expectedPublicState)})`);
        actions++;
        const after = await cdp.evaluate('window.__qxBridge.publicSnapshot()');
        record({ type: 'step', attempt: attempts, actionNumber: actions, before: observation,
          recommendation, dispatch, after });
        if (flags.progress === 'true' && (actions % 5 === 0 || recommendation.action.kind === 'endTurn')) {
          console.log(JSON.stringify({ chapter: requestedChapter, actions, turn: observation.turn,
            life: observation.player.life, remaining: observation.breakConditions[0]?.count ?? 0,
            move: recommendation.description }));
        }
        if (!dispatch.dispatched) {
          result = 'DISPATCH_REJECTED';
          break;
        }
        await pause(delay);
      }
      if (result === 'LIMIT') {
        if (Date.now() - started >= budget) result = 'TIME_LIMIT';
        else if (actions >= maxActions) result = 'ACTION_LIMIT';
        else if (attempts >= maxAttempts) result = 'ATTEMPT_LIMIT';
        record({ type: 'stop', result, attempts, actions, elapsedMs: Date.now() - started });
      }
      const summary = { result, chapterId: requestedChapter, attempts, actions,
        elapsedMs: Date.now() - started, log: logPath };
      console.log(JSON.stringify(summary, null, 2));
      return summary;
    }
    const { createAdapter } = require('./adapter');
    const adapter = createAdapter({ seed: Number(flags.seed || 1) });
    if (command === 'load') {
      const chapterId = Number(positional[1]);
      if (!adapter.engine.md.get('chapters', chapterId)) throw new Error('Unknown chapter ID');
      console.log(JSON.stringify(await cdp.evaluate(`window.__qxPendingLoad = window.__qxBridge.load(${chapterId})`), null, 2));
      return;
    }
    fs.mkdirSync(config.dataDir, { recursive: true });
    if (command === 'screenshot') {
      const result = await cdp.command('Page.captureScreenshot', { format: 'png' });
      const target = path.join(config.dataDir, `live-${Date.now()}.png`);
      fs.writeFileSync(target, Buffer.from(result.data, 'base64'));
      console.log(target); return;
    }
    if (!['snapshot', 'advise', 'step', 'auto'].includes(command)) {
      throw new Error('Use launch/status/load/observe/watch/fair-advise/fair-step/fair-auto/snapshot/advise/step/auto/screenshot');
    }
    const runId = new Date().toISOString().replace(/[:.]/g, '-');
    const logPath = path.join(config.dataDir, `live-${runId}.jsonl`);
    const maxActions = command === 'auto' ? Number(flags['max-actions'] || 150) : 1;
    // Defaults: ms 500 / beam 10 / depth 28. A wider per-step search (ms 800 / beam 20 /
    // depth 40) was measured on all 16 chapters that offline loses and was NOT a reliable
    // improvement: it gained 1206/1306/1505 but lost 1404/5106, for a net +1 of 16 games —
    // within noise — while costing noticeably more wall-clock per step. Per this project's
    // rule (a scoring or search change must not lose a game that already wins) the wider
    // settings stay opt-in via --ms/--beam/--depth rather than becoming the default.
    // The budget is only an upper bound, so a generous default helps long chapters without
    // changing short ones.
    const started = Date.now(), budget = Number(flags.budget || 600000);
    const searchMs = Number(flags.ms || 500), searchBeam = Number(flags.beam || 10), searchDepth = Number(flags.depth || 28);
    let actions = 0, previousGuard = '', stuck = 0, staleReplans = 0;
    while (actions < maxActions && Date.now() - started < budget) {
      const snapshot = await capture(cdp);
      fs.appendFileSync(logPath, JSON.stringify({ type: 'snapshot', snapshot }) + '\n');
      if (command === 'snapshot') {
        const target = path.join(config.dataDir, `snapshot-${runId}.json`);
        fs.writeFileSync(target, JSON.stringify(snapshot) + '\n');
        console.log(JSON.stringify({ file: target, state: compactView(adapter.view(hydrate(adapter, snapshot))) }, null, 2));
        return;
      }
      const suggestion = advise(adapter, snapshot, { ms: searchMs, beam: searchBeam, depth: searchDepth });
      if (suggestion.result) { console.log(JSON.stringify({ result: suggestion.result, state: compactView(suggestion.state) })); break; }
      if (suggestion.waitingForUser) { console.log(JSON.stringify({ waitingForUser: suggestion.waitingForUser, message: suggestion.message })); break; }
      if (suggestion.waiting) {
        if (command !== 'auto') { console.log(JSON.stringify(suggestion)); break; }
        await pause(150); continue;
      }
      console.log(JSON.stringify({ action: suggestion.action, description: suggestion.description,
        turn: suggestion.state.turn, life: suggestion.state.life, mp: suggestion.state.mp,
        remaining: suggestion.state.conds, expanded: suggestion.expanded, failedTransitions: suggestion.failedTransitions }));
      fs.appendFileSync(logPath, JSON.stringify({ type: 'advice', suggestion }) + '\n');
      if (command === 'advise' || !suggestion.action) break;
      const guard = JSON.stringify(suggestion.guard);
      if (guard === previousGuard) stuck++; else { stuck = 0; previousGuard = guard; }
      if (stuck >= 2) throw new Error('State unchanged after repeated actions; automation stopped');
      let dispatch;
      try {
        dispatch = await cdp.evaluate(`window.__qxBridge.exec(${JSON.stringify(suggestion.action)},${JSON.stringify(suggestion.guard)})`);
      } catch (error) {
        // The guard refuses to act on a plan whose guard no longer matches the live state.
        // FE51 (real-time flare damage driven by a page interval) changes life between the
        // snapshot and the dispatch, so a stale plan is expected there rather than a bug.
        // Retake the state and replan instead of aborting the run.
        const message = String(error && error.message || error);
        if (!/Battle changed after planning/i.test(message)) throw error;
        staleReplans++;
        fs.appendFileSync(logPath, JSON.stringify({ type: 'stale-replan', message, attempt: staleReplans }) + '\n');
        console.log(JSON.stringify({ staleReplan: staleReplans, message }));
        if (staleReplans > 12) throw new Error('Live state keeps changing faster than it can be planned; stopping');
        await pause(Number(flags.delay || 350));
        continue;
      }
      if (!dispatch.dispatched) throw new Error('Game rejected the planned action');
      staleReplans = 0;
      actions++;
      await pause(Number(flags.delay || 350));
      if (command === 'step') {
        const after = await capture(cdp);
        fs.appendFileSync(logPath, JSON.stringify({ type: 'snapshot', snapshot: after }) + '\n');
        console.log(JSON.stringify({ after: compactView(adapter.view(hydrate(adapter, after))) }));
      }
    }
    const final = await capture(cdp);
    fs.appendFileSync(logPath, JSON.stringify({ type: 'snapshot', snapshot: final }) + '\n');
    console.log(JSON.stringify({ log: logPath, actions, final: compactView(adapter.view(hydrate(adapter, final))), result: final.result }));
  } finally { cdp.close(); }
}
module.exports = { connect, capture, hydrate, advise, fairRunManifest, main };
if (require.main === module) main().catch(error => { console.error(error.stack); process.exitCode = 1; });
