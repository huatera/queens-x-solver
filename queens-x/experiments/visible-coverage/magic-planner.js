'use strict';

// Before dealing, only the chapter, owned equipment and results on the
// calibration set are available. A missing item is never a buy instruction.
function loadouts(id, owned) {
  if (!Number.isInteger(id) || id < 5201 || id > 5206) return [];
  const dust = id === 5205;
  const pairs = dust ? [[205,203],[205,206],[206,203],[205,301]]
                     : [[206,301],[205,206],[205,301],[305,301]];
  const inventory = new Set(owned);
  return pairs.map(pair => [501,...pair,dust ? 611 : 609])
    .filter(skills => skills.every(skill => inventory.has(skill)));
}

function selectPlan(id, owned, scores) {
  const legal = new Set(loadouts(id,owned).map(skills => skills.join(',')));
  const candidates = scores.filter(s => s.id === id && legal.has(s.skills.join(',')) &&
    ['baseline','dynamic'].includes(s.route));
  candidates.sort((a,b) => b.wins-a.wins || a.regressions-b.regressions || a.limited-b.limited ||
    a.expanded-b.expanded || a.steps-b.steps || a.key.localeCompare(b.key));
  const best = candidates[0];
  if (!best) return null;
  return {id, skills:[...best.skills], route:best.route, key:best.key};
}

// One instance per game. Count only actions actually returned on earlier
// decisions. The equipment stays fixed even when the first offer is bad.
function makePolicy(base, choose, onReward) {
  const history = {turn:0,casts:0,allowed:1,character:false};
  return {hints:base.hints, recommend(view,guide) {
    const rec = base.recommend(view,guide);
    if (history.turn !== view.turn) Object.assign(history,{turn:view.turn,casts:0,character:false});
    if (view.phase !== 'level_up') {
      if (rec.action.kind === 'bigMagic') history.casts++;
      if (rec.action.kind === 'skill' && [609,611].includes(rec.action.id)) history.character = true;
      return rec;
    }
    const fallback = {id:rec.action.id,route:'baseline'};
    const pick = choose ? choose(view,guide,fallback,history) : fallback;
    if (rec.action.kind !== 'reward' || (pick.id !== null && !guide.rewards.includes(pick.id)))
      throw Error('Unavailable level-up choice');
    if ([47,48,49].includes(pick.id)) history.allowed++;
    onReward?.(view,guide,fallback,pick);
    return {action:{kind:'reward',id:pick.id},expanded:rec.expanded};
  }};
}

module.exports = {loadouts,selectPlan,makePolicy};
