'use strict';

// Public skill descriptions, passed in once by the offline experiment. The
// chooser has no adapter, seed, deck, reward history or simulated future menu.
function makeChooser(rewards) {
  const byId = new Map(rewards.map(r => [r.id, r]));
  return function choose(view, guide, fallback) {
    if (view.observation !== 'player-visible' || view.phase !== 'level_up' ||
        view.fieldEffectId !== 52 || !view.player.skillIds.includes(501)) return fallback;
    const {player:p, enemy:e, hand, board} = view;
    const {cost, effects} = guide.magicPanel;
    const present = new Map(effects.map(id => {
      const r = byId.get(id);
      return [r.category, r.value];
    }));
    const amount = k => present.get(k) || 0;
    const has = id => p.skillIds.includes(id);
    const remaining = (id,n) => has(id) && (p.usedSkills[id] || 0) < n;
    const objective = view.breakConditions[0].type;
    const dust = has(611) && objective === 'currentCombo';
    const everySix = objective === 'comboEveryTime';
    const manaGoal = objective === 'currentMp';
    const sumGoal = objective === 'currentBoardSum';
    const growth = amount(2) + amount(3);
    const boost = p.buffs.some(b=>b.id===2006);
    const small = has(609);
    const shield = remaining(301,3) && p.mp >= 10;
    const attack = Math.max(0,e.currentAtk-(e.buffs.find(b=>b.id===204)?.value||0));
    const danger = attack >= p.life && !shield;
    const hit = Math.max(0,e.originalAtk - 4*e.reduceAtkPerCombo);
    const healing = amount(7)+amount(8)+4*amount(18);
    const income = amount(5)+amount(6)+amount(10);
    const leveling = amount(11)+amount(12)+amount(30);
    const high = Math.max(0,...hand.map(c=>c.option ? 0 : c.n));
    const lowLife = healing < hit && p.life + healing <= 2*hit;
    const early = view.turn <= 3 && !leveling;
    const canScale = remaining(203,3) || remaining(301,3) || !lowLife;
    const pressure = Math.max(0,e.mp + 4 - amount(31));
    const slots = 7 - effects.length;
    const needed = Number(!healing)+Number(!income)+Number(!growth && !manaGoal);
    const mpPerTurn = income + 4*(has(205)?2:1);
    const original = byId.get(fallback.id);
    // Do not trade a large heal or a permanent discount for delayed income.
    // In particular, Flame already pays MP and Siphon needs MP on the other side.
    const lifePick = original && [7,8,18].includes(original.category);
    const protect = fallback.id===50 || fallback.id===71 ||
      fallback.id===45 && p.maxLife-p.life>=hit ||
      lifePick && (view.turn<=2 || healing<hit) ||
      original?.category===31 && !amount(31) ||
      everySix && original?.category===22;
    if (!danger && protect) return fallback;

    function rank(id) {
      const {category:k, value, cost:extra, repeat} = byId.get(id);
      const added = value - amount(k);
      const tight = cost+extra > mpPerTurn && p.mp < cost+extra+10;
      const optional = repeat && !present.has(k) && slots<=needed;
      // Instant saves apply before the opponent acts. A learned heal may have
      // to wait a full turn, and won't cover this attack if we already cast.
      if (danger && (id===46 || id===45 && p.maxLife>attack || id===50 && p.life+30>attack))
        return [130,'survive'];
      if (id===73 || id===70 && (growth || high>=20)) return [120,'growth'];
      if (id===58) return [116,'level'];
      if (id===50) return [lowLife ? 118 : 113,'survive'];
      if (id===45) return [Math.min(112,3*(p.maxLife-p.life)),'survive'];
      if (id===46) return [attack>0 && !shield ? 109 : attack>12 ? 82 : 0,'survive'];
      if (id===71 || id===84) return [cost>=mpPerTurn ? 113 : id===71 ? 101 : 66,'mana'];
      if (id===72) return [e.mp>=24 ? 110 : e.mp*2,'suppress'];
      if (id===70) return [78,'chain'];
      if (id===51 || k===23) {
        const gain = id===51 ? 20 : Math.floor(p.maxMp*value/100);
        const gate = dust ? 40 : small ? 30 : cost;
        const unlock = p.mp<gate && p.mp+gain>=gate;
        return [unlock && (high>=12 || small) ? 111 : Math.min(96,4*gain),'mana'];
      }
      if (k===21) return [early ? 110 : leveling ? 67 : 94,'level'];
      if (k===31) {
        // Keeping MP below 30 protects both next turn's draw and base attack.
        if (amount(k)>=5 && pressure<12) return [0,'suppress'];
        return [pressure>=22 ? 119 : sumGoal || everySix ? 104 : 81,'suppress'];
      }
      if (k===2 || k===3) {
        // A large number is a source of diamonds for Stardust, a refill for
        // Flame, and adds to every later play in a board-sum chapter.
        const need = dust || objective==='countMinus' || boost && !tight || sumGoal && k===2;
        return [need && canScale ? 108+Math.min(6,added) : tight ? 43 : growth ? 88 : 92,'growth'];
      }
      if (k===7 || k===8 || k===18) {
        const benefit = added*(k===18 ? 4 : 1);
        const enough = healing>=hit && p.maxLife>hit;
        return [enough ? 44 : (lowLife ? 100 : 88)+Math.min(15,benefit),'survive'];
      }
      if (k===5 || k===6 || k===10) {
        const short = cost>=mpPerTurn || !income && p.mp<10 && !remaining(206,1);
        return [manaGoal ? 114 : short ? 106 : income ? 57 : dust ? 93 : 84,'mana'];
      }
      if (k===12 || k===30 || k===11) {
        if (leveling || optional) return [0,'level'];
        return [k===11 ? dust && growth ? 88 : 23 : early && canScale ? 112 : 85,'level'];
      }
      if ([1,4,9,19,22].includes(k)) {
        const bridge = k===4 || k===22;
        const short = everySix && board.length%6+hand.length<6;
        return [optional || tight && !bridge ? 0 : short ? 104 : everySix ? 94 : bridge ? 70 : 32,'chain'];
      }
      return [0,'skip'];
    }
    let best = {id:null, route:'skip', score:0};
    for (const id of guide.rewards) {
      const [score,route] = rank(id);
      if (score>best.score || score===best.score && score>0 && id===fallback.id) best={id,route,score};
    }
    // Seed buys the first shield but does not replenish later turns. Keep the
    // board-sum build unless the enemy is about to cast, an immediate save is
    // available, or the shield makes a single-turn immunity redundant.
    if (sumGoal && best.score<130 && !(pressure>=22 && best.route==='suppress')) {
      if (has(206) && !(fallback.id===46 && shield)) return fallback;
      if (original && [5,6,10].includes(original.category) && !income) return fallback;
      if (original?.grade>1 && cost>=mpPerTurn && best.route==='growth') return fallback;
    }
    return best;
  };
}

module.exports = {makeChooser};
