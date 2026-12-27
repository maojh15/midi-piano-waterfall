const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../src/score.js');

function note(pitch, start, end, soundEnd = end, track = 1, velocity = 0.6) {
  return {pitch, start, end, soundEnd, track, channel: 0, velocity};
}
function prepare(notes, options = {}) {
  return Score.prepare({notes, trackNames: ['LH', 'RH'], tempos: [{time: 0, bpm: 120}], ...options});
}

test('paired visuals use written beats while playback and pedal recovery remain MIDI-only', () => {
  const audioNotes = [note(60, 0, 4, 6, 1, 0.9)];
  const playback = prepare(audioNotes, {tempos: [{time: 0, bpm: 120}, {time: 1, bpm: 60}]});
  const written = prepare([note(60, 0, 2, 2, 1, 0.3)], {
    keys: [{time: 0, fifths: 0, minor: false}, {time: 1, fifths: -2, minor: true}],
    meters: [{time: 0, numerator: 4, denominator: 4}, {time: 1, numerator: 3, denominator: 4}],
  });
  const beforeNotes = structuredClone(playback.notes);
  const beforeWritten = structuredClone(written.notes);
  const combined = Score.pair(playback, written);
  const visual = combined.visualScore;

  assert.notEqual(combined.notes, visual.notes);
  assert.notEqual(combined.notes[0], visual.notes[0]);
  assert.notEqual(written.notes[0], visual.notes[0]);
  assert.deepEqual(combined.notes, beforeNotes);
  assert.deepEqual(written.notes, beforeWritten);
  assert.equal(combined.duration, 6);
  assert.equal(combined.notes[0].soundEnd, 6);
  assert.equal(combined.notes[0].velocity, 0.9);
  assert.equal(visual.notes[0].velocity, 0.9);
  assert.equal(visual.notes[0].audioIndex, 0);
  assert.equal(visual.notes[0].beat, 0);
  assert.equal(visual.notes[0].endBeat, 4);
  assert.equal(visual.notes[0].start, 0);
  assert.equal(visual.notes[0].end, 3);
  assert.equal(visual.notes[0].soundEnd, 3);
  assert.equal(visual.notes[0].lastEnd, 3);
  assert.equal(visual.keys[1].beat, 2);
  assert.equal(visual.keys[1].time, 1);
  assert.equal(visual.meters[1].time, 1);
  assert.equal(Score.firstSounding(combined.notes, 5), 0);
  assert.equal(Score.firstSounding(visual.notes, 3), 1);
  assert.equal(visual.beatAt(visual.timeAt(3.25)), 3.25);
});

test('visual prefix maxima are independent even when written notes outlive MIDI sound', () => {
  const playback = prepare([note(60, 0, 0.2, 0.3)]);
  const written = prepare([note(60, 0, 1)]);
  const combined = Score.pair(playback, written);
  assert.equal(combined.visualScore.notes[0].end, 1);
  assert.equal(combined.visualScore.notes[0].lastEnd, 1);
  assert.equal(combined.notes[0].lastEnd, 0.3);
  assert.equal(combined.duration, 0.3);
  assert.equal(Score.firstSounding(combined.notes, 0.5), 1);
  assert.equal(Score.firstSounding(combined.visualScore.notes, 0.5), 0);
});

test('short written notes keep their beat values and get only a minimum visual length', () => {
  const playback = prepare([note(62, 0, 4, 5)]);
  const raw = prepare([note(62, 0, 0.01)]);
  // A synthetic zero-beat grace, rather than a duration re-derived from seconds.
  raw.notes[0].endBeat = raw.notes[0].beat;
  const combined = Score.pair(playback, raw);
  assert.equal(combined.visualScore.notes[0].beat, 0);
  assert.equal(combined.visualScore.notes[0].endBeat, 0);
  assert.equal(combined.visualScore.notes[0].end, 0.04);
});

test('humanized arpeggios can pair without accepting a systematic time offset', () => {
  const written = Array.from({length: 20}, (_, i) => note(48 + i, i * 0.5, i * 0.5 + 0.4));
  const humanized = written.map((n, i) => ({...n,
    start: n.start + (i === 10 ? 0.3 : 0), end: n.start + 0.2 + (i === 10 ? 0.3 : 0)}));
  const combined = Score.pair(prepare(humanized), prepare(written));
  assert.equal(combined.visualScore.notes.length, 20);
  assert.equal(combined.visualScore.notes[10].start, 5);

  const shifted = prepare(written.map(n => ({...n, start: n.start + 0.125, end: n.end + 0.125})));
  assert.throws(() => Score.pair(shifted, prepare(written)), /起音节拍差异/);
});

test('written staff hands can resolve an unlabeled MIDI hand guess without touching audio timing', () => {
  const playback = Score.prepare({notes: [note(59, 0, 2, 2, 0, 0.7)], trackNames: [], tempos: [{time: 0, bpm: 120}]});
  const written = prepare([note(59, 0, 2)]); // staff 1 = RH even though B3 is below middle C
  assert.equal(playback.notes[0].autoHand, 0);
  const combined = Score.pair(playback, written);
  assert.equal(combined.notes[0].autoHand, 1);
  assert.equal(combined.visualScore.notes[0].autoHand, 1);
  assert.equal(combined.visualScore.notes[0].audioIndex, 0);
  assert.equal(combined.notes[0].velocity, 0.7);
  assert.equal(combined.notes[0].start, 0);
  assert.equal(combined.notes[0].end, 2);
  assert.equal(combined.notes[0].soundEnd, 2);
  assert.equal(playback.notes[0].autoHand, 0);
});

test('mismatched identity, count-in, excessive visual overhang and SMPTE are rejected atomically', () => {
  const midi = prepare([note(60, 0, 0.5)]);
  assert.throws(() => Score.pair(midi, prepare([note(61, 0, 0.5)])), /音高/);
  assert.throws(() => Score.pair(midi, prepare([note(60, 0, 0.5), note(62, 0.5, 1)])), /数量不同/);
  assert.throws(() => Score.pair(prepare([note(60, 0.5, 1)]), prepare([note(60, 0, 0.5)])), /起音节拍差异/);
  assert.throws(() => Score.pair(midi, prepare([note(60, 0, 5)])), /结尾明显晚于 MIDI/);
  assert.equal(midi.visualScore, undefined);

  const smpte = prepare([note(60, 0, 0.5)], {division: 0xe728});
  assert.throws(() => Score.pair(smpte, prepare([note(60, 0, 0.5)])), /SMPTE/);
});
