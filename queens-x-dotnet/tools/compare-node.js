'use strict';

// Compare one full-game policy run in Node/V8 and ClearScript/V8 at a fixed expansion cap.
// Run from the repository root after building queens-x-dotnet in Release mode.
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { createAdapter } = require('../../queens-x/adapter');
const { play } = require('../../queens-x/cli');

const root = path.resolve(__dirname, '../..');
const dll = path.join(root, 'queens-x-dotnet', 'bin', 'Release', 'net8.0', 'queens-x-dotnet.dll');
const cases = [
  { chapter: 5106, seed: 1, life: 50, skills: [501, 101, 110, 104] },
  { chapter: 5106, seed: 2, life: 50, skills: [501, 101, 110, 104] },
  { chapter: 1101, seed: 1, life: 50, skills: [501, 203, 301, 305] },
  { chapter: 1405, seed: 1, life: 50, skills: [501, 101, 110, 104] },
  { chapter: 1503, seed: 1, life: 50, skills: [501, 101, 110, 104] },
  { chapter: 5205, seed: 1, life: 50, skills: [501, 101, 110, 104] },
  { chapter: 5506, seed: 1, life: 50, skills: [501, 101, 110, 104] }
];
const config = { ms: 60000, budget: 60000, beam: 10, depth: 28, turns: 2,
  maxTurns: 25, maxActions: 600, maxExpanded: 100, baseCap: 400 };
const fullPolicy = process.argv.includes('--full-policy');
const selected = process.argv.slice(2).filter(arg => /^\d+#\d+$/.test(arg));
const tests = selected.length ? cases.filter(test => selected.includes(`${test.chapter}#${test.seed}`)) : cases;

function actionSignature(action) {
  return JSON.stringify({ kind: action?.kind ?? null, cardId: action?.cardId ?? null,
    idx: action?.idx ?? null, id: action?.id ?? null });
}
function brief(view) {
  return { phase: view.phase, turn: view.turn, life: view.life, mp: view.mp,
    enemyAtk: view.enemyAtk, handCount: view.hand?.length, boardCount: view.board?.length,
    conditions: view.conds };
}
function fail(message) {
  process.stderr.write(message + '\n');
  process.exitCode = 1;
}

if (!require('node:fs').existsSync(dll)) {
  fail(`Missing ${dll}; build first with: dotnet build queens-x-dotnet/queens-x-dotnet.csproj -c Release`);
  process.exit();
}

let failed = false;
for (const test of tests) {
  const options = { ...config, seed: test.seed, life: test.life, skills: test.skills };
  const nodeOptions = fullPolicy ? options : { ...options, certify: false, backtrack: false };
  const nodeGame = play(createAdapter(nodeOptions), test.chapter, nodeOptions);
  const args = [dll, '--mode', 'game', '--chapter', String(test.chapter), '--skills', test.skills.join(','),
    '--life', String(test.life), '--seed', String(test.seed), '--ms', String(config.ms),
    '--budget', String(config.budget), '--beam', String(config.beam), '--depth', String(config.depth),
    '--nodes', String(config.maxExpanded), '--base-cap', String(config.baseCap)];
  if (!fullPolicy) args.push('--fast');
  const child = spawnSync('dotnet', args, { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
  if (child.error || child.status !== 0) {
    failed = true;
    fail(`FAIL ${test.chapter}#${test.seed}: .NET process failed: ${child.error?.message || child.stderr}`);
    continue;
  }

  let dotnetGame;
  try {
    dotnetGame = JSON.parse(child.stdout).state.game;
  } catch (error) {
    failed = true;
    fail(`FAIL ${test.chapter}#${test.seed}: invalid .NET JSON: ${error.message}`);
    continue;
  }

  const count = Math.min(nodeGame.trace.length, dotnetGame.trace.length);
  let mismatch = null;
  for (let i = 0; !mismatch && i < count; i++) {
    const nodeStep = nodeGame.trace[i], dotnetStep = dotnetGame.trace[i];
    const nodeAction = actionSignature(nodeStep.action);
    const dotnetAction = actionSignature(dotnetStep.action);
    if (nodeAction !== dotnetAction) {
      mismatch = { index: i, field: 'action', node: nodeStep.action, dotnet: dotnetStep.action };
      break;
    }
    const nodeState = JSON.stringify(brief(nodeStep.state));
    const dotnetState = JSON.stringify(dotnetStep.state);
    if (nodeState !== dotnetState) {
      mismatch = { index: i, field: 'state', node: brief(nodeStep.state), dotnet: dotnetStep.state };
    }
  }
  if (!mismatch && nodeGame.trace.length !== dotnetGame.trace.length) {
    mismatch = { index: count, field: 'traceLength', node: nodeGame.trace.length, dotnet: dotnetGame.trace.length };
  }
  if (!mismatch && nodeGame.status !== dotnetGame.status) mismatch = { field: 'status', node: nodeGame.status, dotnet: dotnetGame.status };
  if (mismatch) {
    failed = true;
    fail(`FAIL ${test.chapter}#${test.seed}: ${JSON.stringify(mismatch)}`);
  } else {
    process.stdout.write(`PASS ${test.chapter}#${test.seed} ${nodeGame.status}, ${nodeGame.trace.length} actions, ${nodeGame.expanded} expansions\n`);
  }
}
if (failed) process.exitCode = 1;
