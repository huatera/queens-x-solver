'use strict';
// Bounded receding-horizon search; all transitions are performed by the original X engine.
const { performance } = require('node:perf_hooks');
// The original Pokatoro evaluator, injected from the engine realm so showdown scores
// in the search match the real showdown exactly. Set once by the adapter at first use.
let PokatoroClass = null;
function setPokatoroClass(P) { PokatoroClass = P; }
// The original Masterdata, injected from the engine realm so scoring can ask the
// engine's own skill rows (cost, limitCount, isFieldEffect) instead of guessing.
let Masterdata = null;
function setMasterdata(md) { Masterdata = md; }
function pokatoroScores(s, memory) {
  if (!PokatoroClass || !Array.isArray(s.board.cards)) return null;
  try {
    const evaluator = new PokatoroClass();
    const playerDetail = evaluator.eval(s.board.cards, memory.payoutTable, null).detail;
    const enemyDetail = evaluator.eval(s.enemy.hand.cards, memory.enemyPayoutTable, null).detail;
    const playerFlat = s.player.buffState.getBuffValue('flat') || 0;
    const enemyFlat = s.enemy.buffState.getBuffValue('flat') || 0;
    const playerScore = Math.max(playerDetail.score - playerFlat, 0);
    const enemyScore = Math.max(enemyDetail.score - enemyFlat, 0);
    return { playerScore, enemyScore, win: playerScore > enemyScore };
  } catch (error) { return null; }
}
// How much MP this chapter can still convert into something useful.
//
// The original only lets MP pay for skills (SkillFacade.invoke: member.mp -=
// currentCost) and big magic. Each personal skill has a finite per-chapter use
// count (skill.limitCount, clamped by skillLimitOverrides, counted in
// usedSkillCountMap), so once those are spent the leftover MP can never be turned
// into anything -- and turn end even *refunds* 5 MP per unplayed hand card
// (bundle 92842), which is what makes "end the turn early and bank MP" a trap
// rather than a plan.
//
// Returns Infinity when a sink is unbounded, so callers can cap without lying:
//   - a personal skill with unlimited uses (limitCount -1)
//   - a big-magic module (repeats every turn)
//   - a field-effect skill that is not purely informational, or one whose effect
//     reads MP itself (reverse / rebalance turn MP into another resource)
//
// Skill 703 「透视之眼」 (FE14) costs 10 MP but only adds the "eyes" buff, which is
// read solely by sephyRuleAlertMessage -- a UI hint. Counting it as a sink would
// make the scorer believe dead MP is still spendable, so addBuff-only field-effect
// skills are excluded here.
function spendableMp(state) {
  const player = state.player;
  const md = Masterdata;
  if (!md) return Infinity;
  const module = state.fieldEffect && state.fieldEffect.module;
  if (module && typeof module.currentBigMagicCost === 'function') return Infinity;
  let capacity = 0;
  const skills = new Set(player.skillIds || []);
  // The chapter's own field-effect skill is not in skillIds; it is the fourth slot.
  if (state.fieldEffect && state.fieldEffect.skillId) skills.add(state.fieldEffect.skillId);
  for (const id of skills) {
    const skill = md.get('skills', id);
    if (!skill) continue;
    if (skill.isInstant) continue;                 // already resolved at setup
    const isField = !!skill.isFieldEffect;
    // MP-to-other-resource conversions keep MP valuable whatever the cost.
    if (skill.effectKey1 === 'reverse' || skill.effectKey2 === 'reverse' ||
        skill.effectKey1 === 'rebalance' || skill.effectKey2 === 'rebalance') return Infinity;
    const cost = Math.max(0, Number(skill.cost) || 0);
    if (cost === 0) continue;                      // free: no MP demand
    if (isField) {
      // A field-effect skill refreshes every turn end (bundle 96370), so its cost is
      // a repeated sink -- unless the only thing it does is raise a UI hint.
      if (skill.effectKey1 === 'addBuff' && !skill.effectKey2) continue;
      return Infinity;
    }
    const limit = player.skillLimitOverrides && player.skillLimitOverrides[id] != null
      ? player.skillLimitOverrides[id] : skill.limitCount;
    if (limit === -1) return Infinity;             // unlimited uses
    const used = (player.usedSkillCountMap && player.usedSkillCountMap[id]) || 0;
    capacity += Math.max(0, limit - used) * cost;
  }
  return capacity;
}

