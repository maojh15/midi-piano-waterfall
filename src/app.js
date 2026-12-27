(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const options = { hands: [true,true], palette: 0, fx: true, guides: true, labels: true, fall: 1,
    staff: true, transparency: 22, split: 'auto' };
  const flow = new Waterfall($('roll'), options);
  const player = new Player(Score.prepare(Score.exercise()), options, update);
  player.onAudioInterruption = state => notify(state === 'closed' ?
    '音频会话已关闭，请再按播放重建，无需刷新页面。' :
    '浏览器暂停了音频，请再按播放继续，无需刷新页面。', 6500);
  let keyboardNavigation = false;
  const formatTime = seconds => [Math.floor(seconds/60), Math.floor(seconds%60)]
    .map(n => String(n).padStart(2, '0')).join(':');
  const speedLabel = n => (Number.isInteger(n) ? n.toFixed(1) : String(n)) + '×';
  const pressed = (element, value) => element.setAttribute('aria-pressed', String(value));
  const setIcon = (id, icon, name, key) => {
    const button = $(id);
    button.querySelector('use').setAttribute('href', '#i-' + icon);
    button.setAttribute('aria-label', name);
    button.title = name + ' (' + key + ')';
  };
  function colorRange(range) {
    const percent = (Number(range.value) - range.min) / (range.max - range.min) * 100;
    range.style.setProperty('--stop', percent + '%');
  }
  let toastTimer;
  function notify(message, duration = 3300) {
    clearTimeout(toastTimer);
    $('toast').textContent = message;
    $('toast').title = message;
    $('toast').hidden = false;
    toastTimer = setTimeout(() => $('toast').hidden = true, duration);
  }

  let raf = 0;
  function paint() {
    const t = player.time;
    const bpm = Math.round(Score.tempoAt(player.score.tempos, t) * player.rate);
    flow.draw(player.score, t);
    $('seek').value = t / player.score.duration;
    colorRange($('seek'));
    const elapsed = formatTime(t);
    if ($('elapsed').textContent !== elapsed) {
      $('elapsed').textContent = elapsed;
      $('seek').setAttribute('aria-valuetext', elapsed);
    }
    if ($('tempo').textContent !== String(bpm)) $('tempo').textContent = bpm;
  }
  function animate() {
    paint();
    raf = player.playing ? requestAnimationFrame(animate) : 0;
  }
  function update() {
    cancelAnimationFrame(raf);
    const playing = player.playing;
    setIcon('play', playing ? 'pause' : 'play', playing ? '暂停' : '播放', '空格');
    $('duration').textContent = formatTime(player.score.duration);
    animate();
  }
  function resize() {
    const rect = $('roll').getBoundingClientRect();
    const scale = Math.min(window.devicePixelRatio || 1, 2, 3840/rect.width);
    if (!rect.width || !rect.height) return;
    flow.resize(Math.round(rect.width * scale), Math.round(rect.height * scale));
    updateOverlay();
    paint();
  }
  function updateOverlay() {
    const height = options.staff ? Staff.height(flow.w, flow.h) / flow.h * 100 : 0;
    $('roll').parentElement.style.setProperty('--sheet', height + '%');
    $('staff-controls').hidden = !options.staff;
  }
  new ResizeObserver(resize).observe($('roll'));
  window.addEventListener('resize', resize);
  let pausedByVisibility = false;
  function pauseForBackground() {
    if (player.playing || player.resumeTask) {
      pausedByVisibility = true;
      player.pause();
    }
  }
  function foregroundUpdate() {
    if (document.hidden) return;
    update();
    if (pausedByVisibility) notify('页面进入后台时已暂停，按播放继续。');
    pausedByVisibility = false;
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pauseForBackground();
    else foregroundUpdate();
  });
  window.addEventListener('pagehide', pauseForBackground);
  window.addEventListener('pageshow', foregroundUpdate);

  function splitHands() {
    const mode = $('split').value;
    options.split = mode;
    const scores = [player.score, player.score.visualScore].filter(Boolean);
    for (const score of scores) {
      for (const n of score.notes) {
        n.hand = mode === 'middle' ? Number(n.pitch >= 60) :
          mode === 'swap' ? 1 - n.autoHand : n.autoHand;
      }
    }
    const used = [0,1].map(i => scores.some(score => score.notes.some(n => n.hand === i)));
    options.hands = [...used];
    ['left','right'].forEach((id, i) => {
      $(id).disabled = !used[i];
      pressed($(id), used[i]);
    });
    player.seek(player.time);
  }
  $('split').onchange = splitHands;
  ['left','right'].forEach((id, hand) => {
    $(id).onclick = () => {
      if (!options.hands[1 - hand]) return notify('请至少保留一只手演奏');
      options.hands[hand] = !options.hands[hand];
      pressed($(id), options.hands[hand]);
      player.seek(player.time);
    };
  });

  let loadId = 0;
  async function readScore(file, paired) {
    const data = await file.arrayBuffer();
    const bytes = new Uint8Array(data);
    const magic = String.fromCharCode(...bytes.subarray(0, 4));
    const isMidi = magic === 'MThd';
    return {
      file, kind: isMidi ? 'midi' : 'musicxml',
      notation: isMidi ? PianoMidi.parse(data) : PianoMusicXML.parse(data, {autoPedal: !paired}),
    };
  }
  async function load(selection) {
    const files = Array.from(selection || []);
    if (!files.length || $('movie').open) return;
    const id = ++loadId;
    try {
      if (files.length > 2) throw new Error('一次请选择一个文件，或成对选择一个 MIDI 和一个 MusicXML。');
      if (files.some(file => !file.size)) throw new Error('不能导入空文件。');
      if (files.some(file => file.size > 64*1024*1024)) throw new Error('单个文件不能超过 64 MB，请分段后再导入。');
      if (files.reduce((total, file) => total + file.size, 0) > 128*1024*1024) throw new Error('一次导入的文件总量不能超过 128 MB。');
      const sources = await Promise.all(files.map(file => readScore(file, files.length === 2)));
      if (id !== loadId) return;
      const paired = sources.length === 2;
      let score, title, warnings, titleText;
      if (paired) {
        if (sources[0].kind === sources[1].kind) throw new Error('配套导入需要一个 MIDI 和一个 MusicXML，不能选择两个同类型文件。');
        const audio = sources.find(source => source.kind === 'midi');
        const written = sources.find(source => source.kind === 'musicxml');
        score = Score.pair(Score.prepare(audio.notation), Score.prepare(written.notation));
        title = written.notation.title || audio.file.name.replace(/\.midi?$/i, '') || '未命名乐曲';
        titleText = audio.file.name + '（音频）+ ' + written.file.name + '（谱面）';
        warnings = ['双文件模式：MIDI 负责音频、力度和踏板，MusicXML 负责谱面节奏与下落音符长度',
          ...(written.notation.warnings || []).filter(warning => !/装饰音|琶音|延音记号|踏板/.test(warning))];
      } else {
        const source = sources[0];
        score = Score.prepare(source.notation);
        title = source.notation.title || source.file.name.replace(/\.(midi?|musicxml|xml)$/i, '') || '未命名乐曲';
        titleText = source.file.name;
        warnings = [...(source.notation.warnings || [])];
      }
      if (id !== loadId || $('movie').open) return;
      player.pause();
      player.score = score;
      player.seek(0);
      $('split').value = 'auto';
      splitHands();
      $('name').textContent = title;
      $('name').title = titleText;
      $('demo').hidden = true;
      $('mode').hidden = !paired;
      document.title = title + ' · PianoStream';
      if (score.skipped) warnings.unshift('已忽略 ' + score.skipped + ' 个打击乐或超出 88 键范围的音符');
      if (warnings.length) notify(warnings.join('；') + '。', 5000 + warnings.length * 1500);
      else $('toast').hidden = true;
    } catch (error) {
      if (id === loadId) notify(error.message || '乐谱文件读取失败', 8000);
    }
  }
  $('open').onclick = () => $('file').click();
  $('file').onchange = () => {
    load($('file').files);
    $('file').value = '';
  };
  window.addEventListener('dragover', e => {
    e.preventDefault();
    if (!$('movie').open && Array.from(e.dataTransfer.types).includes('Files')) {
      e.dataTransfer.dropEffect = 'copy';
      $('drop').hidden = false;
    }
  });
  window.addEventListener('dragleave', e => {
    if (!e.relatedTarget) $('drop').hidden = true;
  });
  window.addEventListener('drop', e => {
    e.preventDefault();
    $('drop').hidden = true;
    load(e.dataTransfer.files);
  });

  async function togglePlay() {
    if (player.playing) return player.pause();
    try { await player.play(); }
    catch (error) {
      notify(error.message || '无法启动音频，请允许浏览器播放声音后重试。');
    }
  }
  $('play').onclick = togglePlay;
  $('roll').onclick = () => {
    if (!$('options').hidden || !$('rates').hidden) return;
    if (document.body.classList.contains('idle')) return showControls();
    togglePlay();
  };
  $('start').onclick = () => player.seek(0);
  $('back').onclick = () => player.seek(player.time - 5);
  $('forward').onclick = () => player.seek(player.time + 5);
  $('repeat').onclick = () => {
    player.repeat = !player.repeat;
    pressed($('repeat'), player.repeat);
  };
  let resumeAfterSeek = false;
  $('seek').onpointerdown = () => {
    resumeAfterSeek = player.playing;
    if (resumeAfterSeek) player.pause();
  };
  $('seek').oninput = () => player.seek(Number($('seek').value)*player.score.duration);
  function finishSeeking() {
    if (resumeAfterSeek && !player.playing && player.time < player.score.duration) togglePlay();
    resumeAfterSeek = false;
  }
  window.addEventListener('pointerup', finishSeeking);
  window.addEventListener('pointercancel', finishSeeking);
  let lastVolume = 85;
  function adjustVolume() {
    const value = Number($('volume').value);
    if (value) lastVolume = value;
    player.setVolume(value / 100);
    setIcon('mute', value ? 'volume' : 'mute', value ? '静音' : '取消静音', 'M');
    colorRange($('volume'));
  }
  $('volume').oninput = adjustVolume;
  $('mute').onclick = () => {
    $('volume').value = player.volume ? 0 : lastVolume;
    adjustVolume();
  };

  function showPanel(open = '') {
    for (const id of ['speed','settings']) {
      const shown = id === open;
      $($(id).getAttribute('aria-controls')).hidden = !shown;
      $(id).setAttribute('aria-expanded', String(shown));
    }
    if (immersive()) showControls();
  }
  for (const id of ['speed','settings']) {
    $(id).onclick = () => showPanel($(id).getAttribute('aria-expanded') === 'true' ? '' : id);
  }
  $('close-settings').onclick = () => showPanel();
  document.addEventListener('click', e => {
    if (!e.target.closest('.popover, #settings, #speed')) showPanel();
  });
  for (const rate of [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2]) {
    const item = document.createElement('button');
    const label = speedLabel(rate);
    item.textContent = label;
    const check = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    check.setAttribute('class', 'icon');
    check.innerHTML = '<use href="#i-check"/>';
    item.append(check);
    pressed(item, rate === 1);
    item.onclick = () => {
      player.seek(player.time, rate);
      for (const b of $('rates').children) pressed(b, b === item);
      $('speed').firstElementChild.textContent = label;
      showPanel();
    };
    $('rates').append(item);
  }

  function palette(index) {
    options.palette = index;
    [...$('palettes').children].forEach((b, i) => pressed(b, i === index));
    const [left, right] = Waterfall.palettes[index];
    document.body.style.setProperty('--left', left);
    document.body.style.setProperty('--right', right);
    flow.refresh();
    paint();
  }
  Waterfall.palettes.forEach((colors, i) => {
    const button = document.createElement('button');
    button.title = ['青柠与金橙', '天蓝与紫罗兰', '薄荷与珊瑚'][i];
    button.setAttribute('aria-label', button.title);
    for (const color of colors) {
      const tone = document.createElement('i');
      tone.style.background = color;
      button.append(tone);
    }
    button.onclick = () => palette(i);
    $('palettes').append(button);
  });
  $('fall').oninput = () => {
    options.fall = Number($('fall').value);
    $('fall-value').textContent = speedLabel(options.fall);
    colorRange($('fall'));
    paint();
  };
  $('staff').onchange = () => {
    options.staff = $('staff').checked;
    updateOverlay();
    paint();
  };
  $('transparency').oninput = () => {
    options.transparency = Number($('transparency').value);
    $('transparency-value').textContent = options.transparency + '%';
    colorRange($('transparency'));
    paint();
  };
  for (const id of ['fx', 'labels', 'guides']) {
    $(id).onchange = () => {
      options[id] = $(id).checked;
      flow.refresh();
      paint();
    };
  }

  let hideTimer;
  const immersive = () => document.body.classList.contains('immersive');
  function showControls() {
    clearTimeout(hideTimer);
    document.body.classList.remove('idle');
    if (!immersive()) return;
    hideTimer = setTimeout(() => {
      if ($('options').hidden && $('rates').hidden && !document.querySelector('footer :active')) {
        document.body.classList.add('idle');
      }
    }, 1900);
  }
  function setImmersive(full) {
    document.body.classList.toggle('immersive', full);
    setIcon('fullscreen', full ? 'small' : 'full', full ? '退出全屏' : '全屏', 'F');
    showControls();
  }
  $('fullscreen').onclick = async () => {
    if (document.fullscreenElement) return document.exitFullscreen();
    if (immersive()) return setImmersive(false);
    try { await document.documentElement.requestFullscreen(); }
    catch { setImmersive(true); }
  };
  document.addEventListener('fullscreenchange', () => setImmersive(!!document.fullscreenElement));
  document.addEventListener('pointermove', showControls);
  document.addEventListener('pointerdown', () => { keyboardNavigation = false; });
  document.addEventListener('keydown', e => {
    if (e.key === 'Tab') {
      keyboardNavigation = true;
      showControls();
      return;
    }
    if ($('movie').open || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (e.key === 'Escape') {
      if (immersive() && !document.fullscreenElement) setImmersive(false);
      return showPanel();
    }
    if (e.target.tagName === 'SELECT' || e.target.type === 'checkbox') return;
    if (keyboardNavigation && e.code === 'Space' && e.target.matches('button')) return;
    if (e.target.type === 'range' && (keyboardNavigation || e.target !== $('seek')) &&
        e.code.startsWith('Arrow')) return;
    const commands = {Space: togglePlay, ArrowLeft: $('back').onclick, ArrowRight: $('forward').onclick,
      KeyM: $('mute').onclick, Home: $('start').onclick, KeyF: $('fullscreen').onclick};
    if (!commands[e.code]) return;
    e.preventDefault();
    if (!e.repeat || e.code.startsWith('Arrow')) commands[e.code]();
    showControls();
  });

  let exporting;
  const movie = $('movie');
  function stage(id) {
    for (const panel of ['config','rendering','failed']) $(panel).hidden = panel !== id;
    $('dismiss').hidden = id === 'rendering';
  }
  function exportError(message) {
    $('reason').textContent = message;
    stage('failed');
  }
  $('export').onclick = async () => {
    player.pause();
    $('target').textContent = $('name').textContent + '.mp4';
    const hands = options.hands.every(Boolean) ? '双手' : options.hands[0] ? '仅左手' : '仅右手';
    $('export-info').textContent = '从头导出整首曲子（' + hands + '，' + speedLabel(player.rate) +
      '），包含钢琴声音和当前画面效果。播放器控件不会出现在视频中。';
    $('render').disabled = true;
    stage('config');
    movie.showModal();
    if (await PianoMP4.supported()) $('render').disabled = false;
    else exportError('这个浏览器无法编码 H.264 或 AAC。请用支持这两种编码的桌面版 Chrome 打开本页面后导出。');
  };
  $('dismiss').onclick = () => movie.close();
  movie.oncancel = () => exporting?.abort();
  $('cancel').onclick = () => {
    exporting?.abort();
    movie.close();
  };
  function progress(label, fraction) {
    if (!movie.open) return;
    $('task').textContent = label;
    $('progress').value = fraction;
    $('percent').textContent = Math.floor(fraction*100) + '%';
  }
  $('render').onclick = async () => {
    exporting = new AbortController();
    const {signal} = exporting;
    stage('rendering');
    progress('正在合成钢琴音频', 0);
    try {
      const blob = await exportMovie({
        score: player.score, options, rate: player.rate, signal,
        width: Number($('resolution').value),
        progress: {
          audio: p => progress('正在合成钢琴音频', p*0.15),
          video: p => progress('正在生成视频', 0.15 + p*0.85)
        }
      });
      if (signal.aborted) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = $('target').textContent;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      movie.close();
      notify('视频已生成，请在浏览器下载列表中查看');
    } catch (e) {
      if (!signal.aborted) exportError('导出失败。' + e.message);
    } finally {
      if (signal === exporting?.signal) exporting = null;
    }
  };

  adjustVolume();
  colorRange($('fall'));
  colorRange($('transparency'));
  palette(0);
  resize();
  update();
})();
