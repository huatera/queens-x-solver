'use strict';

// What the web UI shows, and the only place the advice is authored.
//
// WHY A MODULE AND NOT FRONT-END CONSTANTS: the numbers behind this advice were expensive to
// measure, and twice in this project a hard-coded table drifted from the measurement it came
// from (the loadout table claimed 9-of-10 chapters, the fresh-seed table claimed 58/60). If the
// UI carried its own copy, nothing would catch the drift. Here the sets come from
// audit-per-chapter's SETS, the chains are asserted against the measured seed results in
// test-web.js, and the UI only renders what this returns.
const { SETS } = require('./audit-per-chapter');
const chapters = require('./chapters');

// Counts in player-facing text are DERIVED, never typed. Two of this project's drifted tables
// started as hand-written numbers in prose ("9 of 10 chapters", "58/60 fresh seeds presented as
// permanent"). `draw` is the fallback head for every chapter that needs a change, so the blurb's
// claim about it is computed from the verified plan -- if the plan changes, the text follows.
function drawCoverage() {
  const { PLAN } = require('./verify-achievement');
  let games = 0;
  const chaptersWithADrawWin = new Set();
  for (const [chapterId, bySeed] of Object.entries(PLAN)) {
    for (const alias of Object.values(bySeed)) {
      if (alias !== 'draw') continue;
      games += 1;
      chaptersWithADrawWin.add(chapterId);
    }
  }
  return { games, chapters: chaptersWithADrawWin.size };
}

const DRAW_COVERAGE = drawCoverage();

// Human-readable identity for the loadouts the UI offers. Ids are NOT duplicated here: they
// always come from SETS, so there is exactly one definition of each loadout in the project.
const SET_INFO = {
  save: { name: '基准装备', short: '默认', blurb: '透视眼镜·命 + 烈焰 + 压平 + 吸收' },
  draw: { name: '抽牌引擎', short: '主力', blurb:
    '抽 2 / 抽到 5 张 / 弃牌重抽 —— 吞吐向；' +
    `${DRAW_COVERAGE.games} 个需换装的对局里用它，` +
    `${DRAW_COVERAGE.chapters} 个需换装的章每章都有它赢的局` },
  draw2: { name: '抽牌·雪球', short: '吞吐', blurb: '把「抽到 5 张」换成雪球，堆手牌上限更高' },
  tri: { name: '三色', short: '连击', blurb: 'トリコロ + 抽牌：靠花色连击推进' },
  magic: { name: '小魔法', short: '控场', blurb: '无限次角色技能 + 抽牌' },
  monostack: { name: '单调·堆叠', short: '连击极限', blurb: '单调化 + 抽 1 + 堆叠：专门用来把单回合牌数推过 45' },
  monosnow: { name: '单调·雪球', short: '连击极限', blurb: '单调化 + 抽 1 + 雪球：同上，换一种堆法' },
  mirror: { name: '镜像', short: '备选', blurb: '镜像 + 单调化 + 库：换一批牌型' },
  stealDraw: { name: '夺取·抽牌', short: '扑克', blurb:
    '夺取（10 MP、无限次）把敌人手里一张牌拿到自己手上 + 抽牌引擎。扑克摊牌比的是双方手牌，' +
    '所以它同时削弱对手、强化自己；实测扑克章平均回合 5.81→3.83、墙钟 7.5 s→3.5 s，且零 W→L' },
  stealA: { name: '夺取·压制', short: '3201', blurb:
    '夺取 + 压平 + 吸收在超越光速的六个离线种子中全胜，包括基准装备会输的种子 3。' +
    '夺取+抽牌的版本在固定扩展数下反而输 #1/#2/#4/#6，所以这两件搭配不能换成抽牌' }
};

