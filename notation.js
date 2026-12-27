// Turn the performance into a compact two-staff reading score. Positions use
// staff spaces, and one quarter note has eight subdivisions on the notation grid.
(() => {
  'use strict';
  const TICKS = 8;
  const natural = [0, 2, 4, 5, 7, 9, 11];
  const sharps = [3, 0, 4, 1, 5, 2, 6];
  const mod = (n, m) => ((n % m) + m) % m;
  const spellings = new Map();

  // Prefer the spelling in the key signature, then a natural, then the
  // appropriate chromatic alteration. Steps are diatonic, with C4 at zero.
  function spell(pitch, fifths) {
    const id = pitch * 16 + fifths;
    if (spellings.has(id)) return spellings.get(id);
    let best, cost = Infinity;
    for (let step = 0; step < 7; step++) {
      const bias = sharps.indexOf(step);
      const key = bias < fifths ? 1 : bias >= 7 + fifths ? -1 : 0;
      const alter = mod(pitch - natural[step] + 6, 12) - 6;
      if (Math.abs(alter) > 1) continue;
      const penalty = alter === key ? 0 : !alter ? 1 : alter === (fifths < 0 ? -1 : 1) ? 2 : 3;
      if (penalty < cost) {
        cost = penalty;
        const octave = (pitch - 60 - natural[step] - alter) / 12;
        best = { step: octave * 7 + step, alter, key };
      }
    }
    spellings.set(id, best);
    return best;
  }

  function measures(score, end) {
    const bars = [];
    const tick = item => item ? Math.round(item.beat * TICKS) : Infinity;
    let im = 0, ik = 0;
    for (let at = 0; at < end;) {
      while (tick(score.meters[im+1]) <= at) im++;
      while (tick(score.keys[ik+1]) <= at) ik++;
      const meter = score.meters[im], key = score.keys[ik];
      const length = Math.max(1, Math.round(32 * meter.numerator / meter.denominator));
      const until = Math.min(at + length, tick(score.meters[im+1]), tick(score.keys[ik+1]));
      bars.push({ at, until, meter, key, number: bars.length + 1,
        lanes: [0,1].map(() => ({ events: [], beams: [] })) });
      // A malformed file can encode years of silence in a single delta.
      if (bars.length >= 50000) break;
      at = until;
    }
    return bars;
  }

  function voices(notes) {
    const hands = [[], []];
    let last = 0, cluster;
    // One common grid for both hands. Notes pressed within a few milliseconds
    // share a column, but a second strike of the same key stays distinct.
    for (const n of notes) {
      const events = hands[n.hand];
      const prev = events.at(-1);
      const near = cluster && n.beat-cluster.beat < 0.14 &&
        (n.start-cluster.start < 0.048 || (n.start-cluster.start < 0.085 && n.start-cluster.last < 0.017));
      const repeat = near && prev?.at === cluster.at && prev.notes.some(p => p.pitch === n.pitch);
      if (!near || repeat) {
        let at = Math.round(n.beat * 4) * 2;
        if (cluster && n.beat-cluster.beat < 0.2) at = Math.round(n.beat * TICKS);
        if (cluster) at = Math.max(at,cluster.at+1);
        cluster = { start: n.start, beat: n.beat, at };
      }
      cluster.last = n.start;
      const {at, beat} = cluster;
      const until = Math.max(at+1, Math.round(n.endBeat * 4)*2);
      if (prev?.at === at) {
        prev.notes.push(n);
        prev.until = Math.max(prev.until,until);
      } else {
        events.push({ at, until, beat, notes: [n] });
      }
      last = Math.max(last, until);
    }
    for (const events of hands) {
      // Reduce overlapping voices to one rhythm per hand. Do not change the
      // underlying MIDI events, which still drive the keys, audio and highlights.
      for (let i = 1; i < events.length; i++) {
        const prev = events[i-1], next = events[i];
        if (prev.until >= next.at - 1 || prev.until - prev.at >= (next.at-prev.at) * 0.75) {
          prev.until = next.at;
        }
      }
    }
    return { hands, last };
  }

  const lengths = [32,24,16,12,8,6,4,3,2,1];
  function addSpan(events, at, until, source) {
    while (at < until) {
      const length = lengths.find(len => len <= until - at);
      const type = Math.ceil(Math.log2(32/length));
      const dotted = length !== 32 / 2**type;
      const tieIn = !!source && at > source.at;
      const tieOut = !!source && at + length < source.until;
      events.push({ at, length, type, dotted, tieIn, tieOut, source,
        notes: source?.notes || [], flags: Math.max(0, type-2) });
      at += length;
    }
  }

  function distribute(bars, timeline, hand) {
    let i = 0;
    for (const bar of bars) {
      const events = bar.lanes[hand].events;
      let pos = bar.at;
      while (i < timeline.length && timeline[i].at < bar.until) {
        const source = timeline[i];
        const start = Math.max(bar.at, source.at);
        addSpan(events, pos, start, null);
        pos = Math.min(bar.until, source.until);
        addSpan(events, start, pos, source);
        if (pos < source.until) break;
        i++;
      }
      if (events.length) addSpan(events, pos, bar.until, null);
      else events.push({ at: (bar.at+bar.until)/2, notes: [], type: 0, fullRest: true });
    }
  }

  // A passage in which both hands play high can be easier to read in two
  // treble clefs. Penalize changes so isolated pitches only use ledger lines.
  function clefs(bars, hand) {
    let cost = hand ? [15,0] : [0,15];
    for (const bar of bars) {
      const lane = bar.lanes[hand];
      const pitches = lane.events.flatMap(e => e.notes.map(n => spell(n.pitch, bar.key.fifths).step));
      lane.from = [0,1].map(i => cost[i] <= cost[1-i] + 22 ? i : 1-i);
      cost = [-6,6].map((middle,i) => {
        const ledger = pitches.reduce((s,p) => s + Math.max(0, Math.abs(p-middle)-5)**2,0);
        return cost[lane.from[i]] + (lane.from[i] !== i ? 22 : 0)
          + ledger / Math.max(1, pitches.length) + (hand === i ? 0 : 1);
      });
    }
    let choice = Number(cost[1] < cost[0]);
    for (let i = bars.length-1; i >= 0; i--) {
      const lane = bars[i].lanes[hand];
      lane.clef = choice ? 'treble' : 'bass';
      choice = lane.from[choice];
    }
  }

  function prepareLane(bar, lane) {
    const mid = lane.clef === 'treble' ? 6 : -6;
    const alterations = new Map();
    const { numerator, denominator } = bar.meter;
    const beatSize = denominator === 8 && numerator >= 6 && numerator%3 === 0 ? 12 :
      denominator <= 4 && numerator%2 === 0 ? 16 : 8;
    let beam;
    for (const e of lane.events) {
      if (!e.notes.length) { beam = null; continue; }
      const unique = new Map(e.notes.map(n => [n.pitch,n]));
      e.heads = [...unique.values()].map(n => ({ n, ...spell(n.pitch,bar.key.fifths) }))
        .sort((a,b) => b.step-a.step);
      const top = e.heads[0].step-mid, bottom = e.heads.at(-1).step-mid;
      e.octave = 0;
      // Octave signs avoid cutting off notes at the edges of the overlay.
      if (top > 10) e.octave = Math.ceil((top-10)/7);
      else if (bottom < -10) e.octave = -Math.ceil((-10-bottom)/7);
      const columns = [];
      for (const h of e.heads) {
        h.y = (mid - h.step + 7*e.octave) / 2;
        if ((alterations.get(h.step) ?? h.key) !== h.alter && !e.tieIn) {
          h.sign = ['flat','natural','sharp'][h.alter+1];
          let column = 0;
          while (columns[column] != null && h.y-columns[column] < 2.8) column++;
          columns[column] = h.y;
          h.column = column;
        }
        alterations.set(h.step, h.alter);
      }
      e.signs = columns.length;
      e.top = e.heads[0].y;
      e.bottom = e.heads.at(-1).y;
      e.up = e.top + e.bottom > 0;
      if (!e.flags) { beam = null; continue; }
      const group = Math.floor((e.at - bar.at)/beatSize);
      if (!beam || beam.group !== group || beam.octave !== e.octave ||
          (Math.min(e.top,beam.top) < -1.7 && Math.max(e.bottom,beam.bottom) > 1.7)) {
        beam = {group, octave: e.octave, notes: []};
        lane.beams.push(beam);
      }
      beam.top = Math.min(beam.top ?? e.top,e.top);
      beam.bottom = Math.max(beam.bottom ?? e.bottom,e.bottom);
      beam.notes.push(e);
    }
    lane.beams = lane.beams.filter(b => b.notes.length > 1);
    for (const b of lane.beams) {
      b.up = b.top + b.bottom > 0;
      for (const e of b.notes) {
        e.up = b.up;
        e.beamed = true;
      }
    }
    for (const e of lane.events) {
      if (!e.heads) continue;
      let prev;
      const heads = e.up ? [...e.heads].reverse() : e.heads;
      for (const head of heads) {
        const clash = prev && !prev.dx && Math.abs(prev.y - head.y) <= 0.5;
        head.dx = clash ? (e.up ? 1 : -1)*1.05 : 0;
        prev = head;
      }
      e.minX = Math.min(0,...heads.map(h => h.dx));
      e.maxX = Math.max(0,...heads.map(h => h.dx));
      e.stem = e.up ? e.top - 3.25 : e.bottom + 3.25;
    }
  }

  function beamShape(b) {
    const start = b.notes[0], end = b.notes.at(-1);
    const y = e => b.up ? e.top : e.bottom;
    const span = end.x - start.x;
    const tilt = Math.min(1.05, Math.max(-1.05,(y(end)-y(start))*0.48));
    const slope = tilt/span;
    const edge = b.up ? Math.min : Math.max;
    const dir = b.up ? -1 : 1;
    const origin = edge(...b.notes.map(e => y(e) - (e.x - start.x)*slope + dir*(2.85 + 0.58*(e.flags-1))));
    const lastY = origin + tilt;
    const shift = Math.max(0,-5.15-Math.min(origin,lastY)) - Math.max(0,Math.max(origin,lastY)-5.15);
    for (const e of b.notes) e.stem = origin + shift + slope*(e.x - start.x);
  }

  function layout(score) {
    const {hands, last} = voices(score.notes);
    const bars = measures(score, last);
    for (const hand of [0,1]) {
      distribute(bars, hands[hand], hand);
      clefs(bars, hand);
    }
    const anchors = [];
    let x = 0, prev;
    for (const bar of bars) {
      bar.x = x;
      bar.clefChange = bar.lanes.map((lane,i) => !!prev && prev.lanes[i].clef !== lane.clef);
      bar.keyChange = !!prev && prev.key.fifths !== bar.key.fifths;
      bar.meterChange = !!prev && (prev.meter.numerator !== bar.meter.numerator ||
        prev.meter.denominator !== bar.meter.denominator);
      x += 0.8;
      if (bar.clefChange.some(Boolean)) { bar.clefX = x+1.2; x += 2.9; }
      if (bar.keyChange) { bar.keyX = x; x += 1.15*Math.abs(bar.key.fifths || prev.key.fifths)+0.75; }
      if (bar.meterChange) { bar.meterX = x+1.3; x += 3.1; }
      const columns = new Map([[bar.at, []]]);
      for (const lane of bar.lanes) {
        prepareLane(bar, lane);
        for (const e of lane.events) {
          if (!columns.has(e.at)) columns.set(e.at,[]);
          columns.get(e.at).push(e);
        }
      }
      let at = bar.at, right = 0;
      for (const [tick, entries] of [...columns].sort((a,b) => a[0]-b[0])) {
        const left = Math.max(1.25,...entries.map(e => 1.25+(e.signs||0)*1.13-(e.minX||0)));
        x += Math.max((tick-at)*1.02, right + left);
        right = Math.max(1.35,...entries.map(e =>
          1.35+(e.maxX||0)+(e.dotted ? 0.7 : 0)+(e.up && e.flags && !e.beamed ? 0.7 : 0)));
        for (const e of entries) {
          e.x = x;
          e.stemX = x + (e.up ? 0.53 : -0.53);
        }
        const starts = entries.filter(e => e.source && !e.tieIn);
        const beat = starts.length ? starts[0].source.beat : tick / TICKS;
        if (!anchors.length || beat > anchors.at(-1).beat + 0.001) {
          // The cursor stays with a chord until its last staggered note lands.
          const release = starts.reduce((t,e) => e.notes.reduce((b,n) => Math.max(b,n.beat),t),beat);
          anchors.push({beat,release,x});
        }
        at = tick;
      }
      x += Math.max(1.6, (bar.until-at)*1.02-0.8);
      bar.endX = x;
      for (const lane of bar.lanes) lane.beams.forEach(beamShape);
      prev = bar;
    }
    const finish = bars.at(-1).until / TICKS;
    if (finish > anchors.at(-1).beat) anchors.push({ beat: finish, x });
    function position(beat) {
      if (beat < anchors[0].beat) return Math.max(0, anchors[0].x+(beat-anchors[0].beat)*8);
      let lo = 0, hi = anchors.length;
      while (lo+1 < hi) {
        const index = (lo+hi) >>> 1;
        if (anchors[index].beat <= beat) lo = index;
        else hi = index;
      }
      const a = anchors[lo], b = anchors[hi];
      if (!b) return a.x;
      const moveAt = Math.min(a.release, a.beat+(b.beat-a.beat)*0.62);
      return a.x + (b.x-a.x)*Math.max(0,beat-moveAt)/(b.beat-moveAt);
    }
    return { bars, position, width: x };
  }

  globalThis.Notation = { layout, spell };
})();
