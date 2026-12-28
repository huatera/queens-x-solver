'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const config = require('./config');
const BUNDLE = path.join(config.upstreamDir, 'out/renderer/assets/index-D0Mq3l6q.js');
const EXPECTED_SHA256 = '8f2925ca09ca47a8fdd404bb2d0fb7c825a8a35acda1db5a1abb93252c461b21';
const EXPORT_NAMES = ['Masterdata', 'Masterdata$1', 'Savedata', 'State', 'Controller', 'Card', 'Field', 'Member',
  'Stack', 'SkillFacade', 'FieldEffect', 'BreakCondition', 'Buff', 'BuffState', 'PhaseStateMachine',
  'PhaseSetup', 'PhasePlayerSelect', 'PhaseEnemySkill', 'PhaseTurnStart', 'PhaseTurnEnd', 'PhaseInterrupt',
  'Achievement', 'AchievementState', 'FragmentManager', 'Pokatoro', 'FantasyPoker', 'Judge',
  'createPinia', 'setActivePinia', 'store'];
function createEngine(seed = 1) {
  if (!fs.existsSync(BUNDLE)) throw Error('Missing local renderer. Set QUEENS_X_ASAR and run npm run extract in queens-x/.');
  const source = fs.readFileSync(BUNDLE, 'utf8');
  const sha256 = crypto.createHash('sha256').update(source).digest('hex');
  if (sha256 !== EXPECTED_SHA256) throw new Error('Unrecognized Queens X bundle; inspect before adapting extraction boundaries');
  const end = source.indexOf('\nconst _sfc_main$1K = {', source.indexOf('\nclass State {'));
  if (end < 0) throw new Error('State boundary not found');
  let rngState = (Number(seed) >>> 0) || 1;
  const math = Object.create(Math);
  math.random = () => {
    rngState ^= rngState << 13; rngState ^= rngState >>> 17; rngState ^= rngState << 5;
    return (rngState >>> 0) / 0x100000000;
  };
  const memory = new Map();
  const storage = { getItem: key => memory.get(String(key)) ?? null,
    setItem: (key, value) => memory.set(String(key), String(value)), removeItem: key => memory.delete(String(key)),
    clear: () => memory.clear() };
  const messages = [];
  const log = (...args) => { if (messages.length < 100) messages.push(args.map(String).join(' ')); };
  const sandbox = {
    console: { log() {}, info() {}, debug() {}, warn: log, error: log },
    Math: math, localStorage: storage, sessionStorage: storage,
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    performance: { now: () => 0 }, location: { protocol: 'file:', href: 'file:///queens-x-offline' },
    navigator: { userAgent: 'QueensXSolver', language: 'zh-CN' },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    HTMLElement: class {}, Element: class {}, SVGElement: class {},
    URL, URLSearchParams, TextEncoder, TextDecoder,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const classNames = [...source.slice(0, end).matchAll(/^class ([A-Za-z_$][\w$]*)\b/gm)].map(m => m[1]);
  const expose = '\nglobalThis.__QX_ENGINE__ = {' + EXPORT_NAMES.join(',') + ',__classes:{' + classNames.join(',') + '}};';
  vm.runInContext(source.slice(0, end) + expose, sandbox, { filename: BUNDLE, timeout: 20000 });
  const X = sandbox.__QX_ENGINE__;
  X.setActivePinia(X.createPinia());
  return { X, md: X.Masterdata$1, sha256, messages, sandbox,
    getRng: () => rngState >>> 0,
    setRng: value => { rngState = Number(value) >>> 0 || 1; },
  };
}
module.exports = { createEngine, BUNDLE, EXPECTED_SHA256, EXPORT_NAMES };
if (require.main === module) {
  const engine = createEngine();
  console.log(JSON.stringify({ loaded: true, sha256: engine.sha256,
    tables: Object.fromEntries(Object.entries(engine.md.master).map(([name, rows]) => [name, rows.length])),
    messages: engine.messages }, null, 2));
}
