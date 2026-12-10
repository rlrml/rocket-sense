import type { EventTypeResponse } from "./types";

export interface EventTypeGroup {
  category: string;
  label: string;
  eventTypes: EventTypeResponse[];
}

const labelLikeEventCategories = new Set(["context"]);

// Fallback key sets used ONLY when an event type or stat row does not carry a
// specific category from `/api/v1/events/types` (i.e. missing, blank, or the
// generic `"event"` placeholder). New subtr-actor mechanics returned with
// `category: "mechanic"` are classified automatically without touching this list.
const fallbackMechanicEventTypeKeys = new Set([
  "air_dribble",
  "backboard",
  "backboard_bounce",
  "ball_carry",
  "ceiling_shot",
  "center",
  "dodge_reset",
  "double_tap",
  "flick",
  "flip_reset",
  "half_flip",
  "half_volley",
  "musty_flick",
  "one_timer",
  "pass",
  "pinch",
  "speed_flip",
  "wall_aerial",
  "wavedash",
  "post_wall_dodge",
  "flip_reset_followup_dodge",
]);

const fallbackContextEventTypeKeys = new Set([
  "core_player",
  "core_player_scoreboard",
  "goal_context",
  "player",
]);

export function groupEventTypesByCategory(eventTypes: EventTypeResponse[]): EventTypeGroup[] {
  const groups = new Map<string, EventTypeResponse[]>();
  for (const eventType of eventTypes) {
    const category = eventTypeReviewCategory(eventType);
    const group = groups.get(category) ?? [];
    group.push(eventType);
    groups.set(category, group);
  }

  return Array.from(groups, ([category, groupEventTypes]) => ({
    category,
    label: eventCategoryLabel(category),
    eventTypes: groupEventTypes.slice().sort(compareEventTypes),
  })).sort(compareEventTypeGroups);
}

export function eventTypeReviewCategory(
  eventType: Pick<EventTypeResponse, "key" | "category">,
): string {
  const category = normalizeEventCategory(eventType.category);
  if (category && category !== "event") {
    return category;
  }
  return derivedEventCategoryFromKey(eventType.key);
}

export function isReviewSelectableEventType(
  eventType: Pick<EventTypeResponse, "key" | "category">,
): boolean {
  return !labelLikeEventCategories.has(eventTypeReviewCategory(eventType));
}

export function isContextStat(stat: { key: string; category?: string | null }): boolean {
  const category = normalizeEventCategory(stat.category);
  if (category === "context") {
    return true;
  }
  if (!category || category === "event") {
    return fallbackContextEventTypeKeys.has(stat.key) || stat.key.startsWith("goal_tag_");
  }
  return false;
}

export function normalizeEventCategory(value: string | null | undefined): string {
  const category = value?.trim().toLowerCase();
  if (!category) {
    return "";
  }
  if (category === "mechanics") {
    return "mechanic";
  }
  return category;
}

function derivedEventCategoryFromKey(key: string): string {
  if (key.startsWith("goal_tag_") || fallbackContextEventTypeKeys.has(key)) {
    return "context";
  }
  if (fallbackMechanicEventTypeKeys.has(key) || key.startsWith("mechanic.")) {
    return "mechanic";
  }
  if (key === "touch" || key === "touch_ball_movement" || key === "whiff") {
    return "other";
  }
  if (
    key === "bump" ||
    key === "demolition" ||
    key === "kill" ||
    key === "death" ||
    key === "core.demo"
  ) {
    return "contact";
  }
  if (key.startsWith("boost") || key === "boost.pad_event") {
    return "boost";
  }
  if (
    key.startsWith("rotation_") ||
    key.startsWith("rotation.") ||
    key === "positioning" ||
    key.startsWith("positioning_")
  ) {
    return "positioning";
  }
  if (
    [
      "possession",
      "pressure",
      "territorial_pressure",
      "controlled_play",
      "kickoff",
      "fifty_fifty",
      "rush",
    ].includes(key)
  ) {
    return "possession";
  }
  if (["movement", "flip_impulse", "powerslide", "movement.dodge_refresh"].includes(key)) {
    return "movement";
  }
  if (key === "goal") {
    return "core";
  }
  return "event";
}

function compareEventTypeGroups(left: EventTypeGroup, right: EventTypeGroup): number {
  return (
    eventCategorySortRank(left.category) - eventCategorySortRank(right.category) ||
    left.label.localeCompare(right.label)
  );
}

function compareEventTypes(left: EventTypeResponse, right: EventTypeResponse): number {
  return (
    (left.display_name || left.key).localeCompare(right.display_name || right.key) ||
    left.key.localeCompare(right.key)
  );
}

function eventCategorySortRank(category: string): number {
  const rank = [
    "mechanic",
    "mechanics",
    "basic",
    "contact",
    "other",
    "core",
    "context",
    "boost",
    "movement",
    "rotation",
    "possession",
    "event",
    "uncategorized",
  ].indexOf(category);
  return rank === -1 ? 100 : rank;
}

export function eventCategoryLabel(category: string): string {
  const labels: Record<string, string> = {
    mechanic: "Mechanics",
    mechanics: "Mechanics",
    basic: "Basic events",
    contact: "Contact",
    other: "Other",
    touch: "Touches",
    core: "Core",
    context: "Context metadata",
    goal_context: "Goal context",
    team: "Team events",
    boost: "Boost",
    movement: "Movement",
    rotation: "Rotation",
    possession: "Possession",
    event: "General events",
    uncategorized: "Uncategorized",
  };
  return labels[category] ?? startCase(category);
}

function startCase(value: string): string {
  return value
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}
