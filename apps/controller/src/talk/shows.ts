import { z } from "zod";

const VoiceEngine = z.enum(["piper", "kokoro", "chatterbox", "tone"]);

/** A recurring character on a show. */
export const Character = z.object({
  name: z.string().min(1),
  /** Who they are and how they talk; goes into the script prompt. */
  description: z.string().default(""),
  /** Empty = choose from the language's voices. */
  voiceEngine: z.union([VoiceEngine, z.literal("")]).default(""),
  voice: z.string().default(""),
});
export type Character = z.infer<typeof Character>;

/**
 * A show template. Each episode is written fresh by the brain from this,
 * voiced by the voice sidecar, and padded to length with music.
 */
export const ShowTemplate = z.object({
  id: z.string().min(1).max(40).regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  /** call-in: listeners (invented by the brain) phone in. conversation: the cast talks through topics. */
  format: z.enum(["call-in", "conversation"]).default("call-in"),
  premise: z.string().default(""),
  durationMinutes: z.number().int().min(10).max(180).default(90),
  /** Calls (call-in) or topics (conversation) per episode. */
  segments: z.number().int().min(1).max(20).default(6),
  topics: z.array(z.string()).default([]),
  host: Character,
  /** The second voice: the resident expert or co-host. */
  guest: Character.nullable().default(null),
  /** Songs between segments, so a 90-minute show isn't 90 minutes of talk. */
  musicBreaks: z.boolean().default(true),
  /**
   * How many songs per break. null spreads enough songs to fill the show's
   * length; a number plays exactly that many, so talk-heavy shows stay
   * talk-heavy (and finish early; the channel carries on after).
   */
  songsPerBreak: z.number().int().min(0).max(10).nullable().default(null),
  /**
   * Kinds of voice the show wants from the voice library ("educational",
   * "science", "documentary"...). With Chatterbox, callers and any cast
   * member without a voice of their own get matching clips first.
   */
  voiceTags: z.array(z.string().min(1).max(40)).max(12).default([]),
  /** Speak the station language's "this is entertainment, not advice" line at the top and bottom. */
  disclaimer: z.boolean().default(true),
});
export type ShowTemplate = z.infer<typeof ShowTemplate>;

/** A weekly slot on the talk channel. */
export const TalkSlot = z.object({
  days: z.array(z.number().int().min(0).max(6)).default([0, 1, 2, 3, 4, 5, 6]),
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  showId: z.string(),
});
export type TalkSlot = z.infer<typeof TalkSlot>;

/**
 * The first show: an original late-night call-in advice show. Everything
 * in it is invented: the counsellor is a character, the callers are made up
 * by the brain for each episode, and it says so on air.
 */
export const CALL_IN_SHOW: ShowTemplate = {
  id: "talk-it-out",
  title: "Talk It Out",
  format: "call-in",
  premise:
    "A warm, funny late-night call-in show about the everyday tangles of life: crushes, break-ups, friendships, " +
    "family, flatmates and work. Callers share a dilemma; the host keeps it light and kind, and the resident " +
    "counsellor offers thoughtful, practical perspective.",
  durationMinutes: 90,
  segments: 6,
  topics: ["relationships", "dating", "friendship", "family", "flatmates", "work", "confidence"],
  host: {
    name: "Remy",
    description: "The host: quick, playful, big-hearted, never mocks a caller, good at drawing the story out.",
    voiceEngine: "",
    voice: "",
  },
  guest: {
    name: "June",
    description:
      "The resident counsellor, a fictional character: calm, wise, direct, a little dry. Gives general, practical " +
      "perspective, asks good questions, and suggests talking to a qualified professional when something is serious.",
    voiceEngine: "",
    voice: "",
  },
  musicBreaks: true,
  songsPerBreak: null,
  voiceTags: ["calm", "warm", "conversational"],
  disclaimer: true,
};
