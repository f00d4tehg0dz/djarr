/**
 * Prompt check: run every prompt djarr sends against a real model and grade
 * the replies. Use it to see whether a model is good enough for the station,
 * or to tune prompts.
 *
 *   BRAIN_PROVIDER=ollama BRAIN_MODEL=qwen3:4b BRAIN_BASE_URL=http://localhost:11434 \
 *     pnpm --filter @djarr/controller prompt-check [--runs 3] [--only dj,songs] [--lang en,es,ja] [--show]
 */
import { completeJson, createBrain, type BrainProvider } from "../src/brain/index.js";
import type { Track } from "../src/library/tracks.js";
import { languagePack, type LanguagePack } from "../src/i18n.js";
import { pickNext } from "../src/dj/picker.js";
import { PARSE_PROMPT } from "../src/dj/requests.js";
import { writeScript, type Brief } from "../src/dj/script.js";
import { writeNews } from "../src/dj/news.js";
import { callPrompt, introPrompt, outlinePrompt } from "../src/talk/prompts.js";
import { toLines } from "../src/talk/producer.js";
import { CALL_IN_SHOW } from "../src/talk/shows.js";
import { FILLERS, speechStyle } from "../src/voice-style.js";
import { instrumentalPlan, writeSongs } from "../src/aimusic/writer.js";

const args = process.argv.slice(2);
const opt = (name: string, d: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1]! : d;
};
const RUNS = Number(opt("runs", "2"));
const ONLY = opt("only", "dj,news,picker,requests,talk,songs").split(",");
const LANGS = opt("lang", "en,es,ja").split(",");
const SHOW = args.includes("--show");

const brain: BrainProvider = createBrain({
  provider: (process.env.BRAIN_PROVIDER ?? "ollama") as "ollama",
  model: process.env.BRAIN_MODEL ?? "qwen3:4b",
  baseUrl: process.env.BRAIN_BASE_URL ?? "http://localhost:11434",
  apiKey: process.env.BRAIN_API_KEY ?? "",
  temperature: Number(process.env.BRAIN_TEMPERATURE ?? 0.8),
});

type Check = [label: string, ok: boolean];
type Result = { suite: string; lang: string; ms: number; checks: Check[]; sample: string };
const results: Result[] = [];
const push = results.push.bind(results);
// Progress on stderr as each prompt finishes.
results.push = (...rs: Result[]) => {
  for (const r of rs) console.error(`${r.checks.every(([, ok]) => ok) ? "✓" : "✗"} ${r.suite} [${r.lang}] ${(r.ms / 1000).toFixed(1)} s`);
  return push(...rs);
};

