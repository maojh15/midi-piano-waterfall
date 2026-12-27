// Standard MIDI Files (SMF 0 / 1). No dependencies or network access.
(() => {
  'use strict';

  class Reader {
    constructor(bytes) {
      this.bytes = bytes;
      this.pos = 0;
    }

    skip(count) {
      const start = this.pos;
      this.pos += count;
      if (this.pos > this.bytes.length) throw new Error('MIDI 文件不完整，数据在中途结束。');
      return start;
    }

    read(count = 1) {
      let value = 0;
      for (let i = this.skip(count); i < this.pos; i++) value = value * 256 + this.bytes[i];
      return value;
    }

    tag() {
      return String.fromCharCode(this.read(), this.read(), this.read(), this.read());
    }

    variable() {
      let value = 0;
      for (let i = 0; i < 4; i++) {
        const byte = this.read();
        value = value * 128 + (byte & 127);
        if (byte < 128) return value;
      }
      throw new Error('MIDI 文件中的变长数值无效。');
    }
  }

  function readName(reader, length) {
    const start = reader.skip(length);
    const bytes = reader.bytes.subarray(start, start + Math.min(length, 1024));
    let name;
    try {
      name = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      // Legacy MIDI exporters sometimes use a local character set.
      name = new TextDecoder('gb18030').decode(bytes);
    }
    return name.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
  }

  function readTrack(reader, track, events, trackNames) {
    let tick = 0;
    let status = 0;
    while (reader.pos < reader.bytes.length) {
      if (events.length >= 1_000_000) throw new Error('MIDI 事件过多，请尝试分段导入。');
      tick += reader.variable();
      const first = reader.read();
      if (first === 0xff) {
        status = 0;
        const type = reader.read();
        const length = reader.variable();
        if (type === 0x2f) {
          if (length !== 0) throw new Error('MIDI 音轨结束标记无效。');
          break;
        }
        if (type === 0x03 && !trackNames[track]) {
          trackNames[track] = readName(reader, length);
        } else if (type === 0x51) {
          if (length !== 3) throw new Error('MIDI 速度事件长度无效。');
          const tempo = reader.read(3);
          if (!tempo) throw new Error('MIDI 曲速不能为零。');
          events.push({ tick, tempo });
        } else if (type === 0x58 && length >= 2) {
          const numerator = reader.read();
          const exponent = reader.read();
          reader.skip(length - 2); // Metronome and notation hints
          // Ignore unusable signatures rather than creating zero-width bars.
          if (numerator && exponent <= 10) {
            events.push({ tick, meter: { numerator, denominator: 2 ** exponent } });
          }
        } else if (type === 0x59 && length >= 2) {
          const raw = reader.read();
          const fifths = raw < 128 ? raw : raw - 256;
          const mode = reader.read();
          reader.skip(length - 2);
          if (Math.abs(fifths) <= 7 && mode <= 1) {
            events.push({ tick, signature: { fifths, minor: mode === 1 } });
          }
        } else {
          reader.skip(length);
        }
        continue;
      }
      if (first === 0xf0 || first === 0xf7) {
        status = 0;
        reader.skip(reader.variable());
        continue;
      }

      // Running status omits the channel status byte on successive events.
      if (first >= 128) status = first;
      if (!status || status >= 0xf0) throw new Error('MIDI 音轨中的事件状态无效。');
      const kind = status >> 4;
      const channel = status & 15;
      const key = first < 128 ? first : reader.read();
      const value = kind === 12 || kind === 13 ? 0 : reader.read();
      if (key >= 128 || value >= 128) throw new Error('MIDI 事件的数据字节无效。');
      if (kind === 8 || kind === 9 ||
          (kind === 11 && (key === 64 || key === 120 || key === 121 || key === 123))) {
        events.push({ tick, track, channel, kind, key, value });
      }
    }
    return tick;
  }

  function release(state, note, time) {
    note.end = note.soundEnd = time;
    if (state.pedal) state.sustained.push(note);
  }

  function releaseAll(state, time) {
    for (const tracks of state.keys.values()) {
      for (const queue of tracks.values()) {
        for (let i = queue.next; i < queue.notes.length; i++) release(state, queue.notes[i], time);
      }
    }
    state.keys.clear();
  }

  function stopSustain(state, time) {
    for (const note of state.sustained) note.soundEnd = time;
    state.sustained.length = 0;
  }

  function addChange(list, event) {
    if (list[list.length - 1].time === event.time) list.pop();
    list.push(event);
  }

  function timeEvents(events, endTick, division) {
    // A negative time division gives a fixed SMPTE clock, independent of tempo.
    let fixedRate = 0;
    if (division & 0x8000) {
      const frames = 256 - (division >> 8);
      const ticks = division & 255;
      if (![24, 25, 29, 30].includes(frames) || !ticks) throw new Error('MIDI 帧率参数无效。');
      fixedRate = 1 / ((frames === 29 ? 30000 / 1001 : frames) * ticks);
    } else if (!division) {
      throw new Error('MIDI 时间分辨率无效。');
    }

    const tempos = [{ time: 0, bpm: 120 }];
    const meters = [{ time: 0, numerator: 4, denominator: 4 }];
    const keys = [{ time: 0, fifths: 0, minor: false }];
    const notes = [];
    const channels = Array.from({ length: 16 }, () => ({
      keys: new Map(), pedal: false, sustained: [],
    }));
    let secondsPerTick = fixedRate || 0.5 / division;
    let anchorTick = 0;
    let anchorTime = 0;
    const seconds = tick => anchorTime + (tick - anchorTick) * secondsPerTick;
    // Stable sort keeps the original order of events at a shared tick.
    events.sort((a, b) => a.tick - b.tick);
    for (const { tick, tempo, meter, signature, channel, track, kind, key, value } of events) {
      const time = seconds(tick);
      if (meter || signature) {
        if (meter) addChange(meters, { time, ...meter });
        if (signature) addChange(keys, { time, ...signature });
        continue;
      }
      if (tempo) {
        anchorTick = tick;
        anchorTime = time;
        secondsPerTick = fixedRate || tempo / 1_000_000 / division;
        addChange(tempos, { time, bpm: 60_000_000 / tempo });
        continue;
      }

      const state = channels[channel];
      if (kind === 11) {
        if (key === 64) state.pedal = value >= 64;
        if (key === 121) state.pedal = false;
        if (key === 120 || key === 123) releaseAll(state, time);
        if (!state.pedal || key === 120) stopSustain(state, time);
        continue;
      }

      // Pair overlapping notes FIFO. Prefer the same track when several
      // tracks share a channel, but accept a separate track for note-offs.
      const tracks = state.keys.get(key);
      if (kind === 9 && value > 0) {
        const note = { pitch: key, start: time, end: time, soundEnd: time,
          velocity: value / 127, channel, track };
        notes.push(note);
        if (!tracks) state.keys.set(key, new Map());
        const held = state.keys.get(key);
        if (!held.has(track)) held.set(track, { notes: [], next: 0 });
        held.get(track).notes.push(note);
      } else if (tracks) {
        const queue = tracks.get(track) || tracks.values().next().value;
        const note = queue.notes[queue.next++];
        release(state, note, time);
        if (queue.next === queue.notes.length) tracks.delete(note.track);
        if (!tracks.size) state.keys.delete(key);
      }
    }
    const endTime = seconds(endTick);
    for (const state of channels) {
      releaseAll(state, endTime);
      stopSustain(state, endTime);
    }
    const duration = notes.reduce((last, note) => Math.max(last, note.soundEnd), 0);
    if (!duration) throw new Error('这个 MIDI 文件没有可播放的音符。');
    return { notes, duration, bpm: tempos[0].bpm, tempos, meters, keys };
  }

  function parse(input) {
    const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
    const reader = new Reader(bytes);
    if (!(bytes instanceof Uint8Array) || bytes.length < 4 || reader.tag() !== 'MThd') {
      throw new Error('请选择标准 MIDI 文件（.mid 或 .midi）。');
    }
    const size = reader.read(4);
    if (size < 6) throw new Error('MIDI 文件头长度无效。');
    const format = reader.read(2);
    const trackCount = reader.read(2);
    const division = reader.read(2);
    reader.skip(size - 6);
    if (format > 1) throw new Error('仅支持标准 MIDI 格式 0 和 1。');
    if (!trackCount || (!format && trackCount !== 1)) throw new Error('MIDI 音轨数量无效。');
    const events = [];
    const trackNames = Array(trackCount).fill('');
    let endTick = 0;
    let track = 0;
    while (track < trackCount) {
      const tag = reader.tag();
      const length = reader.read(4);
      const start = reader.skip(length);
      if (tag !== 'MTrk') continue;
      const data = new Reader(bytes.subarray(start, start + length));
      endTick = Math.max(endTick, readTrack(data, track++, events, trackNames));
    }
    return { format, trackCount, trackNames, division, ...timeEvents(events, endTick, division) };
  }

  globalThis.PianoMidi = { parse };
})();
