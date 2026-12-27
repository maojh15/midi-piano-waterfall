(() => {
  'use strict';

  // All distances in the score use one space between staff lines as a unit.
  const HEIGHT = 23;
  const center = [16.9, 6.1]; // left hand on the lower staff
  const paper = '#101218', ink = '#f6f4ec', past = '#95989f';
  const symbols = {};
  function glyph(ctx, name, x, y, size = 1) {
    const [width, path] = StaffSymbols[name];
    ctx.save();
    ctx.translate(x,y);
    ctx.scale(size/250, -size/250);
    ctx.translate(-width/2, 0);
    ctx.fill(symbols[name] ||= new Path2D(path));
    ctx.restore();
  }
  function number(ctx, value, x, y) {
    const digits = String(value);
    const scale = digits.length > 1 ? 0.87 : 1;
    for (let i = 0; i < digits.length; i++) {
      glyph(ctx, 'number' + digits[i], x+(i-(digits.length-1)/2)*1.47, y, scale);
    }
  }
  function text(ctx, str, x, y, font) {
    ctx.save();
    ctx.translate(x,y);
    ctx.scale(0.0625,0.0625);
    ctx.font = font;
    ctx.fillText(str,0,0);
    ctx.restore();
  }
  function line(ctx, x1, y1, x2, y2, thickness) {
    ctx.beginPath();
    ctx.moveTo(x1,y1);
    ctx.lineTo(x2,y2);
    ctx.lineWidth = thickness;
    ctx.strokeStyle = ctx.fillStyle;
    ctx.stroke();
  }

  function clef(ctx, type, x, scale = 1) {
    glyph(ctx, type, x, type === 'treble' ? 1 : -1, scale);
  }
  function keySignature(ctx, fifths, type, x, cancel = false) {
    const row = fifths < 0 ? [0,-1.5,0.5,-1,1,-0.5,1.5] : [-2,-0.5,-2.5,-1,0.5,-1.5,0];
    for (let i = 0; i < Math.abs(fifths); i++) {
      glyph(ctx, cancel ? 'natural' : fifths > 0 ? 'sharp' : 'flat',
        x + i*1.15 + 0.51, row[i] + (type === 'bass' ? 1 : 0), 0.93);
    }
  }
  function meter(ctx, signature, x) {
    number(ctx,signature.numerator,x,-1);
    number(ctx,signature.denominator,x,1);
  }

  function beam(ctx, group) {
    const { notes, up } = group;
    const sign = up ? 1 : -1;
    for (let i=0; i<notes.length; i++) {
      const e = notes[i], next = notes[i+1], prev = notes[i-1];
      for (let f=0; f<e.flags; f++) {
        const inner = next?.flags > f;
        if (!inner && prev?.flags > f) continue;
        const to = inner ? next : (!prev || (next && i % 2 === 0) ? next : prev);
        const ratio = inner ? 1 : Math.min(0.43,1.08 / Math.abs(to.stemX-e.stemX));
        const y = e.stem + sign*(0.2 + f*0.68);
        line(ctx, e.stemX, y, e.stemX + (to.stemX-e.stemX)*ratio,
          y + (to.stem-e.stem)*ratio, 0.46);
      }
    }
  }

  function octaveMark(ctx, event, next) {
    const dir = Math.sign(event.octave);
    const label = Math.abs(event.octave) === 1 ? (dir > 0 ? '8va' : '8vb') : (dir > 0 ? '15ma' : '15mb');
    text(ctx,label,event.x-1.15,dir > 0 ? -4.83 : 5.72,'italic bold 18px Georgia, serif');
    if (!next || next.x-event.x < 3.3) return;
    const y = -5.2*dir;
    ctx.save();
    ctx.setLineDash([0.42,0.36]);
    line(ctx,event.x+1.05,y,next.x+0.85,y,0.1);
    ctx.restore();
    line(ctx,next.x+0.85,y,next.x+0.85,y+dir*0.42,0.1);
  }
  function tie(ctx, e, next) {
    const left = e.x + 0.54, right = next.x - 0.54;
    const dir = e.up ? 1 : -1;
    const y1 = (dir === 1 ? e.bottom : e.top) + dir*0.48;
    const y2 = (dir === 1 ? next.bottom : next.top) + dir*0.48;
    ctx.beginPath();
    ctx.moveTo(left,y1);
    ctx.quadraticCurveTo((left+right)/2, (y1+y2)/2+dir*1.32, right,y2);
    ctx.quadraticCurveTo((left+right)/2, (y1+y2)/2+dir*0.89, left,y1);
    ctx.fill();
  }

  function event(ctx, e, clock, color) {
    const {x} = e;
    const base = x < clock.x - 0.25 ? past : ink;
    ctx.fillStyle = base;
    if (!e.heads) {
      glyph(ctx,'rest'+e.type,x,e.type === 0 ? -1 : 0);
      if (e.dotted) glyph(ctx,'dot',x+1,-0.5);
      return;
    }
    const {up,stem,stemX,heads} = e;
    const at = clock.beat*8;
    const lit = h => h.n.start <= clock.time && clock.time < h.n.end &&
      (!e.tieIn || at >= e.at) && (!e.tieOut || at < e.at+e.length);
    const sounding = heads.some(lit);
    ctx.fillStyle = sounding ? color : base;
    for (const dir of [-1,1]) {
      const edge = dir < 0 ? -e.top : e.bottom;
      for (let d=3; d<=edge; d++) {
        line(ctx,x+e.minX-0.96,d*dir,x+e.maxX+0.96,d*dir,0.135);
      }
    }
    if (e.type > 0) {
      const y = up ? e.bottom-0.14 : e.top+0.14;
      line(ctx,stemX,y,stemX,stem,0.135);
      if (e.flags && !e.beamed) {
        const name = 'flag'+e.flags+(up ? 'Up' : 'Down');
        glyph(ctx,name,stemX-0.065+StaffSymbols[name][0]/500,stem);
      }
    }
    let dotY;
    for (const h of heads) {
      const cx = x+h.dx, cy = h.y;
      if (lit(h)) {
        ctx.fillStyle = color+'36';
        ctx.beginPath();
        ctx.arc(cx,cy,1.08,0,Math.PI*2);
        ctx.fill();
        ctx.fillStyle = color;
      } else ctx.fillStyle = base;
      if (h.sign) glyph(ctx,h.sign,x+e.minX-1.42-h.column*1.13,cy,0.94);
      glyph(ctx, e.type === 0 ? 'whole' : e.type === 1 ? 'half' : 'black', cx,cy,1.04);
      if (e.dotted) {
        const y = Number.isInteger(cy) ? cy-0.5 : cy;
        if (dotY !== y) glyph(ctx,'dot',x+e.maxX+1.1,y);
        dotY = y;
      }
    }
  }

  function lane(ctx, bar, prev, next, hand, clock, color) {
    const staff = bar.lanes[hand];
    ctx.save();
    ctx.translate(0,center[hand]);
    ctx.fillStyle = ink;
    if (bar.clefChange[hand]) clef(ctx,staff.clef,bar.clefX,0.75);
    if (bar.keyChange) {
      keySignature(ctx,bar.key.fifths || prev.key.fifths,staff.clef,bar.keyX,!bar.key.fifths);
    }
    if (bar.meterChange) meter(ctx,bar.meter,bar.meterX);
    for (const group of staff.beams) {
      ctx.fillStyle = group.notes.at(-1).x < clock.x ? past : ink;
      beam(ctx, group);
    }
    const entries = staff.events;
    for (let i=0; i<entries.length; i++) {
      const e = entries[i];
      const after = entries[i+1] || next?.lanes[hand].events[0];
      ctx.fillStyle = e.x < clock.x ? past : ink;
      if (e.octave && e.octave !== entries[i-1]?.octave) {
        let end = i;
        while (entries[end+1]?.octave === e.octave) end++;
        octaveMark(ctx,e,entries[end]);
      }
      if (e.tieOut && after?.tieIn) tie(ctx,e,after);
      event(ctx,e,clock,color);
    }
    ctx.restore();
  }

  function cursor(ctx,x) {
    ctx.fillStyle = '#ffbd5d29';
    ctx.fillRect(x-0.84,0,1.68,HEIGHT);
    ctx.fillStyle = '#ffc06ce0';
    ctx.fillRect(x-0.09,0.7,0.18,HEIGHT-1.4);
    ctx.beginPath();
    ctx.moveTo(x-0.56,0.32);
    ctx.lineTo(x+0.56,0.32);
    ctx.lineTo(x,1.1);
    ctx.fill();
  }

  class Staff {
    static height(w,h) {
      return Math.round(Math.min(h*0.34, Math.max(h*0.247, w*0.139)));
    }

    constructor(score) {
      this.score = score;
      this.layout = Notation.layout(score);
      this.keyWidth = score.keys.reduce((w,k) => Math.max(w,Math.abs(k.fifths)),0)*1.15;
    }

    draw(ctx, w, h, time, options, colors) {
      const scale = Staff.height(w,h)/HEIGHT;
      const width = w/scale;
      const {bars, position} = this.layout;
      const beat = this.score.beatAt(time);
      const x = position(beat);
      const clock = { x, beat, time };
      const margin = width > 80 ? 3.3 : 1.75;
      const left = margin+8.3+this.keyWidth;
      const right = width - margin*0.69;
      const viewport = right-left;
      const scroll = Math.max(0, Math.min(x-viewport*0.28,this.layout.width-viewport+1.2));
      let first = 0, last = bars.length;
      while (first+1 < last) {
        const mid = (first+last) >>> 1;
        if (bars[mid].x <= scroll) first = mid;
        else last = mid;
      }
      const header = bars[first];
      ctx.save();
      ctx.scale(scale,scale);
      ctx.beginPath();
      ctx.rect(0,0,width,HEIGHT);
      ctx.clip();
      ctx.globalAlpha = 1-options.transparency/100;
      ctx.fillStyle = paper;
      ctx.fillRect(0,0,width,HEIGHT);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#ffffff22';
      ctx.fillRect(0,HEIGHT-0.12,width,0.12);

      ctx.fillStyle = '#c9cbd18a';
      for (const middle of center) {
        for (let k=-2; k<=2; k++) {
          const y = (Math.floor((middle+k)*scale)+0.5)/scale;
          line(ctx,margin,y,right,y,Math.max(0.095,0.88/scale));
        }
      }
      const top = center[1]-2, bottom = center[0]+2;
      ctx.fillStyle = ink;
      glyph(ctx, 'brace', margin-0.94,bottom,(bottom-top)/3.988);
      line(ctx,margin,top,margin,bottom,0.15);
      for (let hand = 0; hand < 2; hand++) {
        const type = header.lanes[hand].clef;
        ctx.save();
        ctx.translate(margin,center[hand]);
        clef(ctx,type,2.12);
        keySignature(ctx,header.key.fifths,type,4.12);
        meter(ctx,header.meter,5.94+this.keyWidth);
        ctx.restore();
      }
      cursor(ctx,left+x-scroll);
      ctx.beginPath();
      ctx.rect(left-0.35,0,viewport+0.4,HEIGHT);
      ctx.clip();
      ctx.translate(left-scroll,0);
      for (let i=first; i<bars.length && bars[i].x<scroll+viewport; i++) {
        const bar = bars[i];
        ctx.fillStyle = '#bdc0ca';
        // Keep the measure number on the barline and away from high ledger notes.
        const digits = String(bar.number);
        text(ctx,digits,bar.x-(i ? 0.34*digits.length : 0),2.88,'500 17px system-ui, sans-serif');
        if (i) line(ctx,bar.x,top,bar.x,bottom,0.11);
        for (const hand of [0,1]) {
          if (options.hands[hand]) lane(ctx,bar,bars[i-1],bars[i+1],hand,clock,colors[hand]);
        }
        if (i === bars.length-1) {
          ctx.fillStyle = ink;
          line(ctx,bar.endX,top,bar.endX,bottom,0.13);
          line(ctx,bar.endX+0.5,top,bar.endX+0.5,bottom,0.4);
        }
      }
      ctx.restore();
    }
  }

  globalThis.Staff = Staff;
})();
