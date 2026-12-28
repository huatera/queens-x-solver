'use strict';

// This function is also serialized into the renderer. Ask the same hand component
// for the hints it displays. Neither the enemy's cards nor any deck entries leave it.
function hints(state, ui) {
  const f = state.fieldEffect;
  const magicPanel=f.id===52?{cost:f.module.currentBigMagicCost(state),
    effects:f.module.currentBigMagicRewards(state).map(r=>r.id)}:null;
  if (state.phase === 'level_up' && f.id === 52) {
    return { rewards: [...f.memory.currentLevelUpRewardIds],magicPanel };
  }
  if (state.phase !== 'player_select' || state.uiState.selectSkillTarget) throw Error('Not at a decision');
  const hand = state.player.hand.cards;
  const moves = hand.map(c => ({
    legal: ui.isAvailable(c), draw: ui.additionalCardCount(c),
    progress: ui.estimatedDamage(c), thunder: ui.punishmentThunderGuide(c)?.target ?? null,
    ...(f.id===32?{lifeGuide:f.module.anomalyLifeGuide(state,c)}:{}),
    reply: ui.pirikaGuide(c)?.additionalDrawCount ?? null,
    sync: !!ui.synchroGuide(c), newSuit: ui.isShowFleeziaSuit(c)
  }));
  const skills = [];
  function add(id, kind) {
    const can = target => state.skillFacade.canInvoke(state, state.player, id, target);
    if (!can(null)) return;
    if ([203, 302, 306, 611, 701, 705, 706, 711].includes(id)) {
      hand.forEach((c, targetHandIndex) => {
        if (can(c.id)) skills.push({ kind, id, targetHandIndex });
      });
    } else skills.push({ kind, id });
  }
  for (const id of state.player.skillIds) {
    if(id===605 && f.id===151 && state.skillFacade.canInvoke(state,state.player,id,null)) {
      // Only Pokatoro exposes the opposing hand to the adviser. Target by
      // position on that panel; the public dispatcher resolves the card.
      for(let i=0;i<state.enemy.hand.cards.length;i++)skills.push({kind:'skill',id,enemyTarget:true,targetHandIndex:i});
    }
    if ([101, 102, 103, 104, 105, 110, 201, 202, 203, 204, 205, 206, 208, 301, 302, 304, 305, 306, 307, 602, 604, 607, 608, 609, 611].includes(id)) add(id, 'skill');
  }
  if ([701, 702, 704, 705, 706, 707, 708, 709, 710, 711, 712].includes(f.skillId) &&
      f.restActivateCount(state) > 0) add(f.skillId, 'fe');
  if (f.id === 52 && f.module.canInvokeBigMagic(state)) skills.push({ kind: 'bigMagic' });
  return { moves, skills, ...(magicPanel?{magicPanel}:{}), tension: f.id === 12 ? f.memory.tension : null,
    marked: f.id === 11 ? f.memory.n : null,
    lit: f.id === 54 ? [...f.memory.synchronized] : [],
    reverse: f.id === 16 && state.player.buffState.hasBuff('cyanReverse') };
}

const normal = (a,b) => !a || (a.option !== 'triangle' && b.option !== 'triangle' &&
  (a.suit === b.suit || Math.abs(a.n - b.n) <= 1 || !!a.option || !!b.option));
const draws = (a,b) => a && !a.option && !b.option &&
  (a.n === b.n || (a.suit === b.suit && Math.abs(a.n - b.n) === 1));

function pokerScore(cards,table){
  let total=0;
  const ranks=new Map(),suits=new Map();
  for(const {n,suit,option} of cards){
    if(option)continue;
    total+=n;ranks.set(n,(ranks.get(n)||0)+1);
    if(!suits.has(suit))suits.set(suit,[]);
    suits.get(suit).push(n);
  }
  const run=values=>values.some(v=>[1,2,3,4].every(d=>values.includes(v+d)));
  const flushes=[...suits.values()].filter(s=>s.length>=5);
  const counts=[...ranks.values()].sort((a,b)=>b-a);
  const hands={fiveCard:counts[0]>=5,straightFlush:flushes.some(run),fourOfAKind:counts[0]>=4,
    fullHouse:counts[0]>=3&&counts[1]>=2,flush:flushes.length>0,straight:run([...ranks.keys()]),
    threeOfAKind:counts[0]>=3,twoPairs:counts[1]>=2,onePair:counts[0]>=2};
  let mult=1;
  for(const k in hands)if(hands[k])mult*=(table[k]??100)/100;
  return Math.floor(total*mult);
}

