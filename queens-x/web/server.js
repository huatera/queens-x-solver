'use strict';

// Local web UI ("C 端") for the solver: pick a chapter, see which loadout to wear, and run a
// verification. Zero dependencies on purpose -- this must start with `node server.js` on the
// player's own machine, not after an npm install.
//
// DESIGN NOTES THAT MATTER
// 1. Solves are QUEUED, not served inline. A single game is up to 20 s of CPU here, and Node
//    is single-threaded: serving it inline would freeze the page and every other request.
//    So POST /api/solve returns a job id immediately and the UI polls it.
// 2. This is a "quick trial" budget, deliberately smaller than the certified 90 s sweep, and
//    the API says so in every response. Presenting a 6-second trial as the certified result
//    would repeat the exact mistake this project keeps making: quoting a number without its
//    measurement conditions.
// 3. It never touches the game's save or process. It runs the ORIGINAL engine headlessly from
//    the extracted bundle, so nothing here can modify the installation.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createAdapter } = require('../adapter');
const { play } = require('../cli');
const advice = require('../advice');
const inventory = require('../inventory');

const PORT = Number(process.env.QX_PORT || 8791);
const PUBLIC_DIR = path.join(__dirname, 'public');

// The port is NOT guaranteed. Windows hands whole ranges to Hyper-V/WSL/Docker and a bind inside
// one fails with EACCES ("access permissions way not allowed"), which reads like a firewall
// problem and is really a reserved range (`netsh interface ipv4 show excludedportrange
// protocol=tcp`). This bit the advisor once: 8791 had worked for hours, then a reboot put it
// inside 8702-8801. A player-facing tool that dies on that is useless, so: try the documented
// port first, then a few outside the common reserved ranges, and finally an ephemeral one.
// The URL that actually bound is what gets printed -- never a port the docs merely hoped for.
const PORT_CANDIDATES = [8791, 8899, 8904, 9417, 0];

// Two budgets, named explicitly, because presenting one as the other is the mistake this
// project keeps making. `certified` reproduces the conditions behind the numbers in the docs
// (a game may take up to ~90 s); `trial` is deliberately cheap so the page stays responsive.
// A loadout that wins under `certified` but loses under `trial` is not a contradiction -- it is
// the same anytime search given less clock -- and the UI labels each result with its mode.
const MODES = {
  trial: { budget: 20000, ms: 6000, maxTurns: 40, maxActions: 600, maxExpanded: 800, baseCap: 400 },
  certified: { budget: 90000, ms: 45000, maxTurns: 40, maxActions: 600, maxExpanded: 4000, baseCap: 400 }
};

let catalogue = null;
function engine() {
  // One adapter is reused for metadata (chapter list, objectives). A fresh adapter per game
  // keeps the mutable state isolated, which the clone tests already pin.
  if (!catalogue) catalogue = createAdapter({ seed: 1 });
  return catalogue;
}

