(() => {
  'use strict';

  // This short, two-hand broken chord exercise also works with no file loaded.
  function exercise() {
    const beat = 60 / 84;
    const notes = [];
    const play = (hand, at, length, pitch, strength) => notes.push({
      track: hand, channel: hand, start: at * beat, end: (at + length) * beat,
      soundEnd: (at + length + 0.21) * beat, pitch, velocity: strength
    });
    const shapes = [
      [36, 43, 52, 55, 60], [33, 40, 48, 52, 57],
      [29, 36, 45, 48, 53], [31, 38, 47, 50, 55],
      [40, 47, 55, 59, 64], [33, 40, 48, 52, 57],
      [38, 45, 53, 57, 62], [31, 38, 47, 50, 55],
    ];
    for (let bar = 0; bar < 16; bar++) {
      const bass = shapes[bar % shapes.length];
      const high = bass.slice(2).map(p => p + (bass[0] < 33 ? 24 : 12));
      const top = [...high, high[0] + 12, high[1] + 12, high[2] + 12];
      const at = bar * 4;
      const pattern = bar % 2 ? [0,1,2,3,4,3,2,1] : [0,1,2,4,3,2,1,2];
      pattern.forEach((v, i) => play(0, at + i / 2, i === 0 ? 1.36 : i % 3 ? 0.42 : 0.71,
        bass[v], i % 4 === 0 ? 0.55 : 0.40));
      const up = bar % 4 < 2;
      if (bar < 8) {
        play(1, at, 0.93, top[up ? 1 : 0], 0.49);
        play(1, at, 1.42, top[up ? 3 : 4], 0.74);
        play(1, at + 1, 0.43, top[0], 0.5);
        play(1, at + 1.5, 0.4, top[up ? 2 : 3], 0.65);
        play(1, at + 2, 0.81, top[up ? 4 : 2], 0.71);
        play(1, at + 2.5, 0.43, top[1], 0.48);
        play(1, at + 3, 0.9, top[up ? 5 : 3], 0.68);
        play(1, at + 3.5, 0.42, top[up ? 3 : 2], 0.56);
      } else {
        const arp = up ? [0,1,2,3,4,5,4,3] : [5,4,3,2,1,0,1,2];
        arp.forEach((v, i) => play(1, at + i / 2, i % 4 ? 0.41 : 0.85,
          top[v], 0.53 + 0.15 * (1 - i % 4 / 4)));
      }
    }
    [36, 43, 52, 67, 72, 76].forEach((p, i) => play(i < 3 ? 0 : 1, 64 + i * 0.04, 3.5, p, 0.51));
    return {
      notes: notes.sort((a, b) => a.start - b.start),
      trackNames: ['LH', 'RH'], tempos: [{ time: 0, bpm: 84 }],
    };
  }

  function identifyHands(notes, names) {
    const labels = names.map(name => {
      if (/左手|\b(l\.?h|left)\b/i.test(name)) return 0;
      if (/右手|\b(r\.?h|right)\b/i.test(name)) return 1;
    });
    // For two unlabeled staves, the lower one is typically the bass clef.
    for (const field of ['track', 'channel']) {
      const groups = new Map();
      for (const note of notes) {
        const key = note[field];
        if (!groups.has(key)) groups.set(key, { key, count: 0, total: 0 });
        const group = groups.get(key);
        group.total += note.pitch;
        group.count++;
      }
      if (groups.size !== 2) continue;
      const [low, high] = [...groups.values()].sort((a, b) => a.total/a.count - b.total/b.count);
      if (field === 'track' && (labels[low.key] != null || labels[high.key] != null)) {
        labels[low.key] ??= 1 - labels[high.key];
        labels[high.key] ??= 1 - labels[low.key];
      }
      return n => labels[n.track] ?? Number(n[field] === high.key);
    }
    return n => labels[n.track] ?? Number(n.pitch >= 60);
  }

  function segmentAt(segments, field, position) {
    let a = 0, b = segments.length;
    while (a + 1 < b) {
      const mid = (a + b) >>> 1;
      if (segments[mid][field] <= position) a = mid;
      else b = mid;
    }
    return segments[a];
  }

  // Anchor each tempo change in both seconds and cumulative quarter notes.
  // A meter change alters bar lengths, never the unit of this timeline.
  function beatClock(tempos) {
    const segments = [];
    for (const { time, bpm } of tempos) {
      const prev = segments[segments.length - 1];
      const beat = prev ? prev.beat + (time - prev.time) * prev.bpm / 60 : 0;
      segments.push({ time, bpm, beat });
    }
    return {
      beatAt(time) {
        const s = segmentAt(segments, 'time', time);
        return s.beat + (time - s.time) * s.bpm / 60;
      },
      timeAt(beat) {
        const s = segmentAt(segments, 'beat', beat);
        return s.time + (beat - s.beat) * 60 / s.bpm;
      },
    };
  }

  function prepare(midi) {
    const notes = midi.notes.filter(n => n.channel !== 9 && n.pitch >= 21 && n.pitch <= 108);
    if (!notes.length) throw new Error('没有可显示的钢琴音符。请检查音域和打击乐通道。');
    const handOf = identifyHands(notes, midi.trackNames || []);
    const tempos = midi.tempos?.length ? midi.tempos : [{ time: 0, bpm: midi.bpm || 120 }];
    const { beatAt, timeAt } = beatClock(tempos);
    function withBeats(changes, fallback) {
      const events = changes?.length ? changes : [{ time: 0, ...fallback }];
      return events.map(event => ({ ...event, beat: beatAt(event.time) }));
    }
    const meters = withBeats(midi.meters, { numerator: 4, denominator: 4 });
    const keys = withBeats(midi.keys, { fifths: 0, minor: false });
    let duration = 0;
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      const hand = handOf(n);
      // A zero length MIDI note (e.g. quantized grace note) still has an attack.
      const end = n.end <= n.start ? n.start + 0.04 : n.end;
      const soundEnd = Math.max(end, n.soundEnd);
      duration = Math.max(duration, soundEnd);
      notes[i] = {
        ...n, end, soundEnd, lastEnd: duration, autoHand: hand, hand,
        beat: beatAt(n.start), endBeat: beatAt(end),
      };
    }
    return { notes, tempos, meters, keys, beatAt, timeAt, duration, skipped: midi.notes.length - notes.length,
      timeDivision: midi.division };
  }

  // Prefix maximum end times keep sustained notes in range after a seek.
  function firstSounding(notes, time) {
    let a = 0, b = notes.length;
    while (a < b) {
      const mid = (a + b) >>> 1;
      if (notes[mid].lastEnd <= time) a = mid + 1;
      else b = mid;
    }
    return a;
  }

  // Pairing preserves MIDI timing/sound fields and attaches an independent written-time view.
  // XML staff assignment resolves heuristic hand disagreements; two tempo maps are never merged.
  function pair(playback, written) {
    if (playback.timeDivision & 0x8000) {
      throw new Error('SMPTE 时间格式的 MIDI 缺少可配对的书面拍网格，请另导出 PPQN MIDI。');
    }
    if (playback.notes.length !== written.notes.length) {
      throw new Error('MIDI 与 MusicXML 的可播放音符数量不同，请选择同一曲子的同一版本。');
    }
    const audio = new Map();
    playback.notes.forEach((note, index) => {
      if (!audio.has(note.pitch)) audio.set(note.pitch, []);
      audio.get(note.pitch).push({note, index});
    });
    const used = new Map();
    const residuals = [];
    const links = new Map();
    for (const note of written.notes) {
      const group = audio.get(note.pitch);
      const index = used.get(note.pitch) || 0;
      if (!group || index >= group.length) {
        throw new Error('MIDI 与 MusicXML 的音高集合或顺序不一致，未进行配对。');
      }
      links.set(note, group[index]);
      residuals.push(group[index].note.beat - note.beat);
      used.set(note.pitch, index + 1);
    }
    const absolute = residuals.map(Math.abs).sort((a, b) => a - b);
    const signed = [...residuals].sort((a, b) => a - b);
    const middle = Math.floor(signed.length / 2);
    const median = signed.length % 2 ? signed[middle] : (signed[middle - 1] + signed[middle]) / 2;
    const p95 = absolute[Math.max(0, Math.ceil(absolute.length * 0.95) - 1)];
    const medianAbsolute = absolute[Math.floor((absolute.length - 1) / 2)];
    const largest = absolute.at(-1);
    if (medianAbsolute > 0.125 || p95 > 0.5 || largest > 0.75) {
      throw new Error(`两份文件的起音节拍差异过大，可能有前置计数、反复或版本差异，请重新从同一版本导出（中位数 ${median.toFixed(3)} 拍，95% ${p95.toFixed(3)} 拍，最大 ${largest.toFixed(3)} 拍）。`);
    }

    const audioNotes = playback.notes.map(note => ({...note}));
    for (const [note, link] of links) {
      // Staff assignment is more authoritative than a single-channel MIDI hand guess.
      audioNotes[link.index].autoHand = note.autoHand;
      audioNotes[link.index].hand = note.hand;
    }
    const visualNotes = written.notes.map((note, index) => {
      const link = links.get(note);
      const start = playback.timeAt(note.beat);
      const end = Math.max(start + 0.04, playback.timeAt(note.endBeat));
      return {...note, start, end, soundEnd: end, order: index, audioIndex: link.index, velocity: link.note.velocity};
    }).sort((a, b) => a.start - b.start || a.order - b.order);
    let lastEnd = 0;
    for (const note of visualNotes) {
      lastEnd = Math.max(lastEnd, note.end);
      note.lastEnd = lastEnd;
      delete note.order;
    }
    const project = change => ({...change, time: playback.timeAt(change.beat)});
    const duration = visualNotes.reduce((end, note) => Math.max(end, note.end), 0);
    if (duration - playback.duration > Math.max(2, playback.duration * 0.05)) {
      throw new Error('MusicXML 的书面结尾明显晚于 MIDI，可能不是同一版本，未进行配对。');
    }
    const visualScore = {
      notes: visualNotes, tempos: playback.tempos, meters: written.meters.map(project), keys: written.keys.map(project),
      beatAt: playback.beatAt, timeAt: playback.timeAt, duration, skipped: written.skipped,
    };
    return {...playback, notes: audioNotes, visualScore};
  }

  function tempoAt(tempos, time) {
    return segmentAt(tempos, 'time', time).bpm;
  }

  globalThis.Score = { exercise, prepare, pair, firstSounding, tempoAt };
})();
