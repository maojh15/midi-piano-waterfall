// WebCodecs supplies length-prefixed AVC and raw AAC access units. Wrap them
// in a seekable, non-fragmented MP4, using audio samples as the common clock.
(() => {
  'use strict';

  const rate = 48000;
  const audioConfig = {
    codec: 'mp4a.40.2', aac: { format: 'aac' }, sampleRate: rate,
    numberOfChannels: 2, bitrate: 160000
  };
  const videoConfig = (width, height, fps) => ({
    codec: 'avc1.420028', avc: { format: 'avc' }, width, height, framerate: fps,
    bitrate: Math.round(width * height * fps * 0.105), latencyMode: 'realtime'
  });

  async function supported() {
    try {
      const [video, audio] = await Promise.all([
        VideoEncoder.isConfigSupported(videoConfig(1920, 1080, 30)),
        AudioEncoder.isConfigSupported(audioConfig)
      ]);
      return video.supported && audio.supported;
    } catch {
      return false;
    }
  }

  const zeros = n => new Uint8Array(n);
  const text = str => new TextEncoder().encode(str);
  const u16 = n => Uint8Array.of(n >>> 8, n);
  const u32 = n => Uint8Array.of(n >>> 24, n >>> 16, n >>> 8, n);
  const size = pieces => pieces.reduce((total, piece) => total + piece.length, 0);
  function join(...pieces) {
    const out = zeros(size(pieces));
    let pos = 0;
    for (const piece of pieces) {
      out.set(piece, pos);
      pos += piece.length;
    }
    return out;
  }
  function table(values, offset = 0) {
    const out = zeros(values.length * 4);
    const view = new DataView(out.buffer);
    values.forEach((value, i) => view.setUint32(i * 4, value + offset));
    return out;
  }
  const box = (type, ...data) => join(u32(8 + size(data)), text(type), ...data);
  const full = (type, ...data) => box(type, u32(0), ...data);
  const matrix = table([65536, 0, 0, 0, 65536, 0, 0, 0, 1 << 30]);
  const ftyp = box('ftyp', text('isom'), u32(512), text('isomiso2avc1mp41'));

  function sampleEntry({ video, width, height, config }) {
    if (!config?.length) throw new Error('浏览器未提供 MP4 编码参数');
    const ref = join(zeros(6), u16(1));
    if (video) {
      return box('avc1', ref, zeros(16), u16(width), u16(height),
        u32(72 << 16), u32(72 << 16), u32(0), u16(1), zeros(32),
        u16(24), u16(0xffff), box('avcC', config));
    }
    // MPEG-4 ES_Descriptor, DecoderConfigDescriptor and AudioSpecificConfig.
    const descriptor = (tag, ...data) => join([tag, size(data)], ...data);
    const esds = full('esds', descriptor(3, u16(2), [0],
      descriptor(4, [0x40, 0x15, 0, 0, 0], u32(0), u32(audioConfig.bitrate),
        descriptor(5, config)), descriptor(6, [2])));
    return box('mp4a', ref, zeros(8), u16(2), u16(16), zeros(4),
      u16(rate), u16(0), esds);
  }

  function timing(track, duration) {
    const { video, starts, sizes } = track;
    if (!video) {
      // Some AAC encoders report the priming samples via negative timestamps.
      // Apple AAC starts timestamps at zero but prepends 2112 samples.
      const mediaDuration = sizes.length * 1024;
      const extra = mediaDuration - duration;
      const delay = starts[0] < 0 ? -starts[0] : extra >= 2112 ? 2112 : extra >= 1024 ? 1024 : 0;
      return { mediaDuration, delay, stts: full('stts', table([1, sizes.length, 1024])) };
    }
    // Use actual presentation times even if a real-time encoder drops a frame.
    const runs = [];
    starts[0] = 0;
    for (let i = 0; i < starts.length; i++) {
      const length = (starts[i + 1] ?? duration) - starts[i];
      if (length <= 0) throw new Error('浏览器返回了乱序的视频帧');
      if (length === runs[runs.length - 1]) runs[runs.length - 2]++;
      else runs.push(1, length);
    }
    return { mediaDuration: duration, delay: 0, stts: full('stts', u32(runs.length / 2), table(runs)) };
  }

  function trackBox(track, duration, base) {
    const { video, width = 0, height = 0, keys, sizes, offsets } = track;
    const { mediaDuration, delay, stts } = timing(track, duration);
    const tkhd = box('tkhd', u32(3), zeros(8), u32(video ? 1 : 2), u32(0),
      u32(duration), zeros(12), u16(video ? 0 : 256), u16(0), matrix,
      u32(width << 16), u32(height << 16));
    const edit = video ? [] : box('edts', full('elst', u32(1), u32(duration), u32(delay), u32(65536)));
    const mdhd = full('mdhd', zeros(8), u32(rate), u32(mediaDuration), u16(0x55c4), u16(0));
    const hdlr = full('hdlr', u32(0), text(video ? 'vide' : 'soun'), zeros(12),
      text(video ? 'Video\0' : 'Audio\0'));
    const header = video ? box('vmhd', u32(1), zeros(8)) : full('smhd', u32(0));
    const dinf = box('dinf', full('dref', u32(1), box('url ', u32(1))));
    // One sample per chunk lets both encoders write directly in arrival order.
    const stbl = box('stbl', full('stsd', u32(1), sampleEntry(track)), stts,
      video ? full('stss', u32(keys.length), table(keys)) : [],
      full('stsc', table([1, 1, 1, 1])),
      full('stsz', u32(0), u32(sizes.length), table(sizes)),
      full('stco', u32(offsets.length), table(offsets, base)));
    return box('trak', tkhd, edit, box('mdia', mdhd, hdlr, box('minf', header, dinf, stbl)));
  }

  function muxer(width, height, duration) {
    const video = { video: true, width, height, keys: [], offsets: [], sizes: [], starts: [] };
    const audio = { video: false, offsets: [], sizes: [], starts: [] };
    const parts = [];
    let pending = [], bytes = 0, pendingBytes = 0;
    function pack() {
      parts.push(new Blob(pending));
      pending = [];
      pendingBytes = 0;
    }
    function write(track, chunk, meta) {
      if (meta?.decoderConfig?.description) {
        track.config = new Uint8Array(meta.decoderConfig.description);
      }
      const data = zeros(chunk.byteLength);
      chunk.copyTo(data);
      track.offsets.push(bytes);
      track.starts.push(Math.round(chunk.timestamp * rate / 1e6));
      track.sizes.push(data.length);
      if (track.video && chunk.type === 'key') track.keys.push(track.sizes.length);
      bytes += data.length;
      if (bytes >= 2 ** 32 - 8) throw new Error('视频超过 4 GB，请降低分辨率或缩短乐曲');
      pending.push(data);
      pendingBytes += data.length;
      if (pendingBytes >= 2 ** 20) pack();
    }
    function finish() {
      if (pending.length) pack();
      const mvhd = full('mvhd', zeros(8), u32(rate), u32(duration),
        u32(65536), u16(256), zeros(10), matrix, zeros(24), u32(3));
      const moov = base => box('moov', mvhd, trackBox(video, duration, base), trackBox(audio, duration, base));
      // Fast start: put the index before the media, then adjust chunk offsets.
      const base = ftyp.length + moov(0).length + 8;
      if (base + bytes >= 2 ** 32) throw new Error('视频超过 4 GB，请降低分辨率或缩短乐曲');
      return new Blob([ftyp, moov(base), u32(bytes + 8), text('mdat'), ...parts], { type: 'video/mp4' });
    }
    return { video, audio, write, finish };
  }

  async function encode({ canvas, drawFrame, audioBuffer, fps = 30, onProgress, signal }) {
    const { width, height } = canvas;
    const { length, sampleRate, numberOfChannels } = audioBuffer;
    if (!length || sampleRate !== rate || numberOfChannels !== 2) {
      throw new Error('导出需要 48 kHz 双声道音频');
    }
    const file = muxer(width, height, length);
    let failure, resume;
    function wake() {
      resume?.();
      resume = null;
    }
    function check() {
      if (signal?.aborted) throw new DOMException('已取消导出', 'AbortError');
      if (failure) throw failure;
    }
    function fail(err) {
      failure = err;
      wake();
    }
    const callbacks = track => ({
      output(chunk, meta) {
        if (signal?.aborted || failure) return;
        try { file.write(track, chunk, meta); } catch (err) { fail(err); }
      },
      error: fail
    });
    let video, audio;
    try {
      check();
      video = new VideoEncoder(callbacks(file.video));
      audio = new AudioEncoder(callbacks(file.audio));
      signal?.addEventListener('abort', wake);
      video.ondequeue = audio.ondequeue = wake;
      video.configure(videoConfig(width, height, fps));
      audio.configure(audioConfig);

      const channels = [audioBuffer.getChannelData(0), audioBuffer.getChannelData(1)];
      const block = 4096;
      const pcm = new Float32Array(2 * block);
      const frames = Math.ceil(length * fps / rate);
      const time = frame => Math.round(frame * 1e6 / fps);
      let pos = 0, lastUpdate = 0;
      for (let i = 0; i < frames; i++) {
        // Wait for the encoder, avoiding timer throttling in background tabs.
        while (video.encodeQueueSize >= 6 || audio.encodeQueueSize >= 6) {
          check();
          await new Promise(resolve => { resume = resolve; });
        }
        check();
        while (pos < length && pos * fps < (i + 1) * rate) {
          const count = Math.min(length - pos, block);
          channels.forEach((channel, index) => pcm.set(channel.subarray(pos, pos + count), index * count));
          const data = new AudioData({
            format: 'f32-planar', sampleRate: rate, numberOfChannels: 2, numberOfFrames: count,
            timestamp: Math.round(pos * 1e6 / rate), data: pcm.subarray(0, 2 * count)
          });
          try { audio.encode(data); } finally { data.close(); }
          pos += count;
        }
        drawFrame(i / fps);
        const frame = new VideoFrame(canvas, { timestamp: time(i), duration: time(i + 1) - time(i) });
        try { video.encode(frame, { keyFrame: i % (fps * 2) === 0 }); } finally { frame.close(); }
        if (performance.now() - lastUpdate > 80) {
          onProgress?.(i / frames);
          lastUpdate = performance.now();
          if (globalThis.scheduler?.yield) await scheduler.yield();
          else await new Promise(resolve => setTimeout(resolve, 0));
        }
      }
      await Promise.all([audio.flush(), video.flush()]);
      check();
      const blob = file.finish();
      onProgress?.(1);
      return blob;
    } finally {
      signal?.removeEventListener('abort', wake);
      if (video && video.state !== 'closed') video.close();
      if (audio && audio.state !== 'closed') audio.close();
    }
  }

  globalThis.PianoMP4 = { supported, encode };
})();
