// Exercise real browser AudioContext interruption and recovery, with an analyser on the output.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const executablePath = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const root = path.join(__dirname, '..');
const targets = [path.join(root, 'index.html'), path.join(root, 'output/PianoStream.html')];

(async () => {
  const browser = await chromium.launch({executablePath, headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio']});
  try {
    for (const file of targets) {
      const page = await browser.newPage({viewport: {width: 1280, height: 800}});
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(() => {
        let PlayerClass;
        Object.defineProperty(globalThis, 'Player', {configurable: true,
          get() { return PlayerClass; },
          set(value) {
            const restart = value.prototype.restart;
            value.prototype.restart = function(...args) {
              globalThis.__audioPlayer = this;
              return restart.apply(this, args);
            };
            PlayerClass = value;
          }});
        globalThis.__watchAudio = () => {
          const player = globalThis.__audioPlayer;
          const analyser = player.context.createAnalyser();
          analyser.fftSize = 2048;
          player.output.connect(analyser);
          globalThis.__analyser = analyser;
          globalThis.__peak = () => {
            const data = new Float32Array(analyser.fftSize);
            analyser.getFloatTimeDomainData(data);
            let peak = 0;
            for (const sample of data) peak = Math.max(peak, Math.abs(sample));
            return peak;
          };
        };
      });
      await page.goto('file://' + file);
      const play = async() => {
        await page.locator('#play').click();
        await page.waitForFunction(() => globalThis.__audioPlayer?.context.state === 'running' &&
          globalThis.__audioPlayer.playing);
        await page.evaluate(() => globalThis.__watchAudio());
        await page.waitForFunction(() => globalThis.__peak() > 0.00001);
      };
      await play();
      const originalState = await page.evaluate(() => {
        const player = globalThis.__audioPlayer;
        globalThis.__originalContext = player.context;
        return {state: player.context.state, playing: player.playing, peak: globalThis.__peak()};
      });
      assert.equal(originalState.state, 'running');
      assert.equal(originalState.playing, true);

      await page.evaluate(() => globalThis.__audioPlayer.context.suspend());
      await page.waitForFunction(() => !globalThis.__audioPlayer.playing);
      assert.equal(await page.locator('#play').getAttribute('aria-label'), '播放');
      await play();
      const suspendedRecovery = await page.evaluate(() => ({
        sameContext: globalThis.__audioPlayer.context === globalThis.__originalContext,
        state: globalThis.__audioPlayer.context.state,
        playing: globalThis.__audioPlayer.playing,
        peak: globalThis.__peak(),
      }));
      assert.equal(suspendedRecovery.sameContext, true);
      assert.equal(suspendedRecovery.state, 'running');
      assert.equal(suspendedRecovery.playing, true);
      assert.ok(suspendedRecovery.peak > 0.00001);

      await page.evaluate(() => globalThis.__audioPlayer.context.close());
      await page.waitForFunction(() => !globalThis.__audioPlayer.playing);
      await play();
      const closedRecovery = await page.evaluate(() => ({
        replacedContext: globalThis.__audioPlayer.context !== globalThis.__originalContext,
        state: globalThis.__audioPlayer.context.state,
        playing: globalThis.__audioPlayer.playing,
        peak: globalThis.__peak(),
      }));
      assert.equal(closedRecovery.replacedContext, true);
      assert.equal(closedRecovery.state, 'running');
      assert.equal(closedRecovery.playing, true);
      assert.ok(closedRecovery.peak > 0.00001);

      await page.evaluate(() => {
        globalThis.__fakeHidden = true;
        Object.defineProperty(document, 'hidden', {configurable: true, get: () => globalThis.__fakeHidden});
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForFunction(() => !globalThis.__audioPlayer.playing);
      const frozenAt = await page.evaluate(() => globalThis.__audioPlayer.time);
      await page.waitForTimeout(120);
      assert.equal(await page.evaluate(() => globalThis.__audioPlayer.time), frozenAt);
      await page.evaluate(() => {
        globalThis.__fakeHidden = false;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      assert.equal(await page.evaluate(() => globalThis.__audioPlayer.playing), false);
      assert.match(await page.locator('#toast').textContent(), /后台.*暂停/);
      await play();
      assert.ok(await page.evaluate(() => globalThis.__audioPlayer.time) >= frozenAt);
      const backgroundRecovery = {frozenAt, resumedWithoutReload: true};
      assert.deepEqual(errors, []);
      await page.screenshot({path: path.join(root, 'output', file.includes('output/') ? 'smoke-audio-bundle.png' : 'smoke-audio-source.png')});
      console.log(JSON.stringify({file: path.relative(root, file), suspendedRecovery, closedRecovery, backgroundRecovery, errors}, null, 2));
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
