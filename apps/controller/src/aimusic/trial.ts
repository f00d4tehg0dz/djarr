import type { MusicEngine } from "./engine.js";

export type TrialState =
  | { state: "idle" }
  | { state: "running"; startedAt: number; step: string }
  | { state: "failed"; error: string; seconds: number }
  | { state: "done"; seconds: number; audio: Uint8Array };

/**
 * One short test song, start to finish, so you can see whether the music
 * engine really works (and why not) without waiting for the nightly window.
 */
export class EngineTrial {
  current: TrialState = { state: "idle" };

  /** The format the last test song came back in, for the browser. */
  format = "flac";

  constructor(private engine: () => MusicEngine, private pollMs = 3000, private limitMs = 15 * 60_000) {}

  start(language: string, format = "flac"): boolean {
    this.format = format;
    if (this.current.state === "running") return false;
    const startedAt = Date.now();
    this.current = { state: "running", startedAt, step: "Asking the engine" };
    void this.run(language, startedAt);
    return true;
  }

  view(): { state: string; error?: string; seconds?: number; step?: string; elapsed?: number } {
    const c = this.current;
    if (c.state === "running") return { state: c.state, step: c.step, elapsed: Math.round((Date.now() - c.startedAt) / 1000) };
    if (c.state === "failed") return { state: c.state, error: c.error, seconds: c.seconds };
    if (c.state === "done") return { state: c.state, seconds: c.seconds };
    return { state: "idle" };
  }

  private async run(language: string, startedAt: number): Promise<void> {
    const took = () => Math.round((Date.now() - startedAt) / 1000);
    const engine = this.engine();
    const set = (step: string) => {
      if (this.current.state === "running") this.current = { ...this.current, step };
    };
    try {
      if (!(await engine.health())) throw new Error("the engine isn't answering on /health. Check the URL and that the container is up.");
      const id = await engine.submit({
        caption: "upbeat indie pop, bright guitars, warm female vocals, radio jingle",
        lyrics: "[verse]\nTesting, testing, can you hear me now\nThe station's on and we're coming through loud",
        language,
        seconds: 15,
      });
      set("Rendering a 15-second song");
      for (;;) {
        await new Promise((r) => setTimeout(r, this.pollMs));
        const s = await engine.poll(id);
        if (s.state === "failed") throw new Error(s.error);
        if (s.state === "done") {
          set("Downloading it");
          const audio = await engine.download(s.file);
          this.current = { state: "done", seconds: took(), audio };
          return;
        }
        if (Date.now() - startedAt > this.limitMs) throw new Error("the engine took over 15 minutes for 15 seconds of music. It is probably running on the CPU.");
        set(`Rendering a 15-second song (${took()}s so far)`);
      }
    } catch (err) {
      this.current = { state: "failed", error: (err as Error).message, seconds: took() };
    }
  }
}
