import { EventEmitter } from "node:events";

export interface OnAir {
  kind: "track" | "voice" | "news" | "jingle" | "talk" | "safety";
  title: string;
  artist: string;
  trackId: number | null;
  script: string | null;
  requestId: number | null;
  startedAt: string;
  /** The DJ and show on air when this item was scheduled. */
  host: string | null;
  show: string | null;
  /** Album of a library song, when known. */
  album?: string | null;
  /** AI music channel: the generated song's id (for lyrics). */
  aiSongId?: number;
}

export type StationEvent =
  | { type: "on-air"; data: OnAir }
  | { type: "talk-on-air"; data: OnAir }
  | { type: "ai-on-air"; data: OnAir }
  | { type: "station-on-air"; data: OnAir & { slot: number } }
  | { type: "request"; data: { id: number; status: string; note: string | null } };

/** In-process pub/sub for live updates (server-sent events to players). */
export class EventHub extends EventEmitter {
  publish(event: StationEvent): void {
    this.emit("event", event);
  }
  subscribe(fn: (e: StationEvent) => void): () => void {
    this.on("event", fn);
    return () => this.off("event", fn);
  }
}
