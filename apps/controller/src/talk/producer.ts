import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { completeJson, type BrainProvider } from "../brain/index.js";
import { fill, languagePack, type LanguagePack } from "../i18n.js";
import type { Settings, SettingsStore } from "../settings.js";
import { sanitizeScript } from "../dj/script.js";
import { speechStyle } from "../voice-style.js";
import { spokenTime } from "../dj/context.js";
import { chooseVoice, type VoiceChoice, type VoiceClient } from "../voice.js";
import type { EpisodeRepo, Line, Manifest, ManifestItem } from "./episodes.js";
import { callPrompt, introPrompt, outlinePrompt, outroPrompt, topicPrompt, type Caller } from "./prompts.js";
import type { Character, ShowTemplate } from "./shows.js";
import { joinClips } from "./wav.js";
import { clipGender, rankClips, type LibraryClip } from "../voice-library.js";

interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
}

type Plan = { title: string; callers: Caller[]; topics: string[] };

/** Thrown inside produce() when new episodes get paused part way through a scheduled one. */
class Paused extends Error {}

const SPEEDS = [1, 0.94, 1.06, 0.9, 1.1, 0.97, 1.03];

/**
 * Kokoro's English voices: with Chatterbox every one of them is a distinct
 * voice in any language, so callers each get their own.
 */
export const CHATTERBOX_CAST_POOL = [
  "af_bella", "af_nicole", "af_sarah", "af_sky", "af_nova", "af_river", "af_jessica", "af_kore", "af_aoede", "af_alloy", "af_heart",
  "bf_emma", "bf_alice", "bf_isabella", "bf_lily",
  "am_michael", "am_adam", "am_eric", "am_liam", "am_onyx", "am_puck", "am_echo", "am_fenrir",
  "bm_george", "bm_lewis", "bm_daniel", "bm_fable",
];

type Gender = "female" | "male";
const kokoroGender = (voice: string): Gender | null => (/^[a-z][fm]_/.test(voice) ? (voice[1] === "f" ? "female" : "male") : null);

/**
 * Who speaks with which voice. Host and guest keep theirs; every caller gets
 * a voice of their own (matching their gender where we know it) that nobody
 * else on the episode uses, as long as the pool lasts.
 *
 * With Chatterbox and a show that lists voiceTags, clips from the voice
 * library that match those tags come first: a science show gets the
 * "educational" and "science explainer" voices for its callers, and for a
 * guest who has no voice set.
 */
export class Casting {
  private host: VoiceChoice;
  private guest: VoiceChoice;
  /** Matching library clips first, then the engine's usual pool. */
  private tiers: VoiceChoice[][];
  private pool: VoiceChoice[];
  private callers = new Map<number, { choice: VoiceChoice; speed: number }>();
  private genders = new Map<string, Gender>();
  readonly fallback: VoiceChoice;

  constructor(
    show: ShowTemplate,
    voice: Settings["voice"],
    pack: LanguagePack,
    private shuffle: (n: number) => number = (n) => Math.floor(Math.random() * n),
    clips: LibraryClip[] = [],
  ) {
    const base = chooseVoice(voice, pack);
    if (!base) throw new Error("The talk channel needs a voice. Choose a voice engine under Voice.");
    this.fallback = base;
    const engine = base.engine;
    for (const c of clips) {
      const g = clipGender(c);
      if (g) this.genders.set(c.id, g);
    }
    const own = (c: Character | null, d: VoiceChoice): VoiceChoice => {
      if (!c || !(c.voiceEngine || c.voice)) return d;
      const e = (c.voiceEngine || engine) as VoiceChoice["engine"];
      // Another engine with no voice named: that engine's default, not ours.
      const fallback = e === d.engine ? d.voice : (chooseVoice({ ...voice, engine: e, voice: "" }, pack)?.voice ?? d.voice);
      return { engine: e, voice: c.voice || fallback, lang: pack.code };
    };
    const names =
      engine === "tone" ? [] : engine === "chatterbox" ? CHATTERBOX_CAST_POOL : (pack.voicePool?.[engine] ?? []);
    const as = (v: string) => ({ engine, voice: v, lang: pack.code }) as VoiceChoice;
    const matched = engine === "chatterbox" ? rankClips(clips, show.voiceTags ?? [], pack.code).map((c) => as(c.id)) : [];
    const usual = names.filter((v) => v !== base.voice).map(as);
    const pool = [...matched, ...usual];
    this.host = own(show.host, base);
    // The guest's default is a pool voice of the other gender to the host, so they're easy to tell apart.
    const hostGender = this.genderOf(this.host.voice);
    const guestDefault =
      pool.find((v) => v.voice !== this.host.voice && hostGender && this.genderOf(v.voice) && this.genderOf(v.voice) !== hostGender) ??
      pool.find((v) => v.voice !== this.host.voice) ??
      base;
    this.guest = own(show.guest, guestDefault);
    const taken = new Set([this.host.voice, this.guest.voice]);
    this.tiers = [matched, usual].map((t) => t.filter((v) => !taken.has(v.voice))).filter((t) => t.length);
    this.pool = this.tiers.flat();
    if (!this.pool.length) {
      this.pool = pool.length ? pool : [base];
      this.tiers = [this.pool];
    }
  }

