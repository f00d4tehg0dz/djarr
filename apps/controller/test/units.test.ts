import { describe, expect, it } from "vitest";
import { createBrain, extractJson } from "../src/brain/index.js";
import { availableLanguages, languagePack, fill } from "../src/i18n.js";
import { keywordQuery, searchTracks } from "../src/library/search.js";
import { guessFromFilename } from "../src/library/scan.js";
import type { Track } from "../src/library/tracks.js";
import { sanitizeScript, templateScript, type Brief } from "../src/dj/script.js";
import { pickNext } from "../src/dj/picker.js";
import { chooseVoice } from "../src/voice.js";
import { annotate } from "../src/playout.js";
import { openDb } from "../src/db.js";
import { SettingsStore } from "../src/settings.js";
import { daypart } from "../src/dj/context.js";

const t = (id: number, title: string, artist: string, extra: Partial<Track> = {}): Track => ({
  id, path: `/music/${id}.mp3`, title, artist, album: "", genre: "", year: null, duration: 200, bpm: null, ...extra,
});

const library = [
  t(1, "Blue Monday", "New Order", { genre: "synth-pop", year: 1983 }),
  t(2, "Teardrop", "Massive Attack", { genre: "trip hop", year: 1998 }),
  t(3, "Clair de Lune", "Debussy", { genre: "classical", year: 1905 }),
  t(4, "Bizarre Love Triangle", "New Order", { genre: "synth-pop", year: 1986 }),
];

describe("extractJson", () => {
  it("reads plain, fenced and <think>-prefixed JSON", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('Sure!\n```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(extractJson('<think>hmm {no}</think>{"a":3}')).toEqual({ a: 3 });
    expect(extractJson("no json here")).toBeNull();
  });
});

