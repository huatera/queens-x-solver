'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { connect } = require('../../live');
const { menu, profiles } = require('../../tools/live-pokatoro-pair');
const { hints, recommend } = require('./visible-policy');
const wait = ms => new Promise(r => setTimeout(r, ms));
const dir = path.resolve(process.argv[2]);
const ids = process.argv[3].split(',').map(Number);
const hard=process.argv.includes('--hard');
const hardNames=process.env.QX_HARD?.split(',');
if(hard){
  assert.ok(ids.every(id=>id<10000));
  assert.equal(hardNames?.length,4);
  assert.ok(['透视眼镜·命','透视眼镜·技'].includes(hardNames[0]));
}
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sources = Object.fromEntries(['./visible-policy','./live-series','../../bridge','../../tools/live-pokatoro-pair'].map(f=>[f,hash(require.resolve(f))]));
for(const [name,digest] of Object.entries(sources)) {
  const target=path.join(dir,'sources',`${digest}-${path.basename(name)}.js`);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  if(!fs.existsSync(target))fs.copyFileSync(require.resolve(name),target,fs.constants.COPYFILE_EXCL);
  assert.equal(hash(target),digest);
}
const log = row => fs.appendFileSync(path.join(dir,'series.jsonl'),JSON.stringify({at:Date.now(),pid:process.pid,...row})+'\n');
const read = file => fs.existsSync(file) ? fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
const entries = () => read(path.join(dir,'series.jsonl'));
const beforeCount = (s,k) => s.counters[k] || 0;
function observe(getHints) {
  const view = window.__qxBridge.publicSnapshot();
  if (view.result || !['player_select','level_up'].includes(view.phase)) return {view};
  function visit(node,seen=new Set()) {
    if (!node || typeof node !== 'object' || seen.has(node)) return null;
    seen.add(node);
    if(Array.isArray(node)) {
      for(const child of node){const found=visit(child,seen);if(found)return found;}
      return null;
    }
    const inst=node.component || (node.proxy ? node : null);
    if (typeof inst?.proxy?.additionalCardCount === 'function' && typeof inst.proxy.estimatedDamage === 'function') return inst.proxy;
    return visit(inst?.subTree,seen) || visit(node.children,seen) || visit(node.suspense?.activeBranch,seen);
  }
  const ui=visit(document.querySelector('#window')._vnode);
  if(!ui && view.phase==='player_select') return {view,waiting:true};
  return {view,guide:getHints(window.state,ui)};
}
const observeExpr = `(${observe.toString()})(${hints.toString()})`;
async function play(cdp, row) {
  const {id,attempt}=row;
  const file=path.join(dir,`${id}-${attempt}.jsonl`);
  const trace = step=>fs.appendFileSync(file,JSON.stringify(step)+'\n');
  const prev=read(file);
  let actions=prev.filter(x=>x.action).length, expanded=prev.reduce((sum,r)=>sum+(r.expanded||0),0), idle=0, stale=0;
  const cpu=process.cpuUsage(),start=Date.now();
  log({type:'timing',id,attempt,sources,resumed:actions});
  while(Date.now()-start<1200000) {
    const {view,guide,waiting}=await cdp.evaluate(observeExpr);
    assert.equal(view.chapterId,id);
    assert.equal(view.focusBreakUsed,false);
    if(view.result){
      const used=process.cpuUsage(cpu);
      const result={type:'terminal',id,attempt,result:view.result,life:view.player.life,turn:view.turn,actions,expanded,
        wallMs:Date.now()-start,cpuMs:(used.user+used.system)/1000,processPeakKiB:process.resourceUsage().maxRSS,stale};
      log(result); console.log(JSON.stringify(result)); return result;
    }
    if(!guide){ if(++idle>350)throw Error('No active hand: '+view.phase+' '+waiting);await wait(110);continue; }
    idle=0;
    if(actions>=400)throw Error('Action limit');
    const r=recommend(view,guide);
    assert.ok(['play','endTurn','skill','fe','bigMagic','reward'].includes(r.action.kind));
    const {capturedAt,...visible}=view;
    let dispatch;
    try {dispatch=await cdp.evaluate(`window.__qxBridge.execPublic(${JSON.stringify(r.action)},${JSON.stringify(visible)})`);}
    catch(e){ if(/Visible battle changed/.test(e.message) && ++stale<80)continue; throw e; }
    trace({at:Date.now(),before:view,guide,...r,dispatch});
    assert.ok(dispatch.dispatched,`Unacknowledged ${JSON.stringify(r.action)}`);
    actions++;expanded+=r.expanded;
    await wait(65);
  }
  throw Error('Time limit');
}

