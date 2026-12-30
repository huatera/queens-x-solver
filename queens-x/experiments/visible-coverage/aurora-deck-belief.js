'use strict';

const SUITS = ['s', 'd', 'c', 'h', 'x'];
const MAX_NUMBER = 8;

function faceKey(card) {
  if (!card || card.option || card.n < 1 || card.n > MAX_NUMBER || !SUITS.includes(card.suit)) {
    return null;
  }
  return `${card.n}${card.suit}`;
}

function cardsToCounts(cards) {
  const counts = new Map();
  for (const card of cards) {
    const key = faceKey(card);
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

function addCounts(target, additions) {
  for (const [key, count] of additions) {
    target.set(key, (target.get(key) || 0) + count);
  }
}

function countTotal(counts) {
  let total = 0;
  for (const count of counts.values()) total += count;
  return total;
}

function cardTarget(previousView, action) {
  if (action?.kind !== 'fe' || action.id !== 711) return null;
  return faceKey(previousView.hand[action.targetHandIndex]);
}

class PublicDeckBelief {
  constructor() {
    this.segments = [];
    this.discardedThisTurn = new Map();
    this.previousView = null;
    this.valid = false;
    this.reason = 'not-initialized';
  }

  reset(view) {
    const initial = new Map();
    for (let number = 1; number <= MAX_NUMBER; number++) {
      for (const suit of SUITS) initial.set(`${number}${suit}`, 1);
    }
    this.segments = [initial];
    this.discardedThisTurn = new Map();
    this.previousView = null;
    this.valid = true;
    this.reason = null;
    this.consume(cardsToCounts(view.hand));
    this.previousView = this.copyView(view);
    this.checkDeckCount(view);
  }

  copyView(view) {
    return {
      turn: view.turn,
      hand: view.hand.map(card => ({ n: card.n, suit: card.suit, option: card.option })),
      board: view.board.map(card => ({ n: card.n, suit: card.suit, option: card.option }))
    };
  }

  update(view, previousAction) {
    const opening = view.chapterId === 5406 && view.turn === 1 &&
      view.phase === 'player_select' && view.board.length === 0 &&
      view.totalCardCount === 0 && view.sendCardCountThisTurn === 0 &&
      view.player.mp === 0 && Object.keys(view.player.usedSkills).length === 0;
    if (opening) {
      this.reset(view);
      return this.summary(view);
    }

    if (!this.previousView) {
      this.valid = false;
      this.reason = 'missing-opening-observation';
      return this.summary(view);
    }

    const target = cardTarget(this.previousView, previousAction);
    if (target) this.discardedThisTurn.set(target, (this.discardedThisTurn.get(target) || 0) + 1);

    if (view.turn !== this.previousView.turn) {
      const returned = cardsToCounts([...this.previousView.hand, ...this.previousView.board]);
      addCounts(returned, this.discardedThisTurn);
      if (countTotal(returned) > 0) this.segments.push(returned);
      this.discardedThisTurn = new Map();
      this.consume(cardsToCounts(view.hand));
    } else {
      const previousHand = cardsToCounts(this.previousView.hand);
      const currentHand = cardsToCounts(view.hand);
      const draws = new Map();
      for (const [key, count] of currentHand) {
        const added = count - (previousHand.get(key) || 0);
        if (added > 0) draws.set(key, added);
      }
      this.consume(draws);
    }

    this.previousView = this.copyView(view);
    this.checkDeckCount(view);
    return this.summary(view);
  }

  consume(draws) {
    const remainingSegments = this.segments.map(segment => new Map(segment));
    for (const [key, count] of draws) {
      for (let copy = 0; copy < count; copy++) {
        while (remainingSegments.length && countTotal(remainingSegments[0]) === 0) {
          remainingSegments.shift();
        }
        const segmentIndex = remainingSegments.findIndex(segment => (segment.get(key) || 0) > 0);
        if (segmentIndex < 0) {
          this.valid = false;
          this.reason = `observed-card-outside-known-deck:${key}`;
          return;
        }
        if (segmentIndex > 0) {
          this.valid = false;
          this.reason = 'observed-card-from-later-deck-segment';
          return;
        }
        const segment = remainingSegments[0];
        const remainingCopies = segment.get(key);
        if (remainingCopies === 1) segment.delete(key);
        else segment.set(key, remainingCopies - 1);
      }
    }
    this.segments = remainingSegments;
    while (this.segments.length && countTotal(this.segments[0]) === 0) this.segments.shift();
  }

  checkDeckCount(view) {
    const predicted = this.segments.reduce((total, segment) => total + countTotal(segment), 0);
    if (predicted !== view.deckCount) {
      this.valid = false;
      this.reason = `deck-count-mismatch:${predicted}/${view.deckCount}`;
    }
  }

  summary(view) {
    const segments = this.segments.map(segment => new Map(segment));
    return {
      valid: this.valid && this.segments.reduce((total, segment) => total + countTotal(segment), 0) === view.deckCount,
      reason: this.reason,
      deckCount: view.deckCount,
      segmentSizes: segments.map(countTotal),
      nextCards: segments[0] || new Map()
    };
  }
}

module.exports = { PublicDeckBelief };