describe("brain providers", () => {
  const capture = () => {
    const calls: { url: string; body: any; headers: any }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)), headers: init.headers });
      const reply: Record<string, unknown> = {
        "/api/chat": { message: { content: "ollama says hi" } },
        "/chat/completions": { choices: [{ message: { content: "openai says hi" } }] },
        "/v1/messages": { content: [{ type: "text", text: "anthropic says hi" }] },
        ":generateContent": { candidates: [{ content: { parts: [{ text: "gemini says hi" }] } }] },
      };
      const key = Object.keys(reply).find((k) => url.endsWith(k))!;
      return new Response(JSON.stringify(reply[key]), { status: 200 });
    }) as typeof fetch;
    return { calls, fetchImpl };
  };
  const base = { model: "m", apiKey: "k", temperature: 0.5 };
  const msgs = [
    { role: "system" as const, content: "be a dj" },
    { role: "user" as const, content: "hello" },
  ];

  it("ollama sends JSON mode and disables thinking", async () => {
    const { calls, fetchImpl } = capture();
    const out = await createBrain({ ...base, provider: "ollama", baseUrl: "http://o:11434/" }, fetchImpl).complete(msgs, { json: true });
    expect(out).toBe("ollama says hi");
    expect(calls[0]!.url).toBe("http://o:11434/api/chat");
    expect(calls[0]!.body).toMatchObject({ model: "m", format: "json", think: false, stream: true });
  });

  it("ollama joins a streamed reply", async () => {
    const lines = ['{"message":{"content":"night "}}', '{"message":{"content":"owl"}}', '{"done":true}'];
    const fetchImpl = (async () => new Response(lines.join("\n") + "\n", { status: 200 })) as unknown as typeof fetch;
    const out = await createBrain({ ...base, provider: "ollama", baseUrl: "http://o:11434" }, fetchImpl).complete(msgs);
    expect(out).toBe("night owl");
  });

  it("openai-compatible uses bearer auth and json_object", async () => {
    const { calls, fetchImpl } = capture();
    const out = await createBrain({ ...base, provider: "openai", baseUrl: "http://lm:1234/v1" }, fetchImpl).complete(msgs, { json: true });
    expect(out).toBe("openai says hi");
    expect(calls[0]!.headers.authorization).toBe("Bearer k");
    expect(calls[0]!.body.response_format).toEqual({ type: "json_object" });
  });

  it("anthropic moves the system prompt out of messages", async () => {
    const { calls, fetchImpl } = capture();
    const out = await createBrain({ ...base, provider: "anthropic", baseUrl: "" }, fetchImpl).complete(msgs);
    expect(out).toBe("anthropic says hi");
    expect(calls[0]!.body.system).toBe("be a dj");
    expect(calls[0]!.body.messages).toEqual([{ role: "user", content: "hello" }]);
  });

  it("anthropic keeps temperature for older models only", async () => {
    const { calls, fetchImpl } = capture();
    await createBrain({ ...base, provider: "anthropic", baseUrl: "", model: "claude-3-5-haiku-latest" }, fetchImpl).complete(msgs, { maxTokens: 100 });
    expect(calls[0]!.body.temperature).toBeDefined();
    expect(calls[0]!.body.max_tokens).toBe(100);
    expect(calls[0]!.body.output_config).toBeUndefined();
  });

  it("anthropic leaves sampling out for thinking models and skips thinking blocks", async () => {
    const calls: any[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      calls.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "on air" }], stop_reason: "end_turn" }), { status: 200 });
    }) as unknown as typeof fetch;
    const out = await createBrain({ ...base, provider: "anthropic", baseUrl: "", model: "claude-opus-5-5" }, fetchImpl).complete(msgs, { maxTokens: 20 });
    expect(out).toBe("on air");
    expect(calls[0].temperature).toBeUndefined();
    expect(calls[0].max_tokens).toBeGreaterThan(1000);
    expect(calls[0].output_config).toEqual({ effort: "low" });
  });

  it("anthropic retries without temperature when a model refuses it", async () => {
    const calls: any[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push(body);
      if ("temperature" in body) {
        return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "temperature is not supported for this model" } }), { status: 400 });
      }
      return new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const out = await createBrain({ ...base, provider: "anthropic", baseUrl: "", model: "claude-new-thing" }, fetchImpl).complete(msgs);
    expect(out).toBe("ok");
    expect(calls).toHaveLength(2);
  });

  it("anthropic errors read like a sentence", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }), { status: 401 })) as unknown as typeof fetch;
    await expect(createBrain({ ...base, provider: "anthropic", baseUrl: "" }, fetchImpl).complete(msgs)).rejects.toThrow(
      "Anthropic answered 401: invalid x-api-key Check the API key.",
    );
  });

  it("openai-compatible retries reasoning models without temperature", async () => {
    const calls: any[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push(body);
      if ("temperature" in body || "max_tokens" in body) {
        return new Response(JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens'. temperature unsupported" } }), { status: 400 });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: "fine" } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const out = await createBrain({ ...base, provider: "openai", baseUrl: "http://x/v1" }, fetchImpl).complete(msgs, { maxTokens: 50 });
    expect(out).toBe("fine");
    expect(calls[1]).toMatchObject({ max_completion_tokens: 50 });
    expect(calls[1].temperature).toBeUndefined();
  });

  it("gemini maps roles and system instruction", async () => {
    const { calls, fetchImpl } = capture();
    const out = await createBrain({ ...base, provider: "gemini", baseUrl: "" }, fetchImpl).complete(msgs, { json: true });
    expect(out).toBe("gemini says hi");
    expect(calls[0]!.body.systemInstruction.parts[0].text).toBe("be a dj");
    expect(calls[0]!.body.generationConfig.responseMimeType).toBe("application/json");
  });

  it("the hosted brain is a stub that refuses", async () => {
    await expect(createBrain({ ...base, provider: "hosted", baseUrl: "" }).complete(msgs)).rejects.toThrow(/not available/);
  });
});

describe("requests search", () => {
  it("understands 'title by artist'", () => {
    const q = keywordQuery("Teardrop by Massive Attack");
    expect(searchTracks(library, q)[0]!.track.id).toBe(2);
  });
  it("understands decades", () => {
    const q = keywordQuery("some synth-pop from the 80s");
    expect(q.yearFrom).toBe(1980);
    const ids = searchTracks(library, q).map((m) => m.track.id);
    expect(ids).toContain(1);
    expect(ids).not.toContain(3);
  });
  it("ignores accents and case", () => {
    expect(searchTracks(library, { artist: "debussý" })[0]!.track.id).toBe(3);
  });
  it("returns nothing for nonsense", () => {
    expect(searchTracks(library, keywordQuery("zzzz qqqq"))).toEqual([]);
  });
});

describe("filenames", () => {
  it("splits 'Artist - Title'", () => {
    expect(guessFromFilename("/m/01 - Air - La Femme d'Argent.flac")).toEqual({ artist: "Air", title: "La Femme d'Argent" });
  });
});

describe("language packs", () => {
  it("falls back from region to base language and to English", () => {
    expect(languagePack("pt").code).toBe("pt-br");
    expect(languagePack("es-MX").code).toBe("es");
    expect(languagePack("xx").code).toBe("en");
  });
  it("every pack has every phrase, with the same placeholders as English", () => {
    const en = languagePack("en").phrases as Record<string, string>;
    const holes = (t: string) => [...t.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const { code } of availableLanguages()) {
      const p = languagePack(code).phrases as Record<string, string>;
      for (const [key, text] of Object.entries(en)) {
        expect(p[key], `${code}.${key}`).toBeTruthy();
        expect(holes(p[key]!), `${code}.${key}`).toEqual(holes(text));
      }
    }
  });
  it("fills templates", () => {
    expect(fill(languagePack("es").phrases.intro, { title: "Teardrop", artist: "Massive Attack" })).toBe(
      "Ahora suena Teardrop, de Massive Attack.",
    );
  });
});

describe("voices", () => {
  const voice = { engine: "kokoro" as const, voice: "", speed: 1 };
  it("uses the pack's kokoro voice when it has one", () => {
    expect(chooseVoice(voice, languagePack("ja"))).toEqual({ engine: "kokoro", voice: "jf_alpha", lang: "ja" });
  });
  it("falls back to piper when kokoro does not speak the language", () => {
    expect(chooseVoice(voice, languagePack("de"))).toMatchObject({ engine: "piper", voice: "de_DE-thorsten-medium" });
  });
  it("gives chatterbox the language's kokoro voice to copy, or kokoro's english one", () => {
    expect(chooseVoice({ ...voice, engine: "chatterbox" }, languagePack("ja"))).toEqual({ engine: "chatterbox", voice: "jf_alpha", lang: "ja" });
    expect(chooseVoice({ ...voice, engine: "chatterbox" }, languagePack("de"))).toEqual({ engine: "chatterbox", voice: "af_heart", lang: "de" });
    expect(chooseVoice({ ...voice, engine: "chatterbox", voice: "me" }, languagePack("de"))).toMatchObject({ voice: "me" });
  });
  it("respects 'none'", () => {
    expect(chooseVoice({ ...voice, engine: "none" }, languagePack("en"))).toBeNull();
  });
});

describe("scripts", () => {
  it("strips things TTS would read badly", () => {
    expect(sanitizeScript('"*laughs* Hey! 🎶 That was **great** [jingle]"', 50)).toBe("Hey! That was great");
  });
  it("caps length on a sentence boundary", () => {
    const long = Array.from({ length: 40 }, (_, i) => `Sentence ${i}.`).join(" ");
    const out = sanitizeScript(long, 10);
    expect(out.split(" ").length).toBeLessThanOrEqual(14);
    expect(out.endsWith(".")).toBe(true);
  });
  it("builds a template break in the station language", () => {
    const brief: Brief = {
      station: "Radio Uno", tagline: "", djName: "Nova", style: "", maxWords: 60,
      localTime: "9:00", localDate: "", daypart: "morning", ident: true, timeCheck: true, weather: null,
      previous: { title: "Teardrop", artist: "Massive Attack" },
      next: { title: "Blue Monday", artist: "New Order", album: "", genre: "", year: null },
      request: { requester: "Ana", text: "algo de los 80" },
    };
    expect(templateScript(brief, languagePack("es"))).toBe(
      "Eso fue Teardrop, de Massive Attack. Estás escuchando Radio Uno. Son las 9:00. Esta va para Ana, que la pidió. Ahora suena Blue Monday, de New Order.",
    );
  });
});

describe("picker", () => {
  const ctx = { localTime: "9:00", daypart: "morning", weather: null, recent: [], stationStyle: "" };
  it("uses the brain's choice", async () => {
    const brain = { id: "fake", complete: async () => '{"pick": 1, "reason": "fits"}' };
    const pick = await pickNext(library, ctx, brain, () => 0.5);
    expect(pick?.by).toBe("brain");
  });
  it("falls back to rotation when the brain fails or answers nonsense", async () => {
    const broken = { id: "fake", complete: async () => '{"pick": 99}' };
    expect((await pickNext(library, ctx, broken))?.by).toBe("rotation");
    const down = { id: "fake", complete: async () => { throw new Error("down"); } };
    expect((await pickNext(library, ctx, down))?.by).toBe("rotation");
  });
});

describe("misc", () => {
  it("escapes annotate values", () => {
    expect(annotate({ path: "/a.wav", meta: { title: 'Say "hi"' } })).toBe('annotate:title="Say \\"hi\\"":/a.wav');
  });
  it("maps hours to dayparts", () => {
    expect([3, 8, 12, 16, 20, 23].map(daypart)).toEqual(["overnight", "morning", "midday", "afternoon", "evening", "late night"]);
  });
  it("persists settings and rejects bad values", () => {
    const db = openDb(":memory:");
    const store = new SettingsStore(db, { station: { name: "Test FM" } });
    expect(store.get().station.name).toBe("Test FM");
    store.update({ dj: { talkEvery: 3 } });
    expect(new SettingsStore(db).get().dj.talkEvery).toBe(3);
    expect(() => store.update({ dj: { talkEvery: 0 } })).toThrow();
    store.update({ brain: { apiKey: "secret" } });
    expect(store.redacted().brain.apiKey).toBe("********");
  });
});
