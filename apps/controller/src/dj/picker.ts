import { completeJson, type BrainProvider } from "../brain/index.js";
import type { Track } from "../library/tracks.js";

export interface PickContext {
  localTime: string;
  daypart: string;
  weather: string | null;
  recent: { title: string; artist: string }[];
  stationStyle: string;
}

export interface Pick {
  track: Track;
  reason: string;
  by: "brain" | "rotation";
}

export function shuffle<T>(items: T[], random: () => number = Math.random): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

function line(t: Track, i: number): string {
  const extra = [t.genre, t.year ? String(t.year) : ""].filter(Boolean).join(", ");
  return `${i + 1}. ${t.title} — ${t.artist || "unknown artist"}${extra ? ` (${extra})` : ""}`;
}

/**
 * Choose the next song. The brain sees a shortlist of eligible tracks plus
 * the moment (time of day, weather, what just played) and picks one that
 * flows. Without a brain, or if it fails, pick at random from the shortlist.
 */
export async function pickNext(
  candidates: Track[],
  ctx: PickContext,
  brain: BrainProvider | null,
  random: () => number = Math.random,
): Promise<Pick | null> {
  if (!candidates.length) return null;
  const shortlist = shuffle(candidates, random).slice(0, 25);
  if (brain && shortlist.length > 1) {
    try {
      const reply = await completeJson<{ pick?: number; reason?: string }>(
        brain,
        [
          {
            role: "system",
            content:
              "You are the music director of a radio station. Choose the single best next song from a numbered list " +
              "so the station flows well for the time of day and mood. Avoid repeating the genre or energy of the " +
              'last song too often. Reply as JSON: {"pick": <number from the list>, "reason": "<one short sentence>"}.',
          },
          {
            role: "user",
            content: [
              `Station style: ${ctx.stationStyle}`,
              `Local time: ${ctx.localTime} (${ctx.daypart})`,
              ctx.weather ? `Weather: ${ctx.weather}` : null,
              ctx.recent.length
                ? `Recently played (newest first): ${ctx.recent.map((r) => `${r.title} — ${r.artist}`).join("; ")}`
                : "Nothing has played yet; open strong.",
              "",
              "Choose from:",
              ...shortlist.map(line),
            ]
              .filter((l) => l !== null)
              .join("\n"),
          },
        ],
        { temperature: 0.7, maxTokens: 120 },
      );
      const n = Number(reply?.pick);
      const chosen = Number.isInteger(n) ? shortlist[n - 1] : undefined;
      if (chosen) return { track: chosen, reason: String(reply?.reason ?? "").slice(0, 200), by: "brain" };
    } catch {
      // fall through to rotation
    }
  }
  return { track: shortlist[0]!, reason: "rotation", by: "rotation" };
}