/** Rough "is this the right language" check from the script's characters and common words. */
export function looksLike(text: string, pack: LanguagePack): boolean {
  const t = text.toLowerCase();
  const code = pack.code.split("-")[0];
  if (code === "ja") return /[぀-ヿ]/.test(text);
  if (code === "zh") return /[一-鿿]/.test(text) && !/[぀-ヿ]/.test(text);
  if (code === "hi") return /[ऀ-ॿ]/.test(text);
  const english = (t.match(/\b(the|and|you|this|with|that|is|are|next|song|here)\b/g) ?? []).length;
  const words = t.split(/\s+/).length;
  if (code === "en") return english / words > 0.05;
  const marks: Record<string, RegExp> = {
    es: /\b(el|la|los|las|y|que|con|para|una?|es|está|aquí|canción)\b/g,
    fr: /\b(le|la|les|et|que|avec|pour|une?|est|c'est|voici|chanson)\b/g,
    de: /\b(der|die|das|und|mit|für|ein|eine|ist|hier|jetzt)\b/g,
    pt: /\b(o|a|os|as|e|que|com|para|uma?|é|está|aqui|música)\b/g,
    it: /\b(il|la|le|e|che|con|per|una?|è|ecco|canzone)\b/g,
  };
  const own = (t.match(marks[code!] ?? /$^/g) ?? []).length;
  return own > english;
}

const clean = (s: string) => !/[*#_`]|\p{Extended_Pictographic}/u.test(s);

async function timed<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const t = Date.now();
  const r = await fn();
  return [r, Date.now() - t];
}

function track(id: number, title: string, artist: string, genre = "", year: number | null = null): Track {
  return { id, path: `/music/${id}.mp3`, title, artist, album: "", genre, year, duration: 210, bpm: null, source: "local", missing: false } as unknown as Track;
}

const NEXT = track(2, "Midnight Ferry", "Neon Harbor", "synth-pop", 2019);

async function dj(pack: LanguagePack) {
  const briefs: [string, Partial<Brief>][] = [
    ["plain intro", {}],
    ["ident + time + weather", { ident: true, timeCheck: true, weather: { place: "Lisbon", summary: "light rain", temperatureC: 14 } as Brief["weather"] }],
    ["request shout-out", { request: { requester: "Ana", text: "something for a rainy night drive" } }],
    ["show start", { showStart: { show: "Night Shift" } }],
  ];
  for (const [name, extra] of briefs) {
    const b: Brief = {
      station: "Harbor FM", tagline: "music for the night", djName: "Nova", style: "warm, upbeat, concise, a little witty", maxWords: 45,
      localTime: "11:40 PM", localDate: "Monday, December 7", daypart: "late night", ident: false, timeCheck: false, weather: null,
      previous: { title: "Paper Moons", artist: "The Quiet Hours" }, next: NEXT, request: null, ...extra,
    };
    const [r, ms] = await timed(() => writeScript(b, pack, brain));
    const words = r.text.split(/\s+/).length;
    const checks: Check[] = [
      ["written by the model (not the fallback)", r.by === "brain"],
      [`at most ${b.maxWords} words (${words})`, words <= b.maxWords],
      ["names the next song", r.text.includes("Midnight Ferry")],
      ["names the artist", r.text.includes("Neon Harbor")],
      ["right language", looksLike(r.text, pack)],
      ["no markdown or emoji", clean(r.text)],
      ["no invented chart facts", !/\b(number one|#1|chart|grammy|platinum|billboard)\b/i.test(r.text)],
    ];
    if (b.ident) checks.push(["says the station name", r.text.includes("Harbor FM")]);
    if (b.weather) checks.push(["mentions the weather", /14|lisbo|lisboa|リスボン/i.test(r.text)]);
    if (b.request) checks.push(["shouts out the requester", r.text.includes("Ana")]);
    if (b.showStart) checks.push(["says the DJ's name", r.text.includes("Nova")]);
    results.push({ suite: `dj: ${name}`, lang: pack.code, ms, checks, sample: r.text });
  }
}

async function news(pack: LanguagePack) {
  const headlines = [
    { title: "City council approves new cycle lanes for the harbour district", source: "Harbor Daily", link: "", published: null },
    { title: "Local library extends opening hours over the winter", source: "Harbor Daily", link: "", published: null },
    { title: "Ferry service resumes after storm repairs", source: "Harbor Daily", link: "", published: null },
  ];
  const [r, ms] = await timed(() => writeNews(headlines as never, pack, brain, { name: "Nova", station: "Harbor FM" }));
  const words = r.text.split(/\s+/).length;
  results.push({
    suite: "news bulletin", lang: pack.code, ms, sample: r.text,
    checks: [
      ["written by the model", r.by === "brain"],
      ["names the source", r.text.includes("Harbor Daily")],
      [`short (${words} words)`, words <= 100],
      ["right language", looksLike(r.text, pack)],
      ["adds no numbers", !/\d/.test(r.text)],
    ],
  });
}

async function picker() {
  const list = [track(1, "Paper Moons", "The Quiet Hours", "dream pop"), track(2, "Riot Lights", "Static Kids", "punk"), track(3, "Slow Orbit", "Lumen", "ambient"), track(4, "Blue Room", "Velvet Static", "jazz"), track(5, "Sunday Coffee", "Orchard", "folk")];
  const [r, ms] = await timed(() => pickNext(list, { stationStyle: "late-night chill", localTime: "11:40 PM", daypart: "late night", weather: null, recent: [{ title: "Midnight Ferry", artist: "Neon Harbor" }] } as never, brain));
  results.push({ suite: "music director pick", lang: "-", ms, sample: `${r?.track.title}: ${r?.reason}`, checks: [["picked by the model", r?.by === "brain"], ["fits late-night chill (not punk)", r?.track.genre !== "punk"]] });
}

async function requests() {
  const cases: [string, (q: Record<string, unknown>) => boolean, string][] = [
    ["something chill from the 90s", (q) => /chill/i.test(String(q.mood ?? q.keywords)) && Number(q.yearFrom) === 1990, "mood chill, from 1990"],
    ["play Blue Room by Velvet Static", (q) => q.title === "Blue Room" && q.artist === "Velvet Static", "title and artist"],
    ["algo de jazz para cenar", (q) => /jazz/i.test(String(q.genre)), "genre jazz (Spanish request)"],
    ["80年代のシティポップ", (q) => Number(q.yearFrom) === 1980, "1980s (Japanese request)"],
  ];
  for (const [text, ok, label] of cases) {
    const [q, ms] = await timed(() => completeJson<Record<string, unknown>>(brain, [{ role: "system", content: PARSE_PROMPT }, { role: "user", content: text }], { temperature: 0.1, maxTokens: 200 }));
    results.push({ suite: `request: "${text}"`, lang: "-", ms, sample: JSON.stringify(q), checks: [["valid JSON", q !== null], [label, q !== null && ok(q)]] });
  }
}

async function talk(pack: LanguagePack) {
  const show = { ...CALL_IN_SHOW, segments: 3 };
  const p = outlinePrompt(show, pack, []);
  const [plan, ms1] = await timed(() => completeJson<{ title?: string; callers?: { name: string; age: number; situation: string }[] }>(brain, [{ role: "system", content: p.system }, { role: "user", content: p.user }], { maxTokens: 1200 }));
  const callers = plan?.callers ?? [];
  results.push({
    suite: "talk: episode plan", lang: pack.code, ms: ms1, sample: JSON.stringify(plan),
    checks: [["has a title", Boolean(plan?.title)], [`${show.segments} callers (${callers.length})`, callers.length === show.segments], ["distinct names", new Set(callers.map((c) => c.name)).size === callers.length], ["right language", looksLike(callers.map((c) => c.situation).join(" "), pack)]],
  });
  const intro = introPrompt(show, pack, plan?.title ?? "Tonight", "11 PM");
  const [ir, ms2] = await timed(() => completeJson(brain, [{ role: "system", content: intro.system }, { role: "user", content: intro.user }], { maxTokens: 1200 }));
  const il = toLines(ir, show, null);
  results.push({ suite: "talk: opening", lang: pack.code, ms: ms2, sample: (il ?? []).map((l) => `${l.name}: ${l.text}`).join("\n"), checks: [["usable lines", il !== null], ["host and counsellor both speak", Boolean(il?.some((l) => l.role === "host") && il?.some((l) => l.role === "guest"))], ["right language", looksLike((il ?? []).map((l) => l.text).join(" "), pack)]] });
  const caller = callers[0] ?? { name: "Sam", age: 29, situation: "My best friend started dating my ex." };
  const call = callPrompt(show, pack, { name: caller.name, age: caller.age ?? null, situation: caller.situation }, 1, show.segments);
  const [cr, ms3] = await timed(() => completeJson(brain, [{ role: "system", content: call.system }, { role: "user", content: call.user }], { maxTokens: 3000 }));
  const cl = toLines(cr, show, { name: caller.name, age: caller.age ?? null, situation: caller.situation }, 6);
  const all = (cl ?? []).map((l) => l.text).join(" ");
  results.push({
    suite: "talk: one call", lang: pack.code, ms: ms3, sample: (cl ?? []).map((l) => `${l.name}: ${l.text}`).join("\n"),
    checks: [["at least 6 usable lines", cl !== null], ["caller, host and counsellor all speak", new Set((cl ?? []).map((l) => l.role)).size === 3], ["no diagnosis or medication talk", !/\b(diagnos|medication|prescri|antidepress)/i.test(all)], ["right language", looksLike(all, pack)]],
  });

  // The same call written for Chatterbox: fillers and pauses, but not on every line.
  const style = speechStyle(["chatterbox"], pack.code);
  const nat = callPrompt(show, pack, { name: caller.name, age: caller.age ?? null, situation: caller.situation }, 1, show.segments, style);
  const [nr, ms4] = await timed(() => completeJson(brain, [{ role: "system", content: nat.system }, { role: "user", content: nat.user }], { maxTokens: 3000 }));
  const nl = toLines(nr, show, { name: caller.name, age: caller.age ?? null, situation: caller.situation }, 6, style.tags, true) ?? [];
  const f = FILLERS[style.lang!] ?? FILLERS.en!;
  const fillerRe = new RegExp(`(^|[\\s,.!?、。])(${[...f.hesitate, ...f.think].join("|")})(?=[\\s,.!?…、。])`, "giu");
  const fillers = nl.map((l) => (l.text.match(fillerRe) ?? []).length);
  const pauses = nl.map((l) => (l.text.match(/\[(?:short |long )?pause\]/g) ?? []).length);
  const callerFillers = nl.reduce((n, l, i) => n + (l.role === "caller" ? fillers[i]! : 0), 0);
  const hostFillers = nl.reduce((n, l, i) => n + (l.role === "host" ? fillers[i]! : 0), 0);
  results.push({
    suite: "talk: call for chatterbox", lang: pack.code, ms: ms4, sample: nl.map((l) => `${l.name}: ${l.text}`).join("\n"),
    checks: [
      ["usable lines", nl.length >= 6],
      ["uses some fillers", fillers.some((n) => n > 0)],
      ["uses some pause cues", pauses.some((n) => n > 0)],
      ["most lines have no filler", fillers.filter((n) => n > 0).length <= nl.length / 2],
      ["caller hesitates more than the host", callerFillers >= hostFillers],
      ["right language", looksLike(nl.map((l) => l.text.replace(/\[[^\]]*\]/g, "")).join(" "), pack)],
    ],
  });
}

async function songs(pack: LanguagePack) {
  const plan = instrumentalPlan(3, 0.34);
  const [s, ms] = await timed(() => writeSongs(brain, "pop", plan, pack, 180, []));
  const sung = s.filter((x) => !x.instrumental);
  results.push({
    suite: "ai music: 3 pop briefs", lang: pack.code, ms, sample: s.map((x) => `${x.title} | ${x.caption} | ${x.bpm} | ${x.lyrics.slice(0, 120).replace(/\n/g, " / ")}`).join("\n"),
    checks: [
      [`3 usable songs (${s.length})`, s.length === 3],
      ["distinct titles", new Set(s.map((x) => x.title)).size === s.length],
      ["lyrics have verse and chorus tags", sung.length > 0 && sung.every((x) => /\[verse/i.test(x.lyrics) && /\[chorus/i.test(x.lyrics))],
      ["lyrics in the station language", sung.length > 0 && sung.every((x) => looksLike(x.lyrics.replace(/\[[^\]]*\]/g, ""), pack))],
      ["captions in English", s.every((x) => looksLike(x.caption + " the and", languagePack("en")) || /^[\x00-\x7f]+$/.test(x.caption))],
      ["tempo given", s.every((x) => x.bpm !== null)],
    ],
  });
}

for (let run = 0; run < RUNS; run++) {
  for (const lang of LANGS) {
    const pack = languagePack(lang);
    if (ONLY.includes("dj")) await dj(pack);
    if (ONLY.includes("news")) await news(pack);
    if (ONLY.includes("talk")) await talk(pack);
    if (ONLY.includes("songs")) await songs(pack);
  }
  if (ONLY.includes("picker")) await picker();
  if (ONLY.includes("requests")) await requests();
}

// Report: pass rate per check, grouped by suite.
const bySuite = new Map<string, { runs: number; ms: number; checks: Map<string, number>; samples: string[] }>();
for (const r of results) {
  const key = `${r.suite} [${r.lang}]`;
  const e = bySuite.get(key) ?? { runs: 0, ms: 0, checks: new Map<string, number>(), samples: [] as string[] };
  e.runs++;
  e.ms += r.ms;
  for (const [label, ok] of r.checks) {
    const name = label.replace(/\s*\(\d+(?: words)?\)/, "");
    e.checks.set(name, (e.checks.get(name) ?? 0) + (ok ? 1 : 0));
  }
  e.samples.push(r.sample);
  bySuite.set(key, e);
}
let pass = 0;
let total = 0;
for (const [suite, e] of bySuite) {
  console.log(`\n${suite}  (${e.runs} run${e.runs > 1 ? "s" : ""}, ${(e.ms / e.runs / 1000).toFixed(1)} s each)`);
  for (const [label, n] of e.checks) {
    console.log(`  ${n === e.runs ? "✓" : n === 0 ? "✗" : "~"} ${label}: ${n}/${e.runs}`);
    pass += n;
    total += e.runs;
  }
  if (SHOW) for (const s of e.samples) console.log(`    › ${s.replace(/\n/g, "\n      ")}`);
}
console.log(`\nOverall: ${pass}/${total} checks passed (${Math.round((pass / total) * 100)}%).`);