async function run() {
  const cdp=await connect();
  const status=()=>cdp.evaluate('window.__qxBridge.status()');
  const history=entries();
  let previous=history.find(r=>r.type==='original');
  let equipment;
  try {
    if(!previous){
      const home=await menu(cdp,'home');
      const gear=await menu(cdp,'inventory');
      previous={type:'original',gear,home,hard};log(previous);
    }
    assert.equal(Boolean(previous.hard),hard,'Normal and hard tests require separate directories');
    const last=history.filter(r=>['selected','settled','unavailable'].includes(r.type)).at(-1);
    const pending=last?.type==='selected'?last:null;
    if(pending && pending.id!==ids[0])throw Error('Resume pending chapter '+pending.id);
    for(const id of ids){
      assert.ok(Number.isInteger(id) && id>0);
      const prior=entries().filter(r=>r.id===id && r.type==='settled');
      if(prior.some(r=>r.result==='win')){console.log('本批次已通过该关，跳过。');continue;}
      const attempt=prior.length+1;
      if(attempt>1){
        if(!process.argv.includes('--retry')){console.log('本批次已有败局。使用 --retry 重试一次。');continue;}
        if(entries().filter(r=>r.type==='selected'&&r.attempt>1).length>=(hard?8:5) && pending?.id!==id){
          console.log('已达到本批次的重试上限。');break;
        }
      }
      let row;
      if(pending?.id===id){row=pending;equipment=row.equipment;}
      else {
        const names=hard?hardNames:process.env.QX_ORDINARY?.split(',') || profiles[1].equipment;
        assert.ok(names.slice(hard?1:0).every(n=>['抽牌II','图书馆','重抽','滚雪球','回复','繁茂','种子','单色','骷髅','吸收','小型魔法','星尘','方块','烈焰','压平','强卖','堆叠','血之抽牌','解缚','熔炉','结晶','填充方块','小型涡轮','涓流','夺取'].includes(n)));
        if(!equipment || JSON.stringify(equipment.names)!==JSON.stringify(names)){
          if((await status()).scene!=='equipment')await menu(cdp,'home');
          equipment=await menu(cdp,hard?'equipHard':'equip',names);
          assert.equal(equipment.life,hard&&names[0]==='透视眼镜·命'?50:210);
          if(hard)assert.equal(equipment.ids[0],names[0]==='透视眼镜·命'?501:503);
        } else if((await status()).scene!=='menu')await menu(cdp,'home');
        let selected;
        try{selected=await menu(cdp,'select',id);}catch(e){
          if(!/unavailable/.test(e.message))throw e;
          log({type:'unavailable',id,reason:e.message});console.log(e.message);await menu(cdp,'home');continue;
        }
        assert.equal(selected.chapterId,id);
        row={type:'selected',id,attempt,selected,equipment,sources};log(row);
        console.log(selected.title,attempt);
        const opening=await menu(cdp,'start',id);
        log({type:'opening',id,attempt,opening});
        assert.equal(opening.chapterId,id);assert.equal(opening.totalCardCount,0);assert.equal(opening.result,null);
        if(id<10000){assert.deepEqual(opening.player.skillIds,equipment.ids);assert.equal(opening.player.life,equipment.life);}
      }
      let terminal=entries().find(r=>r.id===id&&r.attempt===attempt&&r.type==='terminal');
      if(!terminal)terminal=await play(cdp,row);
      let receipt=entries().find(r=>r.id===id&&r.attempt===attempt&&r.type==='receipt')?.receipt;
      if((await status()).scene==='inGame'){
        await wait(1250);
        receipt=await menu(cdp,'settlement');
        assert.equal(receipt.result,terminal.result);assert.equal(receipt.chapterId,id);assert.equal(receipt.focusUsed,false);
        log({type:'receipt',id,attempt,receipt});
        await menu(cdp,'settlement','leave');
      }
      assert.ok(receipt);
      const after=await menu(cdp,'select',id);
      assert.equal(after.chapterId,id);
      const counter=hard&&terminal.result==='win'?'hardWin':terminal.result;
      for(const k of ['try','win','hardWin','lose','easyWin','hardEasyWin'])assert.equal(beforeCount(after,k),beforeCount(row.selected,k)+Number(k==='try'||k===counter),`${id}: ${k} counter mismatch`);
      log({type:'settled',id,attempt,after,result:terminal.result});
      console.log(after.title,counter,beforeCount(row.selected,counter),'->',beforeCount(after,counter));
      await menu(cdp,'home');
      if(hard && terminal.result==='lose' && !process.argv.includes('--sweep'))break;
    }
  } finally {
    try {
      const s=await status();
      if(previous&&!s.battle){
        if(s.scene!=='equipment')await menu(cdp,'home',previous.home.extra);
        const restored=await menu(cdp,'restore',previous.gear.names);assert.deepEqual(restored,previous.gear);
        log({type:'restored',restored});
      }
    } finally {cdp.close();}
  }
}
run().catch(e=>{log({type:'error',reason:e.message});console.error(e.stack);process.exitCode=1;});
