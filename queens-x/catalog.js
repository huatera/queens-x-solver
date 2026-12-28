'use strict';

const { createEngine } = require('./engine');

const offlineDefaults = Object.freeze({
  profile: 'fresh-offline-profile',
  playerLife: 50,
  playerSkillIds: Object.freeze([]),
  readsCurrentPlayerSave: false,
});

function localized(record, field = 'name') {
  return record?.[`${field}-zh_cn`] || record?.[`${field}-en_us`] || record?.[field] || null;
}

function listChapters(md, { kind, id, fieldEffectId } = {}) {
  const conditionsByChapter = new Map();
  for (const condition of md.getAll('chapterBreakConditions')) {
    const list = conditionsByChapter.get(condition.chapterId) ?? [];
    list.push(condition);
    conditionsByChapter.set(condition.chapterId, list);
  }
  return md.getAll('chapters').filter(chapter => {
    const chapterKind = chapter.puzzleLessonCategory == null ? 'normal' : 'puzzle';
    return (kind == null || kind === chapterKind) && (id == null || id === chapter.id) &&
      (fieldEffectId == null || fieldEffectId === chapter.fieldEffectId);
  }).sort((a, b) => a.id - b.id).map(chapter => {
    const character = md.get('characters', chapter.characterId);
    const fieldEffect = md.get('fieldEffects', chapter.fieldEffectId);
    const categoryId = chapter.puzzleLessonCategory ?? null;
    const category = categoryId == null ? null : md.get('puzzleLessonCategories', categoryId);
    return {
      id: chapter.id,
      name: localized(chapter),
      kind: categoryId == null ? 'normal' : 'puzzle',
      characterId: chapter.characterId,
      characterName: localized(character),
      characterCategoryId: character?.categoryId ?? null,
      order: chapter.order,
      prevChapterId: chapter.prevChapterId,
      fieldEffectId: chapter.fieldEffectId,
      fieldEffectName: localized(fieldEffect),
      fieldEffectParams: [...chapter.fieldEffectParams],
      atk: chapter.atk,
      reduceAtkPerCombo: chapter.reduceAtkPerCombo,
      enemySkillIds: [...chapter.skillIds],
      rewardCoin: chapter.rewardCoin,
      // IDs are not globally unique in this table (e.g. 52011 belongs to 5201 and 5401).
      objectives: (conditionsByChapter.get(chapter.id) ?? []).sort((a, b) => a.order - b.order)
        .map(condition => ({
          id: condition.id,
          order: condition.order,
          type: condition.type,
          name: localized(md.getByKey('breakConditions', condition.type)?.[0]),
          count: condition.count,
          params: [...condition.params],
        })),
      puzzle: categoryId == null ? null : {
        categoryId,
        categoryName: localized(category, 'title'),
        order: chapter.puzzleLessonOrder,
        life: chapter.puzzleLessonLife,
        mp: chapter.puzzleLessonMp,
        firstHandSize: chapter.puzzleLessonFirstHandSize,
        skillIds: [...chapter.puzzleLessonSkillIds],
        deck: chapter.puzzleLessonDeck.split(','),
      },
    };
  });
}

function listSkills(md, { id } = {}) {
  const chapters = md.getAll('chapters');
  const fields = md.getAll('fieldEffects');
  const rewards = md.getAll('levelUpRewards');
  return md.getAll('skills').filter(skill => id == null || skill.id === id)
    .sort((a, b) => a.id - b.id).map(skill => ({
      id: skill.id,
      name: localized(skill),
      description: localized(skill, 'description'),
      cost: skill.cost,
      limitCount: skill.limitCount,
      effects: [1, 2].filter(slot => skill[`effectKey${slot}`]).map(slot => ({
        slot,
        key: skill[`effectKey${slot}`],
        value: skill[`effectValue${slot}`] ?? null,
        target: skill[`effectToSelf${slot}`] ? 'self' : 'opponent',
      })),
      characterId: skill.characterId,
      shopTabId: skill.shopTabId,
      shopTabOrder: skill.shopTabOrder,
      price: skill.price,
      isFieldEffect: skill.isFieldEffect,
      isCharacter: skill.isCharacter,
      isMischief: skill.isMischief,
      isBigMagic: skill.isBigMagic,
      isInstant: skill.isInstant,
      isHard: skill.isHard,
      isSecret: skill.isSecret,
      addLife: skill.addLife,
      hasReference: skill.hasReference,
      isSelectEnemyCard: skill.isSelectEnemyCard,
      mischiefOnlyShowFieldEffectId: skill.mischiefOnlyShowFieldEffectId,
      usage: {
        defaultFieldEffectIds: fields.filter(field => field.activeSkillId === skill.id).map(field => field.id),
        focusBreakFieldEffectIds: fields.filter(field => field.focusBreakSkillIds.includes(skill.id)).map(field => field.id),
        enemyChapterIds: chapters.filter(c => c.skillIds.includes(skill.id)).map(c => c.id),
        puzzlePlayerChapterIds: chapters.filter(c => c.puzzleLessonSkillIds.includes(skill.id)).map(c => c.id),
        levelUpRewardIds: rewards.filter(r => r.skillId === skill.id).map(r => r.id),
      },
    }));
}