// Per-chapter fallback chain, in the order to try. Derived from measurement, not taste:
//   seeds 1-6, the 10 chapters the save loadout fails  -> data/mp.json winners
//   5206#3                                              -> magic (measured separately)
//   fresh seeds 7-12, the three games the shortlist missed -> monostack / monosnow / mirror
// Chapters absent from this table are never known to need a change, so they use `save`.
const CHAPTER_CHAINS = {
  1306: ['draw', 'draw2'],
  1401: ['draw'],
  1402: ['draw'],
  1403: ['draw'],
  1404: ['draw', 'draw2'],
  1405: ['draw'],
  1406: ['draw'],
  // 3201: steal+kills wins all six seeds at the certified budget (8-9 turns, <=24 s each),
  // including seed 3 where the save loadout loses. `draw` stays as the fallback; steal+draw loses
  // seeds 1/2/4/6 in the fixed-cap protocol, so it is not a substitute for this pairing.
  3201: ['stealA', 'draw'],
  // 5205: the coverage sweep (9 sets x seeds 1-6, clock-free) found exactly one set that clears
  // ALL six seeds: `tri`. draw only covers #2/#4. Certified re-check of `tri`: 6/6 WIN, identical
  // life/turn to the clock-free cells. draw2/monosnow kept as fallbacks (they cover 4 and 3 seeds).
  5205: ['tri', 'draw2', 'monostack', 'monosnow'],
  // 5206: `magic` covers all six seeds at the certified budget (#1..6 all WIN; #3 is the seed the
  // earlier chain needed a special set for). `draw2` covers #2/#4/#5/#6; `mirror` stays for fresh
  // seeds (5206#7 is only cleared by it, per FRESH_PLAN).
  5206: ['magic', 'draw2', 'mirror'],
  // Player hint ("poker chapters should take 奪取"), then measured at the certified budget on
  // seeds 1-6: all 36 poker games win with both sets (0 W->L), and stealDraw is consistently
  // faster (avg turn 5.81 -> 3.83, avg wall 7.5 s -> 3.5 s), with more life exactly where the
  // save loadout won fragilely (1503#2 8, 1506#1 12, 1506#4 15 -> 50).
  //
  // 3106 (最終試練): also 6/6 both win, no W->L; stealDraw averages more life (28.7 vs 23) and
  // fewer turns (6.0 vs 7.7). Recommended first.
  //
  // 3201 is NOT in this list on purpose: seed 1 is WIN with `save` and LOSE with `stealDraw`.
  // One regression is enough to keep the default.
  1501: ['stealDraw', 'save'],
  1502: ['stealDraw', 'save'],
  1503: ['stealDraw', 'save'],
  1504: ['stealDraw', 'save'],
  1505: ['stealDraw', 'save'],
  1506: ['stealDraw', 'save'],
  3106: ['stealDraw', 'save'],
  3102: ['draw2', 'save'],
  // Optional magic speed alternatives from the complete cap-only sweep of the frozen original
  // 56-default-chapter set: save and magic are 6/6; magic is faster in >=5/6 and has at least as
  // many life wins as losses. Remaining life can still trade off; never required.
  1102: ['magic', 'save'],
  1205: ['magic', 'save'],
  1303: ['magic', 'save'],
  5102: ['magic', 'save'],
  5106: ['magic', 'save'],
  5503: ['magic', 'save']
};

// Chapters where SAVE wins every measured seed, but another set is faster in the tested cells.
// The poker/3106 cases are certified-budget comparisons; the six draw2 cases are cap-only
// comparisons on seeds 1-6 and remain optional because life can trade off. Kept separate from
// required changes so `needsChange` strictly means the default loses in measured games.
const CHAPTER_FASTER = {
  1501: 'stealDraw', 1502: 'stealDraw', 1503: 'stealDraw',
  1504: 'stealDraw', 1505: 'stealDraw', 1506: 'stealDraw',
  3106: 'stealDraw',
  1102: 'magic', 1205: 'magic', 1303: 'magic',
  3102: 'draw2', 5102: 'magic', 5106: 'magic', 5503: 'magic'
};

// Objective families, so the UI can explain WHY a chapter needs a different loadout.
const OBJECTIVE_LABELS = {
  currentCombo: '连击进度（三角数累积，1000 需要单回合 45 张牌）',
  currentBoardSum: '场上数值总和（把大数字打到场上）',
  totalCardCount: '累计出牌数',
  card: '打出指定数量的牌',
  comboExact: '必须正好 N 连击（多一张就崩）',
  comboEveryTime: '每回合都要达成连击',
  currentLife: '保住生命',
  invincible: '一段时间不受伤害',
  sephyRuleViolation: '故意违规',
  currentMp: 'MP 达到目标',
  currentMpIsExact: 'MP 正好等于目标',
  sameNumber: '相邻同数字',
  diffOne: '相邻差 1',
  cardNumberIs: '打出特定数字的牌',
  burnCard: '烧掉指定牌',
  holdingSpecialCard: '手里留着特定牌'
};

const DEFAULT_CHAIN = ['save'];

// Real-time mechanics the offline engine does NOT simulate. The solver applies actions to a
// state; the real game also runs timers. For field effect 51 (Flare) the game calls
// `controller.tick()` every `fieldEffectParams[0]` ms while the player is on their turn, and the
// player loses life equal to the number of triangle-option cards in hand (life floors at 1).
// All six Flare chapters have enemy skill 908 クレアシオン, whose buff forbids playing any card
// while life is 1 -- so once the flare has drained you, the only legal action is end turn.
//
// That means a solver verdict on these chapters is "you win if thinking is free", which is NOT
// the same claim as "you win". The advisor has to say this next to the advice.
function realTimeFor(chapter) {
  if (!chapter || chapter.fieldEffectId !== 51) return null;
  const intervalMs = chapter.fieldEffectParams?.[0] ?? null;
  return {
    kind: 'flare',
    intervalMs,
    // Damage is counted, not guessed: module.triangleCountInHand(state).
    damage: '手牌里被烧成 triangle 的牌数',
    note: `实时灼烧：你在自己的回合里每 ${intervalMs} 毫秒按手牌中 triangle 牌的数量掉血（生命最低 1）。` +
      '离线求解不模拟这个时钟，所以这里的"能过"等于"思考不花时间也能过"；' +
      '生命被烧到 1 且敌人已施加「创生」时，你打不出任何牌，只能结束回合。'
  };
}

