// Drive the real UI in Chrome. Requires playwright-core and an existing Chrome install.
// Usage: NODE_PATH=/path/to/node_modules node scripts/smoke-app.cjs score.musicxml score.pdf [performance.mid]
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const [scorePath, pdfPath, midiPath] = process.argv.slice(2);
if (!scorePath || !pdfPath) {
  console.error('Usage: node scripts/smoke-app.cjs score.musicxml score.pdf [performance.mid]');
  process.exit(2);
}
const executablePath = process.env.CHROME_BIN || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
].find(fs.existsSync);
const root = path.join(__dirname, '..');
const targets = [
  {name: 'source', file: path.join(root, 'index.html')},
  {name: 'bundle', file: path.join(root, 'output/PianoStream.html')},
];
let reference;
if (midiPath) {
  require('../src/midi.js');
  require('../src/score.js');
  reference = Score.prepare(PianoMidi.parse(fs.readFileSync(midiPath)));
}
const audioIdentity = note => [note.pitch, note.start, note.end, note.soundEnd, note.velocity,
  note.track, note.channel, note.autoHand, note.lastEnd];

(async () => {
  const browser = await chromium.launch({executablePath, headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    for (const target of targets) {
      const page = await browser.newPage({viewport: {width: 1440, height: 900}, deviceScaleFactor: 1});
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      if (midiPath) {
        await page.addInitScript(() => {
          let PlayerClass;
          Object.defineProperty(globalThis, 'Player', {configurable: true,
            get() { return PlayerClass; },
            set(value) {
              const restart = value.prototype.restart;
              value.prototype.restart = function(...args) {
                globalThis.__smokePlayer = this;
                return restart.apply(this, args);
              };
              PlayerClass = value;
            }});
        });
      }
      await page.goto('file://' + target.file);
      await page.locator('#file').setInputFiles(scorePath);
      await page.waitForFunction(() => document.getElementById('name').textContent !== '琶音练习曲' &&
        document.getElementById('demo').hidden && document.getElementById('duration').textContent !== '00:00');
      const title = await page.locator('#name').textContent();
      const duration = await page.locator('#duration').textContent();
      const warning = await page.locator('#toast').textContent();
      assert.match(warning, /装饰音|连音|踏板|Arpeggio|已忽略|^$/);

      await page.locator('#play').click();
      await page.waitForFunction(() => document.getElementById('play').getAttribute('aria-label') === '暂停');
      await page.waitForTimeout(500);
      await page.locator('#play').click();
      await page.waitForFunction(() => document.getElementById('play').getAttribute('aria-label') === '播放');
      await page.locator('#seek').evaluate(element => {
        element.value = 0.52;
        element.dispatchEvent(new Event('input', {bubbles: true}));
      });
      await page.waitForFunction(() => document.getElementById('elapsed').textContent !== '00:00');
      const elapsed = await page.locator('#elapsed').textContent();

      const [leftEnabled, rightEnabled] = await Promise.all([
        page.locator('#left').isEnabled(), page.locator('#right').isEnabled(),
      ]);
      if (leftEnabled && rightEnabled) {
        await page.locator('#left').click();
        assert.equal(await page.locator('#left').getAttribute('aria-pressed'), 'false');
        assert.equal(await page.locator('#right').getAttribute('aria-pressed'), 'true');
        await page.locator('#left').click();
        assert.equal(await page.locator('#left').getAttribute('aria-pressed'), 'true');
      } else {
        assert.equal(Number(leftEnabled) + Number(rightEnabled), 1);
        assert.equal(await page.locator('#left[aria-pressed="true"], #right[aria-pressed="true"]').count(), 1);
      }
      await page.screenshot({path: path.join(root, `output/smoke-${target.name}.png`), fullPage: true});

      await page.locator('#file').setInputFiles(pdfPath);
      await page.waitForFunction(() => !document.getElementById('toast').hidden && /OMR/.test(document.getElementById('toast').textContent));
      assert.equal(await page.locator('#name').textContent(), title);
      assert.equal(await page.locator('#duration').textContent(), duration);
      const pdfMessage = await page.locator('#toast').textContent();
      await page.screenshot({path: path.join(root, `output/smoke-${target.name}-pdf.png`), fullPage: true});
      let paired;
      if (midiPath) {
        const files = target.name === 'source' ? [scorePath, midiPath] : [midiPath, scorePath];
        await page.locator('#file').setInputFiles(files);
        await page.waitForFunction(() => !document.getElementById('mode').hidden);
        paired = await page.evaluate(() => {
          const score = globalThis.__smokePlayer.score;
          return {
            duration: score.duration,
            audio: score.notes.map(note => [note.pitch, note.start, note.end, note.soundEnd, note.velocity,
              note.track, note.channel, note.autoHand, note.lastEnd]),
            visualCount: score.visualScore.notes.length,
            visualWithoutPedalTails: score.visualScore.notes.every(note => note.soundEnd === note.end),
            visualBars: Notation.layout(score.visualScore).bars.length,
          };
        });
        assert.deepEqual(paired.audio, reference.notes.map(audioIdentity));
        assert.equal(paired.duration, reference.duration);
        assert.equal(paired.visualCount, paired.audio.length);
        assert.equal(paired.visualWithoutPedalTails, true);
        await page.locator('#play').click();
        await page.waitForFunction(() => document.getElementById('play').getAttribute('aria-label') === '暂停');
        await page.waitForTimeout(250);
        await page.locator('#play').click();
        await page.locator('#settings').click();
        await page.locator('#split').selectOption('middle');
        const synchronizedHands = await page.evaluate(() => {
          const score = globalThis.__smokePlayer.score;
          return score.notes.every(note => note.hand === Number(note.pitch >= 60)) &&
            score.visualScore.notes.every(note => note.hand === Number(note.pitch >= 60));
        });
        assert.equal(synchronizedHands, true);
        await page.locator('#split').selectOption('auto');
        await page.locator('#close-settings').click();
        await page.screenshot({path: path.join(root, `output/smoke-${target.name}-paired.png`), fullPage: true});

        await page.locator('#file').setInputFiles([midiPath, midiPath]);
        await page.waitForFunction(() => /同类型文件/.test(document.getElementById('toast').textContent));
        assert.equal(await page.locator('#mode').isVisible(), true);
        assert.equal(await page.locator('#name').textContent(), title);
        paired.failurePreservedPair = true;
        const exportCheck = await page.evaluate(async () => {
          const make = end => Score.prepare({trackNames: ['LH', 'RH'], tempos: [{time: 0, bpm: 120}],
            notes: [{pitch: 60, start: 0, end, soundEnd: end, velocity: 0.8, track: 1, channel: 0}]});
          const audio = Score.prepare({trackNames: ['LH', 'RH'], tempos: [{time: 0, bpm: 120}],
            notes: [{pitch: 60, start: 0, end: 0.2, soundEnd: 0.6, velocity: 0.8, track: 1, channel: 0}]});
          const combined = Score.pair(audio, make(0.5));
          const options = {hands: [true, true]};
          const render = score => Player.renderAudio(score, options, 1, 0.2, () => {}, new AbortController().signal);
          const [single, paired] = await Promise.all([render(audio), render(combined)]);
          let identicalPCM = single.numberOfChannels === paired.numberOfChannels && single.length === paired.length;
          for (let channel = 0; identicalPCM && channel < single.numberOfChannels; channel++) {
            const a = single.getChannelData(channel), b = paired.getChannelData(channel);
            for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { identicalPCM = false; break; }
          }
          return {identicalPCM,
            visualDurationDiffers: combined.visualScore.notes[0].end !== audio.notes[0].end};
        });
        assert.deepEqual(exportCheck, {identicalPCM: true, visualDurationDiffers: true});
        paired.exportIdenticalPCM = true;
      }
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({page: target.name, title, duration, elapsedAfterSeek: elapsed,
        musicXMLWarning: warning, pdfMessage,
        paired: paired && {...paired, audio: paired.audio.length, audioMatchedOriginalMidi: true},
        consoleErrors: errors}, null, 2));
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
