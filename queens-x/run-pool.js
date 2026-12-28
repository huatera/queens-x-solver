'use strict';

// Bounded-concurrency runner for the audit shards.
//
// WHY THIS FILE EXISTS: a previous sweep launched 8 processes at once, each with
// `budget: 400000` and `maxExpanded: 4000`, on top of an already-running batch. The
// host (8 cores / 8 GB, also running a browser and a dev server) hard-locked and had to
// be logged out. Nothing was corrupted, but a full round of measurements was lost.
// Losing an experiment to a crash is recoverable; the failure was that the tooling made
// oversubscription the easiest thing to type.
//
// So the limits are structural, not advisory:
//   - at most `--workers` children alive at once (default 3 on an 8 GB box);
//   - each child gets ONE shard and writes its own JSON via `--out`, so a crash loses
//     at most one shard instead of the whole run;
//   - the parent refuses to start if the requested worker count exceeds the CPU budget.
//
// Usage:
//   node queens-x/run-pool.js --script audit-deepen.js --args "--level base --seeds 1,2,3" --outdir data/x --workers 3
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function parseArgs(args) {
  const out = { script: null, args: '', outdir: null, workers: 3, shards: 4, prefix: 'shard' };
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === '--script') out.script = args[++i];
    else if (key === '--args') out.args = args[++i];
    else if (key === '--outdir') out.outdir = args[++i];
    else if (key === '--workers') out.workers = Number(args[++i]);
    else if (key === '--shards') out.shards = Number(args[++i]);
    else if (key === '--prefix') out.prefix = args[++i];
  }
  if (!out.script || !out.outdir) throw new Error('--script and --outdir are required');
  const cores = os.availableParallelism();
  // Leave at least one core for the shell/GUI; never exceed half the machine.
  const ceiling = Math.max(1, Math.min(cores - 1, Math.floor(cores / 2)));
  if (out.workers > ceiling) {
    throw new Error(`--workers ${out.workers} exceeds the safe ceiling ${ceiling} on ${cores} cores ` +
      '(half the cores, minus one). Oversubscribing this host has locked it up before.');
  }
  return out;
}

function runChild(job) {
  return new Promise(resolve => {
    const child = spawn(process.execPath,
      [path.join(__dirname, job.script), ...job.args, '--shard', `${job.index}/${job.count}`, '--out', job.out],
      // stdio is ignored on purpose: the child writes structured JSON to --out, so a
      // pipe is never the thing that fills up or blocks.
      { stdio: 'ignore', cwd: path.dirname(__dirname) });
    child.on('exit', code => resolve({ ...job, code }));
    child.on('error', error => resolve({ ...job, code: -1, error: String(error.message || error) }));
  });
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  fs.mkdirSync(args.outdir, { recursive: true });

  const queue = Array.from({ length: args.shards }, (_, index) => ({
    index, count: args.shards, script: args.script,
    args: args.args.split(' ').filter(Boolean),
    out: path.join(args.outdir, `${args.prefix}-${index}.json`)
  }));

  const results = [];
  const running = new Set();
  let next = 0;
  // A hand-rolled pool: keep at most `workers` alive, start the next as each exits.
  await new Promise(resolve => {
    const pump = () => {
      if (next >= queue.length && running.size === 0) return resolve();
      while (running.size < args.workers && next < queue.length) {
        const job = queue[next++];
        const promise = runChild(job).then(result => {
          running.delete(promise);
          results.push(result);
          const done = results.filter(r => r.code === 0).length;
          process.stderr.write(`\r${done}/${queue.length} shards ok, ${running.size} running   `);
          pump();
        });
        running.add(promise);
      }
    };
    pump();
  });
  process.stderr.write('\n');

  const failed = results.filter(result => result.code !== 0);
  process.stdout.write(JSON.stringify({
    script: args.script, args: args.args, workers: args.workers,
    shards: results.length, ok: results.length - failed.length,
    failed: failed.map(result => ({ shard: result.index, code: result.code, error: result.error }))
  }, null, 2) + '\n');
  if (failed.length) process.exitCode = 1;
}

module.exports = { parseArgs, runChild };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 2; });
