(() => {
  'use strict';

  // Two entries per palette, in left / right hand order.
  const palettes = [
    ['#a7e86c', '#ffb34e'], ['#65d9ff', '#b69bff'], ['#5ae5c5', '#ff8895']
  ];
  const accidentals = [
    ['#76bd2d', '#f28a13'], ['#308fe8', '#8e5ee8'], ['#24be96', '#eb4566']
  ];
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const mix = (hex, white, opacity = 1) => {
    const channels = [1,3,5].map(i => {
      const c = parseInt(hex.slice(i, i + 2), 16);
      return Math.round(c * (1 - Math.abs(white)) + Math.max(0, white) * 255);
    });
    return 'rgba(' + channels.join(',') + ',' + opacity + ')';
  };
  function gradient(ctx, x1, y1, x2, y2, stops) {
    const g = ctx.createLinearGradient(x1, y1, x2, y2);
    for (const [at, color] of stops) g.addColorStop(at, color);
    return g;
  }
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, Math.max(0, r));
    ctx.fill();
  }
  function layer(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas.getContext('2d');
  }
  function halo(color) {
    const g = layer(192, 192);
    const fill = g.createRadialGradient(96, 96, 0, 96, 96, 96);
    for (const [at, alpha] of [[0,1],[0.1,0.83],[0.29,0.44],[0.60,0.1],[1,0]]) {
      fill.addColorStop(at, mix(color, 0, alpha));
    }
    g.fillStyle = fill;
    g.fillRect(0, 0, 192, 192);
    return g.canvas;
  }
  function glow(ctx, img, x, y, w, h, opacity) {
    ctx.globalAlpha = opacity;
    ctx.drawImage(img, x - w / 2, y - h / 2, w, h);
    ctx.globalAlpha = 1;
  }
  function layout(width) {
    const keys = [];
    const unit = width / 52;
    let whiteIndex = 0;
    for (let pitch = 21; pitch <= 108; pitch++) {
      const black = [1, 3, 6, 8, 10].includes(pitch % 12);
      const x = unit * (whiteIndex + (black ? 0 : 0.5));
      const w = black ? unit * 0.62 : unit;
      keys[pitch] = { x, w, black, pitch };
      if (!black) whiteIndex++;
    }
    return keys;
  }

  class Waterfall {
    constructor(canvas, options) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this.options = options;
      this.resize(canvas.width, canvas.height);
    }

    resize(w, h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.w = w;
      this.h = h;
      this.unit = w / 52;
      this.keys = layout(w);
      this.keyHeight = Math.round(clamp(this.unit * 6.05, h * 0.16, h * 0.245));
      this.line = h - this.keyHeight;
      this.refresh();
    }

    refresh() {
      const { w, h, line, unit, keyHeight, options } = this;
      this.colors = palettes[options.palette];
      this.accents = accidentals[options.palette];
      this.glows = this.colors.map(halo);
      const backdrop = layer(w, h);
      const blackKeys = layer(w, keyHeight);
      this.backdrop = backdrop.canvas;
      this.blackKeys = blackKeys.canvas;
      backdrop.fillStyle = gradient(backdrop, 0, 0, 0, line,
        [[0,'#101114'],[0.6,'#191a1c'],[1,'#242325']]);
      backdrop.fillRect(0, 0, w, h);
      glow(backdrop, halo('#664e3e'), 0.54*w, line*0.96, w*1.65, line*2.7, 0.32);
      glow(backdrop, this.glows[0], w*0.30, line, w*0.72, line*1.9, 0.042);
      glow(backdrop, this.glows[1], w*0.67, line, w*0.72, line*1.9, 0.06);
      this.keys.forEach(key => {
        const { x, black, pitch } = key;
        if (!black && options.guides) {
          const octave = pitch % 12 === 0;
          const thickness = Math.max(1, unit * (octave ? 0.048 : 0.025));
          backdrop.fillStyle = octave ? '#ffffff1a' : '#ffffff08';
          backdrop.fillRect(Math.round(x - unit/2), 0, thickness, line);
        }
        key.gradients = (black ? this.accents : this.colors).map(color => {
          return gradient(this.ctx, x - key.w/2, 0, x + key.w/2, 0, [
            [0,mix(color,-0.16)],[0.1,mix(color,0.22)],
            [0.46,mix(color,0.03)],[0.86,mix(color,-0.03)],
            [1,mix(color,-0.18)]
          ]);
        });
      });
      // The three keyboard layers keep lit white keys behind their black neighbours.
      backdrop.fillStyle = '#141316';
      backdrop.fillRect(0, line, w, keyHeight);
      backdrop.translate(0, line);
      this.keys.forEach(key => {
        if (key.black) this.blackKey(blackKeys, key);
        else this.whiteKey(backdrop, key);
      });
    }

    whiteKey(ctx, {x, w, pitch}, color) {
      const h = this.keyHeight;
      const gap = Math.max(1, w * 0.054);
      const l = Math.round(x - w/2) + gap/2;
      w = Math.round(x + w/2) - l - gap/2;
      ctx.fillStyle = color ? mix(color, -0.37) : '#a6a4a0';
      roundRect(ctx, l, 0, w, h, w * 0.10);
      ctx.fillStyle = gradient(ctx, 0, 0, 0, h, color ? [
        [0, mix(color,0.59)], [0.21,color], [0.89,mix(color,-0.05)], [1,mix(color,0.22)]
      ] : [
        [0,'#b5b3b0'],[0.07,'#e1e0db'],[0.55,'#eeede8'],[0.9,'#faf9f5'],[1,'#eeeae3']
      ]);
      roundRect(ctx, l, 0, w, h - this.unit*0.15, w*0.093);
      ctx.fillStyle = gradient(ctx, l, 0, l+w, 0, [
        [0,'#19161a40'],[0.062,'#15141c00'],[0.85,'#15141c00'],[1,'#35242330']
      ]);
      roundRect(ctx, l, 0, w, h - this.unit*0.125, w*0.1);
      if (this.options.labels && pitch % 12 === 0) {
        ctx.fillStyle = color ? '#251905ab' : '#59585eaf';
        ctx.font = '500 ' + (this.unit*0.45) + 'px -apple-system, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('C' + (pitch/12 - 1), x, h * 0.876);
      }
    }

    blackKey(ctx, {x, w}, color) {
      const h = this.keyHeight * 0.625;
      const l = x - w/2;
      if (!color) {
        ctx.fillStyle = '#18131336';
        roundRect(ctx, l - w*0.05, 0, w*1.15, h + w*0.15, w*0.17);
      }
      ctx.fillStyle = color ? mix(color,-0.44) : '#060608';
      roundRect(ctx, l, -w*0.1, w, h + w*0.1, w*0.12);
      ctx.fillStyle = gradient(ctx, l, 0, l+w, 0, color ? [
        [0,mix(color,-0.4)],[0.18,color],[0.84,color],[1,mix(color,-0.4)]
      ] : [[0,'#050508'],[0.11,'#35363b'],[0.22,'#1d1e23'],[0.79,'#151519'],[1,'#08080b']]);
      roundRect(ctx, l + w*0.03, -w*0.07, w*0.94, h-w*0.06, w*0.1);
      ctx.fillStyle = gradient(ctx, 0, 0, 0, h, color ? [
        [0,mix(color,0.63)],[0.4,color],[1,mix(color,-0.18)]
      ] : [[0,'#111114'],[0.89,'#27272c'],[0.91,'#45454b'],[0.95,'#202026'],[1,'#101014']]);
      roundRect(ctx, l+w*0.13, -w*0.1, w*0.74, h-w*0.04, w*0.065);
    }

    bar(key, hand, top, bottom, velocity) {
      const {ctx, unit} = this;
      const color = (key.black ? this.accents : this.colors)[hand];
      const width = key.w * (key.black ? 0.895 : 0.91);
      const x = key.x - width/2;
      const y = Math.max(-unit, top);
      const height = Math.max(unit * 0.19, bottom - y - unit*0.074);
      const radius = Math.min(width * 0.19, height * 0.28);
      ctx.fillStyle = key.black ? '#150d0866' : mix(color,0,0.085);
      roundRect(ctx, x-unit*0.083, y-unit*0.07, width+unit*0.166, height+unit*0.14, radius*1.35);
      ctx.fillStyle = key.gradients[hand];
      roundRect(ctx, x, y, width, height, radius);
      ctx.fillStyle = mix(color,0.7,0.22 + 0.26 * velocity);
      roundRect(ctx, x+width*0.1, y+unit*0.025, width*0.8, unit*0.06, unit*0.03);
    }

    // Sparks depend only on song time. Scrubbing and offline frames match playback.
    impact(key, note, time) {
      const {ctx, unit, line} = this;
      const {hand, start, end, velocity} = note;
      const age = time - start;
      const decay = clamp(1 - (time-end)/0.38, 0, 1) ** 2;
      const light = this.glows[hand];
      const power = (0.56 + velocity*0.32) * Math.max(0.55, 1-age*0.9) * decay;
      const x = key.x;
      glow(ctx, light, x, line - unit, unit*3.8, unit*7.5, power * 0.28);
      glow(ctx, light, x, line, unit*6.8, unit*5.2, power * 0.61);
      glow(ctx, light, x, line, unit*3.2, unit*0.89, power);
      glow(ctx, light, x, line, unit*4.9, unit*0.29, power);
      ctx.fillStyle = mix(this.colors[hand], 0.74, power);
      roundRect(ctx,x-key.w/2,line-unit*0.07,key.w,unit*0.14,unit*0.07);

      const seed = key.pitch*13.47 + start*3.71;
      const count = Math.floor(17 + velocity*18);
      for (let i = 0; i < count; i++) {
        const n = Math.sin(i*42.15 + seed);
        const t = age + (i*0.278 % 0.46);
        const life = 0.43 + 0.25*Math.cos(i*13.56 + seed);
        const dt = t % life;
        if (age - dt > end - start) continue;
        const k = dt / life;
        const dy = (0.56 + 3.8*life) * (2*k - k*k);
        const px = x + unit * n * (0.5 + k*1.19);
        const py = line - unit*dy;
        const r = unit*(i%3 === 0 ? 0.065 : 0.037) * (1 - k*0.64);
        if (i%3 === 0) glow(ctx,light,px,py,r*7,r*7,(1-k)*0.46);
        ctx.fillStyle = mix(this.colors[hand],i%4 === 0 ? 0.86 : 0.21,(1-k)*0.97);
        ctx.beginPath();
        ctx.arc(px,py,r,0,Math.PI*2);
        ctx.fill();
      }
    }

    draw(score, time) {
      const {ctx, w, options, unit, line, keys} = this;
      const renderScore = score.visualScore || score;
      const pixelsPerSec = line * options.fall / 5.2;
      const horizon = time + line / pixelsPerSec;
      const active = new Map(), lit = [], blackNotes = [];
      ctx.drawImage(this.backdrop, 0, 0);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, w, line);
      ctx.clip();
      const notes = renderScore.notes;
      for (let i = Score.firstSounding(notes,time - 0.7); i < notes.length; i++) {
        const n = notes[i];
        if (n.start > horizon) break;
        if (n.end < time - 0.7 || !options.hands[n.hand]) continue;
        const key = keys[n.pitch];
        if (n.start <= time) {
          if (n.end > time) active.set(n.pitch, n);
          if (options.fx) lit.push(n);
        }
        if (n.end <= time) continue;
        const bottom = line - (n.start - time) * pixelsPerSec;
        const top = line - (n.end - time) * pixelsPerSec;
        if (key.black) blackNotes.push([key, n.hand, top, bottom, n.velocity]);
        else this.bar(key, n.hand, top, bottom, n.velocity);
      }
      for (const args of blackNotes) this.bar(...args);
      ctx.restore();
      ctx.save();
      ctx.translate(0, line);
      for (const [pitch,n] of active) {
        if (!keys[pitch].black) this.whiteKey(ctx, keys[pitch], this.colors[n.hand]);
      }
      ctx.drawImage(this.blackKeys, 0, 0);
      for (const [pitch,n] of active) {
        if (keys[pitch].black) this.blackKey(ctx, keys[pitch], this.accents[n.hand]);
      }
      ctx.restore();
      const strip = Math.max(1.5, unit*0.079);
      ctx.fillStyle = '#0c090a';
      ctx.fillRect(0, line-strip*1.8, w, strip*2.8);
      ctx.fillStyle = '#cf9068';
      ctx.fillRect(0, line-strip, w, strip);
      ctx.globalCompositeOperation = 'lighter';
      for (const n of lit) this.impact(keys[n.pitch], n, time);
      ctx.globalCompositeOperation = 'source-over';
      if (options.staff) {
        if (this.staff?.score !== renderScore || this.staffSplit !== options.split) {
          this.staff = new Staff(renderScore);
          this.staffSplit = options.split;
        }
        this.staff.draw(ctx,w,this.h,time,options,this.colors);
      }
    }
  }

  globalThis.Waterfall = Waterfall;
  Waterfall.palettes = palettes;
  Waterfall.layout = layout;
})();
