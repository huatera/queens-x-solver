'use strict';

const fs = require('node:fs');
const file = require('node:path').join(__dirname, '../docs/queens-x.html');
const games = require('./hard-games.json');

function records() {
  return Object.values(Object.groupBy(games, g => g.stage)).map(rows => {
    const { stage, name } = rows[0];
    return { stage, name, changed: new Set(rows.map(g => g.policy)).size > 1,
      games: rows.map(({ attempt, equipment, result, turn, actions, expanded, wallMs, cpuMs, peakMiB }) =>
        ({ attempt, equipment, result, turn, actions, expanded, wallMs, cpuMs, peakMiB })) };
  });
}

// The HTML is both the editable page and the single file readers can take offline.
function sync(write = false) {
  const html = fs.readFileSync(file, 'utf8');
  const block = /<script type="application\/json" id="records">[\s\S]*?<\/script>/;
  if (!block.test(html)) throw Error('战绩页缺少记录区块');
  const rows = records().map(row => JSON.stringify(row).replaceAll('<', '\\u003c'));
  const next = html.replace(block, () => `<script type="application/json" id="records">[\n${rows.join(',\n')}\n]</script>`);
  if (next === html) return;
  if (!write) throw Error('战绩页数据已过期，运行 node results/report.js 更新。');
  fs.writeFileSync(file, next);
}

if (require.main === module) sync(true);
module.exports = sync;
