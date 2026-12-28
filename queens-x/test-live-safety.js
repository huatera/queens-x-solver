'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createAdapter } = require('./adapter');
const { encodeGraph } = require('./graph');
const { advise } = require('./live');
const { installBridge } = require('./bridge');
const adapter = createAdapter({ seed: 123 });
const node = adapter.initial(1101);
node.state.uiState.selectSkillTarget = true;
assert.throws(() => adapter.actions(node), /pending skill-target/);
const suggestion = advise(adapter, { game: 'QueensX', viewBound: true, graph: encodeGraph(node.state) });
assert.equal(suggestion.action, null);
assert.equal(suggestion.waitingForUser, 'skill-target');
const battle = { state: node.state, loadGame() {}, store: { scene: 'inGame' } };
const container = { _vnode: { component: { proxy: battle } } };
const context = { window: { state: node.state }, document: { querySelector: () => container }, setTimeout };
vm.createContext(context);
vm.runInContext(`(${installBridge.toString()})(${encodeGraph.toString()})`, context);
const bridge = context.window.__qxBridge;
const publicNode = adapter.initial(1101);
const publicBattle = { state: publicNode.state, loadGame() {}, store: { scene: 'inGame' } };
const publicContext = {
  window: { state: publicNode.state },
  document: { querySelector: () => ({ _vnode: { component: { proxy: publicBattle } } }) },
  setTimeout
};
vm.createContext(publicContext);
vm.runInContext(`(${installBridge.toString()})(${encodeGraph.toString()})`, publicContext);
const publicBridge = publicContext.window.__qxBridge;
const secretCard = publicNode.state.deck.cards[0];
const originalSecret = { n: secretCard.n, suit: secretCard.suit };
const publicActionCount = publicNode.state.actionCount;
const originalSecretEffectId = secretCard.effectId;
let publicView;
try {
  secretCard.n = 99;
  secretCard.suit = '__ordered_deck_sentinel__';
  secretCard.effectId = '__hidden_effect_sentinel__';
  publicView = publicBridge.publicSnapshot();
} finally {
  secretCard.n = originalSecret.n;
  secretCard.suit = originalSecret.suit;
  secretCard.effectId = originalSecretEffectId;
}
assert.equal(publicView.observation, 'player-visible');
assert.equal(publicView.deckCount, publicNode.state.deck.cards.length);
assert.equal(Object.hasOwn(publicView, 'deck'), false);
assert.equal(Object.hasOwn(publicView, 'rng'), false);
assert.equal(JSON.stringify(publicView).includes('__ordered_deck_sentinel__'), false);
assert.equal(JSON.stringify(publicView).includes('__hidden_effect_sentinel__'), false);
assert.deepEqual(publicView.hand.map(card => [card.n, card.suit]),
  publicNode.state.player.hand.cards.map(card => [card.n, card.suit]));
assert.equal(publicView.enemyHand.length, 0,
  'Ordinary public snapshots do not expose enemy hand contents');
assert.equal(publicNode.state.actionCount, publicActionCount, 'Public observation must not change the game state');
const expectedPublicState = publicBridge.publicSnapshot();
delete expectedPublicState.capturedAt;
const deckCards = publicNode.state.deck.cards;
const controller = publicNode.state.controller;
const operate = controller.operate;
const guardedDeck = new Proxy(deckCards, {
  get(cards, key, receiver) {
    if (key !== 'length') throw new Error(`Unexpected deck access during visible play: ${String(key)}`);
    return Reflect.get(cards, key, receiver);
  }
});
publicNode.state.deck.cards = guardedDeck;
controller.operate = function (...args) {
  publicNode.state.deck.cards = deckCards;
  try {
    return operate.apply(this, args);
  } finally {
    publicNode.state.deck.cards = guardedDeck;
  }
};
let publicDispatch;
try {
  publicDispatch = publicBridge.execPublic({ kind: 'play', handIndex: 0 }, expectedPublicState);
} finally {
  controller.operate = operate;
  publicNode.state.deck.cards = deckCards;
}
assert.equal(publicDispatch.dispatched, true);
assert.equal(publicNode.state.board.cards.length, 1,
  'Public action dispatch must resolve a visible hand index against the live hand');

const showdownNode = createAdapter({ seed: 321, life: 50, skills: [501, 101, 104, 110] }).initial(1503);
const hiddenShowdownCard = showdownNode.state.deck.cards[0];
const originalShowdownFace = { n: hiddenShowdownCard.n, suit: hiddenShowdownCard.suit };
const showdownBattle = { state: showdownNode.state, loadGame() {}, store: { scene: 'inGame' } };
const showdownContext = {
  window: { state: showdownNode.state },
  document: { querySelector: () => ({ _vnode: { component: { proxy: showdownBattle } } }) },
  setTimeout
};
vm.createContext(showdownContext);
vm.runInContext(`(${installBridge.toString()})(${encodeGraph.toString()})`, showdownContext);
const showdownPublicBridge = showdownContext.window.__qxBridge;
try {
  hiddenShowdownCard.n = 99;
  hiddenShowdownCard.suit = '__hidden_fe151_deck_sentinel__';
  const showdownPublicView = showdownPublicBridge.publicSnapshot();
  assert.equal(showdownPublicView.enemyHand.length, showdownNode.state.enemy.hand.cards.length);
  assert.equal(JSON.stringify(showdownPublicView.enemyHand.map(card => [card.n, card.suit])),
    JSON.stringify(showdownNode.state.enemy.hand.cards.map(card => [card.n, card.suit])),
    'FE151 only exposes opponent cards rendered in the player-visible hand');
  assert.equal(JSON.stringify(showdownPublicView).includes('__hidden_fe151_deck_sentinel__'), false,
    'Visible FE151 opponent cards must not reveal the hidden ordered deck');
  assert.equal(showdownPublicView.enemyHand.some(card =>
    Object.hasOwn(card, 'id') || Object.hasOwn(card, 'cardId')), false,
  'Public opponent cards must not contain internal card ids');
} finally {
  hiddenShowdownCard.n = originalShowdownFace.n;
  hiddenShowdownCard.suit = originalShowdownFace.suit;
}
const cardId = node.state.player.hand.cards[0].id;
const before = node.state.actionCount;
assert.throws(() => bridge.exec({ kind: 'play', cardId }), /pending skill-target/);
assert.equal(node.state.actionCount, before, 'Pending selection must not be executed as a card click');
node.state.uiState.selectSkillTarget = false;
const s = node.state;
assert.throws(() => bridge.exec({ kind: 'play', cardId }, { chapterId: s.chapterId, epoch: s.epoch,
  actionCount: s.actionCount, phase: s.phase, turn: s.turn, life: s.player.life + 1, mp: s.player.mp }), /Battle changed/);
assert.equal(s.actionCount, before, 'Stale life guard must reject without changing the game');
const result = bridge.exec({ kind: 'play', cardId }, { chapterId: s.chapterId, epoch: s.epoch,
  actionCount: s.actionCount, phase: s.phase, turn: s.turn, life: s.player.life, mp: s.player.mp });
assert.equal(result.dispatched, true);
assert.equal(s.board.cards.length, 1);
console.log(JSON.stringify({ passed: true, checks: ['selection abstention', 'selection execution rejection',
  'stale state rejection', 'accepted original-engine action acknowledgement',
  'public snapshot excludes ordered-deck card data',
  'FE151 exposes only rendered enemy hand faces',
  'public action dispatch uses the visible hand index'] }, null, 2));
