import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Listen, shareLink, viaThisSite } from "../src/pages/Listen";
import { backend, browserStubs, FakeEventSource, onAir, station } from "./fake";

const LYRICS = "[Verse 1]\nNeon on the water\n\n[Chorus]\nWe are golden";

function radio(patch: Parameters<typeof station>[0] = {}, extra: Record<string, unknown> = {}) {
  return backend({
    "GET /api/station": station(patch),
    "GET /api/now-playing": { onAir: onAir("Blue Monday", { artist: "The Band", host: "Nova" }) },
    "GET /api/history": { items: [{ kind: "track", title: "Earlier Song", artist: "Someone", script: null, started_at: "2026-12-07 10:00:00" }] },
    ...extra,
  });
}

describe("listener player", () => {
  it("shows what's on air and tunes in to the music stream", async () => {
    const { played } = browserStubs();
    radio();
    render(<Listen />);
    expect(await screen.findByText("Blue Monday")).toBeInTheDocument();
    expect(screen.getByText("Earlier Song")).toBeInTheDocument();
    expect(screen.getByText("Someone")).toBeInTheDocument();
    // No station list when there is only the main station.
    expect(screen.queryByRole("navigation", { name: "Stations" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Tune in/ }));
    // Played from this page's own address, whatever PUBLIC_URL says.
    expect(played[0]).toMatch(/^http:\/\/localhost:3000\/stream\/radio\?t=\d+$/);
    expect(await screen.findByRole("button", { name: /Stop/ })).toBeInTheDocument();
  });

  it("says who picks the music when there's no tagline, and asks to tune in", async () => {
    browserStubs();
    radio({ tagline: "", djBio: "night owl, deep cuts, bad puns" });
    render(<Listen />);
    expect(await screen.findByText("Music picked by Nova, night owl, deep cuts, bad puns")).toBeInTheDocument();
    expect(screen.getByText("Tap to tune in")).toBeInTheDocument();
  });

  it("picks up again for someone who was listening last time", async () => {
    const { played } = browserStubs();
    localStorage.setItem("djarr_listening", "1");
    radio();
    render(<Listen />);
    expect(await screen.findByRole("button", { name: /Stop/ })).toBeInTheDocument();
    expect(played[0]).toMatch(/\/stream\/radio\?t=/);
    await userEvent.click(screen.getByRole("button", { name: /Stop/ }));
    expect(localStorage.getItem("djarr_listening")).toBeNull();
  });

  it("waits for a tap when the browser blocks autoplay", async () => {
    browserStubs();
    localStorage.setItem("djarr_listening", "1");
    vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(new DOMException("blocked", "NotAllowedError"));
    radio();
    render(<Listen />);
    expect(await screen.findByRole("button", { name: /Tune in/ })).toBeInTheDocument();
    expect(screen.getByText("Tap to tune in")).toBeInTheDocument();
  });

  it("follows live events: new songs and the DJ's words", async () => {
    browserStubs();
    radio();
    render(<Listen />);
    await screen.findByText("Blue Monday");
    act(() => FakeEventSource.last!.emit("on-air", onAir("", { kind: "voice", script: "That was Blue Monday!", host: "Nova" })));
    expect(await screen.findByText(/That was Blue Monday!/)).toBeInTheDocument();
    act(() => FakeEventSource.last!.emit("on-air", onAir("Next Song", { artist: "Other Band" })));
    expect(await screen.findByText("Next Song")).toBeInTheDocument();
  });

  it("speaks the station language", async () => {
    browserStubs();
    radio({ language: "es" });
    render(<Listen />);
    expect(await screen.findByRole("button", { name: /Escuchar/ })).toBeInTheDocument();
    expect(screen.getByText("Pídele al DJ")).toBeInTheDocument();
  });

  it("sends a request and shows the DJ's answer", async () => {
    browserStubs();
    const b = radio({}, {
      "POST /api/requests": { id: 7, status: "pending" },
      "GET /api/requests/7": { id: 7, status: "queued", note: "Coming up after this one!" },
    });
    render(<Listen />);
    await userEvent.type(await screen.findByPlaceholderText("Something upbeat from the 80s"), "something mellow");
    await userEvent.type(screen.getByPlaceholderText("Your name"), "Sam");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Coming up after this one!", {}, { timeout: 4000 })).toBeInTheDocument();
    expect(b.calls.find((c) => c.path === "/api/requests")!.body).toEqual({ text: "something mellow", name: "Sam" });
  });

  it("asks for the password on a private station", async () => {
    browserStubs();
    radio({ requiresPassword: true, visibility: "private" }, { "POST /api/auth": { ok: true, key: "k123" } });
    render(<Listen />);
    expect(await screen.findByText("This station is private")).toBeInTheDocument();
    await userEvent.type(document.querySelector("input[type=password]")!, "letmein");
    await userEvent.click(screen.getByRole("button", { name: "Enter" }));
    expect(await screen.findByText("Blue Monday")).toBeInTheDocument();
    expect(localStorage.getItem("djarr_key")).toBe("k123");
  });

  it("lets a guest hear only the talk and AI channels, then signs in for everything", async () => {
    const { played } = browserStubs();
    let signedIn = false;
    const channels = {
      talk: { enabled: true, name: "Test FM Talk", streamUrl: "http://radio.test/stream/talk" },
      ai: { enabled: true, name: "Test FM AI", streamUrl: "http://radio.test/stream/ai" },
    } as const;
    const b = radio({}, {
      "GET /api/station": () =>
        station({
          ...channels,
          visibility: "accounts",
          requiresPassword: true,
          signIn: "account",
          guests: true,
          you: signedIn ? "full" : "guest",
          stations: signedIn ? [{ slot: 1, name: "Rock Hour", description: "", streamUrl: "http://radio.test/stream/station-1" }] : [],
        }),
      "GET /api/talk/now-playing": { onAir: onAir("Talk It Out: Opening", { kind: "talk", artist: "Remy", show: "Talk It Out" }), episode: null },
      "GET /api/talk/schedule": { timezone: "UTC", upcoming: [] },
      "GET /api/ai/now-playing": { onAir: null, song: null, playlist: null },
      "GET /api/ai/schedule": { timezone: "UTC", playlist: null, blocks: [] },
      "POST /api/login": (body: { username: string; password: string }) => {
        signedIn = body.password === "secret1";
        return signedIn ? { ok: true, key: "u1.abc.signature", username: "sam" } : new Response(JSON.stringify({ error: "That username and password don't match." }), { status: 401 });
      },
    });
    render(<Listen />);
    // Straight to the talk channel; the main station and library stations aren't on the dial.
    expect(await screen.findByText(/As a guest you can hear the talk shows and AI music/)).toBeInTheDocument();
    const dial = screen.getByRole("navigation", { name: "Stations" });
    expect(dial).toHaveTextContent("Test FM Talk");
    expect(dial).toHaveTextContent("Test FM AI");
    expect(screen.queryByRole("button", { name: /^Test FM With/ })).not.toBeInTheDocument();
    expect(b.calls.some((c) => c.path === "/api/now-playing" || c.path === "/api/history")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: /Tune in/ }));
    expect(played[0]).toMatch(/\/stream\/talk\?t=/);

    // Sign in.
    await userEvent.click(screen.getAllByRole("button", { name: "Sign in" })[0]!);
    expect(screen.getByRole("button", { name: "Listen as a guest" })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Username"), "sam");
    await userEvent.type(screen.getByLabelText("Password"), "nope");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("That username and password don't match.")).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText("Password"));
    await userEvent.type(screen.getByLabelText("Password"), "secret1");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Rock Hour")).toBeInTheDocument();
    expect(localStorage.getItem("djarr_key")).toBe("u1.abc.signature");
    expect(screen.queryByText(/As a guest/)).not.toBeInTheDocument();

    // Sign out: back to being a guest.
    signedIn = false;
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByText(/As a guest you can hear/)).toBeInTheDocument();
    expect(localStorage.getItem("djarr_key")).toBeNull();
    expect(b.calls.some((c) => c.path === "/api/logout")).toBe(true);
  });

  it("asks for an account when guests aren't allowed", async () => {
    browserStubs();
    radio({ visibility: "accounts", requiresPassword: true, signIn: "account", guests: false, you: "none" });
    render(<Listen />);
    expect(await screen.findByLabelText("Username")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Listen as a guest" })).not.toBeInTheDocument();
  });

  it("switches to the AI channel, with lyrics and the genre blocks ahead", async () => {
    const { played } = browserStubs();
    radio(
      { talk: { enabled: true, name: "Test FM Talk", streamUrl: "http://radio.test/stream/talk" }, ai: { enabled: true, name: "Test FM AI", streamUrl: "http://radio.test/stream/ai" } },
      {
        "GET /api/ai/now-playing": {
          onAir: onAir("Golden Hour", { artist: "Test FM AI", show: "pop", trackId: null }),
          song: { title: "Golden Hour", genre: "pop", caption: "bright pop", lyrics: LYRICS, instrumental: false },
          playlist: "December 2026",
        },
        "GET /api/ai/schedule": {
          timezone: "UTC",
          playlist: { label: "December 2026", songs: [{ id: 7, title: "Golden Hour", genre: "pop", cover: "/api/ai/songs/7/cover.png" }, { id: 8, title: "Night Drive", genre: "hip-hop", cover: "/api/ai/songs/8/cover.png" }] },
          blocks: [
            { genre: "pop", start: "2026-12-07T14:00:00Z", end: "2026-12-07T15:00:00Z" },
            { genre: "hip-hop", start: "2026-12-07T15:00:00Z", end: "2026-12-07T16:00:00Z" },
          ],
        },
      },
    );
    render(<Listen />);
    await screen.findByText("Blue Monday");
    await userEvent.click(screen.getByRole("button", { name: /Tune in/ }));
    await userEvent.click(screen.getByRole("button", { name: /^Test FM AI/ }));
    await waitFor(() => expect(document.querySelector(".hero .title")).toHaveTextContent("Golden Hour"));
    expect(screen.getAllByText(/December 2026/).length).toBeGreaterThan(0);
    // This month's playlist, shown as an album.
    expect(await screen.findByText("This month's album")).toBeInTheDocument();
    expect(screen.getByText("Night Drive")).toBeInTheDocument();
    expect(screen.getByText(/2 songs/)).toBeInTheDocument();
    expect(screen.getAllByText(/hip-hop/).length).toBeGreaterThan(0);
    expect(screen.getByText("Every song on this channel is written and performed by AI.")).toBeInTheDocument();
    // Switching while playing moves to the AI stream.
    expect(played.at(-1)).toMatch(/\/stream\/ai\?t=/);
    await userEvent.click(screen.getByRole("button", { name: "Lyrics" }));
    expect(screen.getByText(/Neon on the water/)).toBeInTheDocument();
    // A new song arrives live.
    act(() => FakeEventSource.last!.emit("ai-on-air", onAir("Second Song", { show: "hip-hop", trackId: null })));
    await waitFor(() => expect(document.querySelector(".hero .title")).toHaveTextContent("Second Song"));
  });

  it("shows the talk channel's episode and the disclaimer", async () => {
    browserStubs();
    radio(
      { talk: { enabled: true, name: "Test FM Talk", streamUrl: "http://radio.test/stream/talk" } },
      {
        "GET /api/talk/now-playing": { onAir: onAir("Talk It Out: Mixed Signals", { kind: "talk", script: "Call: Sam", show: "Talk It Out" }), episode: { title: "Mixed Signals", show: "Talk It Out" } },
        "GET /api/talk/schedule": { timezone: "UTC", upcoming: [{ show: "Talk It Out", host: "Remy", guest: "June", premise: "", start: new Date(Date.now() + 3_600_000).toISOString(), end: new Date(Date.now() + 9_000_000).toISOString() }] },
      },
    );
    render(<Listen />);
    await screen.findByText("Blue Monday");
    expect(screen.queryByRole("button", { name: /^Test FM AI/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Test FM Talk/ }));
    expect((await screen.findAllByText("Talk It Out: Mixed Signals")).length).toBeGreaterThan(0);
    expect(screen.getByText("Call: Sam")).toBeInTheDocument();
    expect(screen.getByText(/Remy & June/)).toBeInTheDocument();
    expect(screen.getByText(/callers and guests are fictional/)).toBeInTheDocument();
  });

  it("has a volume slider and mute that stick between visits", async () => {
    browserStubs();
    radio();
    const { unmount } = render(<Listen />);
    await screen.findByText("Blue Monday");
    const slider = screen.getByRole("slider", { name: "Volume" }) as HTMLInputElement;
    expect(slider.value).toBe("0.8");
    fireEvent.change(slider, { target: { value: "0.3" } });
    await waitFor(() => expect(localStorage.getItem("djarr_volume")).toBe("0.3"));
    await userEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(localStorage.getItem("djarr_muted")).toBe("1");
    expect((document.querySelector("audio") as HTMLAudioElement).muted).toBe(true);
    unmount();
    render(<Listen />);
    await screen.findByText("Blue Monday");
    expect((screen.getByRole("slider", { name: "Volume" }) as HTMLInputElement).value).toBe("0");
    await userEvent.click(screen.getByRole("button", { name: "Unmute" }));
    expect((screen.getByRole("slider", { name: "Volume" }) as HTMLInputElement).value).toBe("0.3");
  });

  it("lists extra stations, tunes to one, and shows album art", async () => {
    const { played } = browserStubs();
    radio(
      { stations: [{ slot: 2, name: "Jazz Lounge", description: "Late-night jazz", streamUrl: "http://radio.test/stream/station-2" }] },
      {
        "GET /api/now-playing": { onAir: onAir("Blue Monday", { artist: "The Band", host: "Nova", trackId: 41, album: "Power" }) },
        "GET /api/stations/now-playing": { items: [{ slot: 2, onAir: onAir("So What", { artist: "Miles Davis", trackId: 9, album: "Kind of Blue" }) }] },
        "GET /api/stations/2/history": { items: [{ kind: "track", title: "Take Five", artist: "Dave Brubeck", script: null, started_at: "2026-12-07 10:00:00", trackId: 10 }] },
      },
    );
    render(<Listen />);
    await screen.findByText("Power");
    expect(document.querySelector(".disc img")!.getAttribute("src")).toBe("/api/art/41");
    const dial = screen.getByRole("navigation", { name: "Stations" });
    expect(dial).toHaveTextContent("Jazz Lounge");
    expect(screen.getByRole("button", { name: /^Jazz Lounge, \d+\.\d FM, So What · Miles Davis$/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Jazz Lounge/ }));
    expect(played.at(-1)).toMatch(/\/stream\/station-2\?t=/);
    expect(await screen.findByText("Take Five")).toBeInTheDocument();
    expect(screen.getByText("Late-night jazz")).toBeInTheDocument();
    expect(document.querySelector(".disc img")!.getAttribute("src")).toBe("/api/art/9");
    expect(localStorage.getItem("djarr_channel")).toBe("station-2");
    // A live update on the station.
    act(() => FakeEventSource.last!.emit("station-on-air", { ...onAir("Blue in Green", { artist: "Miles Davis", trackId: 11 }), slot: 2 }));
    await waitFor(() => expect(document.querySelector(".hero .title")).toHaveTextContent("Blue in Green"));
  });
});