function meteoraPotential(state) {
  const hand = state.player.hand.cards;
  const normal = hand.filter(c => c.option !== 'triangle');
  const compatible = (a, b) => !a || a.option === 'square' || a.option === 'charm' ||
    b.option === 'square' || b.option === 'charm' || a.suit === b.suit || Math.abs(a.n - b.n) <= 1;
  const squares = normal.filter(c => c.option === 'square').length;
  // Extra squares are consumable bridges/defence and vanish at turn end.
  // A linear hoarding bonus made the search discard them instead of playing them.
  let value = (normal.length - squares) * 75 + Math.min(squares, 1) * 35 + Math.max(0, squares - 1) * 5;
  if (!state.player.buffState.hasBuff('fleeze')) {
    // Value actual new synchros as draw/long-combo preparation, not as objective damage.
    // Repeated numbers earn nothing; a completed 1..8 set resets exactly as in FE54.
    const lit = new Set();
    let fresh = 0;
    state.board.cards.forEach((card, index) => {
      const n = card.n % 10;
      if (card.option === null && n === (index + 1) % 10) {
        if (!lit.has(n)) { fresh++; lit.add(n); }
        if ([1, 2, 3, 4, 5, 6, 7, 8].every(p => lit.has(p))) lit.clear();
      }
    });
    value += fresh * 220;
    let previous = state.board.cards.at(-1), number = (state.board.cards.length + 1) % 10;
    const used = new Set(), synchronized = new Set(state.fieldEffect.memory.synchronized);
    for (const weight of [240, 140, 70]) {
      const card = hand.find(c => !used.has(c) && c.option === null && c.n % 10 === number && compatible(previous, c));
      if (!card) break;
      used.add(card);
      if (!synchronized.has(number)) value += weight;
      synchronized.add(number); previous = card; number = (number + 1) % 10;
    }
  }
  return value;
}
function score(node, root) {
  const s = node.state, initial = root.state;
  if (s.isLose()) return -1e12 + (s.turn || 0);
  if (s.isWin()) return 1e12 + s.player.life * 100 - s.turn;
  const conds = s.enemy.breakConditions;
  const broken = initial.enemy.breakConditions.length - conds.length;
  const first = conds[0];
  const fraction = first && first.maxCount > 0 ? Math.max(0, Math.min(1, 1 - first.count / first.maxCount)) : 0;
  let value = broken * 10000 + fraction * 8000;
  // Checked and DELIBERATELY left alone: `invincible` is the one type whose module
  // returns 0 reduction ("出牌不会推进计数。通过某种手段变为0时达成", bundle 2562650),
  // because FE31 drains it with punishment-thunder damage instead
  // (`_reduceEnemyBreakCondition`: `condition.count -= damage`, bundle 2731006).
  //
  // It is tempting to add a term for it, and I nearly did. But the generic `fraction`
  // above reads `first.count / first.maxCount`, and that count DOES fall during play
  // (observed on 3101: 100 -> 58 over 4 turns), so progress is already credited and a
  // second term would double-count it -- exactly the mistake that broke 1306 on all 6
  // seeds when `comboEveryTime` was made monotone. Evidence says nothing is missing
  // here either: 3101 wins 3/3 and 3106 wins 3/3 on the real save.
  //
  // The differences between types live in how `count` moves, not in whether the score
  // can see it. Only add a per-type term when a measured loss proves the generic term
  // steers wrong for that type.
  value += Math.min(s.player.life, 500) * 2 + s.player.life / Math.max(1, s.player.maxLife) * 300;
  // MP is only worth what it can still BUY. The loadout's skills have finite
  // per-chapter use counts, so leftover MP is dead weight: turn end even refunds
  // 5 MP per unplayed card (bundle 92842), which is why "end early and bank MP" is
  // a trap rather than a plan. Measured on 1401 before this cap: the plan spent all
  // three 烈焰/压平 uses by turn 9 and still sat on 24 MP, while ending turns at
  // combo 3 paid +20 carma each time (permanent enemy ATK via bundle 93450).
  //
  // Only the *positive* side is capped. Negative MP is a genuine handicap (x-ray
  // specs 503 sets it to -99, so no skill can be paid for at all) and must keep the
  // penalty it always had: clamping it to 0 silently made 5102 look ~119 points
  // better than it is and flipped that game from a win to a loss.
  const mpCap = spendableMp(s);
  const usableMp = s.player.mp < 0 ? s.player.mp
    : (mpCap === Infinity ? Math.min(s.player.mp, 100) : Math.min(s.player.mp, Math.min(mpCap, 100)));
  value += usableMp * 1.2 + s.player.hand.cards.length * 8;
  value -= Math.max(0, s.turn - initial.turn) * 220;
  value += (s.enemy.stunTurn || 0) * 50;
  const combo = s.board.cards.length;
  const need = Number(first?.params?.[0]) || 1;
  if (first?.type === 'comboEveryTime') {
    // Deliberately a SAWTOOTH, and it must stay one.
    //
    // How the original scores: ComboEveryTime.getCountReduction (bundle 2562606)
    // reads `state.board.cards.length + 1`, so the card being placed is counted and
    // the point lands when the resulting board is a multiple of params[0]. Verified
    // by observation on 1306: board 7 -> play 8th card -> board 8, condition 2 -> 1.
    //
    // So `combo % need` is 0 exactly at a scoring board, and this term peaks one card
    // BEFORE it and resets right after. That looks backwards for "reward progress",
    // and it was changed to a monotone `floor(combo / need) * 520` to match the rule.
    // That change lost 1306 on all 6 seeds, including seed 6 which used to win, and
    // regressed BOTH frozen baselines. Reverted.
    //
    // Why the monotone version was wrong: the progress the rule cares about is
    // ALREADY in the score, through the `fraction` term at the top of score(), which
    // reads `first.count / first.maxCount`. Subtracting count is what a scoring board
    // does, and that is counted there once. This term's job is not "how many points
    // have I banked" (double counting) but "how close am I to the next scoring card",
    // and the reset at the multiple is correct because that is where the next cycle
    // begins. Double-rewarding the same count also made the search sprint into deep
    // combos it could not survive.
    value += (combo % need) / need * 500;
  }
  if (first?.type === 'comboExact') {
    // Reduction is 1 only when (board.length + 1) === params[0] (bundle 266-271).
    // For 5506 params[0] is 1, so ONLY the first card of a turn scores: progress comes
    // from the number of turns that opened with a card, one point each.
    // Do NOT penalise extra cards: in FE55 they still cut the incoming attack, which is
    // how the player survives long enough to accumulate those turns.
    const exact = Number(first.params?.[0]) || 1;
    const scored = combo >= exact && exact > 0 ? 1 : 0;
    // With params[0] === 1 the point is scored by the FIRST card, so later cards are
    // purely defensive. With a longer combo the point only lands on the exact card, so
    // reaching it is genuinely the goal of the turn.
    value += scored * (exact === 1 ? 1100 : 700);
    const needCards = Math.ceil((Number(s.enemy.currentAtk) || 0) /
      Math.max(1, Number(s.enemy.reduceAtkPerCombo) || 1));
    value += Math.min(combo, needCards) * 55;
    if (exact === 1 && s.player.hand.cards.length > 0) {
      const reachable = combo + s.player.hand.cards.length;
      value += Math.min(reachable, needCards) * 30;
      if (s.player.hand.cards.length <= 1 && combo < needCards) value -= 420;
    }
    // These objectives take many turns, so each hit is a resource. Prefer lines that
    // still afford the next hit over lines that bank progress but cannot survive it.
    const incoming = Math.max(0, Number(s.enemy.estimatedAtk(s.player)) || 0);
    if (incoming > 0) {
      const buffer = s.player.life - incoming;
      value += Math.max(-600, Math.min(buffer, 200)) * (exact === 1 ? 2.2 : 4.5);
    }
  }
  if (first?.type === 'currentCombo') {
    // Reduction per card is (board.length + 1) (bundle 961-964), so a turn of k cards
    // yields k(k+1)/2: progress is quadratic in cards played.
    //
    // NOTE: the expression below intentionally reduces to remain*(played+remain+1)/2,
    // because `gained` and the subtracted `played*(played+1)/2` cancel. That was first
    // written as a mistake, but an attempt to "fix" it to the literal turn total
    // (played+remain)*(played+remain+1)/2 made 5205 seed 1 flip from WIN to LOSE
    // (verified: 5205 seeds 1-3 all lost after the change). The cancellation leaves a
    // score that scales with the hand's *fuel for the quadratic curve* rather than with
    // cards already committed, and that empirically steers better. Kept deliberately,
    // with the algebra made explicit so it is not "fixed" again by accident.
    const played = combo, remain = s.player.hand.cards.length;
    const gained = played * (played + 1) / 2;
    const reachable = gained + remain * (played + remain + 1) / 2 - played * (played + 1) / 2;
    const target = Math.max(1, Number(first.count) || 1);
    value += (reachable / target) * 2600;
    if (gained >= target) value += 4000;
  }
  if (first?.type === 'currentBoardSum') {
    // Reduction per play is (boardSum + card.n) (bundle 966-972). The board is NOT
    // cleared for Pokatoro-family play but PhasePlayerSelect DOES send the board to
    // discard outside FE151, so this is a per-turn quantity. Empirically 5206 needs
    // ~80 plays across many turns: the score must reward sustained card throughput
    // (MP, hand draw, big magic) rather than a single burst.
    const sum = s.board.cards.reduce((n, c) => n + c.n, 0);
    const target = Math.max(1, Number(first.maxCount) || 1);
    value += (sum / target) * 2600;
    // Long chains are what actually reach the target: value the fuel that extends them.
    // Running the hand dry ends the turn and takes the full hit, so an empty hand with
    // an unaffordable incoming attack is a losing state, not neutral.
    value += s.player.hand.cards.length * 26 + Math.min(s.player.mp, 100) * 3;
    if (s.player.hand.cards.length === 0) {
      const incoming = Math.max(0, Number(s.enemy.estimatedAtk(s.player)) || 0);
      value -= incoming >= s.player.life ? 2200 : 300;
    }
    if (sum >= target) value += 4000;
  }
  if (first?.type === 'countMinus') {
    // Only cards above params[0] contribute: max(card.n - p, 0).
    const p = Number(first.params?.[0]) || 0;
    const big = s.player.hand.cards.filter(c => c.n > p).length;
    value += big * 90;
  }
  if (first?.type === 'currentMp' || first?.type === 'enemyMpIsBelow') value += s.player.mp * 2 - s.enemy.mp;
  if (first?.type === 'handIsAbove' || first?.type === 'handCount') value += s.player.hand.cards.length * 30;
  if (first?.type === 'handIsUnder') value -= s.player.hand.cards.length * 10;
  if (first?.type === 'holdingSpecialCard' || first?.type === 'handSquareCount') {
    value += s.player.hand.cards.filter(c => c.option === 'square').length * 40;
  }
  if (s.fieldEffect?.id === 151 && s.pokerState?.pokerGameResult) {
    value += s.pokerState.pokerGameResult.winner === 'player' ? 5000 : -5000;
  }
  if (s.fieldEffect?.id === 151) {
    // Pokatoro: winThePokatoro reduces ONLY at showdown, by the score difference
    // (bundle 92985-92999). Evaluate both hands with the original Pokatoro class,
    // so the search sees the same scores the real showdown will produce.
    const memory = s.fieldEffect.memory || {};
    const scored = pokatoroScores(s, memory);
    if (scored) {
      const { playerScore, enemyScore, win } = scored;
      value += playerScore * 6 + s.board.cards.length * 25;
      value -= enemyScore * 3;
      if (win) value += 400 + Math.min(playerScore - enemyScore, 400) * 4;
      else value -= 300;
    }
  }
  if (s.fieldEffect?.id === 14) {
    // Ex14 禁忌之路: every violation adds 20 carma, and the original adds the whole
    // carma to enemy ATK at each turn start (bundle 93441-93458), so it compounds.
    const memory = s.fieldEffect.memory || {};
    const carma = Number(memory.carma) || 0;
    const initialCarma = Number(initial.fieldEffect?.memory?.carma) || 0;
    // 1406's objective IS rule violation, so each violation is progress, but the carma
    // it adds becomes permanent attack next turn. This is a race: what decides the
    // action is whether the remaining violations can be produced before the hits land.
    const violationIsGoal = first?.type === 'sephyRuleViolation';
    if (violationIsGoal) {
      const remainingViolations = conds.reduce((n, c) => n + Math.max(0, c.count), 0);
      const remainingGoals = conds.length;
      const nextAtk = Number(s.enemy.currentAtk) || 0;
      // Every surviving turn costs one hit. If the hits already outpace our life,
      // the only winning line is to finish the objectives now.
      const hitsLeft = Math.floor(s.player.life / Math.max(1, nextAtk));
      if (hitsLeft <= 1) value += (carma - initialCarma) * 260;      // spend everything now
      else if (remainingViolations <= 6) value += (carma - initialCarma) * 120;
      else value += (carma - initialCarma) * 40;
      if (remainingGoals === 0) value += 5000;
      // Survivability still matters: prefer lines that keep the last hit affordable.
      value += Math.min(hitsLeft, 6) * 40;
      value -= Math.max(0, remainingViolations - hitsLeft * 4) * 20;
    } else {
      // A violation is a permanent cost, not a one-off: the original adds the whole
      // carma to enemy ATK at every turn start (bundle 93450), so 20 extra carma means
      // 20 more damage on every remaining turn. Charging a flat -26 per carma point
      // undervalued that and let the search trade a violation for a single point of
      // objective progress (observed on 1404 turn 5: it played past the legal stop at
      // combo 4 for +1 card and paid +20 carma forever). Scale by the turns still likely
      // to be played and make a fresh violation expensive enough to beat one progress step.
      //
      // Tried and reverted: multiplying this by (100 / maxLife) so the same damage counts
      // double at 50 max life. It produced a byte-identical line on 1401-1404 (52 actions,
      // still -26 at turn 9), i.e. violations were not the binding decision there, so the
      // extra factor was removed rather than kept as unearned complexity.
      const turnsLeft14 = Math.max(1, 8 - s.turn);
      value -= carma * 26;
      if (carma > initialCarma) {
        const freshViolations = (carma - initialCarma) / 20;
        value -= freshViolations * (900 + Math.min(turnsLeft14, 6) * 120);
      }
    }
    // Rule 6 (noTurnEndExcept4): ending the turn is only legal at combo 4 or 8, and
    // ending anywhere else costs 20 carma that the original then adds to enemy ATK
    // forever. Two earlier versions of this block were wrong, both worth recording:
    //   v1 rewarded boards of exactly 4/8 only, so overshooting 4 looked free.
    //   v2 gated the overshoot penalty on (board + hand) < 8, which trusts cards that
    //      the per-card rules may not allow. Exactly that let 1405 seed 1 pass through
    //      combo 4 twice on turn 2 and end at 6, because 6+2 nominally reached 8.
    // The sound formulation: any board in 5..7 has *already passed* the legal stop at
    // 4 and has not reached 8 yet, regardless of what the hand might still allow. So
    // penalise that range unconditionally, and make 8 clearly better than 4 so the
    // search only pushes past 4 when it actually arrives at 8.
    //
    // The GATE is written as `=== true`, matching `combo3` and `mp50` below.
    //
    // This is HARDENING, not a bug fix, and I nearly recorded it as one. The shape
    // `noTurnEnd !== false` looks wrong because it defaults to ON when `ruleMap` is
    // absent, and ruleMap is absent on the 82 non-FE14 chapters -- so it is tempting to
    // claim this term was "scoring rule 6 on 82 chapters". Checked before believing it:
    // this whole block sits inside `if (s.fieldEffect?.id === 14)`, and only 7 chapters
    // have that field effect, all of which do carry a ruleMap. Every one of those 7 has
    // `noTurnEndExcept4` explicitly true or false, where `!== false` and `=== true` agree.
    // Measured consequence of the change: both baselines byte-identical, 267/267 and
    // 89/89 games unchanged.
    //
    // Kept anyway because the two shapes differ exactly in the case the guard is
    // supposed to make impossible. If the FE14 guard is ever loosened or the block is
    // moved, `!== false` would silently start punishing every other chapter, and the
    // baselines would not necessarily catch it (they sample seeds 1-3). Using the same
    // explicit `=== true` as the sibling rules removes that trap for free.
    const ruleMap = memory.ruleMap;
    if (ruleMap?.noTurnEndExcept4 === true && !violationIsGoal) {
      const board14 = s.board.cards.length;
      // How many cards can this turn possibly hold? Turn start draws
      // 5 - glass + the other draw modifiers (bundle 96254-96260), and the x-ray
      // specs add glass = 1, so the *equipped* build draws only 4 a turn.
      // Rule 6's legal stops are exactly 4 or 8, so when the draw cannot reach 8 the
      // ONLY legal stop is 4 -- and pushing to 5..7 is not "heading for a better
      // stop", it is a guaranteed violation. The score used to hard-code 8 as the
      // better stop (+900 vs +700), which makes the search *prefer* an unreachable
      // combo and then pay the carma. Whether 8 is reachable is a fact about the
      // draw count, so read it instead of assuming.
      const drawPerTurn = 5 - (Number(s.player.buffState.getBuffValue('glass')) || 0)
        + (Number(s.player.buffState.getBuffValue('draw')) || 0)
        + (Number(s.player.buffState.getBuffValue('stack')) || 0)
        - (Number(s.player.buffState.getBuffValue('comet')) || 0)
        + (Number(s.player.buffState.getBuffValue('turnStartDrawCountDelta')) || 0);
      const canReach8 = drawPerTurn >= 8;
      if (board14 === 4) value += canReach8 ? 700 : 900;   // the only stop when 8 is out of reach
      else if (board14 === 8) value += canReach8 ? 900 : -1400;  // unreachable: treat as a pass-through
      else if (board14 > 4 && board14 < 8) value -= 1400;   // passed 4, not at a legal stop
      else if (board14 < 4) value += 120;         // still approaching the stop
    }
    // Rule 1 (combo3), active in 1401-1403: ending the turn at 3 cards or fewer is a
    // violation (bundle 93393-93398), so the legal floor is 4 rather than "exactly 4
    // or 8". This rule had NO scoring term at all until now: the plan on 1401 reached
    // board 3, ran its hand out, and was forced to end at 3 twice, paying +20 carma
    // that the original turns into permanent enemy ATK (bundle 93450). The whole
    // 1401/1402/1403 loss was a missed floor, not a damage problem.
    // Unlike rule 6 there is no upper bound, so any board >= 4 is a safe stop and
    // continuing past it is legal.
    if (memory.ruleMap?.combo3 === true && !violationIsGoal) {
      const board3 = s.board.cards.length;
      if (board3 >= 4) value += 700;                       // legal stop secured
      else value += board3 * 60;                           // approaching the floor
    }
    // Rule 4 (mp50), active in 1402-1406: *playing a card* while MP is at 50 or more is
    // a violation (bundle 93429-93434), so unspendable MP is not merely dead weight
    // there, it is a hazard. Fires on sendCard, not at turn end.
    if (memory.ruleMap?.mp50 === true && !violationIsGoal && s.player.mp >= 50) {
      value -= 1200;
    }
    // A square card (◇) is the only thing that can bridge two unrelated cards, and
    // FE14 marks every square in hand *and deck* with "retain" at turn start
    // (bundle 93452-93458), so a held ◇ survives the turn-end discard and is still
    // there next turn. With the x-ray specs the draw is 4, and rule 6 wants exactly 4
    // or 8, so a carried bridge is often the only way to keep hitting the 4 stop --
    // the plan above ran out at 3 twice (T7, T9) holding a lone unplayable card.
    // The generic hand term prices every card the same, so add the bridge premium here.
    // Same `=== true` shape as the rules above, for the same reason: hardening, not a
    // behaviour change (this block is already inside the FE14 guard).
    if (ruleMap?.noTurnEndExcept4 === true || ruleMap?.combo3 === true) {
      const squaresInHand = s.player.hand.cards.filter(c => c.option === 'square').length;
      value += squaresInHand * 55;
    }

    // Reducing the current turn's hit still matters -- but only while the hit is
    // still non-zero. The original's `estimatedAtk()` subtracts the enemy's "flat"
    // buff (压平/301 adds 40 for one turn, bundle 92469-92472), so once flat covers
    // the attack the incoming damage is already 0 and further cards buy NOTHING.
    // This used `currentAtk` (flat ignored), which kept paying for cards that no
    // longer reduced anything; the sibling term below already used estimatedAtk,
    // so the two disagreed inside the same block.
    const remainingAtk14 = Math.max(0, Number(s.enemy.estimatedAtk(s.player)) || 0);
    const needCards14 = Math.ceil(remainingAtk14 / Math.max(1, Number(s.enemy.reduceAtkPerCombo) || 1));
    value += Math.min(s.board.cards.length, needCards14) * 12;
    // These chapters need one more turn than the damage allows: the losing lines all end
    // with an empty hand and a hit bigger than the remaining life. Value the life buffer
    // and the cards that can still mitigate, so the search keeps a survivable margin.
    if (!violationIsGoal) {
      const incoming14 = Math.max(0, Number(s.enemy.estimatedAtk(s.player)) || 0);
      const buffer = s.player.life - incoming14;
      value += Math.max(-800, Math.min(buffer, 240)) * 5;
      if (s.player.hand.cards.length === 0 && buffer < 0) value -= 1500;
      const reachable14 = s.board.cards.length + s.player.hand.cards.length;
      value += Math.min(reachable14, needCards14) * 26;
    }
  }
  // Preserve survivable endings while retaining paths that first need to build a long combo.
  const predictedDamage = Math.max(0, Number(s.enemy.estimatedAtk(s.player)) || 0);
  if (predictedDamage >= s.player.life && !s.enemy.stunTurn) value -= 300;
  if (s.fieldEffect?.id === 54) {
    const health = Math.max(0, Math.min(1, s.player.life / Math.max(1, s.player.maxLife)));
    value += meteoraPotential(s) + s.player.life * 8;
    value -= predictedDamage * (0.5 + 1 - health) * 10;
    if (predictedDamage >= s.player.life) value -= 1800;
    if (first?.type === 'fullSynchro' || first?.type === 'syncedCount') {
      value += s.fieldEffect.memory.synchronized.length * 300;
    }
  }
  return value;
}
function search(adapter, root, options = {}) {
  if (!PokatoroClass && adapter.engine?.X?.Pokatoro) setPokatoroClass(adapter.engine.X.Pokatoro);
  if (!Masterdata && adapter.engine?.md) setMasterdata(adapter.engine.md);
  const ms = options.ms ?? 800, width = options.beam ?? 10;
  const maxDepth = options.depth ?? 28, maxTurns = options.turns ?? 2;
  const diverse = options.diverse ?? [31, 32, 51, 54].includes(root.state.fieldEffect?.id);
  // ── The `baseCap` guard: what extra budget is ALLOWED to change ──────────────────
  //
  // `best` used to be "the highest-scoring node among EVERY expanded node". Raising the
  // expansion cap therefore did not only search harder, it also changed WHICH node won --
  // and because play() executes a plan in full, a deeper winner means a longer promise
  // made blindly. Measured on the 267-game real-save baseline: cap 4000 buys 8 wins and
  // costs 13, and the mechanism is visible per plan (probe-solved-vs-deep.js):
  //
  //   cap 400  3201#1  WIN   last plan solved=true   picked depths 7..17
  //   cap 4000 3201#1  LOSE  NO plan solved          picked depths 28,28,28,...
  //
  // So the losses come from committing to a deep node that merely SCORES well, while the
  // wins that extra budget legitimately produces are real terminal wins (`solved`). That
  // asymmetry gives a rule with a proof-shaped justification rather than a tuned weight:
  //
  //   * a candidate inside the base prefix may update `best` (the base search's own choice
  //     is therefore reproduced exactly when the cap binds, which it does at ms=45000);
  //   * a candidate beyond the prefix may NOT update `best` -- no matter how high it scores;
  //   * a solved win is exempt, because reaching `isWin()` under the cloned RNG is
  //     EVIDENCE, not an opinion, and that is already this function's early return.
  //
  // "Inside the base prefix" is exactly `expanded < baseCap`: with the cap binding, the
  // first `baseCap` expansions are identical at any larger cap (same beam, same candidate
  // order), so the predicate is reproducible rather than a wall-clock guess.
  //
  // Default keeps the historical behaviour (baseCap = +Infinity) so every existing
  // measurement, freeze and baseline still describes this code path until the guard is
  // enabled deliberately.
  const baseCap = options.baseCap ?? Infinity;
  // Beyond the base prefix a candidate may not take over on score alone. It is kept as a
  // PROPOSAL (see certify.js) so the caller can try to turn it into a verified win, which is
  // the only way extra budget is allowed to replace the base plan.
  let proposalBest = null;
  // Rejected variant, recorded so it is not re-attempted blindly: judging candidates
  // only at turn boundaries (rationale: currentCombo/currentBoardSum accumulate per turn
  // and the board clears at turn end, so mid-turn states are not comparable). Measured on
  // 3201/5104/5205/5206/5506 seeds 2-3 at the default budget it produced 1 win, 8 losses
  // and 1 timeout, versus 2 wins / 8 losses for the default path, and it also lost 5506#2
  // which the default wins. Removed rather than kept behind a flag.
  const deadline = performance.now() + ms;
  const rootKey = adapter.key(root);
  let expanded = 0, failedTransitions = 0;
  let baseExpanded = 0;
  let beam = [{ node: root, key: rootKey, branch: null, path: [], value: score(root, root) }];
  let best = null;
  const seen = new Map([[rootKey, 0]]);
  outer: for (let depth = 0; depth < maxDepth && beam.length; depth++) {
    const candidates = [];
    for (const item of beam) {
      const actions = adapter.actions(item.node);
      for (const action of actions) {
        if (performance.now() >= deadline || expanded >= (options.maxExpanded ?? Infinity)) break outer;
        const inBasePrefix = expanded < baseCap;
        let next;
        try { next = adapter.apply(item.node, action); }
        catch (error) {
          if (options.strict) throw error;
          failedTransitions++;
          if (options.onError) options.onError(error, action);
          continue;
        }
        expanded++;
        if (inBasePrefix) baseExpanded++;
        if (!next || (!next.state.isGameEnd() && next.state.turn > root.state.turn + maxTurns)) continue;
        const key = adapter.key(next), path = item.path.concat(action);
        if (key === item.key) continue;
        if (seen.has(key) && seen.get(key) <= path.length) continue;
        seen.set(key, path.length);
        const value = score(next, root) - path.length * 0.5;
        const candidate = { node: next, key, branch: item.branch ?? JSON.stringify(action), path, value };
        // Beyond the base prefix, only a terminal win may take over (see the guard notes).
        if (inBasePrefix) { if (!best || value > best.value) best = candidate; }
        else if (options.certifyProposal && (!proposalBest || value > proposalBest.value)) proposalBest = candidate;
        if (next.state.isWin() && !next.state.isLose()) {
          return { ...candidate, solved: true, expanded, failedTransitions, baseExpanded,
            elapsedMs: Math.round(ms - (deadline - performance.now())) };
        }
        if (!next.state.isLose()) candidates.push(candidate);
      }
    }
    candidates.sort((a, b) => b.value - a.value);
    // Keep the best continuation of each opening action before filling extra slots.
    // This preserves setup/draw paths that temporarily trail a high-number play.
    if (!diverse) beam = candidates.slice(0, width);
    else {
      const branches = new Set(), selected = new Set();
      beam = [];
      for (const candidate of candidates) {
        if (branches.has(candidate.branch)) continue;
        branches.add(candidate.branch); selected.add(candidate); beam.push(candidate);
        if (beam.length >= width) break;
      }
      for (const candidate of candidates) {
        if (beam.length >= width) break;
        if (!selected.has(candidate)) beam.push(candidate);
      }
    }
  }
  const chosen = best || { node: root, path: [], value: score(root, root) };
  return { ...chosen, solved: false, proposal: proposalBest,
    expanded, baseExpanded, failedTransitions,
    elapsedMs: Math.round(ms - (deadline - performance.now())) };
}
function describeAction(action, node, md) {
  if (!action) return '无建议';
  if (action.kind === 'play') {
    const card = node.state.player.hand.cards.find(c => c.id === action.cardId);
    return card ? `出 ${card.stringRepresentation()}` : `出牌 ${action.cardId}`;
  }
  if (['skill', 'fe', 'focus'].includes(action.kind)) {
    const skill = md.get('skills', action.id);
    const target = [...node.state.player.hand.cards, ...node.state.enemy.hand.cards].find(c => c.id === action.targetId);
    return `${action.kind}: ${skill?.['name-zh_cn'] || skill?.name || action.id}${target ? ' → ' + target.stringRepresentation() : ''}`;
  }
  if (action.kind === 'reward') return `升级奖励 ${action.id ?? '跳过'}`;
  if (action.kind === 'bigMagic') return '发动大魔法';
  if (action.kind === 'endTurn') return '结束回合';
  return action.kind;
}
module.exports = { search, score, meteoraPotential, describeAction, setPokatoroClass,
  setMasterdata, spendableMp };
