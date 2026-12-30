'use strict';

const { stages, label, findStage } = require('./stages');
const { parseArgs } = require('node:util');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    list: { type: 'boolean' }, live: { type: 'boolean' }, retry: { type: 'boolean' },
    seed: { type: 'string' }, gear: { type: 'string' }, series: { type: 'string' },
    'synchro-memo': { type: 'boolean' }
  }});
  if (values.list) {
    for (const stage of stages) console.log(`${label(stage)}  ${stage.equipment.join('、')}`);
    return;
  }
  if (positionals.length !== 1) throw Error('node queens-x/visible.js 4-1 [--seed 1]  |  --list');
  const stage = findStage(positionals[0]);
  const equipment = values.gear?.split(/[,，、]/).map(name => name.trim()) ?? stage.equipment;
  if (equipment.length !== 4 || new Set(equipment).size !== 4 ||
      !['透视眼镜·命', '透视眼镜·技'].includes(equipment[0])) {
    throw Error('第一件选一副透视眼镜，后面填三件不同的普通装备。');
  }
  console.log(label(stage), equipment.join('、'));
  if (values.live) {
    if (values['synchro-memo']) throw Error('--synchro-memo 是 Ex4 离线实验选项。');
    if (values.seed !== undefined) throw Error('实机发牌无法指定种子。');
    const series = values.series ?? 'default';
    if (!/^[a-zA-Z0-9_-]+$/.test(series)) throw Error('批次名仅支持英文字母、数字、下划线和短横线。');
    const dir = path.join(require('./config').dataDir, `hard-${series}`);
    const child = spawnSync(process.execPath, [require.resolve('./experiments/visible-coverage/live-series'),
      dir, String(stage.chapter), '--hard', ...(values.retry ? ['--retry'] : [])], {
      stdio: 'inherit', env: { ...process.env, QX_HARD: equipment.join(',') }
    });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
    return;
  }
  if (values.retry || values.series !== undefined) throw Error('--retry 和 --series 只适用于 --live。');
  const seed = Number(values.seed ?? 1);
  if (!Number.isInteger(seed) || seed < 1 || seed > 0xffffffff) throw Error('种子须为 1 至 4294967295 的整数。');
  const adapter = require('./adapter').createAdapter({seed});
  const shop = adapter.engine.md.getAll('skills');
  const skills = equipment.map((name, index) => {
    const item = shop.find(s => s['name-zh_cn'] === name && s.price != null);
    if (!item || (index === 0 ? !item.isHard : item.isHard || item.isSecret || item.isMischief ||
        ![1,2,3,6].includes(item.shopTabId))) throw Error(`装备不可用 ${name}`);
    return item.id;
  });
  const {test} = require('./experiments/visible-coverage/check');
  const policy = values['synchro-memo'] ? require('./experiments/visible-coverage/synchro-memo') :
    stage.chapter === 5406 ? require('./experiments/visible-coverage/aurora-resource-candidate') : undefined;
  const {result, turn, life, steps, expanded, ms, cpuMs} = test(adapter,stage.chapter,false,skills,policy,120000);
  console.log(JSON.stringify({seed, result, turn, life, steps, expanded, ms, cpuMs}));
}

try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
