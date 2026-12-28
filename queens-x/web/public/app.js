'use strict';

// Front-end for the advisor. It renders only what /api returns: the chapter list, the loadout
// advice and the trial result all come from the server's measured data, so this file cannot
// drift from the measurement the way a hard-coded table would.

const $ = sel => document.querySelector(sel);

let meta = null;
let catalogue = null;
const gearNames = ids => ids.map(id => catalogue.items.find(item => item.id === id)?.name ?? id).join('、');

// --- custom 4-slot picker --------------------------------------------------------------
// The advice offers eight measured sets, but the player may own or buy something none of them
// contains. Choosing four arbitrary items is therefore a feature, not a workaround -- with the
// caveats printed next to it (specs for the achievement, secret items = cheat 口径) rather than
// left for the reader to notice.
function optionLabel(item) {
  return item.name +
    (item.glasses ? ' 👓' : '') +
    (item.cheat ? ' ⚠作弊' : '') +
    (item.owned ? '' : '（示例外）');
}

function customSkills() {
  return [...document.querySelectorAll('.slot')].map(slot => Number(slot.value));
}

function updateCustomPreview() {
  if (!catalogue) return;
  const ids = customSkills();
  const chosen = ids.map(id => catalogue.items.find(item => item.id === id));
  const notes = [gearNames(ids)];
  if (ids.length !== new Set(ids).size) notes.push('⚠ 有重复道具，服务端会拒绝');
  if (!chosen.some(item => item && item.glasses)) notes.push('⚠ 未佩戴透视眼镜，无法计入困难胜场');
  const secret = chosen.filter(item => item && item.cheat).map(item => item.id);
  if (secret.length) notes.push(`⚠ 含作弊道具 ${gearNames(secret)}`);
  const unowned = chosen.filter(item => item && !item.owned).map(item => item.id);
  if (unowned.length) notes.push(`示例清单未包含 ${gearNames(unowned)}`);
  $('#customPreview').textContent = notes.join(' · ');
}

// Put a specific four into the picker. Called with the recommended set, so "跑一局" tests the
// advice instead of whatever the picker happened to hold.
function syncSlots(ids) {
  document.querySelectorAll('.slot').forEach((slot, index) => {
    if (ids && ids[index] != null) slot.value = String(ids[index]);
  });
  updateCustomPreview();
}

function fillSlots(items, defaults) {
  const options = items.map(item => `<option value="${item.id}">${optionLabel(item)}</option>`).join('');
  document.querySelectorAll('.slot').forEach(slot => { slot.innerHTML = options; });
  syncSlots(defaults);
}

async function getJson(url, options) {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => ({ error: '返回不是 JSON' }));
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
  return payload;
}

function renderObjectives(list) {
  $('#objectives').innerHTML = list.map(item => `
    <div class="objective">
      <span>${item.label}<br><span class="type">${item.type}</span></span>
      <span class="target">${item.target}</span>
    </div>`).join('');
}

function renderAdvice(adv) {
  // Real-time pressure (Flare chapters): the offline solver does not advance this clock, so a
  // "能过" here is "能过 if thinking is free". Say that on the panel, not only in the docs.
  const realTime = adv.realTime
    ? `<div class="realtime">⏱ ${adv.realTime.note}</div>`
    : '';
  // A tutorial lesson has no equipment slots. Recommending anything for it would be advice the
  // game silently ignores, so the panel says that instead of showing a loadout.
  if (adv.isLesson) {
    // No equipment slots exist here, so the custom picker must not imply they do.
    $('#custom').hidden = true;
    $('#advice').innerHTML = `
      <div class="recommended">
        <div class="title">这是教程关，不需要（也不能）配装备</div>
        <div class="ids">引擎会把这个关的技能清空，只用关内自带的设置，所以没有"该穿哪套"这回事。</div>
      </div>
      ${realTime}
      ${adv.warnings.map(w => `<div class="warn">⚠ ${w}</div>`).join('')}`;
    return;
  }
  const rec = adv.recommended;
  // An empty chain[0] of `save` means this chapter never needed a change in any measurement:
  // say that plainly, because "no change needed" is the most useful thing the UI can report.
  const headline = adv.needsChange
    ? `建议换装 <strong>${rec.name}</strong>（${gearNames(rec.ids)}）`
    : (rec.alias === 'save'
      ? `基准装备（${gearNames(rec.ids)}）`
      : `可选提速 <strong>${rec.name}</strong>（${gearNames(rec.ids)}）`);
  const fallbacks = adv.chain.slice(1).map(item => `
    <div class="chain-item">
      <span>${item.name} <span class="ids">${gearNames(item.ids)}</span></span>
      <span class="ids">${item.blurb}</span>
    </div>`).join('');
  $('#advice').innerHTML = `
    <div class="recommended">
      <div class="title">${headline}</div>
      <div class="ids">${rec.blurb}</div>
      <div class="evidence">${adv.evidenceNote}</div>
    </div>
    ${fallbacks ? `<div class="fallback-label">打不过就依次换：</div>${fallbacks}` : ''}
    ${realTime}
    ${adv.warnings.map(w => `<div class="warn">⚠ ${w}</div>`).join('')}`;

  // The equipment picker starts on the recommendation, so "跑一局" tests the advised loadout
  // rather than whatever was selected for the previous chapter.
  if (rec) {
    $('#alias').value = rec.alias;
    $('#custom').hidden = true;
    syncSlots(rec.ids);
  }
}

async function loadChapter(chapterId) {
  $('#status').textContent = '读取建议…';
  $('#result').innerHTML = '';
  try {
    const adv = await getJson(`/api/advice?chapter=${chapterId}`);
    renderAdvice(adv);
    renderObjectives(adv.objectives);
    $('#status').textContent = '';
  } catch (error) {
    $('#status').textContent = '读取失败：' + error.message;
  }
}

