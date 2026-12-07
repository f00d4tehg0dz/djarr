/**
 * Just enough WAV handling to stitch rendered lines into one segment file:
 * 16-bit PCM in, mono 16-bit PCM out, resampled to one rate.
 */
export interface Pcm {
  rate: number;
  samples: Float32Array; // mono, -1..1
}

export function parseWav(buf: Uint8Array): Pcm {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tag = (o: number) => String.fromCharCode(buf[o]!, buf[o + 1]!, buf[o + 2]!, buf[o + 3]!);
  if (buf.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("not a WAV file");
  let channels = 1;
  let rate = 0;
  let bits = 16;
  let format = 1;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = tag(off);
    let size = view.getUint32(off + 4, true);
    const body = off + 8;
    if (id === "fmt ") {
      format = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      rate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
    } else if (id === "data") {
      // Streaming writers sometimes leave the size as 0 or 0xFFFFFFFF.
      if (size === 0 || body + size > buf.length) size = buf.length - body;
      if (!rate) throw new Error("WAV data before fmt chunk");
      if (format !== 1 && format !== 0xfffe) throw new Error(`unsupported WAV format ${format}`);
      if (bits !== 16) throw new Error(`unsupported WAV sample size ${bits}`);
      const frames = Math.floor(size / (2 * channels));
      const out = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let acc = 0;
        for (let c = 0; c < channels; c++) acc += view.getInt16(body + (i * channels + c) * 2, true);
        out[i] = acc / channels / 32768;
      }
      return { rate, samples: out };
    }
    off = body + size + (size % 2);
  }
  throw new Error("WAV has no data chunk");
}

export function resample(pcm: Pcm, rate: number): Pcm {
  if (pcm.rate === rate || pcm.samples.length === 0) return { rate, samples: pcm.samples };
  const n = Math.max(1, Math.round((pcm.samples.length * rate) / pcm.rate));
  const out = new Float32Array(n);
  const step = (pcm.samples.length - 1) / Math.max(1, n - 1);
  for (let i = 0; i < n; i++) {
    const x = i * step;
    const j = Math.floor(x);
    const f = x - j;
    const a = pcm.samples[j]!;
    const b = pcm.samples[Math.min(j + 1, pcm.samples.length - 1)]!;
    out[i] = a + (b - a) * f;
  }
  return { rate, samples: out };
}

export function encodeWav(pcm: Pcm): Uint8Array {
  const n = pcm.samples.length;
  const buf = new Uint8Array(44 + n * 2);
  const view = new DataView(buf.buffer);
  const put = (o: number, s: string) => [...s].forEach((ch, i) => (buf[o + i] = ch.charCodeAt(0)));
  put(0, "RIFF");
  view.setUint32(4, 36 + n * 2, true);
  put(8, "WAVE");
  put(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, pcm.rate, true);
  view.setUint32(28, pcm.rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  put(36, "data");
  view.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, pcm.samples[i]!));
    view.setInt16(44 + i * 2, Math.round(v * 32767), true);
  }
  return buf;
}

/** Join clips with a short pause between them (and after the last one). */
export function joinClips(clips: Uint8Array[], opts: { rate?: number; gapSeconds?: number } = {}): { wav: Uint8Array; seconds: number } {
  const rate = opts.rate ?? 24000;
  const gap = Math.round((opts.gapSeconds ?? 0.35) * rate);
  const parts = clips.map((c) => resample(parseWav(c), rate).samples);
  const total = parts.reduce((n, p) => n + p.length + gap, 0);
  const out = new Float32Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length + gap;
  }
  return { wav: encodeWav({ rate, samples: out }), seconds: total / rate };
}
