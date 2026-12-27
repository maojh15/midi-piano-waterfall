const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../src/score.js');
require('../src/notation.js');

function note(pitch, start, end, track = 1) {
  return {pitch, track, channel: track, velocity: 0.7, start, end, soundEnd: end};
}
function piece(notes, details = {}) {
  return Score.prepare({notes, trackNames: ['LH', 'RH'], bpm:60, ...details});
}

test('spellings preserve all 88 pitches in every major and minor key signature', () => {
  for (let fifths = -7; fifths <= 7; fifths++) {
    for (let pitch = 21; pitch <= 108; pitch++) {
      const {step,alter} = Notation.spell(pitch, fifths);
      const semitone = [0,2,4,5,7,9,11][(step%7+7)%7];
      assert.equal(60+Math.floor(step/7)*12+semitone+alter,pitch);
    }
  }
  assert.deepEqual(Notation.spell(61, 5),{step:0,alter:1,key:1});
  assert.deepEqual(Notation.spell(61,-5),{step:1,alter:-1,key:-1});
  assert.deepEqual(Notation.spell(65, 6),{step:2,alter:1,key:1});
  assert.deepEqual(Notation.spell(59,-7),{step:0,alter:-1,key:-1});
});

test('the two hands share a column for a staggered chord and attacks remain in the source', () => {
  const song = piece([note(48,0,1,0),note(64,0.004,1),note(67,0.009,1),note(64,1,2)]);
  const before = structuredClone(song.notes);
  const {bars,position} = Notation.layout(song);
  const [lh,rh] = bars[0].lanes;
  assert.equal(lh.events[0].x,rh.events[0].x);
  assert.equal(rh.events[0].heads.length,2);
  assert.equal(position(song.beatAt(0.009)),rh.events[0].x);
  assert.equal(position(song.beatAt(1)),rh.events[1].x);
  assert.deepEqual(song.notes,before);
});

test('accidentals are carried through a measure and reset at its boundary', () => {
  const song = piece([note(65,0,1),note(65,1,2),note(66,2,3),note(65,3,4),note(65,4,5)],{
    keys:[{time:0,fifths:1,minor:false}]
  });
  const signs = Notation.layout(song).bars.flatMap(b=>b.lanes[1].events
    .filter(e=>e.heads).map(e=>e.heads[0].sign));
  assert.deepEqual(signs,['natural',undefined,'sharp','natural','natural']);
});

test('duration follows written beats through meter and tempo changes, including a held note', () => {
  const song = piece([note(48,0,6,0),note(76,4,5),note(78,5.5,6)],{
    tempos:[{time:0,bpm:60},{time:4,bpm:120}],
    meters:[{time:0,numerator:4,denominator:4},{time:4,numerator:6,denominator:8}],
    keys:[{time:0,fifths:0,minor:false},{time:5.5,fifths:-3,minor:true}]
  });
  const {bars,position} = Notation.layout(song);
  assert.deepEqual(bars.map(b=>b.at/8),[0,4,7]);
  assert.ok(bars[1].meterChange && bars[2].keyChange);
  assert.ok(bars[0].lanes[0].events[0].tieOut);
  assert.ok(bars[1].lanes[0].events[0].tieIn);
  assert.equal(bars[0].lanes[1].events[0].fullRest,true);
  assert.equal(position(song.beatAt(5.5)),bars[2].lanes[1].events[0].x);
  for (let tick = -20; tick <= 110; tick++) {
    assert.ok(position(tick/10) <= position((tick+1)/10));
  }
});

test('the reading score groups eighth notes, shows ledger lines within bounds and uses octave signs', () => {
  const song = piece([note(21,0,1,0),note(108,0,1),note(72,1,1.5),note(74,1.5,2)]);
  const {bars} = Notation.layout(song);
  const [low,high] = bars[0].lanes;
  assert.ok(low.events[0].octave < 0);
  assert.ok(high.events[0].octave > 0);
  assert.ok(high.beams.some(group => group.notes.length >= 2));
  for (const e of [...low.events,...high.events].filter(e=>e.heads)) {
    assert.ok(Math.abs(e.top)<=5 && Math.abs(e.bottom)<=5);
    assert.ok(Number.isFinite(e.stem));
  }
});

test('fast re-strikes do not disappear in a single chord', () => {
  const song = piece([note(60,0,0.02),note(60,0.03,0.12),note(61,0.3,0.6)]);
  const {bars} = Notation.layout(song);
  const attacks=bars.flatMap(b=>b.lanes[1].events.filter(e=>e.heads&&!e.tieIn));
  assert.equal(attacks.length,3);
  assert.ok(attacks[0].x < attacks[1].x && attacks[1].x < attacks[2].x);
});
