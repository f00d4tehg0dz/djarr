import { describe, expect, it } from "vitest";
import { languagePack } from "../src/i18n.js";
import { Casting } from "../src/talk/producer.js";
import { CALL_IN_SHOW } from "../src/talk/shows.js";
import { presetsFor, SHOW_PRESETS } from "../src/talk/templates.js";
import { clipScore, rankClips, type LibraryClip } from "../src/voice-library.js";
import { VoiceClient } from "../src/voice.js";

// A slice of the Voice Creator catalog as the voice service lists it once imported.
const LIBRARY: LibraryClip[] = [
  { id: "vc-rin", name: "Rin", role: "Tsundere anime girl", lang: "en", gender: "female", tags: ["character-voice", "anime"] },
  { id: "vc-oliver", name: "Oliver", role: "Science explainer", lang: "en", gender: "male", tags: ["educational", "narration", "clear"] },
  { id: "vc-eleanor", name: "Eleanor", role: "Storytelling history professor", lang: "en", gender: "female", tags: ["educational", "teacher", "warm"] },
  { id: "vc-arjun", name: "Arjun", role: "Indian tech explainer", lang: "en", gender: "male", tags: ["educational", "clear"] },
  { id: "vc-linda", name: "Linda", role: "Patient math teacher", lang: "en", gender: "female", tags: ["educational", "teacher", "calm"] },
  { id: "vcc-es-chica", name: "Chica (Spanish)", lang: "es", gender: "female", tags: ["educational", "energetic"] },
  { id: "my-own-clip", name: "My Own Clip" },
];

const chatterbox = { engine: "chatterbox" as const, voice: "", speed: 1, delivery: "natural" as const };
const science = SHOW_PRESETS.find((p) => p.show.id === "kitchen-table-science")!;

describe("voice library tags", () => {
  it("scores tags, and words in the role", () => {
    const oliver = LIBRARY[1]!;
    expect(clipScore(oliver, ["educational"])).toBe(2);
    expect(clipScore(oliver, ["science"])).toBe(1);
    expect(clipScore(oliver, ["Science", "educational", "explainer"])).toBe(4);
    expect(clipScore(oliver, ["anime"])).toBe(0);
    expect(clipScore(LIBRARY[6]!, ["educational"])).toBe(0);
  });

  it("ranks matching clips best first, and only in the station's language", () => {
    const ranked = rankClips(LIBRARY, ["science", "educational", "explainer"], "en").map((c) => c.id);
    expect(ranked[0]).toBe("vc-oliver");
    expect(ranked).not.toContain("vc-rin");
    expect(ranked).not.toContain("my-own-clip");
    expect(ranked).not.toContain("vcc-es-chica");
    expect(rankClips(LIBRARY, ["educational"], "es").map((c) => c.id)).toEqual(["vcc-es-chica"]);
    // Your own clips have no language noted, so they're in for any station.
    expect(rankClips([{ id: "mine", tags: ["educational"] }], ["educational"], "ja")[0]!.id).toBe("mine");
  });

  it("casts a science show's callers from the educational voices first", () => {
    const show = { ...science.show, host: { ...science.show.host, voiceEngine: "chatterbox" as const, voice: "bm_lewis" } };
    const casting = new Casting(show, chatterbox, languagePack("en"), () => 0, LIBRARY);
    // The guest (a physicist with no voice set) gets the best-matching clip of the other gender.
    expect(casting.guestVoice.voice).toBe("vc-eleanor");
    casting.castCallers([{ gender: "male" }, { gender: "female" }, { gender: "male" }, { gender: "female" }, { gender: "male" }]);
    const voices = [0, 1, 2, 3, 4].map((i) => casting.for({ role: "caller", name: "x", text: "" }, i).choice.voice);
    expect(voices.slice(0, 3).sort()).toEqual(["vc-arjun", "vc-linda", "vc-oliver"].sort());
    // Out of matching voices: back to the usual pool, never the anime girl or a Spanish voice on an English station.
    expect(voices[3]).toMatch(/^[ab]f_/);
    expect(voices[4]).toMatch(/^[ab]m_/);
    expect(voices).not.toContain("vcc-es-chica");
    expect(voices).not.toContain("vc-rin");
    expect(voices).not.toContain("vc-eleanor");
  });

  it("leaves casting alone for shows with no tags, or engines other than chatterbox", () => {
    const untagged = new Casting({ ...CALL_IN_SHOW, voiceTags: [] }, chatterbox, languagePack("en"), () => 0, LIBRARY);
    untagged.castCallers([{ gender: "female" }, { gender: "male" }]);
    expect(untagged.for({ role: "caller", name: "x", text: "" }, 0).choice.voice).toMatch(/^[ab]f_/);
    const kokoro = new Casting(science.show, { ...chatterbox, engine: "kokoro" }, languagePack("en"), () => 0, LIBRARY);
    kokoro.castCallers([{ gender: "male" }]);
    expect(kokoro.for({ role: "caller", name: "x", text: "" }, 0).choice.voice).not.toMatch(/^vc/);
  });

  it("never puts a voice from another language in the gallery", () => {
    for (const p of presetsFor("chatterbox", "en", LIBRARY)) {
      expect(p.show.host.voice).not.toMatch(/^vcc-es/);
      expect(p.show.guest?.voice ?? "").not.toMatch(/^vcc-es/);
    }
  });

  it("gives gallery shows matching clips when they're installed", () => {
    const sci = presetsFor("chatterbox", "en", LIBRARY).find((p) => p.show.id === "kitchen-table-science")!;
    expect(sci.show.host.voice).toBe("vc-oliver");
    expect(sci.show.guest!.voice).toBe("vc-eleanor");
    // Nothing imported: the Kokoro-based recommendations stay.
    const plain = presetsFor("chatterbox", "en").find((p) => p.show.id === "kitchen-table-science")!;
    expect(plain.show.host.voice).toBe(science.voices.host);
    // Kokoro can't use clips.
    expect(presetsFor("kokoro", "en", LIBRARY).find((p) => p.show.id === "kitchen-table-science")!.show.host.voice).toBe(science.voices.host);
  });

  it("reads the library from the voice service, and shrugs if it's away", async () => {
    const ok = new VoiceClient("http://voice", "/tmp", (async () => new Response(JSON.stringify({ clips: LIBRARY }))) as typeof fetch);
    expect((await ok.libraryClips()).length).toBe(LIBRARY.length);
    const down = new VoiceClient("http://voice", "/tmp", (async () => {
      throw new Error("refused");
    }) as typeof fetch);
    expect(await down.libraryClips()).toEqual([]);
  });
});
