const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../src/midi.js');

const { parse } = globalThis.PianoMidi;
const end = [0, 0xff, 0x2f, 0];
const word = n => [n >> 8, n & 255];
const chunk = data => [77, 84, 114, 107, 0, 0, ...word(data.length), ...data];
function smf(tracks, division = 100, format = tracks.length === 1 ? 0 : 1) {
  return Uint8Array.from([
    77, 84, 104, 100, 0, 0, 0, 6, ...word(format), ...word(tracks.length),
    ...word(division), ...tracks.flatMap(chunk),
  ]);
}

test('format 0 handles running status, one-byte events, variable delta and velocity zero', () => {
  const song = parse(smf([[
    0, 0xc9, 11, 0, 12, 0, 0xd9, 13,
    0, 0x99, 127, 127,
    0x81, 0x48, 127, 0,
    100, 0xff, 0x2f, 0,
  ]]).buffer);
  assert.equal(song.format, 0);
  assert.equal(song.trackCount, 1);
  assert.equal(song.bpm, 120);
  assert.equal(song.duration, 1);
  assert.deepEqual(song.notes, [
    { pitch: 127, start: 0, end: 1, soundEnd: 1, velocity: 1, channel: 9, track: 0 },
  ]);
});

test('format 1 merges the tempo map from all tracks and integrates across changes', () => {
  const data = smf([
    [0, 0xff, 0x51, 3, 15, 66, 64, // 1,000,000 us / quarter
      100, 0xff, 0x51, 3, 7, 161, 32, ...end],
    [100, 0x90, 50, 64, 100, 0x80, 50, 40, ...end],
    [50, 0x92, 0, 1, 100, 0x82, 0, 0, ...end],
  ]);
  const padded = Uint8Array.from([2, 3, ...data, 4, 5]);
  const song = parse(padded.subarray(2, -2));
  assert.equal(song.format, 1);
  assert.equal(song.trackCount, 3);
  assert.equal(song.bpm, 60);
  assert.deepEqual(song.tempos, [{ time: 0, bpm: 60 }, { time: 1, bpm: 120 }]);
  assert.deepEqual(song.notes.map(n => [n.track, n.start, n.end, n.velocity]), [
    [2, 0.5, 1.25, 1 / 127], [1, 1, 1.5, 64 / 127],
  ]);
  assert.equal(song.duration, 1.5);
});

test('time and key signature changes use the global tempo map and signed fifths', () => {
  const song = parse(smf([
    [0, 0xff, 0x58, 4, 6, 3, 36, 8,
      0, 0xff, 0x59, 2, 0xfd, 1,
      100, 0xff, 0x51, 3, 15, 66, 64, ...end],
    [50, 0x90, 60, 88, 100, 0xff, 0x59, 2, 2, 0,
      50, 0xff, 0x58, 4, 3, 2, 24, 8,
      0, 0xff, 0x58, 4, 5, 2, 24, 8,
      100, 0x80, 60, 0, ...end],
  ]));
  assert.deepEqual(song.meters, [
    { time: 0, numerator: 6, denominator: 8 },
    { time: 1.5, numerator: 5, denominator: 4 },
  ]);
  assert.deepEqual(song.keys, [
    { time: 0, fifths: -3, minor: true },
    { time: 1, fifths: 2, minor: false },
  ]);
  assert.equal(song.notes[0].end, 2.5);
});

test('missing or unusable signatures default to 4/4 and C major at time zero', () => {
  for (const meta of [[], [
    0, 0xff, 0x58, 4, 0, 3, 24, 8, 0, 0xff, 0x58, 4, 4, 255, 24, 8,
    0, 0xff, 0x59, 2, 8, 0, 0, 0xff, 0x59, 2, 3, 2,
  ]]) {
    const song = parse(smf([[...meta, 0, 0x90, 60, 100, 50, 0x80, 60, 0, ...end]]));
    assert.deepEqual(song.meters, [{ time: 0, numerator: 4, denominator: 4 }]);
    assert.deepEqual(song.keys, [{ time: 0, fifths: 0, minor: false }]);
  }
});

