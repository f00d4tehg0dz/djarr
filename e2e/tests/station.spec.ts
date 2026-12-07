import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const ADMIN = "e2e-admin";

/** Read the first bytes of a live stream: a running mount sends MP3 frames straight away. */
async function streamBytes(request: APIRequestContext, baseURL: string, mount: string): Promise<Buffer> {
  const controller = new AbortController();
  const res = await fetch(`${baseURL}/stream/${mount}`, { signal: controller.signal });
  expect(res.status, `/stream/${mount}`).toBe(200);
  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < 16_000) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  controller.abort();
  return Buffer.concat(chunks);
}

function isMp3(buf: Buffer): boolean {
  // An ID3 tag or an MPEG frame sync somewhere near the start.
  if (buf.subarray(0, 3).toString() === "ID3") return true;
  for (let i = 0; i < Math.min(buf.length - 1, 4096); i++) if (buf[i] === 0xff && (buf[i + 1]! & 0xe0) === 0xe0) return true;
  return false;
}

async function signIn(page: Page) {
  await page.goto("/admin");
  await page.getByPlaceholder("ADMIN_PASSWORD").fill(ADMIN);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test.describe.configure({ mode: "serial" });

test("first run: the setup wizard names the station and finishes", async ({ page }) => {
  await signIn(page);
  await expect(page.getByText("1. Name your station")).toBeVisible();
  await page.getByLabel("Station name").fill("E2E FM");
  await page.getByLabel("Time zone").fill("UTC");
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(page.getByText("2. Pick a brain")).toBeVisible();
  await page.getByRole("button", { name: "Test the brain" }).click();
  await expect(page.getByText(/Replied “/)).toBeVisible();
  for (const step of ["3. Choose a voice", "4. Add your music", "5. Share it"]) {
    await page.getByRole("button", { name: "Save and continue" }).click();
    await expect(page.getByText(step)).toBeVisible();
  }
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("heading", { name: "E2E FM" })).toBeVisible();
});

test("the music channel plays the library with the DJ between songs", async ({ page, request, baseURL }) => {
  await expect.poll(async () => (await (await request.get("/api/now-playing")).json()).onAir?.title ?? null, { timeout: 90_000 }).not.toBeNull();
  expect(isMp3(await streamBytes(request, baseURL!, "radio"))).toBe(true);

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "E2E FM" })).toBeVisible();
  // A song from the library is on air.
  await expect(page.locator(".hero .title")).toHaveText(/Midnight Ferry|Paper Moons|Slow Orbit|Blue Room|Northern Line|Summer Rain/, { timeout: 90_000 });
  // The DJ has spoken at least once.
  await expect.poll(async () => {
    const h = await (await request.get("/api/history?limit=30")).json();
    return h.items.some((i: { kind: string }) => i.kind === "voice");
  }, { timeout: 120_000 }).toBe(true);
});

test("a listener request is understood and queued", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder("Something upbeat from the 80s").fill("Summer Rain");
  await page.getByPlaceholder("Your name").fill("Robin");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".status").last()).not.toHaveText(/Sending|looking/i, { timeout: 40_000 });
  await signIn(page);
  await expect(page.getByText(/“Summer Rain” from Robin/)).toBeVisible();
});

test("the talk and AI channels come on air when switched on", async ({ page, request, baseURL }) => {
  // Turn both channels on, with a tiny AI playlist rendered right away.
  const put = await request.put("/api/admin/settings", {
    headers: { authorization: `Bearer ${ADMIN}` },
    data: { talk: { enabled: true }, aiMusic: { enabled: true, genres: ["pop", "rock"], songsPerGenre: 1, songSeconds: 30 } },
  });
  expect(put.ok()).toBe(true);
  await request.post("/api/admin/ai/render-now", { headers: { authorization: `Bearer ${ADMIN}` }, data: { on: true } });
  const shows = (await put.json()).talk.shows;
  await request.post("/api/admin/talk/produce", { headers: { authorization: `Bearer ${ADMIN}` }, data: { showId: shows[0].id } });

  // AI: a rendered song goes on air on its own stream.
  await expect.poll(async () => (await (await request.get("/api/ai/now-playing")).json()).song?.title ?? null, { timeout: 120_000 }).not.toBeNull();
  expect(isMp3(await streamBytes(request, baseURL!, "ai"))).toBe(true);

  // Talk: an episode is written, voiced and ready to air.
  await expect.poll(async () => {
    const eps = await (await request.get("/api/admin/talk/episodes", { headers: { authorization: `Bearer ${ADMIN}` } })).json();
    return eps.items[0]?.status;
  }, { timeout: 120_000 }).toBe("ready");
  expect(isMp3(await streamBytes(request, baseURL!, "talk"))).toBe(true);

  // The player shows all three channels.
  await page.goto("/");
  await page.getByRole("button", { name: "AI" }).click();
  await expect(page.getByText("Every song on this channel is written and performed by AI.")).toBeVisible();
  await expect(page.locator(".hero .title")).not.toHaveText("…");
  await page.getByRole("button", { name: "Lyrics" }).click();
  await expect(page.getByText(/We are golden/)).toBeVisible();
  await page.getByRole("button", { name: "Talk" }).click();
  await expect(page.getByText(/callers and guests are fictional/)).toBeVisible();
});
