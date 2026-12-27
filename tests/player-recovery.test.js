const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../src/score.js');
require('../src/player.js');

function fixture(t, { deferred = false } = {}) {
  const contexts = [], pianos = [], attempts = [];
  class MockAudioContext extends EventTarget {
    constructor() {
      super();
      this.state = 'suspended';
      this.currentTime = 10;
      this.resumeCalls = 0;
      contexts.push(this);
    }
    createGain() { return {gain: {value: 1, setTargetAtTime() {}}, connect() {}}; }
    resume() {
      this.resumeCalls++;
      if (deferred) return new Promise((resolve, reject) => attempts.push({context: this,
        resolve: () => { this.state = 'running'; resolve(); }, reject}));
      this.state = 'running';
      this.dispatchEvent(new Event('statechange'));
      return Promise.resolve();
    }
    async close() {
      this.state = 'closed';
      this.dispatchEvent(new Event('statechange'));
    }
  }
  class MockPiano {
    constructor(context) { this.context = context; this.stopCalls = 0; this.playCalls = []; pianos.push(this); }
    stop() { this.stopCalls++; }
    play(...args) { this.playCalls.push(args); }
  }
  globalThis.AudioContext = MockAudioContext;
  globalThis.Piano = MockPiano;
  globalThis.document = {hidden: false};
  const score = Score.prepare({tempos: [{time: 0, bpm: 120}],
    notes: [{pitch: 60, start: 0, end: 3, soundEnd: 5, velocity: 0.6, track: 0, channel: 0}]});
  const player = new Player(score, {hands: [true, true]}, () => {});
  t.after(() => {
    player.pause();
    delete globalThis.AudioContext;
    delete globalThis.Piano;
    delete globalThis.document;
  });
  return {contexts, pianos, player, attempts};
}

test('unexpected suspension becomes recoverable pause, then resumes on the same player', async t => {
  const {contexts, pianos, player} = fixture(t);
  const interruptions = [];
  player.onAudioInterruption = state => interruptions.push(state);
  await player.play();
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].resumeCalls, 1);
  assert.equal(player.playing, true);

  contexts[0].state = 'suspended';
  contexts[0].dispatchEvent(new Event('statechange'));
  assert.equal(player.playing, false);
  assert.deepEqual(interruptions, ['suspended']);
  const firstPiano = pianos[0];
  const previousStops = firstPiano.stopCalls;

  await player.play();
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].resumeCalls, 2);
  assert.equal(player.playing, true);
  assert.equal(pianos[0], firstPiano);
  assert.ok(firstPiano.stopCalls > previousStops);
});

test('play recovers a silent suspended context even without a statechange event', async t => {
  const {contexts, player} = fixture(t);
  await player.play();
  contexts[0].state = 'suspended';
  assert.equal(await player.play(), true);
  assert.equal(contexts[0].state, 'running');
  assert.equal(contexts[0].resumeCalls, 2);
  assert.equal(player.playing, true);
});

test('a stale rejected resume cannot cancel a newer playback operation', async t => {
  const {player, attempts, pianos} = fixture(t, {deferred: true});
  const first = player.play();
  player.pause();
  const second = player.play();
  assert.equal(attempts.length, 2);
  attempts[0].reject(new Error('old failure'));
  assert.equal(await first, false);
  assert.equal(player.playing, false);
  attempts[1].resolve();
  assert.equal(await second, true);
  assert.equal(player.playing, true);
  assert.equal(pianos[0].playCalls.length, 1);
});

test('concurrent play requests resume once and schedule one set of notes', async t => {
  const {contexts, player, attempts, pianos} = fixture(t, {deferred: true});
  const first = player.play();
  const second = player.play();
  assert.equal(contexts[0].resumeCalls, 1);
  assert.equal(attempts.length, 1);
  attempts[0].resolve();
  assert.deepEqual(await Promise.all([first, second]), [false, true]);
  assert.equal(player.playing, true);
  assert.equal(pianos[0].playCalls.length, 1);
});

test('cancelling a pending start cannot resurrect sound after resume succeeds', async t => {
  const {player, attempts, pianos} = fixture(t, {deferred: true});
  const starting = player.play();
  player.pause();
  attempts[0].resolve();
  assert.equal(await starting, false);
  assert.equal(player.playing, false);
  assert.equal(pianos[0].playCalls.length, 0);
});

test('closed contexts are replaced and resume failure leaves a retryable paused state', async t => {
  const {contexts, player} = fixture(t);
  await player.play();
  const original = contexts[0];
  await original.close();
  assert.equal(player.playing, false);
  await player.play();
  assert.notEqual(player.context, original);
  assert.equal(player.context.state, 'running');
  await player.pause();

  player.context.state = 'suspended';
  player.context.resume = async () => { throw new Error('denied'); };
  await assert.rejects(player.play(), /denied/);
  assert.equal(player.playing, false);
  player.context.resume = async function() {
    this.state = 'running';
    this.dispatchEvent(new Event('statechange'));
  };
  assert.equal(await player.play(), true);
  assert.equal(player.playing, true);
});