// ---- equipment catalogue ---------------------------------------------------------------
// The page lets the player choose ANY four items, not only the eight measured sets. Two
// reasons: every measurement in this project is a statement about a LIST (declaring a limit
// from the list that was tried is the recurring mistake), and a player may own or buy something
// the audits never combined. So the server exposes the whole item table.
//
// `owned` refers to the example inventory shipped with the tests.
let catalogueCache = null;
function skillCatalogue() {
  if (catalogueCache) return catalogueCache;
  let snapshot;
  try {
    snapshot = inventory.readSaveSkills(inventory.DEFAULT_SAVE);
  } catch (error) {
    snapshot = { owned: [], equipped: [], error: String(error.message || error) };
  }
  const ownedSet = new Set(snapshot.owned);
  const records = engine().engine.md.getAll('skills')
    .filter(record => record.shopTabId != null && record.price != null);
  const items = records
    .map(record => ({
      id: record.id,
      name: record['name-zh_cn'] || record.name,
      nameJa: record.name,
      tab: record.shopTabId,
      price: record.price,
      cost: record.cost,
      limitCount: record.limitCount,
      // Shop tab 4 is not equipment: ten 生命+20 entries that raise the SAVED life by 20 when
      // bought and do nothing at all inside a chapter (measured: [401,501,203,305] == maxLife
      // 50, same as [501,203,301,305]). The game's own eligibility filter agrees
      // (`eligibleSkills()` excludes `shopTabId === 4`), so the picker must not offer them.
      equippable: record.shopTabId !== inventory.UPGRADE_TAB_ID,
      // `isSecret` is the game's flag for the secret shop tab, which also holds the two glasses
      // and the three rings (504-506, 100 coins) -- NOT all of it is a cheat. The cheat tier is
      // exactly the 1-coin items 510-515 (510 clamps an objective to 1, 513 addLife 666 ...).
      secret: Boolean(record.isSecret),
      cheat: record.price === 1,
      glasses: inventory.GLASSES_IDS.includes(record.id),
      owned: ownedSet.has(record.id)
    }))
    .sort((a, b) => (a.tab - b.tab) || (a.id - b.id));

  const tabOf = id => {
    const record = engine().engine.md.get('skills', id);
    return record ? record.shopTabId : null;
  };
  const space = inventory.summarize(snapshot.owned, snapshot.equipped, tabOf,
    records.map(record => record.id));
  // Why "try every loadout" is not a plan: these are computed, not asserted. One game is up to
  // 45 s of search, so the space multiplied by that is the entire answer to "can't you just test
  // them all".
  const specsLoadouts = space.combinations.ownedWearingGlassesEither;
  const secondsPerGame = 45;
  const daysPerChapterSeed = specsLoadouts * secondsPerGame / 86400;
  const yearsForWholeGrid = specsLoadouts * 438 * secondsPerGame / 31557600;
  catalogueCache = {
    items,
    ownedCount: snapshot.owned.length,
    // shopCount counts EQUIPMENT, not the life upgrades: offering those as slots would be
    // offering something the game gives no in-chapter effect for.
    shopCount: items.filter(item => item.equippable).length,
    shopAllCount: items.length,
    ownedEquippableCount: space.ownedEquippableItems,
    ownedUpgradeCount: space.ownedUpgradeItems,
    upgradeIds: space.upgrades,
    equipped: snapshot.equipped,
    snapshot: 'example-inventory.json',
    space: {
      ...space,
      specsLoadouts,
      daysPerChapterSeed: Math.round(daysPerChapterSeed * 10) / 10,
      yearsForWholeGrid: Math.round(yearsForWholeGrid * 10) / 10
    },
    note: `示例清单包含 ${space.ownedEquippableItems} 件装备` +
      `（另有 ${space.ownedUpgradeItems} 件「生命+20」是永久升级，不占装备位）→ ` +
      `能组 ${space.combinations.ownedAnyFour} 种四件组合，其中戴透视眼镜 ${specsLoadouts} 种。` +
      `穷举不可行：${specsLoadouts} × ${secondsPerGame} 秒 ≈ ${Math.round(daysPerChapterSeed)} 天` +
      `（一章一个种子），整批 438 局约 ${Math.round(yearsForWholeGrid)} CPU 年。` +
      '所以这里做的是"试一套"，不是"搜遍全空间"',
    snapshotError: snapshot.error || null
  };
  return catalogueCache;
}

// ---- job queue -----------------------------------------------------------------------
let nextJobId = 1;
const jobs = new Map();
const queue = [];
let running = false;
const QUEUE_LIMIT = 12;

function startJob(request) {
  const id = String(nextJobId++);
  jobs.set(id, { id, status: 'queued', request, startedAt: null, finishedAt: null });
  queue.push(id);
  // Keep memory bounded: a long session should not accumulate thousands of finished jobs.
  if (jobs.size > 40) {
    for (const [key, job] of jobs) {
      if (job.status === 'done' || job.status === 'error') jobs.delete(key);
      if (jobs.size <= 30) break;
    }
  }
  pump();
  return id;
}