describe("stream address", () => {
  it("plays djarr's own streams from this page's address and leaves outside hosts alone", () => {
    expect(viaThisSite("https://192.168.50.80:38480/stream/talk")).toBe("/stream/talk");
    expect(viaThisSite("http://radio.test/stream/radio")).toBe("/stream/radio");
    expect(viaThisSite("https://cdn.example.com/live.mp3")).toBe("https://cdn.example.com/live.mp3");
    // Web app hosted elsewhere (Vercel): streams come from the djarr server it was built for.
    expect(viaThisSite("http://192.168.50.80:8480/stream/radio?x=1", "https://radio.example.com")).toBe("https://radio.example.com/stream/radio?x=1");
    expect(viaThisSite("https://cdn.example.com/live.mp3", "https://radio.example.com")).toBe("https://cdn.example.com/live.mp3");
  });
});

describe("share links", () => {
  it("builds a link straight to a station", () => {
    expect(shareLink("talk", "https://dj.example.com/?station=radio#x")).toBe("https://dj.example.com/?station=talk");
    expect(shareLink("radio", "https://dj.example.com/?station=talk")).toBe("https://dj.example.com/");
  });

  it("opens on the station in the link, and keeps the address in step", async () => {
    browserStubs();
    window.history.replaceState(null, "", "/?station=station-2");
    radio(
      { stations: [{ slot: 2, name: "Jazz Lounge", description: "Late-night jazz", streamUrl: "http://radio.test/stream/station-2" }] },
      { "GET /api/stations/now-playing": { items: [] }, "GET /api/stations/2/history": { items: [] } },
    );
    render(<Listen />);
    expect((await screen.findAllByText("Late-night jazz")).length).toBeGreaterThan(0);
    expect(screen.getByRole("slider", { name: "Stations" })).toHaveAttribute("aria-valuetext", expect.stringContaining("Jazz Lounge"));
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await userEvent.click(screen.getByRole("button", { name: "Share Jazz Lounge" }));
    expect(writeText).toHaveBeenCalledWith("http://localhost:3000/?station=station-2");
    expect(await screen.findByText("Link copied")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Test FM,/ }));
    await waitFor(() => expect(location.search).toBe(""));
    window.history.replaceState(null, "", "/");
  });
});
