import { describe, it, expect } from "vitest";
import { pullDistance, pullProgress, shouldSend, PULL_THRESHOLD } from "../src/app/pull";

describe("pull gesture helpers", () => {
  it("distance below start returns 0", () => {
    expect(pullDistance(100, 100)).toBe(0);
    expect(pullDistance(120, 100)).toBe(0);
  });

  it("distance follows raw value up to threshold", () => {
    expect(pullDistance(0, 80)).toBe(PULL_THRESHOLD);
    expect(pullDistance(0, 40)).toBe(40);
  });

  it("distance applies resistance past threshold", () => {
    expect(pullDistance(0, 120)).toBe(80 + (120 - 80) * 0.5);
    expect(pullDistance(0, 200)).toBe(80 + (200 - 80) * 0.5);
  });

  it("shouldSend is true at threshold and false below", () => {
    expect(shouldSend(PULL_THRESHOLD)).toBe(true);
    expect(shouldSend(PULL_THRESHOLD - 1)).toBe(false);
  });

  it("pullProgress clamps between 0 and 1", () => {
    expect(pullProgress(0)).toBe(0);
    expect(pullProgress(40)).toBeCloseTo(0.5);
    expect(pullProgress(PULL_THRESHOLD)).toBe(1);
    expect(pullProgress(200)).toBe(1);
  });
});