function pump() {
  if (running || !queue.length) return;
  const id = queue.shift();
  const job = jobs.get(id);
  if (!job) return pump();
  running = true;
  job.status = 'running';
  job.startedAt = Date.now();
  // Run on the next tick so the HTTP response for the POST is flushed first.
  setImmediate(() => {
    try {
      const { chapterId, seed, skills, life, mode } = job.request;
      const budget = MODES[mode] || MODES.trial;
      const adapter = createAdapter({ life, skills, seed });
      const started = Date.now();
      const result = play(adapter, chapterId, { life, skills, seed, ...budget });
      job.result = {
        mode, status: result.status, actions: result.actions, elapsedMs: Date.now() - started,
        // Echo the exact loadout: a verdict without its equipment is a number without its
        // conditions, which is the mistake this whole project keeps guarding against.
        skills: job.request.skills, glasses: Boolean(job.request.glasses),
        // Timers the run did NOT simulate, carried with the verdict for the same reason.
        realTime: job.request.realTime || null,
        turn: result.final.turn, life: result.final.life,
        objectives: (result.final.conds || []).map(c => ({ count: c.count, max: c.maxCount })),
        // Whether the trace ends in a real win is the only claim worth making; a plan that
        // merely looks good is not evidence.
        won: result.status === 'WIN',
        budget
      };
      job.status = 'done';
    } catch (error) {
      job.status = 'error';
      job.error = String(error.message || error).slice(0, 300);
    }
    job.finishedAt = Date.now();
    running = false;
    pump();
  });
}

// ---- HTTP ----------------------------------------------------------------------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store' });
  response.end(body);
}

function serveStatic(response, urlPath) {
  const relative = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  // Resolve and verify containment: a path like /../adapter.js must not escape public/.
  const target = path.resolve(PUBLIC_DIR, relative);
  if (!target.startsWith(path.resolve(PUBLIC_DIR) + path.sep)) {
    sendJson(response, 403, { error: 'forbidden' });
    return;
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    sendJson(response, 404, { error: 'not found' });
    return;
  }
  response.writeHead(200, { 'content-type': MIME[path.extname(target)] || 'application/octet-stream',
    'cache-control': 'no-store' });
  response.end(fs.readFileSync(target));
}

function parseSkillIds(raw) {
  if (raw == null) return null;
  const ids = String(raw).split(',').filter(Boolean).map(Number);
  if (!ids.length || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) return null;
  return ids;
}

