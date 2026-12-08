import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { frequencyAt, nearest, positionOf, Tuner, type TunerStation } from "../src/components/tuner";

const stations: TunerStation[] = [
  { id: "radio", name: "Test FM", sub: "With Nova", thumb: null },
  { id: "station-1", name: "Rock Hits", sub: "Loud", thumb: "/api/art/1" },
  { id: "talk", name: "Test FM Talk", sub: "Talk", thumb: null },
  { id: "ai", name: "Test FM AI", sub: "AI", thumb: null },
];

function tuner(active = "radio", onTune = vi.fn()) {
  render(<Tuner stations={stations} active={active} playing label="Stations" prevLabel="Previous station" nextLabel="Next station" tuningLabel="Tuning…" onTune={onTune} />);
  return onTune;
}

describe("tuning dial", () => {
  it("spreads stations over 88 to 108 FM and finds the closest one", () => {
    expect(positionOf(0, 4)).toBe(8);
    expect(positionOf(3, 4)).toBe(92);
    expect(positionOf(0, 1)).toBe(50);
    expect(frequencyAt(0)).toBe("88.1");
    expect(frequencyAt(100)).toBe("107.9");
    expect(Number(frequencyAt(50)) * 10 % 2).toBe(1);
    expect(nearest(36, 4)).toEqual({ index: 1, locked: true });
    expect(nearest(50, 4)).toEqual({ index: 1, locked: false });
  });

  it("steps to the next and previous station, wrapping around", async () => {
    const onTune = tuner("radio");
    await userEvent.click(screen.getByRole("button", { name: "Next station" }));
    expect(onTune).toHaveBeenLastCalledWith("station-1");
    await userEvent.click(screen.getByRole("button", { name: "Previous station" }));
    expect(onTune).toHaveBeenLastCalledWith("ai");
  });

  it("tunes straight to a station you click, and with the arrow keys", async () => {
    const onTune = tuner("station-1");
    await userEvent.click(screen.getByRole("button", { name: /^Test FM Talk,/ }));
    expect(onTune).toHaveBeenLastCalledWith("talk");
    const dial = screen.getByRole("slider", { name: "Stations" });
    expect(dial).toHaveAttribute("aria-valuenow", "2");
    fireEvent.keyDown(dial, { key: "ArrowLeft" });
    expect(onTune).toHaveBeenLastCalledWith("radio");
    fireEvent.keyDown(dial, { key: "End" });
    expect(onTune).toHaveBeenLastCalledWith("ai");
  });

  it("drags the needle and snaps to the closest station when you let go", () => {
    const onTune = tuner("radio");
    const track = document.querySelector(".tuner-track") as HTMLElement;
    track.getBoundingClientRect = () => ({ left: 0, width: 1000, top: 0, height: 100, right: 1000, bottom: 100, x: 0, y: 0, toJSON() {} });
    const dial = screen.getByRole("slider", { name: "Stations" });
    fireEvent.pointerDown(dial, { button: 0, clientX: 80, pointerId: 1 });
    fireEvent.pointerMove(dial, { clientX: 500, pointerId: 1 });
    // Between stations: static.
    expect(screen.getByText("Tuning…")).toBeInTheDocument();
    fireEvent.pointerMove(dial, { clientX: 640, pointerId: 1 });
    expect(screen.getByText("Test FM Talk", { selector: ".tuner-now-name" })).toBeInTheDocument();
    expect(onTune).not.toHaveBeenCalled();
    fireEvent.pointerUp(dial, { clientX: 640, pointerId: 1 });
    expect(onTune).toHaveBeenCalledWith("talk");
  });

  it("treats a tiny wobble as a click, not a drag", () => {
    const onTune = tuner("radio");
    const dial = screen.getByRole("slider", { name: "Stations" });
    fireEvent.pointerDown(dial, { button: 0, clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(dial, { clientX: 102, pointerId: 1 });
    fireEvent.pointerUp(dial, { clientX: 102, pointerId: 1 });
    expect(onTune).not.toHaveBeenCalled();
  });
});