test('pedal is shared per channel across tracks and preserves key release times', () => {
  const { notes, duration } = parse(smf([
    [0, 0xb0, 64, 64, 100, 64, 63, ...end],
    [0, 0x90, 72, 90, 20, 72, 0, 20, 72, 50, 20, 72, 0, ...end],
    [0, 0x91, 72, 90, 50, 72, 0, ...end],
  ]));
  assert.deepEqual(notes.map(n => [n.start, n.end, n.soundEnd]), [
    [0, 0.1, 0.5], [0, 0.25, 0.25], [0.2, 0.3, 0.5],
  ]);
  assert.equal(duration, 0.5);
});

test('track names are aligned to original track numbers and support UTF-8 and GB18030', () => {
  const name = new TextEncoder().encode(' 钢琴 RH\0');
  const song = parse(smf([
    end,
    [0, 0xff, 0x03, name.length, ...name, 0, 0x90, 40, 90, 50, 40, 0, ...end],
    [0, 0xff, 0x03, 4, 0xd7, 0xf3, 0xca, 0xd6, ...end],
  ]));
  assert.deepEqual(song.trackNames, ['', '钢琴 RH', '左手']);
});

test('overlaps are paired by track and in FIFO order', () => {
  const { notes } = parse(smf([
    [0, 0x90, 40, 90, 50, 40, 80, 50, 40, 0, 20, 40, 0, ...end],
    [20, 0x90, 40, 90, 20, 40, 0, ...end],
  ]));
  assert.deepEqual(notes.map(n => [n.track, n.start, n.end]), [
    [0, 0, 0.5], [1, 0.1, 0.2], [0, 0.25, 0.6],
  ]);
});

test('all notes off respects pedal, controller reset releases, all sound off cuts', () => {
  const { notes } = parse(smf([[
    0, 0xb3, 64, 127, 0, 0x93, 60, 100, 20, 0xb3, 123, 0,
    20, 121, 0, 0, 64, 127,
    0, 0x93, 60, 100, 20, 0xb3, 120, 0,
    0, 0x93, 60, 100, 40, 0xff, 0x2f, 0,
  ]]));
  assert.deepEqual(notes.map(n => [n.end, n.soundEnd]), [
    [0.1, 0.2], [0.3, 0.3], [0.5, 0.5],
  ]);
});

test('SMPTE clock is independent of tempo, and SysEx and unknown meta events are skipped', () => {
  const song = parse(smf([[
    0, 0xf0, 2, 0x41, 0xf7, 0, 0xf7, 1, 0xf7,
    0, 0xff, 0x03, 2, 0x61, 0x62, 0, 0x90, 60, 100,
    100, 0xff, 0x51, 3, 15, 66, 64, 0x87, 0x04, 0x80, 60, 0, ...end,
  ]], 0xe728)); // 25 frames/sec * 40 ticks/frame
  assert.equal(song.duration, 1);
  assert.deepEqual(song.tempos, [{ time: 0, bpm: 120 }, { time: 0.1, bpm: 60 }]);
});

test('invalid headers, data, and unsupported files raise concise Chinese errors', () => {
  for (const input of [
    undefined, new Uint8Array(8), smf([end]), smf([end], 100, 2),
    smf([end, end], 100, 0), smf([end], 0), smf([end], 0xff80),
    smf([[0, 0x90, 60, 50], [0, 0x90, 60], end]),
    smf([[0, 0x90, 60, 128]]), smf([[0, 70, 70]]),
    smf([[0, 0xff, 0x51, 3, 0, 0, 0]]), smf([[0xff, 0xff, 0xff, 0xff, 0]]),
    smf([[0, 0xf0, 127, ...end]]), smf([end]).slice(0, -1),
  ]) {
    assert.throws(() => parse(input), /[\u4e00-\u9fff]/);
  }
});
