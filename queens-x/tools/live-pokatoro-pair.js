'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect, main } = require('../live');
const { dataDir } = require('../config');

const profiles = [
  { name: '摊牌分差优先', margin: true, equipment: ['抽牌II', '图书馆', '重抽', '烈焰'] },
  { name: '关卡目标优先', margin: false, equipment: ['抽牌II', '图书馆', '重抽', '滚雪球'] }
];
const stages = [1505, 1506];
const earlyStages = [1503, 1504];
const retryLimit = 8;

function trialFieldEffect(chapterId) {
  if (Number.isInteger(chapterId) && chapterId >= 1401 && chapterId <= 1406) return 14;
  if (chapterId === 1501 || chapterId === 1502) return 15;
  if (earlyStages.includes(chapterId) || stages.includes(chapterId)) return 151;
  throw new Error('Unsupported live trial');
}

async function menuCommand(command, argument) {
  const scene = () => window.__qxBridge.status().scene;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const find = method => {
    const visited = new Set();
    function visit(node) {
      if (!node || visited.has(node)) return null;
      visited.add(node);
      if (Array.isArray(node)) {
        for (const child of node) {
          const found = visit(child);
          if (found) return found;
        }
        return null;
      }
      const instance = node.component || (node.proxy ? node : null);
      if (typeof instance?.proxy?.[method] === 'function') return instance.proxy;
      return visit(instance?.subTree) || visit(node.children);
    }
    const component = visit(document.querySelector('#window')._vnode);
    if (!component) throw Error(`Missing ${method} in ${scene()}`);
    return component;
  };
  const requireScene = expected => {
    if (scene() !== expected) throw Error(`Expected ${expected}, found ${scene()}`);
  };
  if (command === 'settlement') {
    requireScene('inGame');
    const state = window.__qxBridge.publicSnapshot();
    if (!state.result) throw Error('Cannot leave unfinished battle');
    const dialog = find('saveQuestResult');
    const title = dialog.$el.querySelector('.title')?.innerText;
    if (!title || !title.includes(dialog.formatChapterName)) throw Error('No result title');
    const receipt = { title, chapterId: state.chapterId, result: state.result,
      turn: state.turn, life: state.player.life, focusUsed: state.focusBreakUsed,
      remaining: state.breakConditions, equipment: dialog.$el.querySelector('.equipments')?.innerText };
    if (argument === 'leave') {
      if (dialog.isPuzzleLesson) dialog.backToPuzzleLesson();
      else dialog.backToMenu();
      await wait(850);
      requireScene(dialog.isPuzzleLesson ? 'puzzleLesson' : dialog.isEclairChapter ? 'eclairDetail' : 'menu');
    }
    return receipt;
  }
  if (scene() === 'title') {
    find('loadMenu').loadMenu();
    await wait(900);
  }
  if (command === 'home') {
    if (scene() === 'puzzleLesson') { find('loadPuzzleLessonCategories').loadMenu(); await wait(600); }
    if (scene() === 'eclairDetail') { find('reloadSavedState').backToMenu(); await wait(600); }
    requireScene('menu');
    const menu = find('loadEquipment');
    if (menu.selectedCharacterId) { menu.closeCharacterDetail(); await wait(350); }
    if (typeof argument === 'boolean' && menu.isExtraMode !== argument) {
      if (!menu.isExtraUnlocked) throw Error('Extra mode unavailable');
      menu.toggleExtraMode(); await wait(350);
    }
    return { extra: menu.isExtraMode };
  }
  if (command === 'inventory' || command === 'equip' || command === 'equipHard' || command === 'restore' || command === 'ordinary') {
    if (scene() === 'menu') {
      find('loadEquipment').loadEquipment();
      await wait(600);
    }
    requireScene('equipment');
    const equipment = find('tryEquipSkill');
    const panel = find('isOwned');
    const list = () => ({ names: equipment.currentSkills.map(skill => skill.name),
      ids: equipment.currentSkills.map(skill => skill.id), life: equipment.displayLife });
    if (command === 'inventory') return list();
    const owned = [1, 2, 3, 5, 6].flatMap(tab => panel.skills(tab)).filter(skill => panel.isOwned(skill));
    if (command === 'ordinary') return owned.filter(skill => !skill.isHard).map(s => s.name);
    const skills = argument.map(name => owned.find(skill => skill.name === name));
    if (skills.length > equipment.equipSlotLimit || new Set(argument).size !== argument.length ||
        skills.some(skill => !skill || (command === 'equip' && skill.isHard))) throw Error('Invalid equipment');
    if (command === 'equipHard' && (skills.length !== 4 || skills.filter(s=>s.isHard).length !== 1 ||
        !skills[0].isHard || ![501,503].includes(skills[0].id) || skills.some(s=>s.isSecret || s.isMischief))) {
      throw Error('Expected one owned difficulty item followed by three ordinary skills');
    }
    for (const skill of [...equipment.currentSkills]) equipment.unequipSkill(skill);
    for (const skill of skills) {
      panel.selectTab(skill.shopTabId);
      await equipment.$nextTick();
      if (!panel.currentSkills.some(item => item.id === skill.id) || panel.isDisabled(skill)) {
        throw Error(`Cannot equip ${skill.name}`);
      }
      panel.selectSkill(skill);
    }
    await equipment.$nextTick();
    const actual = list();
    if (JSON.stringify(actual.names) !== JSON.stringify(argument)) throw Error('Equipment mismatch');
    equipment.loadMenu();
    await wait(850);
    requireScene('menu');
    return actual;
  }
  if (command === 'select') {
    if (argument >= 10000) {
      if (scene() === 'menu') { find('loadEquipment').loadPuzzleLesson(); await wait(750); }
      requireScene('puzzleLesson');
      const lessons = find('loadPuzzleLessonCategories');
      const chapter = Object.values(lessons.puzzleLessonChapterMap).flat().find(c => c.id === argument);
      if (!chapter) throw Error('Lesson unavailable');
      return { title: `P${chapter.puzzleLessonCategory}-${chapter.puzzleLessonOrder}. ${chapter.name}`,
        chapterId: argument, counters: { ...lessons.clearedChapterMap[argument] } };
    }
    if (argument >= 3101 && argument <= 3201) {
      if (scene() === 'menu') {
        const menu = find('loadEquipment');
        if (!menu.showEclairEnter) throw Error('Eclair unavailable');
        menu.loadEclairDetail(); await wait(750);
        if (menu.store.dialog.skit.show) { find('markSkitRead').close('close'); await wait(450); }
      }
      requireScene('eclairDetail');
    } else {
      requireScene('menu');
      const menu = find('loadEquipment');
      const characterId = Math.trunc(argument / 100);
      if ((characterId >= 51) !== menu.isExtraMode) {
        if (!menu.isExtraUnlocked) throw Error('Extra mode unavailable');
        menu.toggleExtraMode(); await wait(450);
      }
      if (!menu.characters.some(c => c.id === characterId)) throw Error('Character unavailable');
      if (menu.selectedCharacterId !== characterId) { menu.selectCharacter(characterId); await wait(1000); }
    }
    const detail = find('canStartChapter');
    const chapter = detail.chapters.find(item => item.id === argument);
    if (!chapter || !detail.canStartChapter(chapter)) throw Error('Chapter unavailable');
    detail.selectChapter(chapter);
    await detail.$nextTick();
    return { title: detail.selectedChapterTitle, chapterId: detail.selectedChapterId,
      counters: { ...detail.chapterClearStateMap[argument] } };
  }
  if (command === 'start') {
    if (argument >= 10000) {
      requireScene('puzzleLesson');
      const lessons = find('loadPuzzleLessonCategories');
      const chapter = Object.values(lessons.puzzleLessonChapterMap).flat().find(c => c.id === argument);
      if (!chapter) throw Error('Lesson unavailable');
      lessons.showSkit(chapter);
      await wait(500);
      const skit = find('markSkitRead');
      if (skit.skitId !== chapter.puzzleLessonSkitId) throw Error('Wrong lesson');
      skit.close('proceed');
    } else {
      requireScene(argument >= 3101 && argument <= 3201 ? 'eclairDetail' : 'menu');
      const detail = find('canStartChapter');
      if (detail.selectedChapterId !== argument || !detail.canStartChapter(detail.selectedChapter)) {
        throw Error('Chapter changed');
      }
      detail.startChapter();
      await wait(300);
      if (scene() === 'menu' && detail.isShowingFirstPrologue && detail.store.dialog.skit.show) {
        find('markSkitRead').close('proceed');
      }
    }
    await wait(950);
    requireScene('inGame');
    const battle = find('startGame');
    const before = window.__qxBridge.publicSnapshot();
    if (before.chapterId !== argument || before.phase !== 'unstarted') throw Error('Not a fresh battle');
    battle.startGame();
    await wait(650);
    return window.__qxBridge.publicSnapshot();
  }
  throw Error('Unknown menu command');
}

