import { describe, expect, it } from "vitest";
import type { MusicEngine } from "../src/aimusic/engine.js";
import { EngineTrial } from "../src/aimusic/trial.js";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function engine(over: Partial<MusicEngine>): MusicEngine {
  return {
    health: async () => true,
    submit: async () => "t1",
    poll: async () => ({ state: "done", file: "/v1/audio?path=x.mp3", seconds: 15 }),
    download: async () => new Uint8Array([1, 2, 3]),
    ...over,
  };
}

describe("engine trial", () => {
  it("makes a short song and keeps the audio", async () => {
    const t = new EngineTrial(() => engine({}), 1);
    expect(t.start("en")).toBe(true);
    expect(t.start("en")).toBe(false); // one at a time
    await wait(20);
    expect(t.view()).toMatchObject({ state: "done" });
    expect(t.current.state === "done" && t.current.audio.length).toBe(3);
  });

  it("passes on the engine's own error", async () => {
    const t = new EngineTrial(() => engine({ poll: async () => ({ state: "failed", error: "XPU out of memory" }) }), 1);
    t.start("en");
    await wait(20);
    expect(t.view()).toMatchObject({ state: "failed", error: "XPU out of memory" });
  });

  it("says when the engine is not up", async () => {
    const t = new EngineTrial(() => engine({ health: async () => false }), 1);
    t.start("en");
    await wait(20);
    expect(t.view().error).toMatch(/isn't answering/);
  });
});
