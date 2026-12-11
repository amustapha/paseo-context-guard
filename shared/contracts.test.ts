import { describe, expect, it } from "vitest";
import {
  computeReplayMultiplier,
  evaluateHealth,
  formatTokens,
  severityRank,
} from "./contracts.js";
import { DEFAULT_SETTINGS } from "./settings.js";

describe("context-guard shared helpers", () => {
  it("evaluates ok, warn, and evict across context and call thresholds", () => {
    expect(evaluateHealth(45_000, 12, DEFAULT_SETTINGS)).toEqual({
      level: "ok",
      reasons: [],
    });

    expect(evaluateHealth(160_000, 15, DEFAULT_SETTINGS)).toEqual({
      level: "warn",
      reasons: ["context_warn"],
    });

    expect(evaluateHealth(60_000, 85, DEFAULT_SETTINGS)).toEqual({
      level: "warn",
      reasons: ["calls_warn"],
    });

    expect(evaluateHealth(260_000, 130, DEFAULT_SETTINGS)).toEqual({
      level: "evict",
      reasons: ["context_evict", "calls_evict"],
    });
  });

  it("handles inverted thresholds safely by clamping evict >= warn", () => {
    const res = evaluateHealth(130_000, 10, {
      warnContextTokens: 120_000,
      evictContextTokens: 80_000,
      warnCalls: 40,
      evictCalls: 60,
    });
    expect(res.level).toBe("evict");
  });

  it("computes replay multiplier and formats tokens cleanly", () => {
    expect(computeReplayMultiplier(0)).toBe(1);
    expect(computeReplayMultiplier(50_000)).toBe(1);
    expect(computeReplayMultiplier(350_000)).toBe(7);
    expect(formatTokens(850)).toBe("850");
    expect(formatTokens(148_400)).toBe("148k");
    expect(formatTokens(1_250_000)).toBe("1.25M");
    expect(severityRank("evict")).toBeGreaterThan(severityRank("warn"));
    expect(severityRank("warn")).toBeGreaterThan(severityRank("ok"));
  });
});
