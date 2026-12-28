'use strict';

// Only the chapter labels and winning equipment presets are needed before a deal.
const stages = require('../results/hard-games.json')
  .filter(game => game.result === 'win')
  .map(({ chapter, stage, name, equipment }) => ({ chapter, stage, name, equipment }));

function label({ stage, name }) {
  return stage === name ? name : `${stage} · ${name}`;
}

function findStage(input) {
  const key = input.trim().toLowerCase();
  const match = stages.find(s => s.stage.toLowerCase() === key || s.name.toLowerCase() === key || String(s.chapter) === key);
  if (!match) throw Error(`未找到关卡 ${input}，运行 node queens-x/visible.js --list 查看全部关卡。`);
  return match;
}

module.exports = { stages, label, findStage };
