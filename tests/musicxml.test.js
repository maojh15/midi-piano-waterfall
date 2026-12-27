const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../src/musicxml.js');
require('../src/score.js');
require('../src/notation.js');

const { parseDocument } = globalThis.PianoMusicXML;
const text = value => ({nodeType: 3, textContent: String(value)});
function element(name, ...content) {
  let attributes = {};
  if (content[0] && typeof content[0] === 'object' && !content[0].nodeType && !Array.isArray(content[0])) {
    attributes = content.shift();
  }
  return {
    nodeType: 1, localName: name, tagName: name,
    childNodes: content.flat(Infinity).map(value => typeof value === 'object' && value.nodeType ? value : text(value)),
    getAttribute(key) { return Object.hasOwn(attributes, key) ? String(attributes[key]) : null; },
    get textContent() { return this.childNodes.map(node => node.textContent).join(''); },
  };
}
const e = element;
const duration = value => e('duration', value);
const staff = value => e('staff', value);
const voice = value => e('voice', value);
function note(pitch, length = 1, ...extra) {
  const match = /^([A-G])([#b]?)(-?\d)$/.exec(pitch);
  const pitchNode = e('pitch', e('step', match[1]),
    ...(match[2] ? [e('alter', match[2] === '#' ? 1 : -1)] : []), e('octave', match[3]));
  return e('note', pitchNode, duration(length), voice(1), ...extra);
}
const rest = (length = 1, ...extra) => e('note', e('rest'), duration(length), voice(1), ...extra);
const chord = (pitch, length = 1, ...extra) => {
  const node = note(pitch, length, ...extra);
  node.childNodes.unshift(e('chord'));
  return node;
};
const attributes = (divisions = 1, beats = 4, beatType = 4, staves = 1, fifths = 0) => e('attributes',
  e('divisions', divisions), e('key', e('fifths', fifths)),
  e('time', e('beats', beats), e('beat-type', beatType)), e('staves', staves));
const measure = (number, ...content) => e('measure', {number}, ...content);
function score(...measures) {
  const root = e('score-partwise', {version: '4.0'},
    e('work', e('work-title', '匿名测试曲')), e('movement-title', '不应覆盖作品名'),
    e('part-list', e('score-part', {id: 'P1'}, e('part-name', 'Piano'))),
    e('part', {id: 'P1'}, ...measures));
  const all = [];
  const visit = node => {
    if (node.nodeType !== 1) return;
    all.push(node);
    node.childNodes.forEach(visit);
  };
  visit(root);
  return {documentElement: root, getElementsByTagName: name => name === '*' ? all : all.filter(node => node.localName === name)};
}
const tempo = bpm => e('sound', {tempo: bpm});
const direction = (...content) => e('direction', ...content);
const close = (actual, expected, tolerance = 1e-10) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);


test('pitch spellings, equal-duration chords, rests and two-staff hand mapping', () => {
  const song = parseDocument(score(measure(1, attributes(1, 4, 4, 2),
    direction(tempo(60), e('sound', {dynamics: 100}), staff(1)),
    note('C4', 1, staff(1)), chord('E4', 1, staff(1)), chord('G4', 1, staff(1)),
    note('B#4', 1, staff(1)), note('Cb5', 1, staff(1)), rest(1, staff(1)),
    e('backup', duration(4)), note('F2', 4, staff(2)))));
  assert.deepEqual(song.notes.map(n => n.pitch), [60, 64, 67, 41, 72, 71]);
  assert.deepEqual(song.notes.map(n => [n.track, n.start, n.end]), [
    [1, 0, 1], [1, 0, 1], [1, 0, 1], [0, 0, 4], [1, 1, 2], [1, 2, 3],
  ]);
  assert.equal(song.notes[1].velocity, 90 / 127);
  assert.equal(song.notes[3].velocity, 80 / 127);
  assert.equal(song.title, '匿名测试曲');
});

test('backup and forward place independent voices without changing written duration', () => {
  const song = parseDocument(score(measure(1, attributes(2),
    note('C4'), note('D4'), note('E4'), note('F4'), note('G4', 4),
    e('backup', duration(8)), e('forward', duration(2)), note('C3', 6),
    e('backup', duration(8)), e('forward', duration(6)),
    note('E5', 2, e('time-modification', e('actual-notes', 3), e('normal-notes', 2))))));
  assert.deepEqual(song.notes.map(n => [n.pitch, n.start, n.end]), [
    [60, 0, 0.25], [62, 0.25, 0.5], [64, 0.5, 0.75],
    [48, 0.5, 2], [65, 0.75, 1], [67, 1, 2], [76, 1.5, 2],
  ]);
  assert.match(song.warnings.join('；'), /连音按 duration/);
});

test('divisions changes and signed direction offsets anchor tempo in quarter-note units', () => {
  const song = parseDocument(score(measure(1, attributes(4),
    direction(tempo(60)), note('C4', 4), direction(e('offset', -2), tempo(120)),
    note('D4', 4), e('attributes', e('divisions', 8)), note('E4', 16))));
  assert.deepEqual(song.notes.map(n => [n.start, n.end]), [[0, 0.75], [0.75, 1.25], [1.25, 2.25]]);
  assert.deepEqual(song.tempos, [{time: 0, bpm: 60}, {time: 0.5, bpm: 120}]);
  close(song.duration, 2.25);
});

test('tie chains merge attacks across measures and tempo changes', () => {
  const tied = (pitch, length, types, ...extra) => note(pitch, length,
    ...types.map(type => e('tie', {type})), ...extra);
  const song = parseDocument(score(
    measure(1, attributes(1, 2), direction(tempo(60)), tied('C4', 2, ['start'])),
    measure(2, attributes(1, 2), direction(tempo(120)), tied('C4', 2, ['stop', 'start'])),
    measure(3, attributes(1, 2), tied('C4', 2, ['stop']))));
  assert.equal(song.notes.length, 1);
  assert.deepEqual(song.notes[0], {pitch: 60, start: 0, end: 4, soundEnd: 4,
    velocity: 80 / 127, track: 0, channel: 0});
});

test('unmatched tied annotations are warned about without silently dropping a note', () => {
  const node = note('D4', 4, e('notations', e('tied', {type: 'stop'})));
  const song = parseDocument(score(measure(1, attributes(), node)));
  assert.equal(song.notes.length, 1);
  assert.match(song.warnings.join('；'), /未配对连音.*终点 1/);
});

test('grace notes use a short main-beat attack; arpeggios and fermatas remain explicit approximations', () => {
  const grace = e('note', e('grace', {slash: 'yes'}), e('pitch', e('step', 'D'), e('octave', 4)),
    voice(1), e('type', '16th'));
  const decorated = note('C4', 4, e('notations', e('fermata'), e('arpeggiate')));
  const song = parseDocument(score(measure(1, attributes(), direction(tempo(60)), grace, decorated)));
  assert.deepEqual(song.notes.map(n => [n.pitch, n.start, n.end]), [[62, 0, 0], [60, 0, 4]]);
  assert.deepEqual(Score.prepare(song).notes.map(n => n.end), [0.04, 4]);
  assert.match(song.warnings.join('；'), /1 个装饰音.*1 个琶音.*1 个延音记号/);
  close(song.duration, 4);
});

test('tempo integration also applies inside one held note', () => {
  const song = parseDocument(score(measure(1, attributes(), direction(tempo(60)),
    note('C4', 1), direction(e('offset', -0.5), tempo(120)),
    e('backup', duration(1)), note('G3', 4))));
  assert.deepEqual(song.notes[1], {pitch: 55, start: 0, end: 2.25, soundEnd: 2.25,
    velocity: 80 / 127, track: 0, channel: 0});
  close(song.notes[0].end, 0.75);
});

test('one piano damper sustains both staves while written release stays unchanged', () => {
  const pedal = (type, staffNumber = 2) => direction(e('direction-type', e('pedal', {type})), staff(staffNumber));
  const song = parseDocument(score(
    measure(1, attributes(1, 4, 4, 2), pedal('start'), note('C4', 4, staff(1)),
      e('backup', duration(4)), note('G2', 4, staff(2))),
    measure(2, attributes(1, 4, 4, 2), note('C4', 2, staff(1)), pedal('stop'), rest(2, staff(1)),
      e('backup', duration(4)), note('G2', 4, staff(2)))));
  assert.deepEqual(song.notes.map(n => [n.start, n.end, n.soundEnd, n.track]), [
    [0, 2, 3, 1], [0, 2, 3, 0], [2, 3, 3, 1], [2, 4, 4, 0],
  ]);
  assert.equal(song.duration, 4);
});

test('sound damper events and pedal-line continuations preserve sustain without inventing lifts', () => {
  const damper = value => direction(e('sound', {'damper-pedal': value}));
  const line = type => direction(e('direction-type', e('pedal', {type, line: 'yes'})));
  const song = parseDocument(score(
    measure(1, attributes(), damper('yes'), note('C4', 1), rest(1), damper('no'), rest(2)),
    measure(2, line('resume'), line('discontinue'), note('D4', 4))));
  assert.equal(song.notes[0].soundEnd, 1);
  assert.equal(song.notes[1].soundEnd, 4);
  assert.match(song.warnings.join('；'), /resume\/discontinue/);
});

test('structural pedal includes a zero-length grace at the pedal onset', () => {
  const grace = e('note', e('grace'), e('pitch', e('step', 'D'), e('octave', 4)), voice(1));
  const pedal = type => direction(e('direction-type', e('pedal', {type})));
  const song = parseDocument(score(measure(1, attributes(), rest(3), pedal('start'), grace, note('C4', 1), pedal('stop'))));
  assert.deepEqual(song.notes.map(n => [n.end, n.soundEnd]), [[1.5, 2], [2, 2]]);
  assert.equal(Score.prepare(song).notes[0].soundEnd, 2);
});

test('textual pedal instructions apply only after on and before senza off', () => {
  const words = value => direction(e('direction-type', e('words', value)));
  const song = parseDocument(score(
    measure(1, attributes(), note('C4', 1), rest(3)),
    measure(2, words('con Ped.'), note('D4', 1), rest(3)),
    measure(3, words('senza Ped.'), note('E4', 1), rest(3))));
  assert.deepEqual(song.notes.map(n => [n.end, n.soundEnd]), [[0.5, 0.5], [2.5, 4], [4.5, 4.5]]);
  const onlyOff = parseDocument(score(measure(1, attributes(), words('senza Ped.'), note('C4', 4))));
  assert.equal(onlyOff.notes[0].soundEnd, onlyOff.notes[0].end);
  assert.doesNotMatch(onlyOff.warnings.join('；'), /自动换踏板/);
});

test('auto pedal carries a whole-note release across an internal barline only', () => {
  const words = direction(e('direction-type', e('words', 'con Ped.')));
  const song = parseDocument(score(
    measure(1, attributes(), words, note('C4', 4)), measure(2, note('D4', 4))));
  assert.deepEqual(song.notes.map(n => [n.end, n.soundEnd]), [[2, 2.12], [4, 4]]);
});

test('auto pedal selects the current measure for grace at a later bar start', () => {
  const grace = e('note', e('grace'), e('pitch', e('step', 'E'), e('octave', 4)), voice(1));
  const words = direction(e('direction-type', e('words', 'con Ped.')));
  const song = parseDocument(score(
    measure(1, attributes(), words, note('C4', 4)), measure(2, grace, note('D4', 4))));
  assert.deepEqual(song.notes.map(n => [n.end, n.soundEnd]), [[2, 2.12], [2, 4.12], [4, 4]]);
});

test('senza Ped. caps existing automatic sustain at the actual off position', () => {
  const words = value => direction(e('direction-type', e('words', value)));
  const song = parseDocument(score(measure(1, attributes(), words('con Ped.'), note('C4', 1), rest(1), words('senza Ped.'), rest(2))));
  assert.deepEqual(song.notes.map(n => [n.end, n.soundEnd]), [[0.5, 1]]);
});

test('multiple rests advance the written clock and notation bar boundaries', () => {
  const song = parseDocument(score(
    measure(1, attributes(), e('measure-style', e('multiple-rest', 3)), rest(4)),
    measure(2, note('C4', 4))));
  assert.deepEqual(song.notes.map(n => [n.start, n.end]), [[6, 8]]);
  assert.deepEqual(song.meters.map(n => n.time), [0, 2, 4]);
});

test('all notations blocks contribute ties and performance feature diagnostics', () => {
  const first = note('C4', 4, e('notations', e('slur', {type: 'start'})),
    e('notations', e('tied', {type: 'start'}), e('arpeggiate'), e('fermata')));
  const second = note('C4', 4, e('notations', e('slur', {type: 'stop'})),
    e('notations', e('tied', {type: 'stop'})));
  const song = parseDocument(score(measure(1, attributes(), first), measure(2, second)));
  assert.equal(song.notes.length, 1);
  assert.equal(song.notes[0].end, 4);
  assert.match(song.warnings.join('；'), /1 个琶音.*1 个延音记号.*仅有 tied/);
});

test('common and cut time symbols keep their numeric meter semantics', () => {
  for (const [symbol, beats, beatType, length, seconds] of [['common', 4, 4, 4, 2], ['cut', 2, 2, 4, 2]]) {
    const attrs = attributes(1, beats, beatType);
    attrs.childNodes.find(node => node.localName === 'time').getAttribute = () => symbol;
    const song = parseDocument(score(measure(1, attrs, note('C4', length))));
    assert.deepEqual(song.meters, [{time: 0, numerator: beats, denominator: beatType}]);
    assert.equal(song.duration, seconds);
  }
});

test('a later reduction to one staff does not erase earlier staff hand assignments', () => {
  const song = parseDocument(score(
    measure(1, attributes(1, 4, 4, 2), note('C3', 4, staff(1)), e('backup', duration(4)), note('C5', 4, staff(2))),
    measure(2, attributes(1, 4, 4, 1), note('D4', 4))));
  assert.deepEqual(song.trackNames, ['Piano LH', 'Piano RH']);
  assert.deepEqual(song.notes.map(n => n.track), [1, 0, 1]);
  assert.deepEqual(Score.prepare(song).notes.map(n => n.autoHand), [1, 0, 1]);
});

test('shorter chord tones are legal and never extend the main chord duration', () => {
  const song = parseDocument(score(measure(1, attributes(2, 1), note('C4', 2), chord('E4', 1))));
  assert.deepEqual(song.notes.map(n => [n.start, n.end]), [[0, 0.5], [0, 0.25]]);
});

test('meter, key and metronome changes feed Score.prepare and automatic notation', () => {
  require('../src/notation.js');
  const metronome = direction(e('direction-type', e('metronome', e('beat-unit', 'quarter'),
    e('beat-unit-dot'), e('per-minute', 80))));
  const song = parseDocument(score(
    measure(1, attributes(1, 2, 4, 1, -3), metronome, note('C4', 2)),
    measure(2, attributes(1, 3, 8, 1, 2), note('E4', 1.5))));
  assert.deepEqual(song.tempos[0], {time: 0, bpm: 120});
  assert.deepEqual(song.meters, [{time: 0, numerator: 2, denominator: 4}, {time: 1, numerator: 3, denominator: 8}]);
  assert.deepEqual(song.keys, [{time: 0, fifths: -3, minor: false}, {time: 1, fifths: 2, minor: false}]);
  const prepared = Score.prepare(song);
  assert.deepEqual(prepared.notes.map(n => [n.beat, n.endBeat]), [[0, 2], [2, 3.5]]);
  assert.doesNotThrow(() => globalThis.Notation.layout(prepared));
  assert.match(song.warnings.join('；'), /节拍器标记/);
});

test('implicit pickup measures use actual duration rather than padded meter length', () => {
  const pickup = measure('0', attributes(1), rest(1));
  pickup.getAttribute = name => name === 'implicit' ? 'yes' : name === 'number' ? '0' : null;
  const song = parseDocument(score(pickup, measure(1, note('C4', 4))));
  assert.deepEqual(song.notes[0], {pitch: 60, start: 0.5, end: 2.5, soundEnd: 2.5,
    velocity: 80 / 127, track: 0, channel: 0});
  const bars = Notation.layout(Score.prepare(song)).bars;
  assert.deepEqual(bars.map(bar => [bar.at / 8, bar.until / 8]), [[0, 1], [1, 5]]);
});

test('invalid timing, structure and unsupported navigation fail with a measure number', () => {
  const cases = [
    [score(measure(7, attributes(), e('note', e('rest')))), /第 7 小节.*时值/],
    [score(measure(7, attributes(), e('backup', duration(1)), note('C4', 4))), /第 7 小节.*backup/],
    [score(measure(7, attributes(), note('C4', 1))), /第 7 小节.*实际时值/],
    [score(measure(7, attributes(), chord('C4', 4))), /第 7 小节.*和弦/],
    [score(measure(7, attributes(), note('C4', 4), e('barline', e('repeat', {direction: 'backward'})))), /第 7 小节.*反复/],
    [score(measure(7, attributes(), note('C4', 4)), measure(8, note('D4', 1))), /第 8 小节/],
    [score(measure(7, attributes(), e('note', duration(4)))), /第 7 小节.*缺少 pitch/],
  ];
  for (const [document, expected] of cases) assert.throws(() => parseDocument(document), expected);

  const twoParts = score(measure(1, attributes(), note('C4', 4)));
  twoParts.documentElement.childNodes.push(e('part', {id: 'P2'}));
  assert.throws(() => parseDocument(twoParts), /单个钢琴声部/);
  assert.throws(() => parseDocument({documentElement: e('score-timewise')}), /score-timewise/);
});

test('text pedal requests sustain by measure, with an opt-out and no invention for unmarked scores', () => {
  const pedalWords = direction(e('direction-type', e('words', 'con Ped.')));
  const fixture = withWords => score(
    measure(1, attributes(), ...(withWords ? [pedalWords] : []), note('C4', 1), rest(3)),
    measure(2, note('D4', 4)));
  const song = parseDocument(fixture(true));
  assert.deepEqual(song.notes.map(n => [n.end, n.soundEnd]), [[0.5, 2.12], [4, 4]]);
  assert.match(song.warnings.join('；'), /按小节自动换踏板/);
  const dry = parseDocument(fixture(true), {autoPedal: false});
  assert.deepEqual(dry.notes.map(n => [n.end, n.soundEnd]), [[0.5, 0.5], [4, 4]]);
  const unmarked = parseDocument(fixture(false));
  assert.deepEqual(unmarked.notes.map(n => [n.end, n.soundEnd]), [[0.5, 0.5], [4, 4]]);
});

test('unterminated ties and pedals become visible import warnings', () => {
  const song = parseDocument(score(measure(1, attributes(),
    direction(e('direction-type', e('pedal', {type: 'start'}))),
    note('C4', 4, e('tie', {type: 'start'})))));
  assert.match(song.warnings.join('；'), /未配对连音.*起点 1/);
  assert.match(song.warnings.join('；'), /踏板标记不完整/);
});