  private genderOf(voice: string): Gender | null {
    return this.genders.get(voice) ?? kokoroGender(voice);
  }

  /** The voice the guest will use (for the console and tests). */
  get guestVoice(): VoiceChoice {
    return this.guest;
  }

  /** Every engine that will speak on this episode. */
  engines(): string[] {
    return [this.host, this.guest, ...this.pool].map((c) => c.engine);
  }

  /** Give each caller their own voice before recording. */
  castCallers(callers: { gender?: Gender | null }[]): void {
    // Shuffle within each tier, so matching voices still come before the rest.
    const free = this.tiers.flatMap((tier) => {
      const t = [...tier];
      for (let i = t.length - 1; i > 0; i--) {
        const j = this.shuffle(i + 1);
        [t[i], t[j]] = [t[j]!, t[i]!];
      }
      return t;
    });
    callers.forEach((c, i) => {
      let at = c.gender ? free.findIndex((v) => this.genderOf(v.voice) === c.gender) : -1;
      if (at < 0 && free.length) at = 0;
      const choice = at >= 0 ? free.splice(at, 1)[0]! : this.pool[i % this.pool.length]!;
      // Same voice as someone else on air? Nudge the pace so they sound different.
      // Chatterbox voices are all distinct, and stretching audio makes it sound robotic, so it never gets nudged.
      const shared = at < 0 && choice.engine !== "chatterbox";
      this.callers.set(i, { choice, speed: shared ? SPEEDS[(i + 1) % SPEEDS.length]! : 1 });
    });
  }

  for(line: Line, callerIndex: number): { choice: VoiceChoice; speed: number } {
    if (line.role === "host") return { choice: this.host, speed: 1 };
    if (line.role === "guest") return { choice: this.guest, speed: this.guest.engine === "chatterbox" ? 1 : 0.97 };
    const cast = this.callers.get(callerIndex);
    if (cast) return cast;
    const choice = this.pool[callerIndex % this.pool.length]!;
    return { choice, speed: choice.engine === "chatterbox" ? 1 : SPEEDS[(callerIndex + 1) % SPEEDS.length]! };
  }
}

/** Rough talk length of one call or topic (600 to 800 words), and of the opening and close together. */
const SEGMENT_TALK_SECONDS = 270;
const OPEN_CLOSE_SECONDS = 150;

/**
 * How many calls or topics an episode needs to fill its length. With music
 * filling the gaps the show's own count stands; when the music per break is
 * fixed (or there is none), there need to be enough segments to fill the
 * time with talk instead of finishing early.
 */
export function plannedSegments(show: ShowTemplate, avgSongSeconds: number): number {
  const songs = !show.musicBreaks ? 0 : show.songsPerBreak;
  if (songs === null) return show.segments;
  const per = SEGMENT_TALK_SECONDS + songs * avgSongSeconds;
  const need = Math.round((show.durationMinutes * 60 - OPEN_CLOSE_SECONDS) / per);
  return Math.min(20, Math.max(show.segments, need, 1));
}

