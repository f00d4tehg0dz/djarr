import type { Persona, Settings, Slot } from "../settings.js";

/** Who is on air right now, with everything the DJ loop needs from them. */
export interface OnAir {
  /** "default" for the station's own DJ. */
  personaId: string;
  name: string;
  style: string;
  /** What listeners read about this DJ: their bio, or their style when there is none. */
  bio: string;
  voice: Settings["voice"];
  talkEvery: number;
  genres: string[];
  /** Name of the show in this slot, if any. */
  show: string | null;
  /** Identifies the slot occurrence, so a handover happens once per show. */
  slotKey: string;
}

const DAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Day of week (0 = Sunday) and minute of day in a timezone. */
export function localWeekMinute(now: Date, timezone: string): { day: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
    timeZone: timezone,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "0";
  return { day: DAY[get("weekday")] ?? 0, minute: Number(get("hour")) * 60 + Number(get("minute")) };
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h! * 60 + m!;
}

/**
 * Does the slot cover this moment? A slot that ends before it starts runs
 * past midnight: "Fri 22:00-02:00" also covers Saturday until 02:00.
 * Returns the day the slot started on, or null.
 */
export function slotCovers(slot: Slot, day: number, minute: number): number | null {
  const start = toMinutes(slot.start);
  const end = toMinutes(slot.end);
  if (start === end) return slot.days.includes(day) ? day : null; // all day
  if (start < end) return slot.days.includes(day) && minute >= start && minute < end ? day : null;
  if (slot.days.includes(day) && minute >= start) return day;
  const yesterday = (day + 6) % 7;
  if (slot.days.includes(yesterday) && minute < end) return yesterday;
  return null;
}

/** The first matching slot wins, so put specific shows above general ones. */
export function whoIsOnAir(s: Settings, now: Date): OnAir {
  const { day, minute } = localWeekMinute(now, s.station.timezone);
  const personas = new Map<string, Persona>(s.personas.map((p) => [p.id, p]));
  for (const [i, slot] of s.schedule.entries()) {
    const startedOn = slotCovers(slot, day, minute);
    const p = startedOn === null ? undefined : personas.get(slot.personaId);
    if (!p) continue;
    return {
      personaId: p.id,
      name: p.name,
      style: p.style,
      bio: p.bio || p.style,
      voice: {
        engine: p.voiceEngine || s.voice.engine,
        voice: p.voiceEngine || p.voice ? p.voice : s.voice.voice,
        speed: s.voice.speed,
        delivery: s.voice.delivery,
      },
      talkEvery: p.talkEvery || s.dj.talkEvery,
      genres: p.genres,
      show: slot.show || null,
      slotKey: `${i}:${startedOn}:${slot.start}:${p.id}`,
    };
  }
  return {
    personaId: "default",
    name: s.dj.name,
    style: s.dj.style,
    bio: s.dj.bio || s.dj.style,
    voice: s.voice,
    talkEvery: s.dj.talkEvery,
    genres: [],
    show: null,
    slotKey: "default",
  };
}

/** Prefer tracks in the persona's genres, if there are enough to keep rotation fresh. */
export function preferGenres<T extends { genre: string }>(tracks: T[], genres: string[], minimum = 3): T[] {
  if (!genres.length) return tracks;
  const wanted = genres.map((g) => g.toLowerCase().trim()).filter(Boolean);
  const matching = tracks.filter((t) => {
    const g = t.genre.toLowerCase();
    return wanted.some((w) => g.includes(w));
  });
  return matching.length >= minimum ? matching : tracks;
}
