import { describe, expect, it } from "vitest";
import {
  buildSeasonOptions,
  compareSeasonCodes,
  formatSeasonLabel,
  FREE_TO_PLAY_SEASON_COUNT,
  LATEST_SEASON_CODE,
  LEGACY_SEASON_COUNT,
  SEASON_BOUNDARIES,
} from "./seasons";

describe("seasons", () => {
  it("imports the season catalog from @rlrml/player/seasons including S24 and S25", () => {
    expect(LEGACY_SEASON_COUNT).toBe(12);
    expect(FREE_TO_PLAY_SEASON_COUNT).toBeGreaterThanOrEqual(25);
    expect(LATEST_SEASON_CODE).toBe(`f${FREE_TO_PLAY_SEASON_COUNT}`);
    expect(SEASON_BOUNDARIES.length).toBe(LEGACY_SEASON_COUNT + FREE_TO_PLAY_SEASON_COUNT);
  });

  it("builds season options in chronological or newest-first order", () => {
    const oldestFirst = buildSeasonOptions("Any");
    expect(oldestFirst[0]).toEqual({ value: "", label: "Any" });
    expect(oldestFirst[1]).toEqual({ value: "s1", label: "Season 1" });
    expect(oldestFirst[oldestFirst.length - 1]).toEqual({
      value: LATEST_SEASON_CODE,
      label: formatSeasonLabel(LATEST_SEASON_CODE),
    });
    expect(oldestFirst.map((option) => option.value)).toContain("f24");
    expect(oldestFirst.map((option) => option.value)).toContain("f25");

    const newestFirst = buildSeasonOptions("Current season", { newestFirst: true });
    expect(newestFirst[0]).toEqual({ value: "", label: "Current season" });
    expect(newestFirst[1]).toEqual({
      value: LATEST_SEASON_CODE,
      label: formatSeasonLabel(LATEST_SEASON_CODE),
    });
    expect(newestFirst[newestFirst.length - 1]).toEqual({ value: "s1", label: "Season 1" });
  });

  it("formats and orders season codes across eras", () => {
    expect(formatSeasonLabel("s12")).toBe("Season 12");
    expect(formatSeasonLabel("f24")).toBe("S24");
    expect(formatSeasonLabel("f25")).toBe("S25");
    expect(compareSeasonCodes("s12", "f1")).toBeLessThan(0);
    expect(compareSeasonCodes("f23", "f24")).toBeLessThan(0);
    expect(compareSeasonCodes("f24", "f25")).toBeLessThan(0);
  });
});
