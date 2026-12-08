/** Turn any audio the browser can decode into a Chatterbox reference clip: mono, 24 kHz, 16-bit WAV, at most 20 seconds. */

export const CLIP_RATE = 24000;
export const CLIP_MAX_SECONDS = 20;

export function encodeWav(samples: Float32Array, rate: number): ArrayBuffer {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, samples.length * 2, true);
  samples.forEach((x, i) => v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, x)) * 32767), true));
  return buf;
}

export function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

/** Decode, mix down, resample, trim; returns base64 WAV and its length in seconds. */
export async function clipFromAudio(file: Blob): Promise<{ wav: string; seconds: number }> {
  const raw = await file.arrayBuffer();
  const ctx = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await ctx.decodeAudioData(raw);
  } finally {
    void ctx.close();
  }
  const seconds = Math.min(decoded.duration, CLIP_MAX_SECONDS);
  const offline = new OfflineAudioContext(1, Math.ceil(seconds * CLIP_RATE), CLIP_RATE);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination); // mono destination mixes the channels down
  src.start();
  const rendered = await offline.startRendering();
  const samples = rendered.getChannelData(0);
  // Bring quiet recordings up to a sensible level.
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  if (peak > 0 && peak < 0.5) for (let i = 0; i < samples.length; i++) samples[i]! *= 0.9 / peak;
  return { wav: toBase64(encodeWav(samples, CLIP_RATE)), seconds: Math.round(seconds * 10) / 10 };
}