async function readBody(request) {
  let text = '';
  for await (const chunk of request) {
    text += chunk;
    if (text.length > 1e5) throw new Error('body too large');
  }
  return text ? JSON.parse(text) : {};
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  try {
    if (url.pathname === '/api/skills') {
      // Everything the picker needs, including the honest size of the space it is picking from.
      return sendJson(response, 200, skillCatalogue());
    }
    if (url.pathname === '/api/meta') {
      // Lessons are returned separately: they ignore the equipped four, so listing them with
      // the chapters would invite advice that cannot exist.
      const split = advice.chapterList(engine());
      return sendJson(response, 200, {
        chapters: split.chapters,
        lessons: split.lessons,
        sets: Object.keys(advice.SET_INFO).map(alias => advice.describe(alias)),
        // Stated in the payload, not just in the docs: a client must not conflate a 6-second
        // trial with the certified 45-second measurement.
        modes: MODES,
        note: '73 正式章 + 16 教程关：教程关不使用装备位，没有"该穿哪套"这回事。' +
          '试跑 6 秒/步、认证 45 秒/步，同一套装备可能试跑失败而认证过关，结果必须连同模式一起读'
      });
    }
    if (url.pathname === '/api/advice') {
      const chapterId = Number(url.searchParams.get('chapter'));
      if (!Number.isSafeInteger(chapterId)) return sendJson(response, 400, { error: 'chapter 必须是整数' });
      const payload = advice.adviceFor(chapterId);
      payload.objectives = advice.objectivesFor(engine(), chapterId);
      // A lesson has no equipment slots, so running a loadout comparison on it would be a
      // measurement of something the game discards. Say so up front.
      payload.takesEquipment = require('../chapters').takesEquipment(engine(), chapterId);
      // Timers the offline engine does not run (Flare chapters). Stated next to the advice so a
      // "can clear" verdict is never shown without the wall-clock caveat it depends on.
      payload.realTime = advice.realTimeFor(engine().engine.md.get('chapters', chapterId));
      return sendJson(response, 200, payload);
    }
    if (url.pathname === '/api/solve' && request.method === 'POST') {
      const body = await readBody(request);
      const chapterId = Number(body.chapterId);
      const seed = Number(body.seed ?? 1);
      const life = Number(body.life ?? 50);
      const skills = parseSkillIds(body.skills) || advice.loadoutIds(body.alias || 'save');
      if (!Number.isSafeInteger(chapterId)) return sendJson(response, 400, { error: 'chapterId 必须是整数' });
      if (!Number.isSafeInteger(seed) || seed < 1) return sendJson(response, 400, { error: 'seed 必须是正整数' });
      if (!Number.isSafeInteger(life) || life < 1) return sendJson(response, 400, { error: 'life 必须是正整数' });
      // Only loadouts the game can actually equip: more than four slots would produce wins no
      // player can reproduce, which is the single most misleading thing this project has done.
      if (skills.length !== 4) return sendJson(response, 400, { error: '装备必须是 4 件' });
      // Four DIFFERENT items: the shop sells one copy of each, and a repeated id would make the
      // engine run a loadout the player cannot actually build.
      if (new Set(skills).size !== skills.length) {
        return sendJson(response, 400, { error: '装备里有重复道具' });
      }
      if (skills.some(id => !engine().engine.md.get('skills', id))) {
        return sendJson(response, 400, { error: '装备里有不存在的道具' });
      }
      if (queue.length >= QUEUE_LIMIT) return sendJson(response, 429, { error: '队列已满，稍后再试' });
      const mode = body.mode === 'certified' ? 'certified' : 'trial';
      // The two facts a result cannot be read without: whether the specs are on (the achievement
      // requires them) and whether the pick includes a secret/cheat item (510-515). Both are
      // stated in the response, not left to the client to infer.
      const glassesOn = skills.some(skillId => inventory.GLASSES_IDS.includes(skillId));
      const catalogue = skillCatalogue();
      const ownedIds = new Set(catalogue.items.filter(item => item.owned).map(item => item.id));
      const notOwned = skills.filter(skillId => !ownedIds.has(skillId));
      // 401-410 ("生命+20") are permanent saved-life upgrades, not equipment. The engine accepts
      // them in skillIds but they do nothing in a chapter, so a loadout containing one is a
      // loadout with a wasted slot. Say that rather than let the result imply otherwise.
      const upgradesInSlots = skills.filter(skillId =>
        catalogue.items.find(item => item.id === skillId && !item.equippable));
      const secret = skills.filter(skillId => catalogue.items.find(item => item.id === skillId)?.cheat);
      const notes = [mode === 'certified'
        ? '认证口径：与文档里的数字同条件（45 秒/步），单局最长约 90 秒'
        : '试跑口径：6 秒/步，用来快速验证，不等于认证结果'];
      if (!glassesOn) notes.push('这套没戴透视眼镜（501/503）：赢了也不算成就');
      // A tutorial lesson clears the equipped four in the engine, so any result there is
      // independent of this pick. Saying so is the only way the player can read the verdict.
      if (!require('../chapters').takesEquipment(engine(), chapterId)) {
        notes.push('教程关不使用装备位：这一局的结果与所选装备无关');
      }
      if (notOwned.length) notes.push(`示例清单未包含 ${notOwned.map(id => catalogue.items.find(item => item.id === id)?.name ?? id).join('、')}`);
      if (upgradesInSlots.length) {
        notes.push(`${upgradesInSlots.join(',')} 是「生命+20」永久升级，不是装备：它不提供章节内效果，` +
          '放进槽位等于少一件');
      }
      if (secret.length) notes.push(`含作弊道具 ${secret.join(',')}：这是作弊口径，不能当作求解器上限`);
      // A verdict on a Flare chapter is measured with the clock stopped. Without this line the
      // page would present a WIN that the player cannot necessarily reach by thinking slowly.
      const realTime = advice.realTimeFor(engine().engine.md.get('chapters', chapterId));
      if (realTime) {
        notes.push(`实时灼烧每 ${realTime.intervalMs}ms 掉一次血：本结果是"思考不花时间"的口径，` +
          '不是实时对战的条件');
      }
      const id = startJob({ chapterId, seed, life, skills, mode, glasses: glassesOn,
        realTime: realTime ? { kind: realTime.kind, intervalMs: realTime.intervalMs } : null });
      return sendJson(response, 202, { id, mode, skills, glasses: glassesOn,
        realTime: realTime ? { kind: realTime.kind, intervalMs: realTime.intervalMs } : null,
        budget: MODES[mode], note: notes.join('；') });
    }
    if (url.pathname.startsWith('/api/solve/')) {
      const id = url.pathname.slice('/api/solve/'.length);
      const job = jobs.get(id);
      if (!job) return sendJson(response, 404, { error: '没有这个任务' });
      return sendJson(response, 200, { id: job.id, status: job.status,
        result: job.result || null, error: job.error || null,
        queuedAhead: queue.indexOf(id) });
    }
    if (url.pathname === '/api/health') {
      return sendJson(response, 200, { ok: true, port: server.address() ? server.address().port : PORT,
        queue: queue.length, running });
    }
    if (request.method === 'GET') return serveStatic(response, url.pathname);
    return sendJson(response, 405, { error: 'method not allowed' });
  } catch (error) {
    sendJson(response, 500, { error: String(error.message || error).slice(0, 300) });
  }
});

