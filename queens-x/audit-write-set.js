'use strict';

// Write-set audit: how much of the state graph does one `apply` actually touch?
//
// WHY THIS EXISTS
// The CPU profile says 26% of the time is `clone` (deep-copying the whole state graph). A
// copy-on-write clone would only copy what is written, so the feasibility of that optimisation
// is exactly the answer to "what fraction of the graph does an apply mutate?". This tool measures
// it on real traces through the original engine.
//
// It is a MEASUREMENT, not a proof. The rule is: a field may be shared only if no engine path can
// write it; a sample of traces can only produce candidates. See docs/OPEN_PROBLEM_SEARCH_SPEED.md
// for the acceptance protocol (freeze candidates, run both baselines, zero W->L).
//
// HOW IT WORKS: replay the solver's own action trace from a fresh adapter (apply only -- calling
// `actions()` would consume the node's RNG and break the replay). Before and after each apply,
// take a structural snapshot of the state graph (path -> primitive value), and diff. Object
// identity is not comparable across clones by design, so "slots" are compared by path.
const { play } = require('./cli');
const { createAdapter } = require('./adapter');
const { SAVE } = require('./loadouts');

const TRIAL = { budget: 20000, ms: 6000 };

function tag(value) {
  return `${typeof value}:${String(value)}`;
}

function snapshot(root) {
  const values = new Map();
  const owners = new Map();
  const objects = new Set();
  const objectClasses = new Map();
  const seen = new WeakSet();
  const walk = (value, path, owner) => {
    if (value === null || typeof value !== 'object') {
      values.set(path, tag(value));
      owners.set(path, owner);
      return;
    }
    if (seen.has(value)) {
      values.set(path, '<cycle>');
      owners.set(path, owner);
      return;
    }
    seen.add(value);
    objects.add(path);
    const cls = (Object.getPrototypeOf(value) || {}).constructor
      ? Object.getPrototypeOf(value).constructor.name : 'Object';
    objectClasses.set(path, cls);
    if (Array.isArray(value)) {
      values.set(`${path}|length`, String(value.length));
      owners.set(`${path}|length`, owner);
      for (let i = 0; i < value.length; i += 1) walk(value[i], `${path}[${i}]`, cls);
      return;
    }
    if (value instanceof Map) {
      values.set(`${path}|size`, String(value.size));
      for (const [k, v] of value) walk(v, `${path}{${String(k)}}`, cls);
      return;
    }
    if (value instanceof Set) {
      values.set(`${path}|size`, String(value.size));
      let i = 0;
      for (const v of value) walk(v, `${path}{${i++}}`, cls);
      return;
    }
    if (value instanceof Date) { values.set(path, String(value.getTime())); return; }
    for (const key of Object.keys(value)) {
      const child = value[key];
      if (typeof child === 'function') continue;
      walk(child, `${path}.${key}`, cls);
    }
  };
  walk(root, 'state', 'root');
  return { values, owners, objects, objectClasses };
}

function diffPaths(before, after) {
  const events = [];
  for (const [path, value] of after.values) {
    if (!before.values.has(path)) events.push({ kind: 'add', path });
    else if (before.values.get(path) !== value) events.push({ kind: 'change', path });
  }
  for (const path of before.values.keys()) {
    if (!after.values.has(path)) events.push({ kind: 'remove', path });
  }
  return events;
}

// `deck.cards[7].n` -> `deck.cards[].n`; positional slots are the unit of reuse (the deck
// reshuffles, so "the 8th card" is a slot, not an identity).
function signature(path) {
  return path.replace(/\[\d+\]/g, '[]').replace(/\{\d+\}/g, '{}');
}

// Which objects contain this leaf? A copy-on-write clone must copy every object on the path to a
// write, so the size of that ancestor set IS the size of the copy. Array indices and Map keys are
// treated as part of the parent object (`cards[2]` is an object of its own, `state.player` is too).
function objectAncestors(path, objectSet) {
  const stripped = path.replace(/\|(length|size)$/, '');
  const ancestors = [];
  for (let i = 1; i < stripped.length; i += 1) {
    const ch = stripped[i];
    if (ch === '.' || ch === '[' || ch === '{') ancestors.push(stripped.slice(0, i));
  }
  ancestors.push(stripped);
  return ancestors.filter(candidate => objectSet.has(candidate));
}

