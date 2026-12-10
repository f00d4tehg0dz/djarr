import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { LanguagePack } from "./i18n.js";
import type { Settings } from "./settings.js";
import type { LibraryClip } from "./voice-library.js";

export interface VoiceChoice {
  engine: "piper" | "kokoro" | "chatterbox" | "tone";
  voice: string;
  lang: string;
}

/**
 * Pick an engine and voice for the station language. If the chosen engine
 * has no voice for this language (Kokoro speaks 9), fall back to Piper.
 */
export function chooseVoice(s: Settings["voice"], pack: LanguagePack): VoiceChoice | null {
  if (s.engine === "none") return null;
  if (s.engine === "tone") return { engine: "tone", voice: "tone", lang: pack.code };
  if (s.voice) return { engine: s.engine, voice: s.voice, lang: pack.code };
  // Chatterbox copies a voice from a short clip; by default that clip is made
  // with the language's Kokoro voice (or Kokoro's English voice if it has none).
  if (s.engine === "chatterbox") return { engine: "chatterbox", voice: pack.voices.kokoro ?? "af_heart", lang: pack.code };
  const preferred = pack.voices[s.engine];
  if (preferred) return { engine: s.engine, voice: preferred, lang: pack.code };
  if (pack.voices.piper) return { engine: "piper", voice: pack.voices.piper, lang: pack.code };
  if (pack.voices.kokoro) return { engine: "kokoro", voice: pack.voices.kokoro, lang: pack.code };
  return null;
}

export class VoiceClient {
  constructor(
    private baseUrl: string,
    private clipsDir: string,
    private fetchImpl: typeof fetch = fetch,
    /** Chatterbox's delivery (calm, natural, lively), read on every call so a settings change applies at once. */
    private delivery: () => string = () => "natural",
  ) {}

  /** Render text to a WAV in the shared clips folder and return its path. */
  async render(
    text: string,
    choice: VoiceChoice,
    speed: number,
    opts?: { bed?: string; bedLevelDb?: number },
  ): Promise<string> {
    const audio = await this.synthesize(text, choice, speed, opts);
    await mkdir(this.clipsDir, { recursive: true });
    const file = join(this.clipsDir, `${Date.now()}-${randomUUID().slice(0, 8)}.wav`);
    await writeFile(file, audio);
    return file;
  }

  /** Render text to WAV bytes. */
  async synthesize(
    text: string,
    choice: VoiceChoice,
    speed: number,
    opts?: { bed?: string; bedLevelDb?: number; noFallback?: boolean },
  ): Promise<Uint8Array> {
    const res = await this.fetchImpl(`${this.baseUrl}/synthesize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text,
        engine: choice.engine,
        voice: choice.voice,
        lang: choice.lang,
        speed,
        delivery: this.delivery(),
        ...(opts?.bed ? { bed: opts.bed, bed_level_db: opts.bedLevelDb ?? -18 } : {}),
        // A preview should be the real thing or a clear error, never Kokoro standing in.
        ...(opts?.noFallback ? { fallback: false } : {}),
      }),
      // Chatterbox on a CPU, or its first model download, can take a while.
      signal: AbortSignal.timeout(choice.engine === "chatterbox" ? 600_000 : 180_000),
    });
    if (!res.ok) throw new Error(`voice answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** The clips in the voice library (with their tags, if imported). Empty if the voice service is away. */
  async libraryClips(): Promise<LibraryClip[]> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/voices`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return [];
      const body = (await res.json()) as { clips?: LibraryClip[] };
      return Array.isArray(body.clips) ? body.clips : [];
    } catch {
      return [];
    }
  }

  /** Delete clips older than maxAgeMs; they have long since aired. */
  async sweep(maxAgeMs = 6 * 3600_000): Promise<number> {
    let removed = 0;
    let files: string[] = [];
    try {
      files = await readdir(this.clipsDir);
    } catch {
      return 0;
    }
    const cutoff = Date.now() - maxAgeMs;
    for (const f of files) {
      const p = join(this.clipsDir, f);
      try {
        if ((await stat(p)).mtimeMs < cutoff) {
          await unlink(p);
          removed++;
        }
      } catch {
        // already gone
      }
    }
    return removed;
  }
}
