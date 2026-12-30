'use strict';

const { PublicDeckBelief } = require('./aurora-deck-belief');
const published = require('./aurora-candidate');

function makeBeliefPolicy({
  reserve = 12,
  minimumProbabilityGain = 0,
  tieBreakExpectedLength = false,
  preserveImmediateDraw = false,
  requireExtraDrawOnTie = false,
  bankDeadEnd = false,
  bankOnlyAfterOverride = false,
  chargeAllEvaluations = false,
  groupEquivalentDraws = false,
  fallback = published
} = {}) {
  const deckBelief = new PublicDeckBelief();
  let previousAction = null;
  let overriddenTurn = null;

  return {
    hints: fallback.hints,
    recommend(view, guide) {
      const deck = deckBelief.update(view, previousAction);
      const original = fallback.recommend(view, guide);
      const { action } = original;
      const { chapterId, turn, phase, hand, board, player, enemy } = view;
      if (turn === 1 && view.totalCardCount === 0) overriddenTurn = null;

      if (!deck.valid || chapterId !== 5406 || phase !== 'player_select' ||
          turn > 2 || action.kind !== 'play' || enemy.handCount !== 0 ||
          enemy.buffs.length || enemy.stunTurn || !player.skillIds.includes(501) ||
          player.buffs.some(buff => ![205, 501].includes(buff.id)) ||
          hand.length > 8 || hand.some(card => card.option && card.option !== 'square') ||
          board.at(-1)?.option && board.at(-1).option !== 'square') {
        previousAction = action;
        return original;
      }

      if (bankDeadEnd && (!bankOnlyAfterOverride || overriddenTurn === turn) &&
          canBankDeadEnd(view, guide, action.handIndex)) {
        previousAction = { kind: 'endTurn' };
        return { action: previousAction, expanded: original.expanded };
      }

      const needed = Math.max(0, Math.ceil((
        enemy.currentAtk - player.life + 1 + (turn === 1 ? reserve : 0)
      ) / enemy.reduceAtkPerCombo));
      if (!needed) {
        previousAction = action;
        return original;
      }

      const originalDraws = guide.moves[action.handIndex].draw;
      const alternatives = hand.map((_, index) => index).filter(index => {
        const move = guide.moves[index];
        return index !== action.handIndex && move.legal && move.draw <= 1 &&
          (!preserveImmediateDraw || move.draw >= originalDraws);
      });
      if (groupEquivalentDraws && alternatives.length === 0) {
        previousAction = action;
        return original;
      }

      let expanded = original.expanded;
      const routeAfterPlay = (handIndex, drawnCard) => {
        const nextHand = hand.filter((card, index) => index !== handIndex);
        if (drawnCard) nextHand.push(drawnCard);
        const route = makeRoutes(nextHand, hand[handIndex], () => expanded++);
        return 1 + route.longest(-1, route.plain, route.squares);
      };

      let drawGroups;
      function chanceFor(handIndex) {
        const draws = guide.moves[handIndex].draw;
        if (draws === 0) {
          const length = routeAfterPlay(handIndex, null);
          return { successes: length >= needed ? 1 : 0, total: 1, expectedLength: length };
        }
        if (draws !== 1 || deck.nextCards.size === 0) return null;

        let total = 0;
        let successes = 0;
        let routeLengthSum = 0;
        drawGroups ??= groupDraws(hand, deck.nextCards, groupEquivalentDraws);
        for (const { card: drawnCard, count } of drawGroups) {
          const length = routeAfterPlay(handIndex, drawnCard);
          total += count;
          routeLengthSum += length * count;
          if (length >= needed) successes += count;
        }
        return { successes, total, expectedLength: routeLengthSum / total };
      }

      const originalChance = chanceFor(action.handIndex);
      if (!originalChance || originalChance.successes === originalChance.total) {
        previousAction = action;
        return chargeAllEvaluations ? { action, expanded } : original;
      }

      let best = { handIndex: action.handIndex, ...originalChance };
      for (const handIndex of alternatives) {
        const chance = chanceFor(handIndex);
        if (!chance) continue;
        const tiesOriginal = chance.successes * originalChance.total ===
          originalChance.successes * chance.total;
        if (requireExtraDrawOnTie && tiesOriginal && guide.moves[handIndex].draw <= originalDraws) continue;
        const probabilityDifference = chance.successes * best.total - best.successes * chance.total;
        if (probabilityDifference < 0) continue;
        if (probabilityDifference === 0 &&
            (!tieBreakExpectedLength || chance.expectedLength <= best.expectedLength)) continue;
        best = { handIndex, ...chance };
      }

      const originalProbability = originalChance.successes / originalChance.total;
      const bestProbability = best.successes / best.total;
      const switchAction = best.handIndex !== action.handIndex &&
        bestProbability - originalProbability >= minimumProbabilityGain;
      if (switchAction) overriddenTurn = turn;
      previousAction = switchAction ? { kind: 'play', handIndex: best.handIndex } : action;
      return switchAction || chargeAllEvaluations ? { action: previousAction, expanded } : original;
    }
  };
}

