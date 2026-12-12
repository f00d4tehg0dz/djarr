import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Admin } from "../src/pages/Admin";
import { backend, browserStubs, settings, station } from "./fake";

/** A controller that only accepts the password "pw" and remembers saved settings. */
function controller(initial = settings(), extra: Record<string, unknown> = {}) {
  let current = initial;
  const b = backend({
    "GET /api/station": station({ setupComplete: initial.setupComplete }),
    "GET /api/admin/settings": (_: unknown, { headers }: { headers: Headers }) =>
      headers.get("authorization") === "Bearer pw" ? current : new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
    "PUT /api/admin/settings": (patch: Record<string, unknown>) => (current = { ...current, ...patch } as typeof current),
    "GET /api/admin/requests": { items: [{ id: 1, text: "more jazz", requester: "Ana", status: "played", note: null, created_at: "" }] },
    "GET /api/admin/usage": { tokensToday: 1234, dailyBudget: 0 },
    "GET /api/admin/library": { total: 3, bySource: { local: 3 } },
    "GET /api/admin/share": { visibility: "unlisted", playerUrl: "http://radio.test", streamUrl: "http://radio.test/stream/radio", playlistUrl: "http://radio.test/listen.m3u", appLink: "djarr://add?url=x" },
    ...extra,
  });
  return { ...b, saved: () => current };
}

