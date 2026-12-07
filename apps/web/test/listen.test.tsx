import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Listen } from "../src/pages/Listen";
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
    expect(screen.getByText("Earlier Song · Someone")).toBeInTheDocument();
    // No channel switch when there is only music.
    expect(screen.queryByRole("navigation", { name: "Channel" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Tune in/ }));
    expect(played[0]).toMatch(/^http:\/\/radio\.test\/stream\/radio\?t=\d+$/);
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
          playlist: null,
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
    await userEvent.click(screen.getByRole("button", { name: "AI" }));
    expect(await screen.findByText("Golden Hour")).toBeInTheDocument();
    expect(screen.getByText(/December 2026/)).toBeInTheDocument();
    expect(screen.getByText(/hip-hop/)).toBeInTheDocument();
    expect(screen.getByText("Every song on this channel is written and performed by AI.")).toBeInTheDocument();
    // Switching while playing moves to the AI stream.
    expect(played.at(-1)).toMatch(/\/stream\/ai\?t=/);
    await userEvent.click(screen.getByRole("button", { name: "Lyrics" }));
    expect(screen.getByText(/Neon on the water/)).toBeInTheDocument();
    // A new song arrives live.
    act(() => FakeEventSource.last!.emit("ai-on-air", onAir("Second Song", { show: "hip-hop", trackId: null })));
    expect(await screen.findByText("Second Song")).toBeInTheDocument();
  });

  it("shows the talk channel's episode and the disclaimer", async () => {
    browserStubs();
    radio(
      { talk: { enabled: true, name: "Test FM Talk", streamUrl: "http://radio.test/stream/talk" } },
      {
        "GET /api/talk/now-playing": { onAir: onAir("Talk It Out: Mixed Signals", { kind: "talk", script: "Call: Sam", show: "Talk It Out" }), episode: { title: "Mixed Signals", show: "Talk It Out" } },
        "GET /api/talk/schedule": { timezone: "UTC", upcoming: [{ show: "Talk It Out", host: "Remy", guest: "June", premise: "", start: "2026-12-07T22:00:00Z", end: "2026-12-07T23:30:00Z" }] },
      },
    );
    render(<Listen />);
    await screen.findByText("Blue Monday");
    expect(screen.queryByRole("button", { name: "AI" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Talk" }));
    expect(await screen.findByText("Talk It Out: Mixed Signals")).toBeInTheDocument();
    expect(screen.getByText("Call: Sam")).toBeInTheDocument();
    expect(screen.getByText(/Remy & June/)).toBeInTheDocument();
    expect(screen.getByText(/callers and guests are fictional/)).toBeInTheDocument();
  });
});