/** Songs after each talk part so the episode runs its full length. */
export function musicPlan(show: ShowTemplate, talkSeconds: number[], avgSongSeconds: number): number[] {
  const gaps = Math.max(1, talkSeconds.length - 1);
  const out = talkSeconds.map(() => 0);
  if (!show.musicBreaks) return out;
  const talk = talkSeconds.reduce((n, x) => n + x, 0);
  const fill = Math.max(0, Math.round((show.durationMinutes * 60 - talk) / avgSongSeconds));
  // A fixed number per break, topped up if the talk ran short so the show still fills its slot.
  const total = show.songsPerBreak === null ? fill : Math.max(show.songsPerBreak * gaps, fill);
  for (let i = 0; i < gaps; i++) out[i] = Math.floor(total / gaps) + (i < total % gaps ? 1 : 0);
  return out;
}

function asRole(speaker: unknown, show: ShowTemplate): Line["role"] {
  const s = String(speaker ?? "").toLowerCase();
  if (s === "host" || s === show.host.name.toLowerCase()) return "host";
  if (show.guest && (s === "guest" || s === show.guest.name.toLowerCase() || /counsel|expert|co-?host/.test(s))) return "guest";
  if (!show.guest && s === "guest") return "host";
  return "caller";
}

/** Turn a brain reply into clean lines; null if it isn't usable. */
export function toLines(reply: unknown, show: ShowTemplate, caller: Caller | null, minLines = 3, keepTags = false, keepPauses = false): Line[] | null {
  const raw = (reply as { lines?: unknown })?.lines;
  if (!Array.isArray(raw)) return null;
  const lines: Line[] = [];
  for (const item of raw) {
    const text = sanitizeScript(String((item as { text?: unknown })?.text ?? ""), 120, { keepTags, keepPauses });
    if (!text) continue;
    let role = asRole((item as { speaker?: unknown })?.speaker, show);
    if (role === "caller" && !caller) role = "host";
    const name = role === "host" ? show.host.name : role === "guest" ? show.guest!.name : caller!.name;
    lines.push({ role, name, text });
  }
  return lines.length >= minLines ? lines : null;
}

/**
 * Writes, voices and assembles talk-show episodes. One at a time, so a
 * small machine never runs two long jobs at once.
 */
export class EpisodeProducer {
  private chain: Promise<unknown> = Promise.resolve();
  private busy = 0;

  constructor(
    private deps: {
      repo: EpisodeRepo;
      settings: SettingsStore;
      brain: () => BrainProvider | null;
      voice: VoiceClient;
      dir: string;
      log: Logger;
      avgSongSeconds: () => number;
      now?: () => Date;
    },
  ) {}

  get producing(): boolean {
    return this.busy > 0;
  }

  /** Queue an episode for production; returns its id straight away. */
  enqueue(show: ShowTemplate, slotKey: string | null = null): string {
    const ep = this.deps.repo.create(show.id, show.title, slotKey);
    if (ep.status !== "queued") return ep.id;
    this.busy++;
    const job = this.chain.then(() => this.produce(ep.id, show, slotKey)).finally(() => this.busy--);
    this.chain = job.catch(() => undefined);
    return ep.id;
  }

  /** Wait for everything queued so far (tests, shutdown). */
  async idle(): Promise<void> {
    await this.chain;
  }

