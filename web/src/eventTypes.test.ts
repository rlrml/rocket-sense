import { describe, expect, it } from "vitest";
import {
  eventTypeReviewCategory,
  groupEventTypesByCategory,
  isContextStat,
  isReviewSelectableEventType,
} from "./eventTypes";

describe("eventTypes classification", () => {
  it("prefers API-provided eventType.category over hardcoded key lists", () => {
    // Brand-new mechanic not present in any hardcoded fallback list
    expect(eventTypeReviewCategory({ key: "breezi_flick_v2", category: "mechanic" })).toBe(
      "mechanic",
    );
    expect(eventTypeReviewCategory({ key: "zap_dash", category: "mechanics" })).toBe("mechanic");
    expect(isReviewSelectableEventType({ key: "breezi_flick_v2", category: "mechanic" })).toBe(
      true,
    );

    // Brand-new context event from API is automatically filtered from review
    expect(isReviewSelectableEventType({ key: "match_metadata_v2", category: "context" })).toBe(
      false,
    );
  });

  it("falls back to key-based classification only when category is missing or generic", () => {
    expect(eventTypeReviewCategory({ key: "flip_reset", category: "" })).toBe("mechanic");
    expect(eventTypeReviewCategory({ key: "flip_reset", category: "event" })).toBe("mechanic");
    expect(eventTypeReviewCategory({ key: "goal_context", category: "" })).toBe("context");
    expect(isReviewSelectableEventType({ key: "goal_context", category: "" })).toBe(false);
    expect(eventTypeReviewCategory({ key: "unknown_future_event", category: "" })).toBe("event");
  });

  it("groups reviewable event types by API category in rank order", () => {
    const groups = groupEventTypesByCategory(
      [
        { key: "goal", display_name: "Goal", category: "core", description: null },
        { key: "zap_dash", display_name: "Zap Dash", category: "mechanic", description: null },
        {
          key: "goal_context",
          display_name: "Goal Context",
          category: "context",
          description: null,
        },
      ].filter(isReviewSelectableEventType),
    );
    expect(groups.map((group) => group.category)).toEqual(["mechanic", "core"]);
    expect(groups[0].eventTypes.map((et) => et.key)).toEqual(["zap_dash"]);
  });

  it("identifies context stats by category or by known context key", () => {
    expect(isContextStat({ key: "any_new_ctx", category: "context" })).toBe(true);
    expect(isContextStat({ key: "goal", category: "core" })).toBe(false);
    expect(isContextStat({ key: "goal_context", category: "" })).toBe(true);
    expect(isContextStat({ key: "goal_context", category: "event" })).toBe(true);
    // Stat aggregates carry the raw stored category, not the canonical one.
    expect(isContextStat({ key: "goal_context", category: "core" })).toBe(true);
    expect(isContextStat({ key: "core_player_scoreboard", category: "core" })).toBe(true);
    expect(isContextStat({ key: "goal_tag_open_net", category: "event" })).toBe(false);
  });
});