function summary({ md, sha256 }) {
  const chapters = listChapters(md);
  const puzzleCount = chapters.filter(c => c.kind === 'puzzle').length;
  const skills = md.getAll('skills');
  return {
    version: '1.20',
    sourceSha256: sha256,
    offlineDefaults,
    chapters: { total: chapters.length, normal: chapters.length - puzzleCount, puzzle: puzzleCount },
    tables: Object.fromEntries(Object.entries(md.master).map(([name, rows]) => [name, rows.length])),
    characters: md.getAll('characters').filter(c => c.hasChapter).map(c => ({
      id: c.id, name: localized(c), categoryId: c.categoryId, characterSkillId: c.characterSkillId,
    })),
    puzzleCategories: md.getAll('puzzleLessonCategories').map(cat => ({
      id: cat.id, title: localized(cat, 'title'), order: cat.order,
      chapterCount: chapters.filter(c => c.puzzle?.categoryId === cat.id).length,
    })),
    fieldEffects: md.getAll('fieldEffects').map(field => ({
      id: field.id,
      name: localized(field),
      activeSkillId: field.activeSkillId,
      activeSkillCountPerTurn: field.activeSkillCountPerTurn,
      focusBreakSkillIds: [...field.focusBreakSkillIds],
      normalChapterCount: chapters.filter(c => c.fieldEffectId === field.id && c.kind === 'normal').length,
      puzzleChapterCount: chapters.filter(c => c.fieldEffectId === field.id && c.kind === 'puzzle').length,
    })),
    equipment: {
      equipSlotLimit: 4,
      lifeIncreasePerOwnedUpgrade: 20,
      lifeUpgradeSkillIds: skills.filter(s => s.addLife).map(s => s.id),
      hardSkillIds: skills.filter(s => s.isHard).map(s => s.id),
    },
  };
}

const usage = `Usage (from project root):
  node queens-x/catalog.js summary
  node queens-x/catalog.js list chapters [--kind normal|puzzle] [--field-effect ID] [--id ID]
  node queens-x/catalog.js list skills [--id ID]

Outputs JSON from the extracted V1.20 masterdata. Does not read a live game or a player save.`;

function positiveId(value, flag) {
  if (!/^\d+$/.test(value ?? '') || !Number.isSafeInteger(Number(value)) || Number(value) <= 0) {
    throw new Error(`${flag} requires a positive integer ID`);
  }
  return Number(value);
}

function parseArgs(args) {
  const [command, table, ...rest] = args;
  if (!command || ((command === '--help' || command === '-h') && args.length === 1)) {
    return { command: 'help' };
  }
  if (command === 'summary' && args.length === 1) return { command };
  if (command !== 'list' || !['chapters', 'skills'].includes(table)) {
    throw new Error('Unknown command');
  }
  const filters = {};
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (flag === '--id' && filters.id == null) {
      filters.id = positiveId(value, flag);
    } else if (table === 'chapters' && flag === '--field-effect' && filters.fieldEffectId == null) {
      filters.fieldEffectId = positiveId(value, flag);
    } else if (table === 'chapters' && flag === '--kind' && filters.kind == null) {
      if (!['normal', 'puzzle'].includes(value)) throw new Error('--kind must be normal or puzzle');
      filters.kind = value;
    } else {
      throw new Error(`Unexpected or repeated option: ${flag}`);
    }
  }
  return { command, table, filters };
}

function main() {
  let request;
  try {
    request = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.message}\n\n${usage}`);
    process.exitCode = 2;
    return;
  }
  if (request.command === 'help') {
    console.log(usage);
    return;
  }
  try {
    const engine = createEngine();
    const result = request.command === 'summary' ? summary(engine) :
      request.table === 'chapters' ? listChapters(engine.md, request.filters) : listSkills(engine.md, request.filters);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { listChapters, listSkills, summary };
if (require.main === module) main();
