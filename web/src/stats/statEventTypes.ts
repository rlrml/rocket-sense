// Pure event-type lists for every stat section. Kept separate from the React
// detail components so `registry.tsx` can expose section metadata without
// eagerly bundling every per-replay detail view into unrelated routes.

export const coreEventTypes: string[] = ["core_player_scoreboard", "demolition", "kill", "death"];

export const goalEventTypes = ["goal_context"];

export const shotMapEventTypes = ["goal_context", "touch"];

export const kickoffEventTypes = ["kickoff"];

export const movementEventTypes = [
  "movement",
  "powerslide",
  "flip_impulse",
  "movement.dodge_refresh",
];

export const movementMechanicEventTypes = ["speed_flip", "half_flip", "wavedash"];

export const positioningEventTypes = [
  // PlayerStateSpan facet streams (current analysis runs).
  "player_activity",
  "field_third",
  "field_half",
  "ball_depth",
  // Legacy split keys kept so already-indexed rows render until migrated.
  "ball_depth_behind_ball",
  "ball_depth_level_with_ball",
  "ball_depth_ahead_of_ball",
  "depth_role",
  "ball_proximity",
  // Retired streams kept so replays processed before the PlayerStateSpan
  // unification still render until they are reprocessed.
  "positioning_activity",
  "positioning_distance",
  "positioning_field_zone",
  "positioning_ball_relative_depth",
  "positioning_teammate_role",
  "positioning_ball_proximity",
  "positioning_goal_context",
];

export const mechanicEventTypes = [
  "ceiling_shot",
  "backboard_bounce",
  "wall_aerial",
  "center",
  "flick",
  "musty_flick",
  "dodge_reset",
  "flip_reset",
  "flip_reset_followup_dodge",
  "double_tap",
  "one_timer",
  "pass",
  "pinch",
  "ball_carry",
  "controlled_play",
  "rush",
  "dodge",
  "speed_flip",
  "half_flip",
  "half_volley",
  "wavedash",
  "whiff",
  "powerslide",
  "touch",
  "bump",
  "fifty_fifty",
];

export const mistakeEventTypes: readonly string[] = [
  "too_far_from_play",
  "stacked_too_close",
  "bumping_teammate",
  "overcommitting_last_man",
  "bang_with_time",
  "hesitating_on_50",
  "waiting_to_challenge",
  "double_committing",
  "creeping_up_too_far",
  "poor_landing",
  "pick_up_small_pads",
  "bad_kickoff",
  "bad_fifty",
  "floating_with_boost",
  "bad_defensive_touch",
];

export const touchEventTypes = ["touch"];

export const aerialEventTypes = [
  "flip_reset",
  "double_tap",
  "air_dribble",
  "wall_aerial",
  "ceiling_shot",
  "goal_context",
  "touch",
];

export const groundPlayEventTypes = ["flick"];

export const possessionEventTypes = ["possession", "player_possession", "ball_half", "ball_third"];

export const rotationEventTypes = [
  "rotation_role",
  // Legacy split keys kept so already-indexed rows render until migrated.
  "rotation_role_first_man",
  "rotation_role_second_man",
  "rotation_role_third_man",
  "rotation_role_ambiguous",
  "rotation_role_unknown",
];