// One bind attempt, as a promise. A failed listen leaves the server reusable (the handle is
// closed on the error event), which is what makes the fallback chain possible at all.
function listen(targetServer, port) {
  return new Promise((resolve, reject) => {
    const onError = error => { targetServer.removeListener('listening', onListening); reject(error); };
    const onListening = () => { targetServer.removeListener('error', onError); resolve(targetServer.address().port); };
    targetServer.once('error', onError);
    targetServer.once('listening', onListening);
    targetServer.listen(port, '127.0.0.1');
  });
}

// Walk the candidate list and report which port won. `targetServer` is a parameter so a test can
// pin the retry behaviour on a throwaway server instead of disturbing the shared one.
async function listenWithFallback(candidates = null, targetServer = server) {
  const explicit = process.env.QX_PORT ? Number(process.env.QX_PORT) : null;
  const ports = candidates || (explicit ? [explicit] : PORT_CANDIDATES);
  const failures = [];
  for (const port of ports) {
    try {
      return { port: await listen(targetServer, port), attempted: port, failures };
    } catch (error) {
      failures.push({ port, code: error.code || 'ERROR' });
      // An explicitly requested port is a statement of intent: do not silently move elsewhere.
      if (explicit && !candidates) break;
    }
  }
  const error = new Error('没有可用端口：' + failures.map(f => `${f.port} ${f.code}`).join('、') +
    '。若端口被 Windows 保留（EACCES），查 `netsh interface ipv4 show excludedportrange ' +
    'protocol=tcp`，然后用 QX_PORT=<其它端口> node web/server.js 指定一个不在区间内的端口。');
  error.failures = failures;
  throw error;
}

// Only bind when run directly: a test needs to listen on an ephemeral port itself (port 0),
// and an unconditional listen here would make the module impossible to import without also
// grabbing a fixed port and blocking the test on a server it never asked for.
if (require.main === module) {
  listenWithFallback().then(result => {
    // Print the exact URL: the user needs to know what to open, and guessing the port has bitten
    // this project before. If a fallback was used, say why instead of letting the docs disagree.
    process.stdout.write(`Queens X advisor running at http://127.0.0.1:${result.port}/\n`);
    if (result.failures.length) {
      process.stdout.write(`(端口 ${result.failures.map(f => `${f.port}:${f.code}`).join('、')} 不可用，` +
        `已改用 ${result.port}；想固定端口就 QX_PORT=<端口> node web/server.js)\n`);
    }
  }).catch(error => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
}

module.exports = { server, startJob, jobs, MODES, advice, listenWithFallback, PORT_CANDIDATES };