let pollTimer = null;
function poll(id) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    try {
      const job = await getJson(`/api/solve/${id}`);
      if (job.status === 'queued') {
        $('#status').textContent = `排队中…（前面 ${job.queuedAhead} 个）`;
        return poll(id);
      }
      if (job.status === 'running') {
        $('#status').textContent = '搜索中…（单局最多几秒）';
        return poll(id);
      }
      if (job.status === 'error') {
        $('#status').textContent = '出错：' + job.error;
        $('#run').disabled = false;
        return;
      }
      renderResult(job.result);
      $('#run').disabled = false;
    } catch (error) {
      $('#status').textContent = '查询失败：' + error.message;
      $('#run').disabled = false;
    }
  }, 700);
}

function renderResult(result) {
  const cls = result.won ? 'win' : (result.status === 'TIMEOUT' ? 'timeout' : 'lose');
  const verdict = result.won ? '通关' : (result.status === 'TIMEOUT' ? '未判定（超时）' : '失败');
  // A timeout is NOT a loss and must never be shown as one: the search simply did not decide
  // inside the budget, and presenting that as failure would be a false claim.
  const objectives = (result.objectives || [])
    .map(c => `${c.count}/${c.max}`).join(' · ');
  const modeLabel = result.mode === 'certified'
    ? '认证口径（45 秒/步）'
    : '试跑口径（6 秒/步）';
  // The mode is printed in the result itself. A trial LOSE next to a certified WIN is not a
  // contradiction, and the only way a reader can tell which they are looking at is if the
  // result carries its own conditions.
  $('#status').textContent = '';
  $('#result').innerHTML = `
    <div class="verdict ${cls}">${verdict}</div>
    <div class="metrics">
      第 ${result.turn} 回合 · 生命 ${result.life} · ${result.actions} 步 ·
      ${(result.elapsedMs / 1000).toFixed(1)} 秒 · ${objectives || '目标已完成'}
    </div>
    <div class="metrics">引擎判定 <code>${result.status}</code> · ${modeLabel}</div>`;
}

async function run() {
  const chapterId = Number($('#chapter').value);
  const seed = Number($('#seed').value);
  const life = Number($('#life').value);
  const alias = $('#alias').value;
  const mode = $('#mode').value;
  // Custom picks are sent as ids; preset picks are sent as an alias so the server uses the one
  // definition of that set (a client-side copy of the ids could drift from the measurement).
  const body = { chapterId, seed, life, mode };
  if (alias === 'custom') body.skills = customSkills();
  else body.alias = alias;
  $('#run').disabled = true;
  $('#result').innerHTML = '';
  $('#status').textContent = '提交…';
  try {
    const job = await getJson('/api/solve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (job.note) $('#status').textContent = job.note;
    poll(job.id);
  } catch (error) {
    $('#status').textContent = '提交失败：' + error.message;
    $('#run').disabled = false;
  }
}

async function boot() {
  meta = await getJson('/api/meta');
  catalogue = await getJson('/api/skills');
  // Chapters and tutorial lessons are grouped: lessons take no equipment, so they must not sit
  // in the same list as levels where the loadout actually matters.
  $('#chapter').innerHTML =
    `<optgroup label="正式章（73）">${meta.chapters
      .map(c => `<option value="${c.id}">${c.name}</option>`).join('')}</optgroup>` +
    `<optgroup label="教程关（16，不吃装备）">${(meta.lessons || [])
      .map(c => `<option value="${c.id}">${c.id} · ${c.name}</option>`).join('')}</optgroup>`;
  $('#alias').innerHTML = meta.sets
    .map(s => `<option value="${s.alias}">${s.name} · ${gearNames(s.ids)}</option>`).join('') +
    `<option value="custom">自定义（从 ${catalogue.shopCount} 件里自选 4 件）</option>`;
  // Only equipment goes in the slots. The ten 生命+20 entries (shop tab 4) are permanent saved-
  // life upgrades: buying one adds 20 life immediately and it has no in-chapter effect, so
  // offering it as a slot would offer a wasted slot.
  fillSlots(catalogue.items.filter(item => item.equippable),
    catalogue.equipped.length === 4 ? catalogue.equipped : meta.sets[0].ids);
  $('#spaceNote').textContent = catalogue.note + '。';
  $('#alias').addEventListener('change', () => {
    const custom = $('#alias').value === 'custom';
    $('#custom').hidden = !custom;
    if (custom) updateCustomPreview();
  });
  document.querySelectorAll('.slot').forEach(slot => slot.addEventListener('change', updateCustomPreview));
  const budget = meta.modes.trial;
  $('#budgetNote').textContent =
    `试跑：每步 ${budget.ms / 1000} 秒 / 整局上限 ${budget.budget / 1000} 秒；` +
    `认证：每步 ${meta.modes.certified.ms / 1000} 秒 / 整局上限 ${meta.modes.certified.budget / 1000} 秒。` +
    `同一套装备可能试跑失败而认证过关——那是同一个搜索在不同时钟下，不是矛盾，` +
    `结果里会标注口径。`;
  // Default to 5205: it is the hardest chapter and the one with the most interesting advice.
  const preferred = meta.chapters.find(c => c.id === 5205) || meta.chapters[0];
  $('#chapter').value = String(preferred.id);
  $('#chapter').addEventListener('change', e => loadChapter(Number(e.target.value)));
  $('#run').addEventListener('click', run);
  await loadChapter(Number($('#chapter').value));
}

boot().catch(error => {
  $('#status').textContent = '初始化失败：' + error.message;
});