function auditGame(chapterId, seed, options = {}) {
  const config = { life: options.life ?? 50, skills: options.skills ?? SAVE, seed };
  const adapter = createAdapter({ ...config });
  const result = play(createAdapter({ ...config }), chapterId,
    { ...config, ...(options.budget || TRIAL) });
  const actions = result.trace.map(entry => entry.action);

  let node = adapter.initial(chapterId, config);
  const everChanged = new Set();
  const everSeen = new Set();
  const everObjectClasses = new Map();
  const dirtyEver = new Set();
  const byOwner = new Map();
  const applies = [];
  let snap = snapshot(node.state);
  for (const path of snap.values.keys()) everSeen.add(signature(path));
  for (const [path, cls] of snap.objectClasses) everObjectClasses.set(path, cls);

  for (const action of actions) {
    if (node.state.isGameEnd()) break;
    const before = snap;
    const next = adapter.apply(node, action);
    node = next;
    const after = snapshot(node.state);
    const events = diffPaths(before, after);
    const changed = events.filter(e => e.kind === 'change');
    const added = events.filter(e => e.kind === 'add');
    const removed = events.filter(e => e.kind === 'remove');
    for (const event of changed) {
      const sig = signature(event.path);
      everChanged.add(sig);
      const owner = before.owners.get(event.path) || after.owners.get(event.path) || '?';
      byOwner.set(owner, (byOwner.get(owner) || 0) + 1);
    }
    for (const path of after.values.keys()) everSeen.add(signature(path));
    // Objects a copy-on-write clone would have to touch: every ancestor of every changed/add/
    // removed leaf. This is the number that decides whether COW is worth building.
    const dirtyObjects = new Set();
    for (const event of events) {
      for (const ancestor of objectAncestors(event.path, before.objects)) dirtyObjects.add(ancestor);
      for (const ancestor of objectAncestors(event.path, after.objects)) dirtyObjects.add(ancestor);
    }
    for (const path of dirtyObjects) dirtyEver.add(path);
    for (const [path, cls] of after.objectClasses) everObjectClasses.set(path, cls);
    applies.push({
      kind: action.kind,
      leaves: after.values.size,
      objects: after.objects.size,
      dirtyObjects: dirtyObjects.size,
      changed: changed.length,
      added: added.length,
      removed: removed.length,
      changedSignatures: changed.slice(0, 12).map(e => signature(e.path))
    });
    snap = after;
  }

  const totalEverSeen = everSeen.size;
  const totalEverChanged = everChanged.size;
  // Per-class picture: which kinds of objects were ever dirtied by a write. A class whose
  // instances are never touched is the safest candidate for sharing.
  const classCounts = new Map();
  for (const [path, cls] of everObjectClasses) {
    const entry = classCounts.get(cls) || { slots: 0, dirty: 0 };
    entry.slots += 1;
    if (dirtyEver.has(path)) entry.dirty += 1;
    classCounts.set(cls, entry);
  }
  const classes = [...classCounts.entries()]
    .sort((a, b) => b[1].slots - a[1].slots)
    .map(([cls, entry]) => ({ cls, slots: entry.slots, dirty: entry.dirty,
      neverDirtyShare: entry.slots ? Math.round((1 - entry.dirty / entry.slots) * 1000) / 10 : null }));
  return {
    chapterId, seed, status: result.status, actions: result.actions,
    applies: applies.length,
    classes,
    graph: {
      leavesPerState: applies.length ? Math.round(applies.reduce((n, a) => n + a.leaves, 0) / applies.length) : 0,
      objectsPerState: applies.length ? Math.round(applies.reduce((n, a) => n + a.objects, 0) / applies.length) : 0,
      // The copy-on-write set: objects that must be copied because a descendant was written.
      dirtyObjectsPerApply: applies.length
        ? Math.round(applies.reduce((n, a) => n + a.dirtyObjects, 0) / applies.length * 10) / 10 : 0,
      maxDirtyObjectsInOneApply: applies.length ? Math.max(...applies.map(a => a.dirtyObjects)) : 0,
      distinctSlotsEver: totalEverSeen,
      slotsEverWritten: totalEverChanged,
      neverWrittenShare: totalEverSeen ? Math.round((1 - totalEverChanged / totalEverSeen) * 1000) / 10 : null
    },
    writes: {
      changedPerApply: applies.length
        ? Math.round(applies.reduce((n, a) => n + a.changed, 0) / applies.length * 10) / 10 : 0,
      maxChangedInOneApply: applies.length ? Math.max(...applies.map(a => a.changed)) : 0,
      addedPerApply: applies.length
        ? Math.round(applies.reduce((n, a) => n + a.added, 0) / applies.length * 10) / 10 : 0,
      removedPerApply: applies.length
        ? Math.round(applies.reduce((n, a) => n + a.removed, 0) / applies.length * 10) / 10 : 0,
      byOwnerClass: [...byOwner.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
    },
    samples: applies.slice(0, 6)
  };
}

function main(argv = process.argv.slice(2)) {
  const pairs = argv.filter(arg => /^\d+$/.test(arg)).map(Number);
  const games = pairs.length >= 2
    ? [[pairs[0], pairs[1] ?? 1]]
    : [[1101, 1], [5205, 1], [5101, 1], [1401, 1]];
  const reports = games.map(([chapterId, seed]) => auditGame(chapterId, seed));
  process.stdout.write(JSON.stringify(reports, null, 2) + '\n');
  for (const report of reports) {
    process.stderr.write(`${report.chapterId}#${report.seed}: ${report.status}, ` +
      `${report.applies} applies, ${report.writes.changedPerApply} changed leaves/apply, ` +
      `graph ${report.graph.objectsPerState} objects / ${report.graph.leavesPerState} leaves, ` +
      `COW would copy ~${report.graph.dirtyObjectsPerApply} objects/apply ` +
      `(max ${report.graph.maxDirtyObjectsInOneApply}), ` +
      `slots ever written ${report.graph.slotsEverWritten}/${report.graph.distinctSlotsEver} ` +
      `(never written ${report.graph.neverWrittenShare}%)\n`);
  }
  return reports;
}

module.exports = { auditGame, snapshot, diffPaths, signature, objectAncestors };
if (require.main === module) main();