  private async ask(brain: BrainProvider, p: { system: string; user: string }, maxTokens: number): Promise<unknown> {
    const messages = [
      { role: "system" as const, content: p.system },
      { role: "user" as const, content: p.user },
    ];
    // Small models sometimes return broken JSON; one retry is usually enough.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const reply = await completeJson<unknown>(brain, messages, { maxTokens });
        if (reply) return reply;
      } catch (err) {
        if (attempt === 1) throw err;
      }
    }
    return null;
  }

  private async produce(id: string, show: ShowTemplate, slotKey: string | null = null): Promise<void> {
    const { repo, log } = this.deps;
    const s = this.deps.settings.get();
    const pack = languagePack(s.station.language);
    const dir = join(this.deps.dir, id);
    let stage = "the brain";
    // Pausing new episodes stops scheduled ones, even half made. One you asked for with "Make one" still gets finished.
    const checkPaused = () => {
      if (slotKey && !this.deps.settings.get().talk.makeEpisodes) throw new Paused();
    };
    try {
      checkPaused();
      const brain = this.deps.brain();
      if (!brain) throw new Error("The talk channel needs a brain (a language model). Set one up under Brain.");
      // Imported clips carry tags; the show's voiceTags pick from them.
      const library = s.voice.engine === "chatterbox" && show.voiceTags?.length ? await this.deps.voice.libraryClips() : [];
      const casting = new Casting(show, s.voice, pack, undefined, library);
      const style = speechStyle(casting.engines(), pack.code);

      // 1. Plan the episode.
      repo.update(id, { status: "writing", progress: "Planning the episode" });
      const avoid = repo
        .list(10)
        .filter((e) => e.showId === show.id && e.status === "ready")
        .map((e) => e.title);
      const planned = { ...show, segments: plannedSegments(show, this.deps.avgSongSeconds()) };
      const plan = this.toPlan(await this.ask(brain, outlinePrompt(planned, pack, avoid), 1600), planned);
      if (!plan) throw new Error("The brain didn't return a usable episode plan.");
      repo.update(id, { title: plan.title });
      casting.castCallers(plan.callers);

      // 2. Write each part.
      type Part = { label: string; lines: Line[]; callerIndex: number };
      const parts: Part[] = [];
      const localTime = spokenTime(this.deps.now?.() ?? new Date(), s.station.timezone, pack);
      const intro = toLines(await this.ask(brain, introPrompt(show, pack, plan.title, localTime, style), 1200), show, null, 3, style.tags, style.natural);
      if (!intro) throw new Error("The brain didn't return a usable opening.");
      if (show.disclaimer) intro.splice(1, 0, { role: "host", name: show.host.name, text: fill(pack.phrases.talkDisclaimer, { show: show.title }) });
      parts.push({ label: "Opening", lines: intro, callerIndex: 0 });

      const segments = show.format === "call-in" ? plan.callers : plan.topics;
      for (const [i, seg] of segments.entries()) {
        checkPaused();
        repo.update(id, { progress: `Writing ${show.format === "call-in" ? "call" : "segment"} ${i + 1} of ${segments.length}` });
        const caller = typeof seg === "string" ? null : seg;
        const prompt = caller ? callPrompt(show, pack, caller, i + 1, segments.length, style) : topicPrompt(show, pack, seg as string, i + 1, segments.length, style);
        try {
          const lines = toLines(await this.ask(brain, prompt, 3000), show, caller, 6, style.tags, style.natural);
          if (lines) parts.push({ label: caller ? `Call: ${caller.name}` : String(seg), lines, callerIndex: i });
          else log.warn(`Talk: skipped ${caller ? `call from ${caller.name}` : `segment "${seg}"`}; the script was unusable.`);
        } catch (err) {
          log.warn(`Talk: skipped a segment: ${(err as Error).message}`);
        }
      }
      if (parts.length < 2) throw new Error("None of the segments could be written.");

      const names = plan.callers.map((c) => c.name);
      const outro = toLines(await this.ask(brain, outroPrompt(show, pack, names, style), 1000), show, null, 3, style.tags, style.natural) ?? [];
      if (show.disclaimer) outro.push({ role: "host", name: show.host.name, text: fill(pack.phrases.talkDisclaimer, { show: show.title }) });
      if (outro.length) parts.push({ label: "Close", lines: outro, callerIndex: 0 });

      // 3. Voice it.
      repo.update(id, { status: "rendering" });
      stage = "the voice service";
      await mkdir(dir, { recursive: true });
      const talk: Extract<ManifestItem, { kind: "talk" }>[] = [];
      let lineNo = 0;
      const totalLines = parts.reduce((n, p) => n + p.lines.length, 0);
      for (const [i, part] of parts.entries()) {
        const clips: Uint8Array[] = [];
        for (const line of part.lines) {
          checkPaused();
          lineNo++;
          if (lineNo % 5 === 1) repo.update(id, { progress: `Recording line ${lineNo} of ${totalLines}` });
          const { choice, speed } = casting.for(line, part.callerIndex);
          try {
            clips.push(await this.deps.voice.synthesize(line.text, choice, speed));
          } catch (err) {
            // A pool voice may not be installed: fall back to the station voice.
            if (choice.voice === casting.fallback.voice) throw err;
            clips.push(await this.deps.voice.synthesize(line.text, casting.fallback, speed));
          }
        }
        const { wav, seconds } = joinClips(clips, { gapSeconds: 0.35 });
        const file = join(dir, `${String(i).padStart(2, "0")}.wav`);
        await writeFile(file, wav);
        talk.push({ kind: "talk", file, seconds, label: part.label, lines: part.lines });
      }

      // 4. Fill the slot with music between segments.
      const talkSeconds = talk.reduce((n, t) => n + t.seconds, 0);
      const targetSeconds = show.durationMinutes * 60;
      const after = musicPlan(show, talk.map((t) => t.seconds), this.deps.avgSongSeconds());
      const songs = after.reduce((n, x) => n + x, 0);
      const items: ManifestItem[] = [];
      for (const [i, t] of talk.entries()) {
        items.push(t);
        for (let k = 0; k < after[i]!; k++) items.push({ kind: "music" });
      }
      const manifest: Manifest = { showId: show.id, showTitle: show.title, title: plan.title, language: pack.code, talkSeconds, targetSeconds, items };
      repo.update(id, { status: "ready", progress: null, manifest });
      log.info(`Talk: "${show.title}: ${plan.title}" is ready (${Math.round(talkSeconds / 60)} min of talk, ${songs} songs).`);
    } catch (err) {
      if (err instanceof Paused) {
        // Dropped, not failed, so it gets made again if you switch new episodes back on before its slot.
        repo.delete(id);
        log.info(`Talk: stopped making "${show.title}" (new episodes are paused).`);
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
        return;
      }
      const why = describeError(err, stage);
      repo.update(id, { status: "failed", progress: null, error: why });
      log.warn(`Talk: episode of "${show.title}" failed: ${why}`);
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private toPlan(reply: unknown, show: ShowTemplate): Plan | null {
    const r = (reply ?? {}) as { title?: unknown; callers?: unknown; topics?: unknown };
    const title = sanitizeScript(String(r.title ?? ""), 12) || show.title;
    if (show.format === "call-in") {
      const callers = (Array.isArray(r.callers) ? r.callers : [])
        .map((c) => {
          const o = c as { name?: unknown; age?: unknown; situation?: unknown; gender?: unknown };
          const g = String(o.gender ?? "").toLowerCase();
          const age = Number(o.age);
          return {
            name: sanitizeScript(String(o.name ?? ""), 3),
            age: Number.isFinite(age) && age > 0 && age < 110 ? Math.round(age) : null,
            situation: sanitizeScript(String(o.situation ?? ""), 80),
            gender: g === "female" || g === "male" ? (g as "female" | "male") : null,
          };
        })
        .filter((c) => c.name && c.situation)
        .slice(0, show.segments);
      return callers.length ? { title, callers, topics: [] } : null;
    }
    const topics = (Array.isArray(r.topics) ? r.topics : []).map((t) => sanitizeScript(String(t), 40)).filter(Boolean).slice(0, show.segments);
    return topics.length ? { title, callers: [], topics } : null;
  }
}

/**
 * Node's fetch says only "fetch failed"; the reason (refused, unknown host,
 * timed out) is on err.cause. Name the service so the fix is obvious.
 */
export function describeError(err: unknown, service: string): string {
  const e = err as Error & { cause?: { code?: string; message?: string; hostname?: string; address?: string; port?: number } };
  if (e?.message !== "fetch failed") return e?.message ?? String(err);
  const c = e.cause ?? {};
  const where = c.hostname ?? (c.address ? `${c.address}${c.port ? `:${c.port}` : ""}` : "");
  const reason =
    c.code === "ECONNREFUSED" ? "connection refused"
    : c.code === "ENOTFOUND" || c.code === "EAI_AGAIN" ? "unknown host name"
    : c.code === "UND_ERR_CONNECT_TIMEOUT" || c.code === "ETIMEDOUT" ? "timed out connecting"
    : c.code === "UND_ERR_HEADERS_TIMEOUT" ? "no answer for five minutes"
    : c.code ?? c.message ?? "network error";
  return `Couldn't reach ${service}${where ? ` at ${where}` : ""}: ${reason}. Check its address in the console.`;
}
