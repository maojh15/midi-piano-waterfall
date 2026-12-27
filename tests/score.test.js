const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../src/score.js');
require('../src/waterfall.js');
require('../src/player.js');

function note(pitch, track, start = 0, end = 1, soundEnd = end, channel = 0) {
  return { pitch, track, start, end, soundEnd, channel, velocity: 0.6 };
}
function prepare(notes, trackNames = []) {
  return Score.prepare({notes, trackNames, tempos: [{ time: 0, bpm: 120 }]});
}

test('keyboard has 52 evenly spaced white keys and 36 black keys', () => {
  const keys = Waterfall.layout(1040);
  const white = keys.filter(k => !k.black);
  assert.equal(white.length, 52);
  assert.equal(keys.filter(k => k.black).length, 36);
  assert.equal(white[0].pitch, 21);
  assert.equal(white.at(-1).pitch, 108);
  white.forEach((key, index) => assert.equal(key.x, index*20+10));
  assert.equal(keys[61].x, (keys[60].x+keys[62].x)/2);
  assert.equal(keys[60].x, 470);
});

test('named staves win even when hands cross, unnamed staves use average pitch', () => {
  const make = names => prepare([note(72, 1), note(47, 2)], names).notes.map(n => n.hand);
  assert.deepEqual(make(['', 'Piano LH', 'Piano RH']), [0,1]);
  assert.deepEqual(make(['', '左手', '右手']), [0,1]);
  assert.deepEqual(make(['', '', '']), [1,0]);
});

test('single track splits at middle C, with a fallback for two distinct channels', () => {
  const single = prepare([note(59,0), note(60,0)]);
  assert.deepEqual(single.notes.map(n => n.hand), [0,1]);
  const multi = prepare([note(66,0), note(83,0,0,1,1,2)]);
  assert.deepEqual(multi.notes.map(n => n.hand), [0,1]);
});

test('drops notes outside the keyboard and GM percussion before computing duration', () => {
  const song = prepare([note(20,0),note(21,0),note(108,0),note(109,0),note(36,0,0,9,10,9)]);
  assert.equal(song.skipped, 3);
  assert.equal(song.duration, 1);
  assert.deepEqual(song.notes.map(n => n.pitch), [21,108]);
  assert.throws(() => prepare([note(117,0)]), /没有可显示/);
});

test('seeking and the tempo display respect pedal and tempo boundaries', () => {
  const song = prepare([note(42,0,0,1,6),note(54,0,1,2),note(60,0,4,8)]);
  assert.equal(Score.firstSounding(song.notes, 5), 0);
  assert.equal(Score.firstSounding(song.notes, 6), 2);
  assert.equal(Score.firstSounding(song.notes, 8), 3);
  const tempos = [{time:0,bpm:120},{time:1,bpm:90},{time:4.01,bpm:66}];
  assert.equal(Score.tempoAt(tempos, 4), 90);
  assert.equal(Score.tempoAt(tempos, 4.01), 66);
});

test('quarter-note and second conversions are inverses across tempo changes', () => {
  const song = Score.prepare({
    notes: [note(48, 0, 0.5, 6)],
    tempos: [{ time: 0, bpm: 120 }, { time: 1, bpm: 60 }, { time: 3, bpm: 90 }],
  });
  for (const [time, beat] of [[-0.5, -1], [0, 0], [1, 2], [2.5, 3.5], [3, 4], [5, 7]]) {
    assert.equal(song.beatAt(time), beat);
    assert.equal(song.timeAt(beat), time);
  }
  for (const time of [0.87, 1.3333, 3.01, 46.1127]) {
    assert.ok(Math.abs(song.timeAt(song.beatAt(time)) - time) < 1e-10);
  }
});

test('signatures and note releases share a beat timeline independent of pedal and meter', () => {
  const midi = {
    notes: [note(72, 0, 0.25, 2.25, 4)],
    tempos: [{ time: 0, bpm: 120 }, { time: 1, bpm: 60 }],
    meters: [{ time: 0, numerator: 4, denominator: 4 }, { time: 3, numerator: 6, denominator: 8 }],
    keys: [{ time: 0, fifths: 0, minor: false }, { time: 3.5, fifths: -2, minor: true }],
  };
  const song = Score.prepare(midi);
  assert.deepEqual(song.meters.map(m => m.beat), [0, 4]);
  assert.deepEqual(song.keys.map(k => k.beat), [0, 4.5]);
  assert.equal(song.keys[1].fifths, -2);
  assert.equal(song.meters[1].denominator, 8);
  assert.equal(song.notes[0].beat, 0.5);
  assert.equal(song.notes[0].endBeat, 3.25);
  assert.equal(song.duration, 4);
  for (const events of [midi.notes, midi.tempos, midi.keys, midi.meters]) {
    assert.ok(events.every(event => !('beat' in event)));
  }
});

test('example and files without signature data have defaults at beat zero', () => {
  for (const song of [Score.prepare(Score.exercise()), prepare([note(60, 0)])]) {
    assert.deepEqual(song.meters, [{ time: 0, beat: 0, numerator: 4, denominator: 4 }]);
    assert.deepEqual(song.keys, [{ time: 0, beat: 0, fifths: 0, minor: false }]);
    assert.ok(song.notes.every(n => n.endBeat > n.beat));
  }
});

test('the audio clock restores held notes and schedules future notes only once', () => {
  globalThis.document = {hidden:false};
  const calls = [];
  const score = prepare([note(40,0,0,1,5),note(67,1,2.1,3),note(70,1,3,4)]);
  const player = new Player(score, {hands:[true,true]}, () => {});
  player.context = {currentTime: 10};
  player.piano = {stop(){},play(...params){calls.push(params)}};
  player.playing = true;
  player.seek(2, 0.5);
  player.schedule();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], [40,0.6,10.045,6,4]);
  assert.ok(Math.abs(calls[1][2]-10.245)<1e-8);
  player.context.currentTime = 12.045;
  assert.equal(player.time,3);
  player.schedule();
  assert.deepEqual(calls[2],[70,0.6,12.045,2,0]);
  player.options.hands[1] = false;
  player.seek(3);
  assert.deepEqual(calls.map(c => c[0]),[40,67,70,40]);
  player.pause();
  player.context.currentTime = 30;
  assert.equal(player.time,3);
  delete globalThis.document;
});
