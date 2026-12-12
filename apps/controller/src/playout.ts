/** Talks to the Liquidsoap playout service over its small HTTP API. */
export interface QueueItem {
  path: string;
  meta: Record<string, string>;
}

export function annotate(item: QueueItem): string {
  const pairs = Object.entries(item.meta).map(
    ([k, v]) => `${k}="${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]+/g, " ")}"`,
  );
  return pairs.length ? `annotate:${pairs.join(",")}:${item.path}` : item.path;
}

export class Playout {
  constructor(private baseUrl: string, private fetchImpl: typeof fetch = fetch) {}

  async queueLength(): Promise<number> {
    const res = await this.fetchImpl(`${this.baseUrl}/queue`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`playout answered ${res.status}`);
    return ((await res.json()) as { length: number }).length;
  }

  async push(item: QueueItem): Promise<void> {
    await this.send("queue", item);
  }

  /** Play this now, cutting off whatever is on (playout drops what was waiting). */
  async cut(item: QueueItem): Promise<void> {
    await this.send("now", item);
  }

  /** Talk channel: whether playout may fill gaps with library music (POST /talk/library). */
  async setLibraryFiller(on: boolean): Promise<void> {
    const res = await this.fetchImpl(`${this.baseUrl}/library`, { method: "POST", body: on ? "on" : "off", signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`playout answered ${res.status}`);
  }

  private async send(path: string, item: QueueItem): Promise<void> {
    const res = await this.fetchImpl(`${this.baseUrl}/${path}`, {
      method: "POST",
      body: annotate(item),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`playout refused item: ${res.status} ${await res.text()}`);
  }
}
