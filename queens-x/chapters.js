'use strict';

// "Chapter" means two different things in this game, and conflating them corrupted several of
// this project's headline numbers.
//
//   REAL CHAPTERS (73)   the actual levels. They take the player's equipped four, so every
//                        measurement of "which loadout clears this" only means something here.
//   TUTORIAL LESSONS     fixed setups (`puzzleLessonDeck` / Life / Mp) that IGNORE equipment
//   (16)                 entirely: the engine sets `player.skillIds = []` even when four skills
//                        are passed in. They are also seed-independent, so a 6-seed sweep
//                        measures the same 16 games six times.
//
// WHY THIS FILE EXISTS
// `md.getAll('chapters')` returns 89 and every audit here iterated it, so "89 chapters x 6
// seeds = 534 games" quietly counted equipment that the lessons cannot use. The win/loss
// results were never wrong -- the lessons pass with or without gear -- but the denominator and
// the wording were. This module is the single place that draws the line, so a future audit
// cannot re-blur it by accident.
//
// Note the seed-independence is DATA, not an assumption: see test-tutorial.js, which compares
// the initial hand/life/objectives of a lesson across seeds and requires them identical.
function isLesson(chapter) {
  return chapter != null && chapter.puzzleLessonSkitId != null;
}

function partition(chapters) {
  const real = [];
  const lessons = [];
  for (const chapter of chapters) (isLesson(chapter) ? lessons : real).push(chapter);
  return { real, lessons };
}

function allUnits(adapter) {
  return adapter.engine.md.getAll('chapters');
}

function realChapters(adapter) {
  return partition(allUnits(adapter)).real;
}

function lessons(adapter) {
  return partition(allUnits(adapter)).lessons;
}

// True when a chapter can use the equipped loadout at all. Lesson ids are reported false so a
// caller can skip them explicitly instead of measuring a game that ignores its inputs.
function takesEquipment(adapter, chapterId) {
  const chapter = adapter.engine.md.get('chapters', chapterId);
  if (!chapter) return false;
  return !isLesson(chapter);
}

// The counts every doc should quote. Kept here so the numbers cannot drift from the data.
function counts(adapter) {
  const all = allUnits(adapter);
  const { real, lessons: lessonList } = partition(all);
  return {
    units: all.length,
    realChapters: real.length,
    lessons: lessonList.length,
    // With 6 seeds: measurements vs distinct games. The lessons repeat.
    seeds: 6,
    measurements: all.length * 6,
    distinctGames: real.length * 6 + lessonList.length
  };
}

module.exports = { isLesson, partition, allUnits, realChapters, lessons, takesEquipment, counts };
