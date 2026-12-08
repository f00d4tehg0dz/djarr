/**
 * Client for a local music model. Speaks the ACE-Step 1.5 REST API:
 * POST /release_task starts a song, POST /query_result polls it, and
 * GET /v1/audio downloads the finished file. Every reply is wrapped as
 * { data, code, error }.
 */

export interface SongRequest {
  caption: string;
  lyrics: string;
  /** ACE-Step language code, e.g. "en", "es", "ja". */
  language: string;
  seconds: number;
  bpm?: number | null;
  keyScale?: string | null;
}

export type TaskState =
  | { state: "running" }
  | { state: "failed"; error: string }
  | { state: "done"; file: string; seconds: number | null };

export interface MusicEngine {
  health(): Promise<boolean>;
  submit(song: SongRequest): Promise<string>;
  poll(taskId: string): Promise<TaskState>;
  download(file: string): Promise<Uint8Array>;
}

export interface EngineOptions {
  url: string;
  apiKey: string;
  model: string;
  thinking: boolean;
  steps: number;
  format?: "flac" | "mp3" | "wav";
}

/** Station language to the engine's vocal language. ACE-Step uses ISO 639-1. */
export function vocalLanguage(stationLanguage: string): string {
  return stationLanguage.toLowerCase().split(/[-_]/)[0] || "en";
}

interface Wrapped<T> {
  data: T;
  code?: number;
  error?: string | null;
}

export class AceStepEngine implements MusicEngine {
  constructor(
    private opts: EngineOptions,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private base(): string {
    return this.opts.url.replace(/\/$/, "");
  }

  private headers(json = true): Record<string, string> {
    const h: Record<string, string> = {};
    if (json) h["Content-Type"] = "application/json";
    if (this.opts.apiKey) h.Authorization = `Bearer ${this.opts.apiKey}`;
    return h;
  }

  private async call<T>(path: string, body: unknown, timeoutMs = 30_000): Promise<T> {
    const res = await this.fetchImpl(`${this.base()}${path}`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`music engine answered ${res.status}: ${text.slice(0, 200)}`);
    const parsed = JSON.parse(text) as Wrapped<T>;
    if (parsed.error) throw new Error(`music engine: ${parsed.error}`);
    return parsed.data;
  }

  async health(): Promise<boolean> {
    try {
      const res = await this.fetchImpl(`${this.base()}/health`, { headers: this.headers(false), signal: AbortSignal.timeout(5000) });
      return res.ok;
    } catch {
      return false;
    }
  }

  async submit(song: SongRequest): Promise<string> {
    const body: Record<string, unknown> = {
      prompt: song.caption,
      lyrics: song.lyrics,
      vocal_language: song.language,
      audio_duration: song.seconds,
      audio_format: this.opts.format ?? "flac",
      batch_size: 1,
      thinking: this.opts.thinking,
      inference_steps: this.opts.steps,
    };
    if (song.bpm) body.bpm = Math.min(300, Math.max(30, Math.round(song.bpm)));
    if (song.keyScale) body.key_scale = song.keyScale;
    if (this.opts.model) body.model = this.opts.model;
    const data = await this.call<{ task_id?: string }>("/release_task", body);
    if (!data?.task_id) throw new Error("music engine did not return a task id");
    return data.task_id;
  }

  async poll(taskId: string): Promise<TaskState> {
    const data = await this.call<{ task_id: string; status: number; result?: string; error?: string }[]>("/query_result", { task_id_list: [taskId] });
    const task = data?.find((t) => t.task_id === taskId) ?? data?.[0];
    if (!task) return { state: "failed", error: "the music engine has forgotten this song" };
    if (task.status === 0) return { state: "running" };
    if (task.status === 2) return { state: "failed", error: task.error || "the music engine could not make this song" };
    let results: { file?: string; status?: number; metas?: { duration?: number | string } }[] = [];
    try {
      results = typeof task.result === "string" ? JSON.parse(task.result) : (task.result ?? []);
    } catch {
      return { state: "failed", error: "the music engine returned an unreadable result" };
    }
    const first = results.find((r) => r.file);
    if (!first?.file) return { state: "failed", error: "the music engine returned no audio" };
    const seconds = Number(first.metas?.duration);
    return { state: "done", file: first.file, seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null };
  }

  async download(file: string): Promise<Uint8Array> {
    const url = /^https?:\/\//.test(file) ? file : `${this.base()}${file.startsWith("/") ? "" : "/"}${file}`;
    const res = await this.fetchImpl(url, { headers: this.headers(false), signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`could not download the song: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}