const canPlay = (left, right) => !left || left.option === 'square' ||
  right.option === 'square' || left.suit === right.suit || Math.abs(left.n - right.n) <= 1;

function groupDraws(hand, nextCards, enabled) {
  const groups = new Map();
  for (const [key, count] of nextCards) {
    const card = { n: Number(key[0]), suit: key[1], option: null };
    let signature = key;
    if (enabled) {
      // The hypothetical card only changes the edges to cards already in
      // hand. Include the chosen card, since it becomes the starting tail.
      signature = hand.reduce((mask, other, index) =>
        canPlay(card, other) ? mask | (1 << index) : mask, 0);
    }
    const group = groups.get(signature);
    if (group) group.count += count;
    else groups.set(signature, { card, count });
  }
  return [...groups.values()];
}

function canBankDeadEnd(view, guide, handIndex) {
  const { board, enemy, hand, player } = view;
  const move = guide.moves[handIndex];
  if (enemy.currentAtk !== 0 || board.length < 17 || move.draw || move.progress ||
      guide.skills.length || guide.moves.some((other, index) => index !== handIndex && other.legal) ||
      hand.some((card, index) => card.option || card.buffs?.length ||
        index !== handIndex && canPlay(hand[handIndex], card))) return false;
  // This experiment uses the standard Aurora equipment. Stop only when
  // the last playable card cannot add progress or make a skill affordable.
  const income = 1 + (player.buffs.find(buff => buff.id === 205)?.value ?? 0);
  if ([1, 5, 15, 30].some(cost => player.mp < cost && player.mp + income >= cost)) return false;
  const ordinaryCards = hand.filter(card => !card.option).length;
  const bankNow = Math.min(player.maxMp, player.mp + 5 * ordinaryCards);
  const bankAfterPlay = Math.min(player.maxMp, player.mp + income + 5 * (ordinaryCards - 1));
  return bankNow > bankAfterPlay;
}

function makeRoutes(hand, tail, visit) {
  const square = { n: 0, suit: 'u', option: 'square' };
  const plain = hand.map((card, index) => card.option ? 0 : 1 << index)
    .reduce((left, right) => left | right, 0);
  const squares = hand.length - hand.filter(card => !card.option).length;
  const cache = new Map();

  function longest(top, mask, wild) {
    const key = `${top}/${mask}/${wild}`;
    if (cache.has(key)) return cache.get(key);
    const previous = top === -1 ? tail : top === -2 ? square : hand[top];
    let best = 0;
    if (wild > 0) {
      visit();
      best = 1 + longest(-2, mask, wild - 1);
    }
    for (let index = 0; index < hand.length; index++) {
      const bit = 1 << index;
      if (!(mask & bit) || !canPlay(previous, hand[index])) continue;
      visit();
      best = Math.max(best, 1 + longest(index, mask ^ bit, wild));
    }
    cache.set(key, best);
    return best;
  }

  return { plain, squares, longest };
}

module.exports = { makeBeliefPolicy };
