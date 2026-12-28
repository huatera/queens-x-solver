'use strict';

const games = require('./hard-games.json');
const { stages, label, findStage } = require('../queens-x/stages');

function main(args) {
  if (args.length !== 1) throw Error('用法：node results/stage.js 4-1 | 波卡托罗模式 | --list');
  if (args[0] === '--list') {
    for (const stage of stages) console.log(label(stage));
    return;
  }
  const stage = findStage(args[0]);
  const rows = games.filter(g => g.stage === stage.stage);
  console.log(`${label(stage)}｜二代困难模式历史实机：${rows.length} 局，重试 ${rows.length - 1} 次`);
  for (const g of rows) {
    console.log(`第 ${g.attempt} 局：${g.result === 'win' ? '胜' : '负'}，第 ${g.turn} 回合，${g.equipment.join('、')}`);
    console.log(`  ${g.actions} 步，${g.expanded} 次扩展，含等待 ${g.wallMs} ms，` +
      `求解器 CPU ${g.cpuMs} ms，工作集峰值 ${g.peakMiB.toFixed(1)} MiB`);
  }
  if (new Set(rows.map(g => g.policy)).size > 1) console.log('这些尝试使用了不同版本的策略。');
}

try { main(process.argv.slice(2)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
