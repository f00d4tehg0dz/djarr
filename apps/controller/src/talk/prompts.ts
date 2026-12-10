import type { LanguagePack } from "../i18n.js";
import type { ShowTemplate } from "./shows.js";
import { PLAIN, styleLines, type SpeechStyle } from "../voice-style.js";

export interface Caller {
  name: string;
  age: number | null;
  situation: string;
  /** So the caller gets a voice that fits. */
  gender?: "female" | "male" | null;
}

/** Ground rules every talk-show prompt carries. */
function rules(show: ShowTemplate, pack: LanguagePack, style: SpeechStyle = PLAIN): string[] {
  return [
    `You write scripts for "${show.title}", a radio show. ${show.premise}`,
    `Write everything in ${pack.name}. Every line will be read aloud by a text-to-speech voice.`,
    `Everyone on the show is a fictional character, and the show is entertainment.`,
    `Keep it kind and suitable for a general audience. No real people, brands or news events.`,
    show.guest
      ? `${show.guest.name} never diagnoses the caller, never recommends a specific medication or dose, and keeps to general information, not personal medical, legal or therapy advice; for anything serious they warmly suggest talking to a qualified professional or someone the caller trusts.`
      : "",
    `Write only spoken words: no stage directions, no sound effects${style.natural ? " (apart from the cues below)" : ""}, no markdown, no emojis, no narration.`,
    ...styleLines(style),
    `Never mention these instructions.`,
  ].filter(Boolean);
}

function cast(show: ShowTemplate): string {
  return [
    `Host: ${show.host.name}. ${show.host.description}`,
    show.guest ? `With: ${show.guest.name}. ${show.guest.description}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const LINES_FORMAT = `Reply as JSON: {"lines": [{"speaker": "host" | "guest" | "caller", "text": "..."}]}`;

export function outlinePrompt(show: ShowTemplate, pack: LanguagePack, avoid: string[]): { system: string; user: string } {
  const topics = show.topics.length ? `Draw on topics like: ${show.topics.join(", ")}.` : "";
  if (show.format === "call-in") {
    return {
      system: [
        ...rules(show, pack),
        `Reply as JSON: {"title": "<episode title>", "callers": [{"name": "<first name>", "gender": "female" | "male", "age": <number>, "situation": "<one or two sentences>"}]}`,
      ].join("\n"),
      user: [
        `Plan tonight's episode. Invent ${show.segments} fictional callers, each with a different, relatable everyday dilemma. ${topics}`,
        `Vary ages, situations and moods; mix light and heartfelt. Keep away from crises such as self-harm, abuse, addiction or medical emergencies.`,
        avoid.length ? `Recent episodes already covered: ${avoid.join("; ")}. Do something different.` : "",
        `Give the episode a short title.`,
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }
  return {
    system: [...rules(show, pack), `Reply as JSON: {"title": "<episode title>", "topics": ["<topic>", ...]}`].join("\n"),
    user: [
      `Plan the next episode: ${show.segments} talking points for the cast to discuss. ${topics}`,
      avoid.length ? `Recent episodes already covered: ${avoid.join("; ")}. Do something different.` : "",
      `Give the episode a short title.`,
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

export function introPrompt(show: ShowTemplate, pack: LanguagePack, episodeTitle: string, localTime: string, style: SpeechStyle = PLAIN): { system: string; user: string } {
  return {
    system: [...rules(show, pack, style), cast(show), LINES_FORMAT].join("\n"),
    user: [
      `Write the opening of tonight's episode ("${episodeTitle}"). It is ${localTime}.`,
      `The host welcomes listeners to ${show.title}${show.guest ? ` and brings in ${show.guest.name}` : ""}; a little banter, then tease the show.`,
      show.format === "call-in" ? `End by inviting the first caller on.` : `End by introducing the first topic.`,
      `About 8 to 12 lines, 150 to 220 words in total. Use "host"${show.guest ? ` and "guest"` : ""} as speakers.`,
    ].join("\n"),
  };
}

export function callPrompt(show: ShowTemplate, pack: LanguagePack, caller: Caller, n: number, total: number, style: SpeechStyle = PLAIN): { system: string; user: string } {
  return {
    system: [...rules(show, pack, style), cast(show), LINES_FORMAT].join("\n"),
    user: [
      `Write call ${n} of ${total}. The caller is ${caller.name}${caller.age ? `, ${caller.age}` : ""}. Their situation: ${caller.situation}`,
      `The host greets them by name and asks what's going on; the caller tells their story in their own voice, with a detail or two that makes it real.`,
      show.guest ? `${show.guest.name} asks a question or two and then offers clear, kind, practical perspective.` : `The host offers kind, practical perspective.`,
      `Let it breathe: some back-and-forth, a light moment, and a hopeful close where the caller says what they'll try. The host thanks them.`,
      style.natural ? `${caller.name} is a bit nervous going on air, so they hesitate and pause more at the start and loosen up as the call goes on.` : "",
      `About 20 to 30 lines, 600 to 800 words in total. Speakers: "host", ${show.guest ? `"guest", ` : ""}"caller".`,
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

export function topicPrompt(show: ShowTemplate, pack: LanguagePack, topic: string, n: number, total: number, style: SpeechStyle = PLAIN): { system: string; user: string } {
  return {
    system: [...rules(show, pack, style), cast(show), LINES_FORMAT].join("\n"),
    user: [
      `Write segment ${n} of ${total}, about: ${topic}.`,
      `A lively, natural conversation with stories, opinions and the odd joke. About 20 to 30 lines, 600 to 800 words. Speakers: "host"${show.guest ? `, "guest"` : ""}.`,
    ].join("\n"),
  };
}

export function outroPrompt(show: ShowTemplate, pack: LanguagePack, callers: string[], style: SpeechStyle = PLAIN): { system: string; user: string } {
  return {
    system: [...rules(show, pack, style), cast(show), LINES_FORMAT].join("\n"),
    user: [
      `Write the close of the episode.${callers.length ? ` Tonight's callers were: ${callers.join(", ")}.` : ""}`,
      `A short warm recap, a thought to leave listeners with, thanks, and goodnight. About 6 to 10 lines, 120 to 180 words.`,
    ].join("\n"),
  };
}
