const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../src/piano.js');

function fixture(state) {
  const calls = [];
  const master = {
    gain: {
      cancelScheduledValues: (...args) => calls.push(['cancel', ...args]),
      setValueAtTime: (...args) => calls.push(['set', ...args]),
      linearRampToValueAtTime: (...args) => calls.push(['fade', ...args]),
    },
    disconnect: () => calls.push(['disconnect']),
  };
  const source = start => ({stop: time => calls.push(['stop', start, time])});
  const piano = Object.create(Piano.prototype);
  piano.context = {state, currentTime: 5};
  piano.bus = {master, sources: new Map([[source(4), 4], [source(6), 6]])};
  return {piano, calls};
}

test('stop disconnects old buses immediately whenever the audio clock cannot advance', () => {
  for (const state of ['suspended', 'interrupted', 'closed']) {
    const {piano, calls} = fixture(state);
    piano.stop();
    assert.equal(piano.bus, null);
    assert.deepEqual(calls, [
      ['cancel', 5], ['set', 0, 5], ['stop', 4, 5], ['stop', 6, 5], ['disconnect'],
    ]);
  }
});

test('ordinary running seeks retain a short click-free fade', () => {
  const {piano, calls} = fixture('running');
  piano.stop();
  assert.equal(piano.bus, null);
  assert.deepEqual(calls, [
    ['set', 1, 5], ['fade', 0, 5.015], ['stop', 4, 5.015], ['stop', 6, 5],
  ]);
});
