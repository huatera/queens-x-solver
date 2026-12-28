'use strict';
const assert = require('node:assert/strict');
const { createAdapter } = require('../../adapter');
const { publicSnapshot, findAction } = require('../../tools/bench-public-fe151-loadout');
const { hints, recommend } = require('./visible-policy');

function offlineGuide(adapter, state, getHints=hints) {
  const { Stack, Break, AdditionalCard, Pokatoro } = adapter.engine.X.__classes;
  const mod = state.fieldEffect.module;
  const ui = {
    isAvailable: c => new Stack().isValid(state,c),
    additionalCardCount: c => new AdditionalCard().amount(state,c) + (mod?.additionalCardCountOnSendCard?.(state,c)||0),
    estimatedDamage: c => {
      if(state.fieldEffect.id===151){
        const {score,afterScore}=new Pokatoro().eval(state.board.cards,state.fieldEffect.memory.payoutTable,c);
        return Math.max(0,afterScore-score);
      }
      return new Break().getCountReduction(state,state.enemy.breakConditions[0],c) +
        (mod?.punishmentThunderGuide?.(state,c)?.additionalBreakDamage||0);
    },
    punishmentThunderGuide: c => mod?.punishmentThunderGuide?.(state,c),
    pirikaGuide: c => mod?.pirikaGuide?.(state,c),
    synchroGuide: c => mod?.synchroGuide?.(state,c),
    isShowFleeziaSuit: c => mod?.isShowFleeziaSuit?.(state,c)||false
  };
  return getHints(state,ui);
}

function test(adapter, id, trace = false, skills=[101,102,104,110], policy={hints,recommend}, maxExpanded=Infinity) {
  const start = performance.now();
  const cpu = process.cpuUsage();
  let node = adapter.initial(id,{life:210,skills}), expanded=0, steps=0;
  const opening = publicSnapshot(node);
  const startHash = require('node:crypto').createHash('sha256').update(JSON.stringify(opening)).digest('hex');
  for (; steps<400 && !node.state.isGameEnd(); steps++) {
    const state=node.state, view=publicSnapshot(node);
    const orig=state.deck.cards;
    let guide;
    try {
      state.deck.cards=new Proxy(orig,{get(a,k){ assert.equal(k,'length','hidden card accessed');return a.length; }});
      guide=offlineGuide(adapter,state,policy.hints);
    } finally {state.deck.cards=orig;}
    const r=policy.recommend(view,guide);
    if(expanded+r.expanded>maxExpanded) break;
    const act=findAction(adapter,node,r.action);
    if (trace) console.log(steps,view.turn,view.player.life,view.player.mp,view.breakConditions[0]?.count,
      view.board.length,view.hand.map(c=>c.n+c.suit).join(','),JSON.stringify(r.action));
    assert.ok(act && act.kind!=='focus',`${id} invalid ${JSON.stringify(r.action)}`);
    expanded+=r.expanded;
    node=adapter.apply(node,act);
  }
  const s=node.state;
  const result = s.isGameEnd() ? s.isWin() ? 'WIN' : 'LOSE' : steps===400 ? 'LIMIT' : 'EXPANSION_LIMIT';
  const usage = process.cpuUsage(cpu);
  return { id,result,steps,expanded,turn:s.turn,life:s.player.life,remaining:s.enemy.breakConditions.map(b=>b.count).join('/'),ms:Math.round(performance.now()-start),cpuMs:(usage.user+usage.system)/1000,startHash };
}
if(require.main===module){
  const [seed,ids,skills] = process.argv.slice(2);
  const adapter=createAdapter({seed:Number(seed)||1});
  const chosen=ids ? ids.split(',').map(Number) : adapter.engine.md.master.chapters.map(c=>c.id).filter(id=>id<1401||id>1506);
  let wins=0, errors=0;
  for (const id of chosen) {
    try { const r=test(adapter,id,chosen.length===1,skills?.split(',').map(Number));
      wins+=Number(r.result==='WIN');console.log(Object.values(r).join(' '));
    } catch(err) {errors++;console.log('ERROR',id,err.message);if(errors<3) console.error(err.stack);}
  }
  console.log({wins,errors,total:chosen.length});
  if(errors)process.exitCode=1;
}
module.exports={offlineGuide,test};
