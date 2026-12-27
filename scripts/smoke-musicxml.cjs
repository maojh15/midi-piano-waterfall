// Run the production parser in Chrome's native DOMParser, with network name resolution disabled.
// Usage: node scripts/smoke-musicxml.cjs /path/to/score.musicxml [/path/to/reference.mid]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const scorePath = process.argv[2];
if (!scorePath) {
  console.error('Usage: node scripts/smoke-musicxml.cjs score.musicxml [reference.mid]');
  process.exit(2);
}
const chrome = process.env.CHROME_BIN || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
].find(fs.existsSync);
if (!chrome) throw new Error('Set CHROME_BIN to a desktop Chrome/Chromium executable.');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pianostream-musicxml-'));
try {
  const source = fs.readFileSync(path.join(__dirname, '../src/musicxml.js'), 'utf8');
  const base64 = fs.readFileSync(scorePath).toString('base64');
  const page = `<!doctype html><meta charset="utf-8"><pre id="result">pending</pre>
<script>${source}</script>
<script>
try {
  const bytes = Uint8Array.from(atob(${JSON.stringify(base64)}), c => c.charCodeAt(0));
  const song = PianoMusicXML.parse(bytes);
  const encoded = new TextEncoder().encode(JSON.stringify(song));
  let binary = '';
  for (let i = 0; i < encoded.length; i += 8192) binary += String.fromCharCode(...encoded.subarray(i, i + 8192));
  document.getElementById('result').textContent = btoa(binary);
} catch (error) {
  document.getElementById('result').textContent = 'ERROR:' + error.message;
}
</script>`;
  const html = path.join(directory, 'smoke.html');
  fs.writeFileSync(html, page);
  const run = spawnSync(chrome, [
    '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking',
    `--user-data-dir=${path.join(directory, 'profile')}`,
    '--virtual-time-budget=10000', '--dump-dom', `file://${html}`,
  ], {encoding: 'utf8', timeout: 60000, maxBuffer: 64 * 1024 * 1024});
  if (run.error) throw run.error;
  const match = run.stdout.match(/<pre id="result">([^<]*)<\/pre>/);
  if (!match) throw new Error(`Chrome did not return a result (status ${run.status}).\n${run.stderr.slice(-2000)}`);
  if (match[1].startsWith('ERROR:')) throw new Error(match[1].slice(6));
  const song = JSON.parse(Buffer.from(match[1], 'base64').toString('utf8'));
  const summary = {
    title: song.title,
    notes: song.notes.length,
    rightHand: song.notes.filter(note => note.track === 1).length,
    leftHand: song.notes.filter(note => note.track === 0).length,
    lowestPitch: song.notes.reduce((lowest, note) => Math.min(lowest, note.pitch), Infinity),
    highestPitch: song.notes.reduce((highest, note) => Math.max(highest, note.pitch), -Infinity),
    duration: song.duration,
    sustainedNotes: song.notes.filter(note => note.soundEnd > note.end + 1e-9).length,
    tempos: song.tempos.length,
    meters: song.meters.length,
    keyAtStart: song.keys[0],
    sorted: song.notes.every((note, index) => index === 0 || song.notes[index - 1].start <= note.start),
    finiteTimes: song.notes.every(note => [note.start, note.end, note.soundEnd].every(Number.isFinite)),
    warnings: song.warnings,
  };
  if (!summary.sorted || !summary.finiteTimes) throw new Error('Parsed notes are unsorted or contain non-finite times.');
  if (process.argv[3]) {
    require('../src/midi.js');
    require('../src/score.js');
    const bytes = fs.readFileSync(process.argv[3]);
    const reference = globalThis.PianoMidi.parse(bytes);
    const identities = (notes, trackNames) => globalThis.Score.prepare({notes, trackNames, tempos: [{time: 0, bpm: 120}]})
      .notes.map(note => `${note.pitch}/${note.autoHand}`).sort();
    summary.matchesReferencePitchAndHand = JSON.stringify(identities(song.notes, song.trackNames)) ===
      JSON.stringify(identities(reference.notes, reference.trackNames));
    if (!summary.matchesReferencePitchAndHand) throw new Error('Reference MIDI pitch/hand identities do not match.');
    const combined = globalThis.Score.pair(globalThis.Score.prepare(reference), globalThis.Score.prepare(song));
    summary.paired = {
      notes: combined.visualScore.notes.length,
      audioDuration: combined.duration,
      visualDuration: combined.visualScore.duration,
      audioStillUsesMidiPedal: combined.notes.some(note => note.soundEnd > note.end),
      visualNeverUsesPedalTail: combined.visualScore.notes.every(note => note.soundEnd === note.end),
      independentVisualIndex: combined.visualScore.notes.every(note => note.lastEnd >= note.end),
      layouts: (() => { require('../src/notation.js'); return globalThis.Notation.layout(combined.visualScore).bars.length; })(),
    };
    summary.referenceDuration = reference.duration;
  }
  console.log(JSON.stringify(summary, null, 2));
} finally {
  fs.rmSync(directory, {recursive: true, force: true});
}