async function signIn(password = "pw") {
  await userEvent.type(screen.getByPlaceholderText("ADMIN_PASSWORD"), password);
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

describe("admin console", () => {
  it("rejects a wrong password, then signs in", async () => {
    browserStubs();
    controller();
    render(<Admin />);
    await signIn("nope");
    expect(await screen.findByText("That password isn't right.")).toBeInTheDocument();
    await userEvent.clear(screen.getByPlaceholderText("ADMIN_PASSWORD"));
    await signIn();
    expect(await screen.findByRole("heading", { name: "djarr radio" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Requests" }));
    expect(await screen.findByText(/“more jazz” from Ana/)).toBeInTheDocument();
    expect(sessionStorage.getItem("djarr_admin")).toBe("pw");
  });

  it("walks through the setup wizard on first run", async () => {
    browserStubs();
    const c = controller(settings({ setupComplete: false }));
    render(<Admin />);
    await signIn();
    expect(await screen.findByText("1. Name your station")).toBeInTheDocument();
    const name = screen.getByLabelText("Station name");
    await userEvent.clear(name);
    await userEvent.type(name, "Night Owl FM");
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    expect(await screen.findByText("2. Pick a brain")).toBeInTheDocument();
    expect(c.saved().station.name).toBe("Night Owl FM");
    for (const step of ["3. Choose a voice", "4. Add your music", "5. Share it"]) {
      await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));
      expect(await screen.findByText(step)).toBeInTheDocument();
    }
    await userEvent.click(screen.getByRole("button", { name: "Finish" }));
    await waitFor(() => expect(c.saved().setupComplete).toBe(true));
    expect(await screen.findByRole("heading", { name: "Night Owl FM" })).toBeInTheDocument();
  });

  it("edits settings and saves only when something changed", async () => {
    browserStubs();
    const c = controller();
    sessionStorage.setItem("djarr_admin", "pw");
    render(<Admin />);
    const save = await screen.findByRole("button", { name: "Save changes" });
    expect(save).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "DJs" }));
    const name = screen.getByLabelText("DJ name");
    await userEvent.clear(name);
    await userEvent.type(name, "Remy");
    await userEvent.click(save);
    expect(await screen.findByText(/Saved\./)).toBeInTheDocument();
    expect(c.saved().dj.name).toBe("Remy");
    expect(save).toBeDisabled();
  });

  it("keeps unsaved changes in a save bar, and can throw them away", async () => {
    browserStubs();
    const c = controller();
    sessionStorage.setItem("djarr_admin", "pw");
    render(<Admin />);
    await userEvent.click(await screen.findByRole("button", { name: "DJs" }));
    const name = screen.getByLabelText("DJ name");
    await userEvent.clear(name);
    await userEvent.type(name, "Remy");
    expect(screen.getByText("You have unsaved changes.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.getByLabelText("DJ name")).toHaveValue("Nova");
    expect(screen.queryByText("You have unsaved changes.")).not.toBeInTheDocument();
    expect(c.calls.some((x) => x.method === "PUT")).toBe(false);
  });

  it("saves a changed show before making an episode of it", async () => {
    browserStubs();
    const c = controller(settings({ talk: { enabled: true } }), {
      "GET /api/admin/talk/episodes": { producing: false, airing: null, items: [] },
      "POST /api/admin/talk/produce": { id: "e9" },
    });
    sessionStorage.setItem("djarr_admin", "pw");
    render(<Admin />);
    await userEvent.click(await screen.findByRole("button", { name: "Talk shows" }));
    await userEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]!);
    const title = screen.getByLabelText("Title");
    await userEvent.clear(title);
    await userEvent.type(title, "Night Lines");
    await userEvent.click(screen.getByRole("button", { name: "Make one and air it" }));
    await waitFor(() => expect(c.calls.some((x) => x.path === "/api/admin/talk/produce")).toBe(true));
    const put = c.calls.findIndex((x) => x.method === "PUT");
    const produce = c.calls.findIndex((x) => x.path === "/api/admin/talk/produce");
    expect(put).toBeGreaterThanOrEqual(0);
    expect(put).toBeLessThan(produce);
    expect(c.saved().talk.shows[0]!.title).toBe("Night Lines");
  });

  it("sums up the system check on one line and links to the page that fixes it", async () => {
    browserStubs();
    controller(settings(), {
      "GET /api/admin/checks": {
        items: [
          { id: "brain", name: "Brain", level: "bad", detail: "Can't reach Ollama.", fix: "Check the URL under Brain." },
          { id: "voice", name: "Voice", level: "ok", detail: "The voice service is up." },
        ],
      },
    });
    sessionStorage.setItem("djarr_admin", "pw");
    render(<Admin />);
    expect(await screen.findByText("1 thing to look at")).toBeInTheDocument();
    expect(screen.queryByText("Can't reach Ollama.")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByText("Can't reach Ollama.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Open Brain" }));
    expect(await screen.findByRole("heading", { name: "Brain" })).toBeInTheDocument();
  });

  it("tests the brain and reports the reply", async () => {
    browserStubs();
    controller(settings(), { "POST /api/admin/brain/test": { ok: true, reply: "on air", ms: 812 } });
    sessionStorage.setItem("djarr_admin", "pw");
    render(<Admin />);
    await userEvent.click(await screen.findByRole("button", { name: "Brain" }));
    expect(await screen.findByText(/Used today: about 1,234 tokens/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Test the brain" }));
    expect(await screen.findByText("Replied “on air” in 812 ms")).toBeInTheDocument();
  });

  it("shows a readable brain error, even when a proxy sends a web page", async () => {
    browserStubs();
    let calls = 0;
    controller(settings(), {
      "POST /api/admin/brain/test": () =>
        ++calls === 1
          ? { ok: false, error: "Anthropic answered 401: invalid x-api-key Check the API key." }
          : new Response("<html>Bad gateway</html>", { status: 502, headers: { "content-type": "text/html" } }),
    });
    sessionStorage.setItem("djarr_admin", "pw");
    render(<Admin />);
    await userEvent.click(await screen.findByRole("button", { name: "Brain" }));
    await userEvent.click(screen.getByRole("button", { name: "Test the brain" }));
    expect(await screen.findByText(/invalid x-api-key Check the API key/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Test the brain" }));
    expect(await screen.findByText(/answered 502 with a web page instead of data/)).toBeInTheDocument();
  });

  it("manages the AI music channel", async () => {
    browserStubs();
    const playlist = {
      id: 1,
      label: "December 2026",
      status: "live",
      language: "en",
      genres: ["pop", "rock"],
      createdAt: "",
      liveAt: "2026-12-07T00:00:00Z",
      archivedAt: null,
      counts: { pop: { brief: 0, rendering: 0, ready: 2, failed: 0 }, rock: { brief: 0, rendering: 0, ready: 1, failed: 1 } },
      complete: true,
    };
    const c = controller(settings({ aiMusic: { enabled: true, genres: ["pop", "rock"], songsPerGenre: 2 } }), {
      "GET /api/admin/ai": { enabled: true, engine: { url: "http://acestep:8001", online: true }, activity: null, renderNow: false, rendering: false, nextRotation: "2027-01-06T00:00:00Z", playlists: [playlist] },
      "GET /api/admin/ai/playlists/1/songs": {
        items: [
          { id: 5, genre: "pop", title: "Golden Hour", caption: "bright pop", lyrics: "[Chorus]\nWe are golden", bpm: 118, keyScale: "C Major", instrumental: false, status: "ready", duration: 180, error: null, attempts: 1, plays: 3 },
          { id: 6, genre: "rock", title: "Broken Amp", caption: "rock", lyrics: "", bpm: null, keyScale: null, instrumental: false, status: "failed", duration: null, error: "out of memory", attempts: 3, plays: 0 },
        ],
      },
      "POST /api/admin/ai/render-now": { renderNow: true },
      "POST /api/admin/ai/playlists/1/retry": { retried: 1 },
    });
    sessionStorage.setItem("djarr_admin", "pw");
    render(<Admin />);
    await userEvent.click(await screen.findByRole("button", { name: "AI music" }));
    expect(await screen.findByText("Online")).toBeInTheDocument();
    expect(screen.getByText(/3 of 4 songs ready · 1 failed/)).toBeInTheDocument();
    expect(screen.getByText(/Every song is ready\./)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Songs" }));
    expect(await screen.findByText(/failed: out of memory/)).toBeInTheDocument();
    const golden = screen.getByText("Golden Hour").closest("li")!;
    expect(within(golden).getByText(/played 3×/)).toBeInTheDocument();
    await userEvent.click(within(golden).getByRole("button", { name: "Lyrics" }));
    expect(screen.getByText(/We are golden/)).toBeInTheDocument();
    expect(screen.getByText(/118 BPM · C Major/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Retry failed" }));
    expect(await screen.findByText("Failed songs will be tried again.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Render now" }));
    expect(c.calls.find((x) => x.path === "/api/admin/ai/render-now")!.body).toEqual({ on: true });

    // Genres are a comma-separated list.
    const genres = screen.getByLabelText(/Genre blocks/);
    await userEvent.clear(genres);
    await userEvent.type(genres, "jazz, lo-fi");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(c.saved().aiMusic.genres).toEqual(["jazz", "lo-fi"]));
    // Every admin call carries the password.
    expect(c.calls.filter((x) => x.path.startsWith("/api/admin/")).every((x) => x.auth === "Bearer pw")).toBe(true);
  });

  it("lists talk episodes and makes one on demand", async () => {
    browserStubs();
    const c = controller(settings({ talk: { enabled: true } }), {
      "GET /api/admin/talk/episodes": {
        producing: false,
        airing: null,
        items: [
          { id: "e1", showId: "talk-it-out", title: "Mixed Signals", status: "ready", progress: null, error: null, slotKey: null, createdAt: "", readyAt: "", airings: 2, talkMinutes: 38, songs: 14 },
          { id: "e2", showId: "talk-it-out", title: "", status: "failed", progress: null, error: "The brain didn't return a usable episode plan.", slotKey: null, createdAt: "", readyAt: null, airings: 0, talkMinutes: null, songs: null },
        ],
      },
      "POST /api/admin/talk/produce": { id: "e3" },
      "GET /api/admin/talk/episodes/e1": { title: "Mixed Signals", transcript: [{ label: "Opening", lines: [{ role: "host", name: "Remy", text: "Good evening, night owls." }] }] },
    });
    sessionStorage.setItem("djarr_admin", "pw");
    render(<Admin />);
    await userEvent.click(await screen.findByRole("button", { name: "Talk shows" }));
    expect(await screen.findByText(/38 min talk, 14 songs · aired 2×/)).toBeInTheDocument();
    expect(screen.getByText(/Failed: The brain didn't return/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Script" }));
    expect(await screen.findByText("Good evening, night owls.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Make one and air it" }));
    expect(c.calls.find((x) => x.path === "/api/admin/talk/produce")!.body).toEqual({ showId: "talk-it-out", air: true });
  });
});

describe("backups", () => {
  it("lists daily backups and restores an uploaded one", async () => {
    browserStubs();
    const c = controller(settings(), {
      "GET /api/admin/backups": { items: [{ name: "djarr-2026-12-07.db", bytes: 245760, createdAt: "2026-12-07T03:00:00Z" }] },
      "POST /api/admin/restore": { ok: true, stationName: "Night Owl FM", restarting: true },
    });
    sessionStorage.setItem("djarr_admin", "pw");
    render(<Admin />);
    await userEvent.click(await screen.findByRole("button", { name: "Backup" }));
    expect(await screen.findByText("djarr-2026-12-07.db")).toBeInTheDocument();
    expect(screen.getByText(/246 KB/)).toBeInTheDocument();
    const restore = screen.getByRole("button", { name: "Restore this backup" });
    expect(restore).toBeDisabled();
    await userEvent.upload(screen.getByLabelText("Backup file"), new File([new Uint8Array(200)], "djarr.db"));
    await userEvent.click(restore);
    expect(await screen.findByText(/Restoring “Night Owl FM”/)).toBeInTheDocument();
    expect(c.calls.find((x) => x.path === "/api/admin/restore")!.auth).toBe("Bearer pw");
  });
});

describe("listener accounts", () => {
  it("switches to accounts, adds and removes people, and lets guests in", async () => {
    browserStubs();
    let users = [{ id: 1, username: "sam", createdAt: "2026-12-10 10:00:00", lastSeenAt: null as string | null }];
    const c = controller(settings(), {
      "GET /api/admin/users": () => ({ items: users }),
      "POST /api/admin/users": (b: { username: string; password: string }) => {
        const u = { id: 2, username: b.username, createdAt: "", lastSeenAt: null };
        users = [...users, u];
        return u;
      },
      "DELETE /api/admin/users/1": () => {
        users = users.filter((u) => u.id !== 1);
        return { ok: true };
      },
    });
    sessionStorage.setItem("djarr_admin", "pw");
    render(<Admin />);
    await userEvent.click(await screen.findByRole("button", { name: "Sharing" }));
    await userEvent.selectOptions(screen.getByLabelText("Who can listen"), "accounts");
    expect(await screen.findByText("sam")).toBeInTheDocument();
    expect(screen.getByText(/last listened never/)).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("New username"), "jo");
    await userEvent.type(screen.getByLabelText("New password"), "secret1");
    await userEvent.click(screen.getByRole("button", { name: "Add account" }));
    expect(await screen.findByText(/Added jo/)).toBeInTheDocument();
    expect(c.calls.find((x) => x.path === "/api/admin/users" && x.method === "POST")!.body).toEqual({ username: "jo", password: "secret1" });

    vi.spyOn(window, "confirm").mockReturnValue(true);
    await userEvent.click(within(screen.getByText("sam").closest("li")!).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Deleted sam.")).toBeInTheDocument();

    await userEvent.click(screen.getByLabelText("Let guests listen to the talk shows and AI music"));
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(c.saved().access).toMatchObject({ visibility: "accounts", guests: true }));
  });
});

describe("hits", () => {
  it("shows how many songs count as hits and saves the mix", async () => {
    browserStubs();
    const c = controller(settings(), {
      "GET /api/admin/hits": { artists: 40, checked: 12, found: 10, hits: 210, running: true, lastError: null, sample: [{ title: "Last Resort", artist: "Papa Roach", hit: 1 }] },
      "POST /api/admin/hits/refresh": { started: true },
    });
    sessionStorage.setItem("djarr_admin", "pw");
    render(<Admin />);
    await userEvent.click(await screen.findByRole("button", { name: "Music" }));
    expect(await screen.findByText(/210 songs count as hits/)).toBeInTheDocument();
    expect(screen.getByText(/Looked up 12 of 40 artists/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("slider", { name: "Hits per 100 songs" }), { target: { value: "90" } });
    expect(screen.getByText(/about 90 in every 100 songs, 10 deep cuts/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(c.saved().hits.share).toBe(90));
  });

  it("browses the voice library, previews a voice and puts it on air with Chatterbox", async () => {
    browserStubs();
    const previews: unknown[] = [];
    const c = controller(settings({ setupComplete: true, voice: { engine: "chatterbox" } }), {
      "GET /api/admin/voices": {
        kokoro: [
          { id: "am_michael", name: "Michael", lang: "en", accent: "American English", gender: "male", kind: "kokoro" },
          { id: "bf_emma", name: "Emma", lang: "en", accent: "British English", gender: "female", kind: "kokoro" },
          { id: "ef_dora", name: "Dora", lang: "es", accent: "Spanish", gender: "female", kind: "kokoro" },
        ],
        clips: [{ id: "adrian", name: "Adrian", seconds: 14, kind: "clip" }],
      },
      "POST /api/admin/voices/preview": (body: unknown) => {
        previews.push(body);
        return new Response(new Uint8Array([82, 73, 70, 70]), { headers: { "content-type": "audio/wav" } });
      },
    });
    sessionStorage.setItem("djarr_admin", "pw");
    render(<Admin />);
    await userEvent.click(await screen.findByRole("button", { name: "Voice" }));
    expect(await screen.findByText("Voice library")).toBeInTheDocument();
    // English voices first (the station language), plus your own clip.
    expect(screen.getByText("Michael")).toBeInTheDocument();
    expect(screen.queryByText("Dora")).not.toBeInTheDocument();
    expect(screen.getByText(/Your clip · 14s/)).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText("Voice type"), "female");
    expect(screen.queryByText("Michael")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Play Emma" }));
    await waitFor(() => expect(previews).toEqual([{ engine: "chatterbox", voice: "bf_emma" }]));
    await userEvent.click(screen.getByRole("button", { name: "Use Adrian" }));
    await userEvent.selectOptions(screen.getByLabelText("Delivery"), "lively");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(c.saved().voice).toMatchObject({ engine: "chatterbox", voice: "adrian", delivery: "lively" }));
  });

  it("adds a template with its Chatterbox voices picked, and plays a character's voice", async () => {
    browserStubs();
    const previews: unknown[] = [];
    const show = settings().talk.shows[0]!;
    const hood = { ...show, id: "under-the-hood", title: "Under the Hood", host: { ...show.host, name: "Vin" }, guest: { ...show.guest!, name: "Rosie" } };
    const c = controller(settings({ voice: { engine: "chatterbox" }, talk: { enabled: true, shows: [] } }), {
      "GET /api/admin/talk/episodes": { producing: false, airing: null, items: [] },
      "GET /api/admin/talk/templates": { items: [{ blurb: "Car calls", mix: "Talk-heavy", show: hood, voices: { host: "am_fenrir", guest: "af_sky" } }] },
      "GET /api/admin/voices": {
        kokoro: [
          { id: "am_fenrir", name: "Fenrir", lang: "en", accent: "American English", gender: "male", kind: "kokoro" },
          { id: "af_sky", name: "Sky", lang: "en", accent: "American English", gender: "female", kind: "kokoro" },
          { id: "bm_george", name: "George", lang: "en", accent: "British English", gender: "male", kind: "kokoro" },
        ],
        clips: [],
      },
      "POST /api/admin/voices/preview": (body: unknown) => {
        previews.push(body);
        return new Response(new Uint8Array([82, 73, 70, 70]), { headers: { "content-type": "audio/wav" } });
      },
    });
    sessionStorage.setItem("djarr_admin", "pw");
    render(<Admin />);
    await userEvent.click(await screen.findByRole("button", { name: "Talk shows" }));
    await userEvent.click(screen.getByRole("button", { name: "Add a show from a template" }));
    expect(await screen.findByText("Voices: Fenrir & Sky")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    const hostVoice = (await screen.findByLabelText("Host: voice")) as HTMLSelectElement;
    expect(hostVoice.value).toBe("am_fenrir");
    expect((screen.getByLabelText("Second voice: voice") as HTMLSelectElement).value).toBe("af_sky");
    await userEvent.selectOptions(hostVoice, "bm_george");
    await userEvent.click(screen.getByRole("button", { name: "Play host voice" }));
    await waitFor(() => expect(previews).toEqual([{ engine: "chatterbox", voice: "bm_george" }]));
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(c.saved().talk.shows[0]!.host).toMatchObject({ name: "Vin", voiceEngine: "chatterbox", voice: "bm_george" }));
  });
});
