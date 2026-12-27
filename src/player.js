(() => {
  'use strict';

  class Player {
    constructor(score, options, onChange) {
      this.score = score;
      this.options = options;
      this.onChange = onChange;
      this.playing = this.repeat = false;
    this.operation = 0;
    this.resumeTask = null;
    this.stateContext = null;
      this.start = 0;
      this.volume = 0.85;
      this.rate = 1;
    }

    get time() {
      if (!this.playing) return this.start;
      const elapsed = Math.max(0, this.context.currentTime - this.anchor);
      return Math.min(this.score.duration, this.start + elapsed * this.rate);
    }

    setVolume(volume) {
      this.volume = volume;
      if (this.context) this.output.gain.setTargetAtTime(volume, this.context.currentTime, 0.01);
    }

    ensureContext() {
      if (!this.context || this.context.state === 'closed') {
        this.context = new AudioContext({ latencyHint: 'interactive' });
        this.output = this.context.createGain();
        this.output.gain.value = this.volume;
        this.output.connect(this.context.destination);
        this.piano = new Piano(this.context, this.output);
      }
      if (this.stateContext !== this.context) {
        const context = this.context;
        this.stateContext = context;
        const listener = () => {
          if (context !== this.stateContext || !this.playing || context.state === 'running') return;
          this.pause();
          this.onAudioInterruption?.(context.state);
        };
        if (context.addEventListener) context.addEventListener('statechange', listener);
        else context.onstatechange = listener;
      }
      return this.context;
    }

    resumeContext(context) {
      if (this.resumeTask) return this.resumeTask;
      let resuming;
      try { resuming = context.state === 'running' ? Promise.resolve() : context.resume(); }
      catch (error) { resuming = Promise.reject(error); }
      const task = Promise.resolve(resuming).then(() => {
        if (context.state !== 'running') throw new Error('浏览器未能恢复音频输出。');
      }).finally(() => {
        if (this.resumeTask === task) this.resumeTask = null;
      });
      this.resumeTask = task;
      return task;
    }

    async play() {
      if (this.playing && this.context?.state === 'running') return true;
      if (this.playing) this.pause();
      const operation = ++this.operation;
      try {
        const context = this.ensureContext();
        await this.resumeContext(context);
        if (operation !== this.operation || context !== this.context) return false;
        if (this.start >= this.score.duration) this.start = 0;
        this.playing = true;
        this.restart(0.1);
        this.timer = setInterval(() => this.schedule(), 40);
        this.onChange();
        return true;
      } catch (error) {
        if (operation !== this.operation) return false;
        this.pause();
        throw error;
      }
    }

    restart(delay = 0.045) {
      clearInterval(this.timer);
      this.piano.stop();
      this.anchor = this.context.currentTime + delay;
      this.next = Score.firstSounding(this.score.notes, this.start);
      this.schedule();
    }

    // Only the audio clock advances the song. Drawing can skip frames without drift.
    schedule() {
      if (!this.playing || (this.context?.state && this.context.state !== 'running') || document.hidden) return;
      const now = this.time;
      if (now >= this.score.duration) {
        if (this.repeat) this.seek(0);
        else this.pause(true);
        return;
      }
      const horizon = now + 0.35 * this.rate;
      const {notes} = this.score;
      while (this.next < notes.length && notes[this.next].start <= horizon) {
        const n = notes[this.next++];
        if (!this.options.hands[n.hand] || n.soundEnd <= now) continue;
        const begin = Math.max(now, n.start);
        this.piano.play(n.pitch, n.velocity, this.anchor + (begin-this.start)/this.rate,
          (n.soundEnd-begin)/this.rate, (begin-n.start)/this.rate);
      }
    }

    pause(leaveTail = false) {
      this.start = this.time;
      this.operation++;
      this.resumeTask = null;
      this.playing = false;
      clearInterval(this.timer);
      if (!leaveTail) this.piano?.stop();
      this.onChange();
    }

    seek(to, rate = this.rate) {
      this.start = Math.max(0, Math.min(this.score.duration, to));
      this.rate = rate;
      if (this.playing) this.restart();
      this.onChange();
    }
  }

  async function renderAudio(score, options, rate, lead, progress, signal) {
    const duration = score.duration / rate + lead + 1.2;
    const hz = 48000;
    const frames = Math.ceil(hz * duration);
    // A ten-minute stereo float buffer consumes about 220 MiB.
    if (frames * 8 > 512 * 1024 ** 2) throw new Error('导出音频会超出 512 MB，请缩短曲目或提高播放倍速。');
    const ctx = new OfflineAudioContext(2, frames, hz);
    const piano = new Piano(ctx);
    const notes = score.notes;
    let index = 0;
    function scheduleTo(until) {
      while (index < notes.length && lead + notes[index].start/rate < until) {
        const n = notes[index++];
        if (!options.hands[n.hand]) continue;
        piano.play(n.pitch, n.velocity, lead + n.start/rate, (n.soundEnd-n.start)/rate);
      }
    }
    // Build the graph in pieces so long songs don't need every voice at once.
    const batch = 6;
    scheduleTo(batch + 0.1);
    let next = duration > batch + 0.1 ? ctx.suspend(batch) : null;
    const complete = ctx.startRendering();
    for (let t = batch; next; t += batch) {
      await next;
      if (signal.aborted) {
        // An OfflineAudioContext has no close(). Release the suspended graph.
        piano.stop();
        await ctx.resume();
        signal.throwIfAborted();
      }
      progress(t/duration);
      scheduleTo(t + batch + 0.1);
      next = t + batch + 0.1 < duration ? ctx.suspend(t + batch) : null;
      await ctx.resume();
    }
    const buffer = await complete;
    signal.throwIfAborted();
    return buffer;
  }

  async function exportMovie({ score, options, rate, width, progress, signal }) {
    const firstStart = Math.min(score.notes[0].start, score.visualScore?.notes[0]?.start ?? Infinity);
    const lead = Math.max(0, 1.8 - firstStart / rate);
    const audioBuffer = await renderAudio(score, options, rate, lead, progress.audio, signal);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = width * 9 / 16;
    const renderer = new Waterfall(canvas, options);
    return PianoMP4.encode({
      canvas, audioBuffer, signal, onProgress: progress.video,
      drawFrame: t => renderer.draw(score, (t-lead)*rate)
    });
  }

  Player.renderAudio = renderAudio;
  globalThis.Player = Player;
  globalThis.exportMovie = exportMovie;
})();