function menu(cdp, command, argument = null) {
  return cdp.evaluate(`(${menuCommand.toString()})(${JSON.stringify(command)},${JSON.stringify(argument)})`);
}

function nextGame(results, chapters = stages) {
  const clears = results.filter(row => row.result === 'WIN').length;
  const retries = results.length - new Set(results.map(row => row.chapterId)).size;
  const chapterId = chapters[clears];
  if (!chapterId) return null;
  const prior = results.filter(row => row.chapterId === chapterId).length;
  if (prior && retries >= retryLimit) return null;
  return { chapterId, profile: profiles[(clears + prior) % profiles.length],
    attempt: prior + 1, retries: retries + Number(prior > 0) };
}

async function playOne(cdp, game, equipment, record, { benchmarkBaseline = false } = {}) {
  const { chapterId, profile } = game;
  const fieldEffect = trialFieldEffect(chapterId);
  const selected = await menu(cdp, 'select', chapterId);
  assert.equal(selected.chapterId, chapterId);
  record({ type: 'selected', ...game, selected, equipment });
  const opening = await menu(cdp, 'start', chapterId);
  record({ type: 'opening', opening });
  assert.equal(opening.chapterId, chapterId);
  assert.equal(opening.fieldEffectId, fieldEffect);
  assert.equal(opening.result, null);
  assert.equal(opening.totalCardCount, 0);
  assert.deepEqual(opening.player.skillIds, equipment.ids);
  assert.equal(opening.player.life, equipment.life);
  assert.deepEqual(equipment.names, profile.equipment);
  console.log(selected.title, profile.name, equipment.names, opening.player.life, opening.breakConditions);
  const showdownFlags = fieldEffect === 151 ? [
    '--fe151-margin-first', String(profile.margin), '--fe151-objective-first', String(!profile.margin),
    '--fe151-horizon', '12', '--fe151-life-slack', '12', '--fe151-sequence-search', 'true',
    '--fe151-sequence-depth', '12', '--fe151-sequence-beam', '2', '--fe151-sequence-budget', '2048',
    '--fe151-positive-margin-veto', 'true'] : [];
  const cpuStart = process.cpuUsage();
  const run = await main(['fair-auto', '--chapter', String(chapterId), '--worlds', '4', '--seed', '5351280',
    '--max-attempts', '1', '--require-new-game', 'true', '--allow-focus', 'false', '--progress', 'true',
    '--max-actions', '400', '--budget', '1200000', '--delay', '240', ...showdownFlags], { benchmarkBaseline });
  const cpu = process.cpuUsage(cpuStart);
  run.solverCpuMs = (cpu.user + cpu.system) / 1000;
  run.processPeakRssKiB = process.resourceUsage().maxRSS;
  record({ type: 'solver', ...run });
  assert.ok(['WIN', 'LOSE'].includes(run.result));
  const rows = fs.readFileSync(run.log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const steps = rows.filter(row => row.type === 'step');
  assert.equal(run.attempts, 1);
  assert.ok(steps.length > 0 && run.actions === steps.length);
  assert.ok(steps.every(row => row.dispatch.dispatched && row.recommendation.action.kind !== 'focus'));
  const evaluations = steps.reduce((sum, row) => sum + row.recommendation.transitionEvaluations, 0);
  await new Promise(resolve => setTimeout(resolve, 1500));
  const receipt = await menu(cdp, 'settlement');
  assert.equal(receipt.chapterId, chapterId);
  assert.equal(receipt.result.toUpperCase(), run.result);
  assert.equal(receipt.focusUsed, false);
  const result = { ...game, ...run, evaluations, receipt };
  record({ type: 'settled', ...result });
  console.log(JSON.stringify(result));
  await menu(cdp, 'settlement', 'leave');
  const after = await menu(cdp, 'select', chapterId);
  record({ type: 'counters', before: selected, after });
  assert.equal(after.counters.try, selected.counters.try + 1);
  assert.equal(after.counters[receipt.result], selected.counters[receipt.result] + 1);
  return result;
}

function readSession(file) {
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const session = rows[0];
  assert.equal(session.type, 'session');
  const chapters = session.chapters;
  assert.ok([stages, earlyStages].some(pair => JSON.stringify(pair) === JSON.stringify(chapters)));
  assert.equal(session.maxRetries, retryLimit);
  const results = [];
  for (const row of rows.filter(item => item.type === 'settled')) {
    const expected = nextGame(results, chapters);
    assert.ok(expected);
    assert.equal(row.chapterId, expected.chapterId);
    assert.equal(row.attempt, expected.attempt);
    assert.equal(row.retries, expected.retries);
    assert.ok(['WIN', 'LOSE'].includes(row.result));
    results.push(row);
  }
  assert.equal(rows.filter(row => row.type === 'selected').length, results.length);
  const counts = rows.filter(row => row.type === 'counters');
  assert.equal(counts.length, results.length);
  for (const [index, row] of counts.entries()) {
    const key = results[index].result.toLowerCase();
    assert.equal(row.before.chapterId, results[index].chapterId);
    assert.equal(row.after.chapterId, results[index].chapterId);
    assert.equal(row.after.counters.try, row.before.counters.try + 1);
    assert.equal(row.after.counters[key], row.before.counters[key] + 1);
  }
  if (!['session', 'counters'].includes(rows.at(-1).type)) throw Error('Session already closed or incomplete');
  return { original: session.original, results, chapters };
}

async function runSeries(resumeFile, requested = stages) {
  const cdp = await connect();
  const file = resumeFile || path.join(dataDir,
    `live-pokatoro-pair-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  const record = row => fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
  console.log(file);
  try {
    if (!resumeFile) {
      const original = await menu(cdp, 'inventory');
      record({ type: 'session', original, chapters: requested, maxRetries: retryLimit });
    }
    const { original, results, chapters } = readSession(file);
    for (let game = nextGame(results, chapters); game; game = nextGame(results, chapters)) {
      const equipment = await menu(cdp, 'equip', game.profile.equipment);
      results.push(await playOne(cdp, game, equipment, record));
    }
    const restored = await menu(cdp, 'restore', original.names);
    assert.deepEqual(restored, original);
    const summary = { type: 'finished', clears: results.filter(row => row.result === 'WIN').length,
      retries: results.at(-1).retries, games: results.length, restored };
    record(summary);
    console.log(JSON.stringify(summary));
  } finally {
    cdp.close();
  }
}

module.exports = { menu, profiles, stages, earlyStages, trialFieldEffect, playOne, nextGame, readSession, runSeries };
if (require.main === module) (process.argv[2] === '--early'
  ? runSeries(null, earlyStages) : runSeries(process.argv[2])).catch(error => {
  console.error(error.stack);
  process.exitCode = 1;
});
