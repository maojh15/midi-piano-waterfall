// MusicXML 4.0 score-partwise. Offline only: no DTD, entities or network access.
(() => {
  'use strict';

  const MAX_BYTES = 64 * 1024 * 1024;
  const MAX_ELEMENTS = 1_000_000;
  const MAX_NOTES = 200_000;
  const ZERO = { n: 0n, d: 1n };
  const ONE = { n: 1n, d: 1n };
  const STEPS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const UNITS = {
    maxima: 32, long: 16, breve: 8, whole: 4, half: 2, quarter: 1,
    eighth: 0.5, '16th': 0.25, '32nd': 0.125, '64th': 1 / 16,
    '128th': 1 / 32, '256th': 1 / 64, '512th': 1 / 128, '1024th': 1 / 256,
  };

  const tag = node => node?.localName || node?.tagName?.split(':').pop() || '';
  const children = (node, name) => Array.from(node?.childNodes || [])
    .filter(child => child.nodeType === 1 && (!name || tag(child) === name));
  const child = (node, name) => children(node, name)[0];
  const attr = (node, name) => node?.getAttribute?.(name);
  const text = (node, name) => child(node, name)?.textContent.trim() || '';
  const cmp = (a, b) => Number(a.n * b.d - b.n * a.d);
  const add = (a, b) => fraction(a.n * b.d + b.n * a.d, a.d * b.d);
  const subtract = (a, b) => fraction(a.n * b.d - b.n * a.d, a.d * b.d);
  const divide = (a, b) => fraction(a.n * b.d, a.d * b.n);
  const scale = (a, n) => fraction(a.n * BigInt(n), a.d);
  const isZero = a => a.n === 0n;
  const number = a => {
    const value = Number(a.n) / Number(a.d);
    if (!Number.isFinite(value)) throw new Error('MusicXML 中的时间数值超出可处理范围。');
    return value;
  };

  function gcd(a, b) {
    if (a < 0n) a = -a;
    if (b < 0n) b = -b;
    while (b) [a, b] = [b, a % b];
    return a || 1n;
  }

  function fraction(n, d = 1n) {
    if (!d) throw new Error('MusicXML 中包含除数为零的时值。');
    if (d < 0n) { n = -n; d = -d; }
    const divisor = gcd(n, d);
    return { n: n / divisor, d: d / divisor };
  }

  function decimal(value, label = '数值') {
    const source = String(value ?? '').trim();
    if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(source) || source.replace(/\D/g, '').length > 30) {
      throw new Error(`MusicXML 的${label}无效。`);
    }
    const negative = source.startsWith('-');
    const [whole, decimals = ''] = source.replace(/^-/, '').split('.');
    const result = fraction(BigInt(whole || '0') * 10n ** BigInt(decimals.length) +
      BigInt(decimals || '0'), 10n ** BigInt(decimals.length));
    return negative ? fraction(-result.n, result.d) : result;
  }

  function positive(value, label) {
    const result = decimal(value, label);
    if (cmp(result, ZERO) <= 0) throw new Error(`MusicXML 的${label}必须大于零。`);
    return result;
  }

  function numeric(value, label) {
    const result = number(decimal(value, label));
    return result;
  }

  function addChange(changes, change) {
    if (changes.length && cmp(changes.at(-1).beat, change.beat) === 0) changes.pop();
    changes.push(change);
  }

  function pitchOf(note) {
    const pitch = child(note, 'pitch');
    if (!pitch) return null;
    const step = text(pitch, 'step');
    if (!(step in STEPS)) throw new Error('音符缺少有效的音名 step。');
    const octave = numeric(text(pitch, 'octave'), '八度 octave');
    const alter = text(pitch, 'alter') ? numeric(text(pitch, 'alter'), '升降 alter') : 0;
    if (!Number.isInteger(octave) || octave < -1 || octave > 9 || !Number.isInteger(alter)) {
      throw new Error('暂不支持微分音或无效八度。');
    }
    const value = 12 * (octave + 1) + STEPS[step] + alter;
    if (value < 0 || value > 127) throw new Error('音高超出 MIDI 可表示范围。');
    return value;
  }

  function tieTypes(note, features) {
    let ties = children(note, 'tie').map(node => attr(node, 'type'));
    if (!ties.length) {
      const notation = children(note, 'notations');
      ties = notation.flatMap(block => children(block, 'tied')).map(node => attr(node, 'type'));
      if (ties.length) features.fallbackTies++;
    }
    return new Set(ties);
  }

  function directionData(direction, cursor, divisions, base, context, features) {
    const {tempos, dynamics, pedals} = context;
    const offsetNode = child(direction, 'offset');
    const local = offsetNode ? add(cursor, divide(decimal(text(direction, 'offset'), '方向偏移'), divisions)) : cursor;
    const beat = add(base, local);
    if (cmp(beat, ZERO) < 0) throw new Error('方向偏移落到了乐曲开头之前。');
    const staff = text(direction, 'staff') ? numeric(text(direction, 'staff'), '谱表编号') : 0;
    if (!Number.isInteger(staff) || staff < 0) throw new Error('方向的谱表编号无效。');
    const sounds = children(direction, 'sound');
    let hasTempo = false;
    for (const sound of sounds) {
      if (attr(sound, 'tempo') != null) {
        const bpm = numeric(attr(sound, 'tempo'), '速度 tempo');
        if (!(bpm > 0)) throw new Error('速度必须大于零。');
        tempos.push({beat, bpm, order: context.order++});
        hasTempo = true;
      }
      if (attr(sound, 'dynamics') != null) {
        const value = numeric(attr(sound, 'dynamics'), '力度 dynamics');
        if (value < 0) throw new Error('力度不能为负数。');
        dynamics.push({beat, staff, velocity: Math.min(1, Math.round(value * 0.9) / 127), order: context.order++});
      }
      const damper = attr(sound, 'damper-pedal');
      if (damper != null) {
        let kind;
        if (damper === 'yes' || damper === 'no') kind = damper === 'yes' ? 'start' : 'stop';
        else {
          const level = numeric(damper, 'damper-pedal');
          if (level < 0 || level > 100) throw new Error('damper-pedal 必须在 0 到 100 之间。');
          kind = level ? 'change' : 'stop';
          if (level > 0 && level < 100) features.pedalApproximation = true;
        }
        pedals.push({beat, staff, kind, order: context.order++});
      }
      for (const key of ['dacapo', 'dalsegno', 'tocoda']) {
        if (attr(sound, key) === 'yes') throw new Error('暂不支持 D.C. / D.S. / Coda 跳转，请先展开为乐谱软件中的普通小节。');
      }
    }
    for (const type of children(direction, 'direction-type')) {
      const words = children(type, 'words').map(node => node.textContent).join(' ');
      if (/\bcon\s+ped\.?|\bped\./i.test(words)) {
        const on = !/\bsenza\s+ped\.?/i.test(words);
        context.pedalText.push({beat, on, order: context.order++});
        if (on) features.textPedal = true;
      }
      const metronome = child(type, 'metronome');
      if (metronome && !hasTempo && text(metronome, 'per-minute')) {
        const unitName = text(metronome, 'beat-unit');
        if (!(unitName in UNITS)) throw new Error('节拍器使用了不支持的拍子单位。');
        const unit = scale(decimal(UNITS[unitName]), 1);
        let adjusted = unit;
        for (let i = 0, dots = children(metronome, 'beat-unit-dot').length; i < dots; i++) {
          adjusted = add(adjusted, divide(unit, scale(ONE, 2 ** (i + 1))));
        }
        const bpm = numeric(attr({getAttribute: () => text(metronome, 'per-minute')}, 'x'), '节拍器速度') * number(adjusted);
        if (!(bpm > 0)) throw new Error('节拍器速度必须大于零。');
        tempos.push({beat, bpm, order: context.order++});
        features.metronomeFallback++;
      }
      for (const pedal of children(type, 'pedal')) {
        const kind = attr(pedal, 'type');
        if (['resume', 'discontinue'].includes(kind)) {
          features.pedalLineFormatting++;
          continue;
        }
        if (!['start', 'stop', 'change', 'continue'].includes(kind)) throw new Error('延音踏板类型无效。');
        pedals.push({beat, staff, kind, order: context.order++});
      }
    }
  }

  function readPart(part, features) {
    const rawNotes = [];
    const context = {tempos: [], dynamics: [], pedals: [], pedalText: [], order: 0};
    const meters = [];
    const keys = [];
    let divisions = ONE;
    let base = ZERO;
    let staves = 1;
    let maxStaves = 1;
    let meter = {numerator: 4, denominator: 4};
    let keySignature = {fifths: 0, minor: false};
    let noteCount = 0;
    const measures = children(part, 'measure');
    const measureRanges = [];
    if (!measures.length) throw new Error('MusicXML 中没有小节。');

    // Initial defaults are real events, not guesses applied halfway through the score.
    meters.push({beat: ZERO, ...meter});
    keys.push({beat: ZERO, ...keySignature});

    for (let measureIndex = 0; measureIndex < measures.length; measureIndex++) {
      const measure = measures[measureIndex];
      const label = attr(measure, 'number') || String(measureIndex + 1);
      try {
        let cursor = ZERO;
        let maximum = ZERO;
        let lastStart = null;
        let lastDuration = null;
        let lastPitched = false;
        for (const item of children(measure)) {
          const kind = tag(item);
          if (kind === 'attributes') {
            if (child(item, 'divisions')) divisions = positive(text(item, 'divisions'), 'divisions');
            if (child(item, 'staves')) {
              staves = numeric(text(item, 'staves'), '谱表数量');
              if (!Number.isInteger(staves) || staves < 1 || staves > 2) {
                throw new Error('目前仅支持一到两个钢琴谱表。');
              }
              maxStaves = Math.max(maxStaves, staves);
            }
            const time = child(item, 'time');
            if (time) {
              if (child(time, 'senza-misura')) throw new Error('暂不支持 senza misura。');
              const numerator = numeric(text(time, 'beats'), '拍号分子');
              const denominator = numeric(text(time, 'beat-type'), '拍号分母');
              if (!Number.isInteger(numerator) || numerator < 1 || numerator > 64 ||
                  !Number.isInteger(denominator) || denominator < 1 || (denominator & (denominator - 1)) || denominator > 64) {
                throw new Error('拍号无效或超出支持范围。');
              }
              if (!isZero(cursor)) throw new Error('拍号变化目前仅支持放在小节开头。');
              meter = {numerator, denominator};
              addChange(meters, {beat: base, ...meter});
            }
            const key = child(item, 'key');
            if (key) {
              if (child(key, 'key-step')) throw new Error('暂不支持非传统调号。');
              const fifths = numeric(text(key, 'fifths'), '调号 fifths');
              if (!Number.isInteger(fifths) || Math.abs(fifths) > 7) throw new Error('调号超出支持范围。');
              const mode = text(key, 'mode');
              if (mode && !['major', 'minor'].includes(mode)) throw new Error('暂不支持这个调式。');
              keySignature = {fifths, minor: mode === 'minor'};
              addChange(keys, {beat: add(base, cursor), ...keySignature});
            }
          } else if (kind === 'note') {
            noteCount++;
            if (noteCount > MAX_NOTES) throw new Error('琴谱音符过多，请分段导入。');
            const isChord = !!child(item, 'chord');
            const isGrace = !!child(item, 'grace');
            const isRest = !!child(item, 'rest');
            const isCue = !!child(item, 'cue');
            const isUnpitched = !!child(item, 'unpitched');
            if (isChord && (lastStart == null || !lastPitched)) throw new Error('和弦音前面缺少有效的主音。');
            const start = isChord ? lastStart : cursor;
            const duration = isGrace ? ZERO : divide(positive(text(item, 'duration'), '音符时值 duration'), divisions);
            if (isChord && cmp(duration, lastDuration) > 0) throw new Error('和弦音时值不能长于前面的和弦主音。');
            const end = add(start, duration);
            if (!isChord && !isGrace) cursor = end;
            if (!isChord) { lastStart = start; lastDuration = duration; }
            if (cmp(cursor, maximum) > 0) maximum = cursor;
            if (cmp(end, maximum) > 0) maximum = end;
            const pitch = pitchOf(item);
            if (!isRest && !isUnpitched && pitch == null) throw new Error('音符缺少 pitch、rest 或 unpitched 定义。');
            lastPitched = !isRest && !isUnpitched && pitch != null;
            if (isCue) features.cue += Number(lastPitched);
            if (isUnpitched) features.unpitched++;
            if (pitch != null && !isRest && !isCue) {
              const staff = text(item, 'staff') ? numeric(text(item, 'staff'), '音符谱表') : 1;
              if (!Number.isInteger(staff) || staff < 1 || staff > staves) throw new Error('音符谱表编号无效。');
              const ties = tieTypes(item, features);
              rawNotes.push({pitch, startBeat: add(base, start), endBeat: add(base, end),
                staff, voice: text(item, 'voice') || '1', tieStart: ties.has('start'), tieStop: ties.has('stop'),
                order: context.order++});
              if (isGrace) features.grace++;
              const notations = children(item, 'notations');
              features.arpeggiate += notations.reduce((count, block) => count + children(block, 'arpeggiate').length, 0);
              features.fermata += notations.reduce((count, block) => count + children(block, 'fermata').length, 0);
              if (child(item, 'time-modification')) features.tuplets++;
            }
          } else if (kind === 'backup' || kind === 'forward') {
            const duration = divide(positive(text(item, 'duration'), `${kind} 时值`), divisions);
            cursor = kind === 'backup' ? subtract(cursor, duration) : add(cursor, duration);
            if (cmp(cursor, ZERO) < 0) throw new Error('backup 回退到了小节开头之前。');
            if (cmp(cursor, maximum) > 0) maximum = cursor;
            lastStart = lastDuration = null;
            lastPitched = false;
          } else if (kind === 'direction') {
            directionData(item, cursor, divisions, base, context, features);
          } else if (kind === 'sound') {
            // The MusicXML music-data form is equivalent to a one-item direction.
            directionData({childNodes: [item], getAttribute: () => null}, cursor, divisions, base, context, features);
          } else if (kind === 'barline') {
            if (child(item, 'repeat') || child(item, 'ending')) {
              throw new Error('暂不支持反复或第一/第二结尾，请先在制谱软件中展开反复。');
            }
          }
        }
        const implicit = attr(measure, 'implicit') === 'yes';
        const expected = scale(divide(decimal(meter.numerator), decimal(meter.denominator)), 4);
        if (!implicit && cmp(maximum, expected) !== 0) {
          throw new Error(`小节实际时值 ${number(maximum)} 拍与拍号 ${meter.numerator}/${meter.denominator} 不一致。`);
        }
        if (attr(measure, 'non-controlling') === 'yes') {
          throw new Error('暂不支持 non-controlling 小节。');
        }
        const multipleRestText = text(child(measure, 'measure-style'), 'multiple-rest');
        const multipleRest = multipleRestText ? numeric(multipleRestText, '多小节休止数量') : 1;
        if (!Number.isInteger(multipleRest) || multipleRest < 1 || multipleRest > 1000) {
          throw new Error('多小节休止数量无效或过大。');
        }
        if (multipleRest > 1 && (implicit || !children(measure, 'note').some(note => child(note, 'rest')))) {
          throw new Error('多小节休止必须由普通小节内的休止符构成。');
        }
        const length = multipleRest > 1 ? expected : maximum;
        for (let i = 0; i < multipleRest; i++) {
          const end = add(base, length);
          measureRanges.push({start: base, end});
          if (i + 1 < multipleRest) addChange(meters, {beat: end, ...meter});
          base = end;
        }
        if (implicit) addChange(meters, {beat: base, ...meter});
      } catch (error) {
        throw new Error(`第 ${label} 小节：${error.message}`);
      }
    }
    return {rawNotes, ...context, meters, keys, staves: maxStaves, totalBeat: base, measureRanges};
  }

  function sortedChanges(events, fallback, convertBeat) {
    const sorted = [...events].sort((a, b) => cmp(a.beat, b.beat) || a.order - b.order);
    if (!sorted.length || cmp(sorted[0].beat, ZERO) > 0) sorted.unshift({beat: ZERO, ...fallback, order: -1});
    const result = [];
    for (const event of sorted) {
      const item = {...event, time: convertBeat(event.beat)};
      delete item.beat;
      delete item.order;
      if (result.length && result.at(-1).time === item.time) result.pop();
      result.push(item);
    }
    return result;
  }

  function tempoClock(events) {
    const sorted = [...events].sort((a, b) => cmp(a.beat, b.beat) || a.order - b.order);
    if (!sorted.length || cmp(sorted[0].beat, ZERO) > 0) sorted.unshift({beat: ZERO, bpm: 120, order: -1});
    const anchors = [];
    let elapsed = 0;
    for (const event of sorted) {
      const previous = anchors.at(-1);
      if (previous) {
        const delta = cmp(event.beat, previous.beat);
        if (delta < 0) throw new Error('速度时间轴无效。');
        elapsed = previous.time + number(subtract(event.beat, previous.beat)) * 60 / previous.bpm;
        if (delta === 0) anchors.pop();
      }
      anchors.push({beat: event.beat, bpm: event.bpm, time: elapsed});
    }
    return {
      anchors,
      timeAt(beat) {
        let low = 0, high = anchors.length;
        while (low + 1 < high) {
          const middle = (low + high) >>> 1;
          if (cmp(anchors[middle].beat, beat) <= 0) low = middle;
          else high = middle;
        }
        const anchor = anchors[low];
        return anchor.time + number(subtract(beat, anchor.beat)) * 60 / anchor.bpm;
      },
    };
  }

  function mergeTies(rawNotes, features) {
    const open = new Map();
    const notes = [];
    for (const event of rawNotes) {
      const key = `${event.staff}/${event.voice}/${event.pitch}`;
      const held = open.get(key);
      let note;
      if (event.tieStop && held) {
        if (cmp(held.endBeat, event.startBeat) !== 0) throw new Error('连音线连接的音符在时间或声部上不连续。');
        held.endBeat = event.endBeat;
        note = held;
        features.tiesMerged++;
        if (!event.tieStart) open.delete(key);
      } else {
        if (event.tieStop) features.unmatchedTieStops++;
        if (event.tieStart && held) throw new Error('同一声部中存在重叠的连音线。');
        note = {...event};
        notes.push(note);
        if (event.tieStart) open.set(key, note);
      }
    }
    features.unmatchedTieStarts = open.size;
    return notes;
  }

  function pedalIntervals(events, totalBeat, features) {
    // A single supported piano part has one damper, shared by both notation staves.
    const sorted = [...events].sort((a, b) => cmp(a.beat, b.beat) || a.order - b.order);
    const intervals = [];
    let down = null;
    for (const event of sorted) {
      if (event.kind === 'stop' || event.kind === 'change') {
        if (down) intervals.push({start: down, end: event.beat});
        else if (event.kind === 'stop') features.unmatchedPedalStops++;
        down = null;
      }
      if (event.kind === 'start' || event.kind === 'change') {
        if (down) {
          intervals.push({start: down, end: event.beat});
          if (event.kind === 'start') features.unmatchedPedalStarts++;
        }
        down = event.beat;
      }
      if (event.kind === 'continue' && !down) features.unmatchedPedalContinues++;
    }
    if (down) {
      intervals.push({start: down, end: totalBeat});
      features.unclosedPedals++;
    }
    return intervals;
  }

  function textPedalAt(events, beat) {
    let active = false;
    for (const event of events) {
      if (cmp(event.beat, beat) > 0) break;
      active = event.on;
    }
    return active;
  }

  function velocityAt(note, events, cache) {
    if (!cache.has(note.staff)) {
      cache.set(note.staff, events.filter(event => !event.staff || event.staff === note.staff)
        .sort((a, b) => cmp(a.beat, b.beat) || Number(a.staff > 0) - Number(b.staff > 0) || a.order - b.order));
    }
    const list = cache.get(note.staff);
    let low = -1, high = list.length;
    while (low + 1 < high) {
      const middle = (low + high + 1) >>> 1;
      if (cmp(list[middle].beat, note.startBeat) <= 0) low = middle;
      else high = middle;
    }
    return low < 0 ? 80 / 127 : list[low].velocity;
  }

  function convert(part, title, options) {
    const notes = mergeTies(part.rawNotes, part.features);
    notes.sort((a, b) => cmp(a.startBeat, b.startBeat) || a.order - b.order);
    const clock = tempoClock(part.tempos);
    const timeAt = beat => clock.timeAt(beat);
    const dynamicCache = new Map();
    const pedals = pedalIntervals(part.pedals, part.totalBeat, part.features);
    const pedalText = [...part.pedalText].sort((a, b) => cmp(a.beat, b.beat) || a.order - b.order);
    const autoPedal = options.autoPedal !== false && part.features.textPedal && !part.pedals.length;
    part.features.autoPedal = autoPedal;
    part.features.structuredPedal = part.pedals.length > 0;
    const result = notes.map(note => {
      let soundEndBeat = note.endBeat;
      let automaticEnd = null;
      const grace = cmp(note.startBeat, note.endBeat) === 0;
      for (const interval of pedals) {
        const afterStart = grace ? cmp(interval.start, note.endBeat) <= 0 : cmp(interval.start, note.endBeat) < 0;
        if (afterStart && cmp(note.endBeat, interval.end) < 0 && cmp(interval.end, soundEndBeat) > 0) {
          soundEndBeat = interval.end;
        }
      }
      if (autoPedal && textPedalAt(pedalText, note.endBeat)) {
        let low = 0, high = part.measureRanges.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          const boundary = cmp(part.measureRanges[middle].end, note.endBeat);
          if (grace ? boundary <= 0 : boundary < 0) low = middle + 1;
          else high = middle;
        }
        const measure = part.measureRanges[low];
        const afterStart = measure && (grace ? cmp(measure.start, note.endBeat) <= 0 : cmp(measure.start, note.endBeat) < 0);
        if (afterStart && cmp(note.endBeat, part.totalBeat) < 0) {
          const nextOff = pedalText.find(event => !event.on && cmp(event.beat, note.endBeat) > 0);
          automaticEnd = Math.min(timeAt(measure.end) + 0.12, nextOff ? timeAt(nextOff.beat) : Infinity);
        }
      }
      const start = timeAt(note.startBeat);
      const end = timeAt(note.endBeat);
      const soundEnd = Math.max(timeAt(soundEndBeat), automaticEnd || 0);
      if (![start, end, soundEnd].every(Number.isFinite)) throw new Error('转换后的音符时间无效。');
      const track = part.staves === 2 ? (note.staff === 1 ? 1 : 0) : 0;
      return {pitch: note.pitch, start, end, soundEnd, velocity: velocityAt(note, part.dynamics, dynamicCache),
        track, channel: 0};
    });
    const tempos = clock.anchors.map(anchor => ({time: anchor.time, bpm: anchor.bpm}));
    const meters = sortedChanges(part.meters, {numerator: 4, denominator: 4}, timeAt);
    const keys = sortedChanges(part.keys, {fifths: 0, minor: false}, timeAt);
    const duration = result.reduce((end, note) => Math.max(end, note.soundEnd), 0);
    if (!duration) throw new Error('这份 MusicXML 没有可播放的音符。');
    return {notes: result, duration, bpm: tempos[0].bpm, tempos, meters, keys,
      trackNames: part.staves === 2 ? ['Piano LH', 'Piano RH'] : [], title};
  }

  function warnings(features) {
    const result = [];
    if (features.grace) result.push(`${features.grace} 个装饰音按主拍位置的短触键播放`);
    if (features.arpeggiate) result.push(`${features.arpeggiate} 个琶音按和弦同时触发`);
    if (features.fermata) result.push(`${features.fermata} 个延音记号未额外延长时间`);
    if (features.tuplets) result.push('连音按 duration 时值播放，自动谱面会重新排版');
    if (features.fallbackTies) result.push('部分连音仅有 tied 记谱标记，已作为延音连线处理');
    if (features.unmatchedTieStarts || features.unmatchedTieStops) {
      result.push(`发现未配对连音（起点 ${features.unmatchedTieStarts}，终点 ${features.unmatchedTieStops}），未配对音符保留原时值`);
    }
    if (features.cue) result.push(`已忽略 ${features.cue} 个提示音（cue）`);
    if (features.unpitched) result.push(`已忽略 ${features.unpitched} 个无固定音高音符`);
    if (features.metronomeFallback) result.push('部分速度来自节拍器标记，而非 sound tempo');
    if (features.textPedal && features.autoPedal) {
      result.push('踏板切换位置未记录，已按小节自动换踏板并保留 0.12 秒重叠余音（近似）');
    } else if (features.textPedal && !features.structuredPedal) {
      result.push('谱中只有踏板文字，没有结构化踏板事件，未自动延音');
    }
    if (features.pedalApproximation) result.push('半踏板等细节已简化为普通延音踏板');
    if (features.pedalLineFormatting) result.push('踏板线 resume/discontinue 仅按排版处理，未额外改变发声');
    const pedalIssues = features.unmatchedPedalStarts + features.unmatchedPedalStops +
      features.unmatchedPedalContinues + features.unclosedPedals;
    if (pedalIssues) result.push('部分踏板标记不完整，已按可配对区间近似处理');
    return result;
  }

  function featureCounts() {
    return {grace: 0, arpeggiate: 0, fermata: 0, tuplets: 0, fallbackTies: 0,
      tiesMerged: 0, unmatchedTieStarts: 0, unmatchedTieStops: 0, cue: 0, unpitched: 0,
      metronomeFallback: 0, textPedal: false, pedalApproximation: false, pedalLineFormatting: 0,
      unmatchedPedalStarts: 0, unmatchedPedalStops: 0, unmatchedPedalContinues: 0, unclosedPedals: 0};
  }

  function parseDocument(document, options = {}) {
    const root = document?.documentElement;
    if (tag(root) === 'score-timewise') throw new Error('暂不支持 score-timewise，请导出 score-partwise MusicXML。');
    if (tag(root) !== 'score-partwise') throw new Error('请选择 MusicXML score-partwise 琴谱（.musicxml 或 .xml）。');
    const elementCount = document.getElementsByTagName?.('*')?.length || 0;
    if (elementCount > MAX_ELEMENTS) throw new Error('MusicXML 元素过多，请分段导入。');
    const parts = children(root, 'part');
    if (parts.length !== 1) throw new Error('目前仅支持单个钢琴声部的 MusicXML；请先导出钢琴独奏谱。');
    const partId = attr(parts[0], 'id');
    const declarations = children(child(root, 'part-list'), 'score-part');
    if (!partId || !declarations.some(declaration => attr(declaration, 'id') === partId)) {
      throw new Error('part 与 part-list 中的声部标识不匹配。');
    }
    const features = featureCounts();
    const part = readPart(parts[0], features);
    part.features = features;
    const result = convert(part, titleOf(root), options);
    result.warnings = warnings(features);
    return result;
  }

  function titleOf(root) {
    const workTitle = text(child(root, 'work'), 'work-title');
    return workTitle || text(root, 'movement-title') || '';
  }

  function parse(input, options = {}) {
    const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
    if (!(bytes instanceof Uint8Array)) throw new Error('MusicXML 输入必须是文件数据。');
    if (bytes.length > MAX_BYTES) throw new Error('文件超过 64 MB，请分段后再导入。');
    const magic = String.fromCharCode(...bytes.subarray(0, 4));
    if (magic === '%PDF') throw new Error('PDF 需先通过本地 OMR 转为 MusicXML；可使用项目中的 scripts/omr.sh，已有同名 .musicxml 时可直接导入。');
    if (magic.startsWith('PK')) throw new Error('暂不支持压缩 .mxl，请在制谱软件中导出未压缩的 .musicxml。');
    let encoding = 'utf-8';
    if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
    let source;
    try { source = new TextDecoder(encoding, {fatal: true}).decode(bytes); }
    catch { throw new Error('MusicXML 文本编码无效，请导出 UTF-8 或 UTF-16 文件。'); }
    if (/<!ENTITY\s/i.test(source)) throw new Error('出于安全原因，不支持包含自定义 ENTITY 的 XML。');
    if (typeof DOMParser === 'undefined') throw new Error('当前环境没有 XML 解析器，请用桌面版 Chrome 打开。');
    const document = new DOMParser().parseFromString(source, 'application/xml');
    const root = document.documentElement;
    if (tag(root) === 'parsererror' || document.getElementsByTagName('parsererror').length) {
      throw new Error('MusicXML 不是格式正确的 XML；外部实体和错误标签不会被解析。');
    }
    return parseDocument(document, options);
  }

  globalThis.PianoMusicXML = {parse, parseDocument};
})();
