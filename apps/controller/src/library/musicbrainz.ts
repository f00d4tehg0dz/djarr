/**
 * MusicBrainz allows about one request a second per address and answers 503
 * when you go faster. Album art and hits both ask it things, so every call
 * goes through this one queue, and a 503 means wait and try again.
 */
export const MB_USER_AGENT = "djarr/0.1 ( https://github.com/f00d4tehg0dz/djarr )";

let queue: Promise<unknown> = Promise.resolve();
let lastAt = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function mbFetch(url: string, opts: { fetchImpl?: typeof fetch; gapMs?: number; retries?: number } = {}): Promise<Response> {
  const gap = opts.gapMs ?? 1100;
  const run = queue.then(async () => {
    let wait = Math.max(gap * 3, 3000);
    for (let attempt = 0; ; attempt++) {
      const since = Date.now() - lastAt;
      if (since < gap) await sleep(gap - since);
      lastAt = Date.now();
      const res = await (opts.fetchImpl ?? fetch)(url, {
        headers: { "user-agent": MB_USER_AGENT, accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      });
      if ((res.status !== 503 && res.status !== 429) || attempt >= (opts.retries ?? 4)) return res;
      // Rate limited: back off (3s, 6s, 12s, 24s) and try again.
      await sleep(gap === 0 ? 0 : wait);
      wait *= 2;
    }
  });
  queue = run.catch(() => undefined);
  return run;
}