// Tutorial lesson ids, derived from the chapter table through the shared classifier rather than
// typed here: a hard-coded list is exactly how the 39-vs-48 inventory error happened.
let lessonIdsCache = null;
function lessonIds() {
  if (!lessonIdsCache) {
    const { createAdapter } = require('./adapter');
    lessonIdsCache = new Set(chapters.lessons(createAdapter({ seed: 1 })).map(c => c.id));
  }
  return lessonIdsCache;
}

function loadoutIds(alias) {
  const ids = SETS[alias];
  if (!ids) throw new Error(`unknown loadout "${alias}"`);
  return ids;
}

function describe(alias) {
  const info = SET_INFO[alias];
  return {
    alias,
    name: info ? info.name : alias,
    short: info ? info.short : '',
    blurb: info ? info.blurb : '',
    ids: loadoutIds(alias)
  };
}

// The advice for one chapter: which set to try first, and the ordered fallback chain.
function adviceFor(chapterId) {
  const chain = CHAPTER_CHAINS[chapterId] || DEFAULT_CHAIN;
  const warnings = [];
  // Tutorial lessons have no equipment slots at all, so any loadout advice for them is
  // meaningless -- say so instead of recommending a set that the game will silently ignore.
  if (lessonIds().has(Number(chapterId))) {
    return {
      chapterId: Number(chapterId),
      isLesson: true,
      needsChange: false,
      recommended: null,
      chain: [],
      warnings: ['这是教程关：它不使用 4 个装备位（引擎会把技能清空），所以没有"该穿哪套"这回事']
    };
  }
  // Invariants the whole achievement depends on. Asserting them at the point of display means
  // the UI can never recommend a loadout that does not wear the specs or does not fit in four
  // slots -- the two ways a recommendation would be silently unusable in the real game.
  for (const alias of chain) {
    const ids = loadoutIds(alias);
    if (ids.length !== 4) warnings.push(`${alias} 有 ${ids.length} 个道具，游戏只能装 4 个`);
    if (!ids.includes(501)) warnings.push(`${alias} 没戴透视眼镜，过了也不算成就`);
  }
  const isFaster = Boolean(CHAPTER_FASTER[chapterId]);
  const needsChange = chain[0] !== 'save' && !isFaster;
  const recommendationKind = needsChange ? 'required-alternative'
    : (isFaster ? 'faster-alternative' : 'measured-default');
  const evidenceNote = needsChange
    ? '基准装备在这个关卡有败局。备选按实测覆盖排列。'
    : (isFaster
      ? '基准装备在已测种子可过。这套在对照中更快或余量更高。'
      : '先试基准装备。此处只比较了部分组合。');
  return {
    chapterId: Number(chapterId),
    isLesson: false,
    needsChange,
    fasterAlternative: isFaster,
    recommendationKind,
    evidenceNote,
    recommended: describe(chain[0]),
    chain: chain.map(describe),
    warnings
  };
}

// Chapter list for the picker. Objectives come from the engine, so the UI never invents them.
// Tutorial lessons are listed SEPARATELY: they ignore the equipped four, so showing them next to
// the chapters would invite the reader to look for loadout advice that cannot exist.
function chapterList(adapter) {
  const { stages, label } = require('./stages');
  const names = new Map(stages.map(s => [s.chapter, label(s)]));
  const all = chapters.allUnits(adapter)
    .map(chapter => ({ id: chapter.id, name: names.get(chapter.id) || chapter['name-zh_cn'] || chapter.name }))
    .sort((a, b) => a.id - b.id);
  const split = { chapters: [], lessons: [] };
  for (const entry of all) {
    (chapters.takesEquipment(adapter, entry.id) ? split.chapters : split.lessons).push(entry);
  }
  return split;
}

// Objective breakdown for one chapter, read from a real initial state rather than from
// masterdata guesses: the break conditions are constructed per game, and that is what the
// player actually faces.
function objectivesFor(adapter, chapterId) {
  const node = adapter.initial(chapterId, { life: 50, skills: SETS.save, seed: 1 });
  return node.state.enemy.breakConditions.map(condition => {
    const type = condition.type || condition.constructor?.name || 'unknown';
    return { type, label: OBJECTIVE_LABELS[type] || type,
      target: condition.maxCount, count: condition.count };
  });
}

module.exports = {
  SET_INFO, CHAPTER_CHAINS, OBJECTIVE_LABELS, DEFAULT_CHAIN,
  loadoutIds, describe, adviceFor, chapterList, objectivesFor, realTimeFor
};