// A short path through the known hand, stopping at the last visible card. Extra
// draws have option value but are never given a face. Equal work per first play.
function recommend(view, guide) {
  if (view.observation !== 'player-visible' || view.result || view.interaction.selectingSkillTarget)
    throw Error('Expected visible decision');
  const { hand, board, player, fieldEffectId: field, chapterId: chapter } = view;
  const { skills, moves } = guide;
  const objective = view.breakConditions[0];
  const type = objective?.type;
  const hard = player.skillIds.some(id=>id===501||id===503);
  const attack = view.enemy.stunTurn>0?0:Math.max(0,view.enemy.currentAtk-(view.enemy.buffs.find(b=>b.id===204)?.value||0));
  const combo = board.length;
  const lightning=hard&&chapter===3201;
  const comet=hard&&chapter===5206;
  const apprentice=comet||hard&&chapter===5205&&player.skillIds.includes(611);
  let expanded = 0;
  const answer = action => ({ action, expanded });
  if (view.phase === 'level_up' && field === 52) {
    function value(id) {
      if(hard){
        if(apprentice){
          // A gain of 40 XP covers the first two level thresholds. Unlock
          // healing before the comet raises damage and reduces draws.
          const active=guide.magicPanel.effects;
          const heals=active.some(i=>i>=25&&i<=32||i>=52&&i<=54);
          if(comet){
            // Each grade adds to the cost of every future cast, even when it
            // replaces an effect. Reserve a slot for income and one for healing.
            const growth=active.some(i=>i>=6&&i<=13);
            const regen=active.reduce((mp,i)=>mp+({17:5,18:10,19:15,20:25,21:50,22:3,23:10,24:20,
              36:5,37:20,38:40}[i]||0),0);
            const shield=player.skillIds.includes(301)&&(player.usedSkills[301]||0)<3&&player.mp>=10;
            const tight=guide.magicPanel.cost>=regen+5;
            // Estimate a short, four-play turn. One low-grade healing effect
            // rarely covers the incoming hit once the three shields are gone.
            const healing=active.reduce((hp,i)=>hp+({25:10,26:20,27:40,28:80,29:160,
              30:5,31:25,32:50,52:12,53:20,54:40}[i]||0),0);
            const deficit=healing<view.enemy.originalAtk-4*view.enemy.reduceAtkPerCombo;
            // A single MP drain per turn can keep a four-card chain below the
            // 30 MP comet trigger. Its lost draw is permanent, even after healing.
            const drain=active.some(i=>i>=81&&i<=83);
            const reserve=active.length+Number(!drain)+Number(!heals)+Number(!regen)>=7;
            const xp=active.some(i=>i>=42&&i<=44||i>=76&&i<=80);
            if(id===46&&attack>=player.life&&!shield||id===45&&attack>=player.life&&player.maxLife>attack)return 510;
            if(id===50&&deficit)return 505;
            if(id===73||id===70&&growth)return 500;
            if(id===58||id===71||id===50||id===31||id===32)return 490;
            // Use the first shielded turns to level. Later, the board must
            // actually scale: four small plays a turn can outlive the step cap.
            if(!xp&&(id===76||id===42)&&view.turn<=3)return 489;
            if(id===81&&view.enemy.originalAtk===40&&view.enemy.mp>=12)return 489;
            if(id>=7&&id<=10||!growth&&id===6&&heals)return 488;
            if(id===82&&view.enemy.mp>=12)return 488;
            if(id===27||id===54)return 487;
            if(tight&&(id===84||id===37||id===23||id===18))return 486;
            if(deficit&&(id===52||id===25||id===26))return 485;
            if(id===30||id>=27&&id<=29||id>=53&&id<=54)return 474;
            if(id===81&&!drain)return 471;
            if(id===51||id===84&&guide.magicPanel.cost>=5)return 470;
            if(id===46&&attack>=25||id===45&&player.maxLife-player.life>=26)return 468;
            if(id===52||id===25||id===26)return heals&&id!==26?385:465;
            if(id===6||id===70)return 460;
            if(id>=17&&id<=24||id>=36&&id<=38)return tight?467:!regen?456:[17,22,36].includes(id)?310:451;
            if(id>=59&&id<=63)return 452;
            if(reserve&&[1,14,33,39,42,55,64,76].includes(id))return 0;
            if(id>=11&&id<=13)return tight?330:450;
            if(id>=76&&id<=80||id>=42&&id<=44)return xp?320:447;
            if(id>=14&&id<=16||id>=64&&id<=66)return tight?310:440;
            if(id>=81&&id<=83)return view.enemy.mp>=15?433:355;
            if(id>=33&&id<=35||id>=1&&id<=5)return tight?0:370;
            if(id>=39&&id<=41)return 0;
            if(id>=67&&id<=69&&player.mp>=12)return 422;
          }
          if(id===50||id===46&&player.life<=attack+5||id===45&&player.maxLife-player.life>=26)return 420;
          if(id===73)return 430;
          if(id===71||id===58)return 407;
          if(id===70&&active.some(i=>i>=6&&i<=13))return 405;
          if(id===76||id===42)return heals?333:381;
          if(id===31||id===32||id>=27&&id<=29)return 401;
          if(id===52||id===25||id===26||id===30||id===53||id===54)return 387+id/10;
          if(id===46||id===45&&player.life<player.maxLife-12)return 377;
          if(id===84||id===51||id>=67&&id<=69)return player.mp<16?376:329;
          if(id>=6&&id<=10)return (heals||id>6?397:383)+id;
          if(id>=17&&id<=24||id>=36&&id<=38)return 319+id;
          if(id===77||id===43||id===70)return 332;
          if(id>=14&&id<=16||id>=64&&id<=66||id>=81&&id<=83)return 315+id/10;
          if(id>=11&&id<=13)return 365+id;
          if(id>=33&&id<=35||id>=59&&id<=63||id>=78&&id<=80)return 220;
          if(id>=1&&id<=5&&guide.magicPanel.cost<=6)return 160;
          return 0;
        }
        if(id===70)return 240;
        if(id===73)return 221;
        if(id===50 || id===45 && player.maxLife-player.life>=22)return 200;
        if(id===46 && attack>=player.life)return 201;
        if(id>=52 && id<=54)return 188+id;
        if(id>=30 && id<=32)return 147+id;
        if(id>=25 && id<=29)return 145+id;
        if(id===58 || id===71)return 159;
        if(id>=6 && id<=13)return (type==='currentCombo'?72:138)+id;
        if(id>=17 && id<=24)return (type==='currentMp'?170:115)+id;
        if(id===51||id===67&&player.mp<12||id===68||id===69)return 130;
        if(id>=64 && id<=66)return 85+id;
        if(id>=14 && id<=16)return 124+id;
        if(id<=5)return 128+id;
        if(id===46 && attack>16 || id===45&&player.life<player.maxLife)return 118;
        if(id>=39&&id<=41)return 98;
      }
      if (id === 71 || id === 70) return 120;
      if (id >= 6 && id <= 13) return (type === 'currentCombo' ? 38 : 80) + id;
      if (id >= 14 && id <= 16) return 75 + id;
      if (id <= 5) return 62 + 5 * id;
      if (id >= 17 && id <= 24) return (type === 'currentMp' ? 77 : 49) + id;
      if (id >= 64 && id <= 66) return 69;
      if (id >= 55 && id <= 57) return 67;
      if (id === 75 || id === 84 || id >= 67 && id <= 69) return 65;
      if (id >= 52 && id <= 54) return 54;
      return 1;
    }
    const picked=[...guide.rewards].sort((a,b) => value(b)-value(a))[0];
    return answer({ kind: 'reward', id: picked!=null&&value(picked)>0?picked:null });
  }
  if (!moves || moves.length !== hand.length) throw Error('Missing hand hints');
  let legal = moves.map((m,i) => i).filter(i => moves[i].legal);
  const skill = id => skills.find(a => a.id === id);
  const target = (id, score) => skills.filter(a => a.id === id).sort((a,b) =>
    score(hand[b.targetHandIndex],b.targetHandIndex) - score(hand[a.targetHandIndex],a.targetHandIndex))[0];
  const play = handIndex => answer({ kind: 'play', handIndex });
  const end = () => answer({ kind: 'endTurn' });
  const finish = legal.find(i => moves[i].progress >= objective?.count);
  if (finish != null && view.breakConditions.length === 1 && field!==151) return play(finish);
  if(apprentice){
    if(skill(206)&&player.mp<40)return answer(skill(206));
    if(skill(205))return answer(skill(205));
    const magic=skills.find(s=>s.kind==='bigMagic');
    const {cost,effects}=guide.magicPanel;
    const drawTo=effects.find(i=>i>=64&&i<=66);
    if(magic&&(hand.length<(drawTo?drawTo-61:8)||!legal.length||effects.some(i=>i>=6&&i<=13||i>=52&&i<=54)))return answer(magic);
    if(skill(201)&&player.life<player.maxLife)return answer(skill(201));
    const burn=target(203,c=>c.n),dust=target(611,c=>c.n);
    const n=dust?hand[dust.targetHandIndex].n:0;
    const sum=comet?board.reduce((s,c)=>s+c.n,0):combo;
    const close=comet?n*sum>=objective.count:n*(2*combo+n+1)/2>=objective.count;
    if(dust&&n>=6&&(close||n>=15||comet&&n>=9&&sum>=50))return answer(dust);
    if(hand.some(c=>c.option==='square')&&legal.length){
      // All generated diamonds have the same effect. Keep one as a link,
      // play the highest legal number first to raise the board sum.
      return play(legal.sort((a,b)=>hand[b].n-hand[a].n||moves[b].draw-moves[a].draw)[0]);
    }
    if(burn&&hand[burn.targetHandIndex].n>=5&&(!legal.length||player.mp<cost||player.life<=attack||hand[burn.targetHandIndex].n>=13&&player.mp<40))return answer(burn);
    if(!legal.length){
      if(dust&&n>=6)return answer(dust);
      if(comet&&skill(604)&&hand.length<=3&&(player.mp>=cost+40||player.life<=attack||combo>=3))return answer(skill(604));
      if(comet&&skill(609)&&(player.mp>=cost+25||player.life<=attack||combo>=9))return answer(skill(609));
      if(skill(301)&&attack>=12&&(player.life<=attack+18||player.mp>=cost+10))return answer(skill(301));
      return end();
    }
  }
  if(hard && field===151){
    const {payoutTable,enemyPayoutTable}=view.fieldEffectMemory;
    const opposing=view.enemyHand;
    if(opposing.length!==view.enemy.handCount)throw Error('Missing public showdown hand');
    const enemyFlat=view.enemy.buffs.find(b=>b.id===204)?.value||0;
    const ownFlat=player.buffs.find(b=>b.id===204)?.value||0;
    const value=cards=>Math.max(0,pokerScore(cards,payoutTable)-ownFlat);
    const rival=cards=>Math.max(0,pokerScore(cards,enemyPayoutTable)-enemyFlat);
    const enemy=rival(opposing),now=value(board),margin=now-enemy;
    if(margin>=objective.count)return end();
    const limit=chapter===1506?8:Infinity;
    const line=(pile,rest,depth,cap)=>{
      let v=value(pile);
      if(depth===0||pile.length>=limit)return v;
      for(const j of rest){
        if(expanded>=cap)break;
        const c=hand[j];if(!normal(pile.at(-1),c))continue;
        expanded++;
        const gain=draws(pile.at(-1),c)?(pile.length+1<limit?14:0):0;
        v=Math.max(v,gain+line([...pile,c],rest.filter(i=>i!==j),depth-1,cap));
      }
      return v;
    };
    if(skill(206)&&player.mp<35)return answer(skill(206));
    if(skill(205))return answer(skill(205));
    if(skill(305)&&view.enemy.mp>=6&&player.mp<40)return answer(skill(305));
    if(skill(103)&&view.turn<=3)return answer(skill(103));
    if(skill(307)&&opposing.length>=2&&enemy>now+6&&(!legal.length||enemy>=43))return answer(skill(307));
    if(skill(605)&&opposing.length&&combo<limit){
      const pick=skills.filter(s=>s.id===605).map(s=>{
        const card=opposing[s.targetHandIndex];
        const after=rival(opposing.filter((_,j)=>j!==s.targetHandIndex));
        return {s,v:enemy-after+card.n+Number(normal(board.at(-1),card))*6+hand.filter(h=>draws(h,card)).length*7};
      }).sort((a,b)=>b.v-a.v);
      return answer(pick[0].s);
    }
    if(skill(102)&&hand.length<=3&&combo+hand.length<limit)return answer(skill(102));
    if(skill(101)&&hand.length<=4&&combo+hand.length<limit+1)return answer(skill(101));
    if(skill(302)&&hand.length>=4 && combo<limit-2){
      const mono=target(302,c=>c.suit===board.at(-1)?.suit?50:c.n);
      if(hand.some(c=>c.suit!==hand[mono.targetHandIndex].suit))return answer(mono);
    }
    const picks=legal.map(i=>{
      const pile=[...board,hand[i]];
      expanded++;
      const score=line(pile,hand.map((_,j)=>j).filter(j=>i!==j),6,expanded+240);
      return {i,score:score+(combo+1<limit?moves[i].draw*15:0)+.01*value(pile)};
    }).sort((a,b)=>b.score-a.score);
    if(combo<limit&&picks.length){
      if(!combo&&picks[0].score<Math.min(38,enemy)&&hand.length>=3&&skill(104))return answer(skill(104));
      return play(picks[0].i);
    }
    if(combo<limit){
      if(skill(609))return answer(skill(609));
      if(skill(704)&&hand.length&&view.deckCount)return answer(skill(704));
    }
    if(skill(301)&&enemy>0&&(margin<0||margin+40>=objective.count||player.mp>=30))return answer(skill(301));
    if(skill(307)&&opposing.length&&margin<0)return answer(skill(307));
    if(skill(202)&&margin<0&&player.life<player.maxLife)return answer(skill(202));
    if(skill(203)&&hand.length&&margin<0)return answer(target(203,c=>c.n));
    return end();
  }
  if(hard && field===14){
    const rules=view.fieldEffectMemory.ruleMap, chase=type==='sephyRuleViolation';
    const targetStop=rules.noTurnEndExcept4||type==='comboExact';
    const safeStop=targetStop?(combo===4||combo===8):combo>=4;
    const violations=(a,b,c)=>Number(rules.noMinorCard&&b&&!b.option&&!c.option&&c.n<b.n||false)+
      Number(rules.noSameColor&&a?.suit===c.suit&&b?.suit===c.suit);
    const threshold=type==='comboExact'?4:combo<4?4:8;
    if(type==='comboExact'&&player.skillIds.includes(306)&&view.turn===1&&!combo&&player.mp===0){
      // The first play earns the seed's 1 MP but also gives the rival 1 MP.
      // Reserve a card that can pay both their balance and the full target.
      const high=hand.findIndex(c=>c.n>=objective.count+view.enemy.mp+1);
      const start=legal.find(i=>i!==high);
      if(high!==-1&&start!=null)return play(start);
      if(skill(104))return answer(skill(104));
    }
    if(chase&&rules.mp50&&player.skillIds.includes(501)){
      // In 4-6 a full mana bar makes *every* play count. Bank the first
      // hand, then break the first target to cover the second end-turn.
      // Unplayed ordinary cards return 5 MP each, retained squares do not.
      const reserve=hand.filter(c=>!c.option).length*5;
      if(view.turn===1&&!combo){
        if(reserve<20&&skill(104))return answer(skill(104));
        return end();
      }
      if(skill(206)&&player.mp<50)return answer(skill(206));
      if(player.mp<50){
        const sale=target(306,c=>c.n);
        if(skill(104)&&!combo&&sale&&player.mp+reserve-10+hand[sale.targetHandIndex].n<50)return answer(skill(104));
        if(sale&&hand[sale.targetHandIndex].n>=objective.count+view.enemy.mp)return answer(sale);
        if(view.enemy.stunTurn>0&&combo===0&&reserve>0)return end();
        const burn=target(203,c=>c.n);
        if(burn&&hand[burn.targetHandIndex].n>=6)return answer(burn);
      }
    }
    if(skill(206)&&player.mp<25)return answer(skill(206));
    if(type==='comboExact'&&skill(306)){
      const sale=target(306,c=>c.n);
      if(hand[sale.targetHandIndex].n>=view.enemy.mp+objective.count)return answer(sale);
    }
    if(skill(301)&&attack>=35&&player.life<=attack+15)return answer(skill(301));
    if(skill(202)&&player.life<=attack+20&&player.life<player.maxLife)return answer(skill(202));
    if(!chase&&rules.mp50&&player.mp>=48){
      if(skill(301)&&attack>0)return answer(skill(301));
      if(skill(609)&&hand.length<=5)return answer(skill(609));
      if(skill(101)&&hand.length<=5)return answer(skill(101));
      if(skill(202)&&player.life<player.maxLife)return answer(skill(202));
      if(skill(105)&&hand.length<7)return answer(skill(105));
    }
    if(!chase&&safeStop&&targetStop&&(!view.enemy.stunTurn||type==='comboExact'||combo===8))return end();
    if(chase&&combo!==4&&combo!==8&&objective.count===1)return end();
    const search=(a,b,rest,left,cap)=>{
      if(!left)return 0;
      let top=0;
      for(const i of rest){
        if(expanded>=cap)break;
        const c=hand[i];if(!normal(b,c))continue;
        const bad=violations(a,b,c);
        if(!chase&&bad)continue;
        expanded++;
        const draw=draws(b,c)?3:0;
        top=Math.max(top,10+draw+(chase?bad*18:0)+search(b,c,rest.filter(j=>j!==i),left-1,cap));
      }
      return top;
    };
    const choices=legal.map(i=>{
      const c=hand[i], b=board.at(-1);
      const bad=violations(board.at(-2),b,c)+Number(rules.mp50&&player.mp>=50)+Number(rules.hand8&&hand.length>=8);
      expanded++;
      const path=search(b,c,hand.map((_,j)=>j).filter(j=>j!==i),Math.min(6,Math.max(0,threshold-combo-1)),expanded+240);
      return {i,bad,score:path+5*moves[i].draw+(chase?bad*30:-bad*200)+(c.option?-1:-c.n*0.1)};
    }).sort((a,b)=>b.score-a.score);
    const best=choices[0];
    if(chase&&best&&best.bad)return play(best.i);
    if(!chase&&safeStop&&(!best||best.bad||targetStop&&best.score<25))return end();
    if(!best||best.bad||combo===0&&best.score<15){
      if(skill(104)&&hand.length&&!combo)return answer(skill(104));
      if(skill(609)&&hand.length<7)return answer(skill(609));
      if(skill(101)&&hand.length<=5)return answer(skill(101));
      if(skill(105)&&hand.length<=6)return answer(skill(105));
      if(skill(102)&&hand.length<5)return answer(skill(102));
    }
    if(best && (chase||!best.bad||combo===3||combo===7||objective.count===1))return play(best.i);
    if(skill(301)&&attack>=10)return answer(skill(301));
    return end();
  }
  // Ex3-3: a reply spoils this entire turn. Extra cards on the public board
  // are the opponent's plays. While there is no reply the UI markers stay
  // valid for the remaining hand; never extrapolate beyond the first reply.
  const avoid = field === 53 && type === 'avoidEnemySendCard';
  const interrupted = avoid && combo > view.sendCardCountThisTurn;
  if (interrupted && view.enemy.currentAtk <= 0) return end();
  const quiet = avoid && !interrupted ? legal.filter(i => moves[i].reply == null) : [];
  if (quiet.length) legal = quiet;
  const smallHand = type === 'handIsUnder';
  const x = hand.filter(c => c.suit === 'x').length;
  if(hard){
    if(lightning){
      const damage=i=>moves[i].lifeGuide.isHeal?-5:moves[i].lifeGuide.amount;
      const safe=legal.filter(i=>damage(i)<player.life);
      const risk=safe.length?Math.min(...safe.map(damage)):Infinity;
      const needHeal=player.life<=Math.min(90,risk+35)||player.life<=attack&&!safe.length;
      if(skill(305)&&view.enemy.mp>=10)return answer(skill(305));
      if(needHeal&&skill(202))return answer(skill(202));
      // Swap while there is still enough life to fund a full heal. At
      // 1..19 MP the swap itself keeps us alive but demands a new decision.
      const canRefill=player.skillIds.includes(202)&&!player.usedSkills[202]&&player.life>=20;
      if(skill(710)&&player.mp>0&&((needHeal&&player.mp>player.life&&player.life<40)||
          (canRefill&&player.mp<20&&player.life<=Math.max(60,attack))))return answer(skill(710));
      if(skill(205))return answer(skill(205));
      if(skill(206)&&player.mp<36)return answer(skill(206));
      if(skill(204)&&player.life<=110&&hand.length<=4&&(!player.skillIds.includes(202)||player.usedSkills[202]))return answer(skill(204));
      if(!combo&&skill(104)&&!safe.some(i=>moves[i].thunder==='enemy')&&(type==='invincible'||safe.filter(i=>!moves[i].thunder).length<=2))return answer(skill(104));
      if(!safe.length||risk>=13){
        if(skill(104)&&!combo)return answer(skill(104));
        if(skill(607)&&hand.length&&combo>=5)return answer(skill(607));
        if(skill(101)&&view.deckCount)return answer(skill(101));
        if(skill(609))return answer(skill(609));
        if(skill(307)&&view.enemy.handCount&&safe.length)return answer(skill(307));
        if(skill(301)&&attack>=22&&(!safe.length||attack<=risk+40))return answer(skill(301));
        if(!safe.length||attack<=risk&&(player.life<=player.maxLife/2||player.mp>=0))return end();
      }
      if(safe.length)legal=safe;
    }
    const bestSell=target(306,c=>c.n);
    if(bestSell && hand[bestSell.targetHandIndex].n>=view.enemy.mp+objective.count)return answer(bestSell);
    if(skill(608) && hand.some(c=>c.option==='triangle'))return answer(skill(608));
    if(skill(208)&&skills.some(a=>a.kind==='skill'&&a.id!==208))return answer(skill(208));
    if(skill(201) && (combo>0||player.life<player.maxLife))return answer(skill(201));
    if(skill(103)&&combo<5)return answer(skill(103));
    if(!lightning&&skill(204)&&player.maxLife-player.life>=60 && hand.length<=4)return answer(skill(204));
    if(skill(304)&&view.enemy.mp>=28 && hand.length<=5)return answer(skill(304));
    if(skill(604)&&hand.length<=(field===14?1:2))return answer(skill(604));
    if(skill(602)&&hand.length>=3)return answer(skill(602));
    if(skill(110)&&hand.length<=3)return answer(skill(110));
    if(skill(203)&&field===52){
      const blaze=target(203,c=>c.n);
      if(hand[blaze.targetHandIndex].n>=12 && (player.life<=attack+20||player.mp<12))return answer(blaze);
    }
  }
  if (skill(205)) return answer(skill(205));
  if (skill(206) && player.mp < 40) return answer(skill(206));
  if (skill(305) && view.enemy.mp >= 6 && player.mp <= 40) return answer(skill(305));
  if (skill(307) && view.enemy.handCount && !interrupted && ['avoidEnemySendCard','enemyHandIsEmpty'].includes(type)) return answer(skill(307));
  if (skill(202) && player.life <= player.maxLife * .45 && !lightning) return answer(skill(202));
  if ([31,32].includes(field) && legal.length && legal.every(i=>moves[i].thunder==='player')) {
    if (skill(102) && hand.length<5) return answer(skill(102));
    if (skill(101) && view.deckCount) return answer(skill(101));
    if (skill(104) && !combo) return answer(skill(104));
    if (skill(609)) return answer(skill(609));
    if (skill(708) && combo && player.life<player.maxLife) return answer(skill(708));
    if (combo && view.enemy.currentAtk<=0 && view.enemy.stunTurn<=0) return end();
  }
  if (skill(302) && hand.length >= 5 && (!avoid || !interrupted && !view.enemy.handCount)) {
    const suit = target(302,c=>c.option ? -100 : c.suit===board.at(-1)?.suit ? 10 : c.n);
    if(!hand[suit.targetHandIndex].option && hand.some(c=>c.suit!==hand[suit.targetHandIndex].suit && !c.option))return answer(suit);
  }
  const dust = target(611,c=>c.option ? 0 : c.n);
  if (dust && hand[dust.targetHandIndex].n >= (field === 52 ? 13 : 6)) return answer(dust);
  const high = target(711,c => c.n);
  if (high && (hand[high.targetHandIndex].n >= 6 || !legal.length && hand[high.targetHandIndex].n >= 2)) return answer(high);
  if (skill(702) && (type === 'sendX' || type === 'tensionIsEmpty' && guide.tension === 3 ||
      hand.length >= 4 && x <= 1 && type !== 'tensionIsEmpty' || chapter === 11201 && guide.tension === 0)) return answer(skill(702));
  if (skill(707) && (!legal.length || hand.filter(c => c.option === 'triangle').length >= 2 && type !== 'holdingSpecialCard')) return answer(skill(707));
  if (skill(712) && hand.filter(c => c.option === 'charm').length >= 2 && type !== 'sendHeart') return answer(skill(712));
  if (avoid && !interrupted && !quiet.length) {
    if (skill(101) && view.deckCount && hand.length) return answer(skill(101));
    if (skill(709) && view.enemy.handCount) return answer(skill(709));
  }
  if (!avoid && skill(709) && (type === 'enemyHandIsEmpty' && hand.length === 0 && view.enemy.handCount > 0 ||
      type !== 'enemyHandIsEmpty' && hand.length <= 1 && view.enemy.handCount >= 3)) return answer(skill(709));
  const magic = skills.find(a => a.kind === 'bigMagic');
  if (magic && (hand.length <= 7 || !legal.length)) return answer(magic);
  if (skill(102) && hand.length <= 3 && !smallHand) return answer(skill(102));
  if (skill(101) && hand.length < 8 && (type === 'handCount' || type === 'handIsAbove')) return answer(skill(101));
  if (chapter === 5506 && combo && view.enemy.currentAtk <= 0) return end();
  if (!legal.length) {
    if (interrupted) return end();
    if (skill(609)) return answer(skill(609));
    if (dust && hand[dust.targetHandIndex].n >= 2) return answer(dust);
    if (skill(105)) return answer(skill(105));
    if (skill(707)) return answer(skill(707));
    if (skill(705)) return answer(target(705,c=>-c.n));
    if (skill(706)) return answer(target(706,c=>-c.n));
    if (skill(702)) return answer(skill(702));
    if (skill(701)) return answer(target(701,c=>c.n));
    if (skill(712) && hand.some(c => c.option)) return answer(skill(712));
    if (skill(102) && hand.length < 5) return answer(skill(102));
    if (skill(101) && view.deckCount) return answer(skill(101));
    if (skill(104) && hand.length) return answer(skill(104));
    if (skill(704) && hand.length) return answer(skill(704));
    if (skill(708) && combo && player.life < player.maxLife) return answer(skill(708));
    if (skill(709) && view.enemy.handCount && !hand.length) return answer(skill(709));
    if (hard && skill(301) && attack>=10) return answer(skill(301));
    if (hard && skill(202) && player.life<=attack && player.life<player.maxLife) return answer(skill(202));
    if (skill(202) && player.life < player.maxLife * .72) return answer(skill(202));
    if (skill(203) && hand.length) return answer(target(203,c=>c.n));
    return end();
  }
  const observed = board.at(-1);
  const seenSuits = new Set(board.filter(c => c.suit !== 'x').map(c => c.suit));
  const future = (a, rest, depth, reverse, budget) => {
    if (!depth || !rest.length) return 0;
    let best = 0;
    for (let k=0; k<rest.length; k++) {
      if (expanded >= budget) break;
      const b = rest[k];
      if (b.option === 'triangle') continue;
      const linked = normal(a,b);
      if (field === 16 ? reverse && linked : !linked) continue;
      expanded++;
      const extra = draws(a,b) ? 2.8 : 0;
      const next = rest.slice(); next.splice(k,1);
      const gain = 2.4 + (smallHand ? -extra * 0.45 : extra) +
        (a.suit === 'x' && b.n === a.n && field === 11 ? 3 : 0) +
        (field === 12 && b.suit === 'x' && guide.tension > 0 ? 1.5 : 0);
      best = Math.max(best, gain + 0.81 * future(b,next,depth-1,reverse || !linked,budget));
    }
    return best;
  };
  const candidates = legal.map(i => {
    const m = moves[i], c = hand[i];
    const rest = hand.filter((_,j)=>j!==i && (!quiet.length || moves[j].reply == null));
    if (field === 51) for (let k=0;k<rest.length;k++) {
      const t = rest[k];
      if (!t.option) rest[k] = t.n === 1 ? { n: 0, suit: 'u', option: 'triangle' } : {...t,n:t.n-1};
    }
    const invalid = field === 16 && !normal(observed,c);
    expanded++;
    const path = future(c,rest,6,guide.reverse || invalid,expanded + 240);
    let score = path + m.draw * (smallHand ? -3 : 4.2);
    if (m.progress >= objective?.count) score += 30;
    else if (['count','currentBoardSum','inverseCount','diff','countMinus','pokatoroScore'].includes(type)) score += Math.min(8,m.progress*0.6);
    else if (!['card','currentCombo','totalCardCount','handCount','currentLife','currentMp','lifeIsNotMax'].includes(type)) score += Math.min(10,m.progress*6);
    if (field === 11 && c.suit === 'x' && rest.some(t=>t.n===c.n)) score += 4;
    if (field === 12 && type === 'tensionIsEmpty' && c.suit === 'x') score += 9;
    if (field === 13) {
      if (m.newSuit) score += 3;
      if (c.suit === 'x' && !board.some(t=>t.suit==='x') && seenSuits.size < 3 && m.draw < 3 && rest.length > 1) score -= 13;
    }
    if (field === 16 && invalid) score += ['enemyMpIsBelow','sendInvalidCard','inverseCount'].includes(type) ? 7 : -3;
    if (m.thunder === 'enemy') score += 25;
    if(lightning&&(player.life<=player.maxLife/2||player.mp>=0||type==='invincible')){
      if(m.thunder==='player')score-=m.lifeGuide.amount;
      score+=m.draw*8;
      if(type==='invincible'&&m.thunder==='enemy')score+=20;
    }
    if (m.thunder === 'player') score -= type === 'eclairThunder' ? 4 : 20;
    if (field === 53 && m.reply != null) score += type === 'avoidEnemySendCard' ? -30 :
      type === 'enemyHandIsEmpty' && m.reply ? -9 : 5;
    if (field === 54 && m.sync) score += 21;
    if (field === 54 && !m.sync && !c.option && hand.some(t=>t.option)) score -= 7;
    if (field === 52 && !c.option) score += Math.min(6,c.n * .45);
    if (field === 55 && !c.option && type !== 'sendHeart') score += 4;
    if (chapter === 11301 && !board.some(t=>t.suit==='x')) {
      score -= c.n * 3;
      if (c.suit==='x' && hand.some((t,j)=>t.n===c.n && moves[j].legal && moves[j].newSuit)) score -= 30;
    }
    if (chapter === 11401) {
      if (observed && !c.option && !observed.option && c.n < observed.n || board.length>=2 && board.at(-2).suit===c.suit && observed.suit===c.suit) score -= 30;
      if (!c.option) score += 9 - c.n;
    }
    if (chapter === 11501) score -= c.n * 6;
    return {i, score, path};
  }).sort((a,b)=>b.score-a.score || a.i-b.i);
  const best = candidates[0];
  if (skill(104) && !combo && hand.length >= 4 && best.path < 4 && !moves[best.i].draw && best.score < 7) return answer(skill(104));
  if (skill(701) && !best.path && !moves[best.i].draw && hand.length <= 2) return answer(target(701,c=>c.n));
  return play(best.i);
}

module.exports = { hints, recommend, pokerScore };
