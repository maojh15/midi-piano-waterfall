// Self-contained Web Audio piano. All times are in seconds on the audio clock.
(() => {
  "use strict";

  const RATE = 24000;
  const samples = new Map();
  const frequency = pitch => 440 * 2 ** ((pitch - 69) / 12);

  function noiseSource(seed) {
    return () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed / 2147483648 - 1;
    };
  }

  // Second-order recurrence for a damped sine. Compute trig only once per mode.
  function ring(data, hz, level, phase, decay) {
    const omega = 2 * Math.PI * hz / RATE;
    const r = Math.exp(-decay / RATE);
    const a = 2 * r * Math.cos(omega);
    const b = r * r;
    const count = Math.min(data.length, Math.ceil(Math.log(Math.abs(level) * 1e5) * RATE / decay));
    let prev = level * Math.sin(phase - omega) / r;
    let current = level * Math.sin(phase);
    for (let i = 0; i < count; i++) {
      data[i] += current;
      const next = a * current - b * prev;
      prev = current;
      current = next;
    }
  }

  // Cache one sample per minor third. Each key shifts it by at most one semitone.
  function makeSample(context, root) {
    const random = noiseSource(root * 247);
    const f = frequency(root);
    const loss = 0.26 + 0.42 * (f / 262) ** 0.96;
    const length = Math.min(12, 7 / loss);
    const buffer = context.createBuffer(1, Math.ceil(length * RATE), RATE);
    const data = buffer.getChannelData(0);
    const stiffness = 0.00006 + 0.00012 * 2 ** ((36 - root) / 12)
      + 0.00017 * 2 ** ((root - 60) / 6.7);
    const strike = 0.12 + 0.008 * random();
    const slope = 1.33 + Math.min(0.51, f / 1500);
    let energy = 0;
    for (let n = 1; n <= 36; n++) {
      // Stiff strings have stretched upper partials. The hammer position cuts
      // notches into this spectrum and a soundboard attenuates the deep bass.
      const hz = f * n * Math.sqrt(1 + stiffness * (n * n - 1));
      if (hz > 9800) break;
      const body = Math.min(1, (hz / 103) ** 1.6) / (1 + (hz / 4500) ** 2);
      const level = Math.sin(Math.PI * n * strike) / n ** slope
        * body * (1 + 0.18 * random());
      const phase = random() * Math.PI;
      const decay = loss + 0.15 * (n - 1) ** 1.45 + (hz - f) / 700;
      // The first few partials have a slower, slightly detuned aftersound.
      if (n <= 6) {
        const spread = (0.075 + hz * 0.00049) * (1 + 0.25 * random());
        ring(data, hz, 0.76 * level, phase, decay * 1.43);
        ring(data, hz + (n % 2 ? spread : -spread), 0.24 * level, phase, decay * 0.68);
      } else {
        ring(data, hz, level, phase, decay);
      }
      energy += level * level;
    }

    const gain = 1 / Math.sqrt(energy);
    // The brief hammer impact also excites modes of the wooden soundboard.
    for (const hz of [96, 142, 209, 328, 472, 630, 824, 1207, 1520, 1832, 2811]) {
      ring(data, hz, (0.055 + 0.02 * random()) / gain, Math.PI * random(), 15 + hz / 140);
    }
    const rise = RATE * (0.002 + 0.002 / (1 + f / 180));
    let felt = 0, knock = 0, impact = 1;
    const fall = Math.exp(-1 / (RATE * 0.016));
    for (let i = 0; i < data.length; i++) {
      let value = data[i] * gain;
      if (i < RATE / 6) {
        felt += 0.38 * (random() - felt);
        knock += 0.07 * (felt - knock);
        value += impact * (0.24 * felt + 0.78 * knock);
        impact *= fall;
      }
      data[i] = value * Math.min(1, i / rise, (data.length - i) / 1024);
    }
    return buffer;
  }

  // Stereo room response with a short pre-delay and softer late reflections.
  function makeRoom(context) {
    const rate = context.sampleRate;
    const room = context.createBuffer(2, Math.ceil(rate * 0.9), rate);
    const random = noiseSource(5523);
    for (let ch = 0; ch < 2; ch++) {
      const data = room.getChannelData(ch);
      let value = 0, energy = 0;
      for (let i = Math.floor(rate * 0.014); i < data.length; i++) {
        const t = i / rate;
        value += (random() - value) * Math.min(1, 15000 / rate) / (1 + 2 * t);
        data[i] = value * Math.exp(-6 * t);
        energy += data[i] ** 2;
      }
      const level = 0.09 / Math.sqrt(energy);
      for (let i = 0; i < data.length; i++) data[i] *= level;
    }
    return room;
  }

  // The whole chain is faded together on seek, including the old room tail.
  function makeBus(context, output, room) {
    const input = context.createGain();
    const reverb = context.createConvolver();
    reverb.normalize = false;
    reverb.buffer = room;
    const limiter = context.createWaveShaper();
    limiter.curve = Float32Array.from({ length: 1025 }, (_, i) => {
      const x = (i - 512) / 512;
      if (Math.abs(x) < 0.6) return x;
      return Math.sign(x) * (0.6 + 0.4 * Math.tanh((Math.abs(x) - 0.6) / 0.4));
    });
    const master = context.createGain();
    input.connect(limiter);
    input.connect(reverb).connect(limiter);
    limiter.connect(master).connect(output);
    return { input, master, sources: new Map() };
  }

  globalThis.Piano = class Piano {
    constructor(context, output = context.destination) {
      this.context = context;
      this.output = output;
      this.room = makeRoom(context);
      this.bus = null;
    }

    // duration is the remaining time until damping, including sustain pedal.
    // offset restores the decayed part of an already ringing note when seeking.
    play(pitch, velocity, when, duration, offset = 0) {
      if (pitch < 21 || pitch > 108 || velocity <= 0 || duration <= 0) return;
      const ctx = this.context;
      const root = Math.round(pitch / 3) * 3;
      if (!samples.has(root)) samples.set(root, makeSample(ctx, root));
      const buffer = samples.get(root);
      const speed = 2 ** ((pitch - root) / 12);
      if (offset * speed >= buffer.duration) return;

      const bus = this.bus ||= makeBus(ctx, this.output, this.room);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = speed;
      const tone = ctx.createBiquadFilter();
      tone.type = "lowpass";
      tone.Q.value = -3;
      tone.frequency.value = Math.min(ctx.sampleRate * 0.45,
        frequency(pitch) * 1.6 + 500 + 4700 * velocity ** 2);
      const pan = ctx.createStereoPanner();
      pan.pan.value = (pitch - 64) / 145;

      const env = ctx.createGain();
      const gain = 0.29 * velocity ** 1.32;
      const release = pitch >= 88 ? 0.88 : 0.32 + (88 - pitch) * 0.005;
      const off = when + duration;
      env.gain.setValueAtTime(0, when);
      env.gain.linearRampToValueAtTime(gain, when + Math.min(duration, offset ? 0.009 : 0.001));
      env.gain.setValueAtTime(gain, off);
      env.gain.exponentialRampToValueAtTime(gain * 0.001, off + release);
      source.connect(tone).connect(env).connect(pan).connect(bus.input);
      bus.sources.set(source, when);
      source.onended = () => bus.sources.delete(source);
      source.start(when, offset * speed);
      source.stop(off + release);
    }

    stop() {
      if (!this.bus) return;
      const now = this.context.currentTime;
      const { master, sources } = this.bus;
      // A frozen audio clock cannot run a fade; disconnect it instead of leaking on resume.
      if (this.context.state !== 'running') {
        master.gain.cancelScheduledValues(now);
        master.gain.setValueAtTime(0, now);
        for (const source of sources.keys()) source.stop(now);
        master.disconnect();
        this.bus = null;
        return;
      }
      master.gain.setValueAtTime(1, now);
      master.gain.linearRampToValueAtTime(0, now + 0.015);
      // Cancel pending attacks immediately, fade only already sounding notes.
      for (const [source, start] of sources) source.stop(start >= now ? now : now + 0.015);
      this.bus = null;
    }
  };
})();
