import { describe, expect, it } from "vitest";
import { encodeWav, toBase64 } from "../src/components/clipAudio";

describe("voice clip encoding", () => {
  it("writes a mono 16-bit WAV the voice service accepts", () => {
    const buf = encodeWav(new Float32Array([0, 1, -1, 2]), 24000);
    const v = new DataView(buf);
    expect(String.fromCharCode(...new Uint8Array(buf, 0, 4))).toBe("RIFF");
    expect(v.getUint16(22, true)).toBe(1);
    expect(v.getUint32(24, true)).toBe(24000);
    expect(v.getUint16(34, true)).toBe(16);
    expect(v.getUint32(40, true)).toBe(8);
    expect([1, 2, 3].map((i) => v.getInt16(44 + i * 2, true))).toEqual([32767, -32767, 32767]);
    expect(atob(toBase64(buf)).length).toBe(52);
  });
});
