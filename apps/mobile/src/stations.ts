import type { StationRef } from "./link";

export interface SavedStation extends StationRef {
  id: string;
  name: string;
  addedAt: string;
}

/** The bit of AsyncStorage we use, so tests can pass a Map-backed fake. */
export interface KeyValue {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

const KEY = "djarr.stations.v1";

export function stationId(url: string): string {
  return url.toLowerCase().replace(/^https?:\/\//, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export class StationStore {
  constructor(private kv: KeyValue) {}

  async list(): Promise<SavedStation[]> {
    try {
      const raw = await this.kv.getItem(KEY);
      const parsed = raw ? (JSON.parse(raw) as SavedStation[]) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async get(id: string): Promise<SavedStation | undefined> {
    return (await this.list()).find((s) => s.id === id);
  }

  /** Add or update (same URL = same station; a new key replaces the old one). */
  async save(ref: StationRef, name: string): Promise<SavedStation> {
    const all = await this.list();
    const id = stationId(ref.url);
    const existing = all.find((s) => s.id === id);
    const station: SavedStation = {
      id,
      url: ref.url,
      key: ref.key ?? existing?.key ?? null,
      name,
      addedAt: existing?.addedAt ?? new Date().toISOString(),
    };
    await this.kv.setItem(KEY, JSON.stringify([station, ...all.filter((s) => s.id !== id)]));
    return station;
  }

  async remove(id: string): Promise<void> {
    const all = await this.list();
    await this.kv.setItem(KEY, JSON.stringify(all.filter((s) => s.id !== id)));
  }
}
