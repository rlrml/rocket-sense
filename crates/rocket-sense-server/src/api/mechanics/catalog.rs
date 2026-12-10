use std::collections::BTreeMap;

use super::types::{ApiError, EventTypeResponse};

/// Non-`EventCategory::Mechanic` event types that are still surfaced as
/// mechanic timeline overlay kinds in `/subtr-actor/` review links:
/// - `pass`: classified as `EventCategory::Basic` in `subtr-actor`, but exposed
///   as a mechanic timeline overlay lane in the stat-evaluation player.
/// - `musty_flick`: legacy mechanic event key retained for backwards
///   compatibility with older links/playlists from before Musty flicks were
///   folded into `flick`.
const EXTRA_MECHANIC_TIMELINE_KINDS: &[&str] = &["pass", "musty_flick"];

const CONTEXT_EVENT_TYPE_KEYS: &[&str] = &[
    "core_player",
    "core_player_scoreboard",
    "goal_context",
    "player",
];

pub(super) fn code_defined_event_types() -> Vec<EventTypeResponse> {
    let mut event_types = BTreeMap::new();

    for definition in subtr_actor::all_event_definitions() {
        for variant in definition.variants {
            insert_code_defined_event_type(
                &mut event_types,
                variant.key,
                variant.label,
                event_category_key(variant.category),
                None,
            );
        }

        if !definition.hidden_from_review {
            insert_code_defined_event_type(
                &mut event_types,
                definition.id,
                definition.label,
                event_category_key(definition.category),
                Some(definition.summary),
            );
        }
    }

    let mut event_types = event_types.into_values().collect::<Vec<_>>();
    event_types.sort_by(|left, right| {
        left.display_name
            .cmp(&right.display_name)
            .then_with(|| left.key.cmp(&right.key))
    });
    event_types
}

fn insert_code_defined_event_type(
    event_types: &mut BTreeMap<String, EventTypeResponse>,
    key: &str,
    display_name: &str,
    category: &str,
    description: Option<&str>,
) {
    let key = canonical_event_type_key(key).to_owned();
    event_types.insert(
        key.clone(),
        EventTypeResponse {
            category: canonical_event_type_category(&key, category).to_owned(),
            key,
            display_name: display_name.to_owned(),
            description: description
                .filter(|description| {
                    !description.is_empty() && *description != "Definition pending."
                })
                .map(ToOwned::to_owned),
        },
    );
}

/// Returns `Some(event_type)` when `event_type` should enable an overlay lane in
/// `overlays.mechanics` of the `/subtr-actor/` review player. Derived from
/// `subtr_actor::all_event_definitions()` (`EventCategory::Mechanic`) plus the
/// documented explicit inclusions in `EXTRA_MECHANIC_TIMELINE_KINDS`.
pub(super) fn mechanic_timeline_kind(event_type: &str) -> Option<String> {
    (is_registered_mechanic_timeline_kind(event_type)
        || EXTRA_MECHANIC_TIMELINE_KINDS.contains(&event_type))
    .then(|| event_type.to_owned())
}

fn is_registered_mechanic_timeline_kind(event_type: &str) -> bool {
    subtr_actor::all_event_definitions()
        .iter()
        .any(|definition| {
            (!definition.hidden_from_review
                && definition.category == subtr_actor::EventCategory::Mechanic
                && definition.id == event_type)
                || definition.variants.iter().any(|variant| {
                    variant.category == subtr_actor::EventCategory::Mechanic
                        && variant.key == event_type
                })
        })
}

pub(super) fn canonical_event_type_category(
    event_type: &str,
    stored_category: &str,
) -> &'static str {
    if context_event_type_keys(event_type) {
        return "context";
    }
    if matches!(event_type, "touch" | "touch_ball_movement" | "whiff") {
        return "other";
    }
    if stored_category != "event" {
        return event_category_alias(stored_category);
    }
    if let Some(category) = registered_event_type_category(event_type) {
        return category;
    }
    if event_type.starts_with("mechanic.") {
        return "mechanic";
    }
    if matches!(
        event_type,
        "bump" | "demolition" | "kill" | "death" | "core.demo"
    ) {
        return "contact";
    }
    if event_type.starts_with("boost") || event_type == "boost.pad_event" {
        return "boost";
    }
    if event_type.starts_with("rotation_")
        || event_type.starts_with("rotation.")
        || event_type == "positioning"
        || event_type.starts_with("positioning_")
    {
        return "positioning";
    }
    if matches!(
        event_type,
        "possession"
            | "pressure"
            | "territorial_pressure"
            | "controlled_play"
            | "kickoff"
            | "fifty_fifty"
            | "rush"
    ) {
        return "possession";
    }
    if matches!(
        event_type,
        "movement" | "flip_impulse" | "powerslide" | "movement.dodge_refresh"
    ) {
        return "movement";
    }
    if matches!(event_type, "goal") {
        return "core";
    }
    "event"
}

fn registered_event_type_category(event_type: &str) -> Option<&'static str> {
    subtr_actor::all_event_definitions()
        .iter()
        .find_map(|definition| {
            if definition.id == event_type {
                return Some(event_category_key(definition.category));
            }
            definition
                .variants
                .iter()
                .find(|variant| variant.key == event_type)
                .map(|variant| event_category_key(variant.category))
        })
}

fn event_category_key(category: subtr_actor::EventCategory) -> &'static str {
    match category {
        subtr_actor::EventCategory::Core => "core",
        subtr_actor::EventCategory::Basic => "basic",
        subtr_actor::EventCategory::Mechanic => "mechanic",
        subtr_actor::EventCategory::Positioning => "positioning",
        subtr_actor::EventCategory::Other => "other",
        subtr_actor::EventCategory::Annotation => "annotation",
        subtr_actor::EventCategory::Context => "context",
    }
}

pub(super) fn canonical_event_type_key(event_type: &str) -> &str {
    if let Some(mechanic_key) = event_type.strip_prefix("mechanic.") {
        if registered_event_type_category(mechanic_key).is_some() {
            return mechanic_key;
        }
    }
    match event_type {
        "rotation_role_first_man"
        | "rotation_role_second_man"
        | "rotation_role_third_man"
        | "rotation_role_ambiguous"
        | "rotation_role_unknown" => "rotation_role",
        "ball_depth_behind_ball" | "ball_depth_level_with_ball" | "ball_depth_ahead_of_ball" => {
            "ball_depth"
        }
        _ => event_type,
    }
}

fn event_category_alias(category: &str) -> &'static str {
    match category {
        "context" => "context",
        "mechanics" => "mechanic",
        "touch" => "contact",
        "goal_context" => "context",
        "team" => "core",
        "boost" => "boost",
        "contact" => "contact",
        "core" => "core",
        "basic" => "basic",
        "mechanic" => "mechanic",
        "movement" => "movement",
        "possession" => "possession",
        "positioning" => "positioning",
        "other" => "other",
        "annotation" => "annotation",
        _ => "event",
    }
}

fn context_event_type_keys(event_type: &str) -> bool {
    CONTEXT_EVENT_TYPE_KEYS.contains(&event_type)
}

pub(super) fn context_event_type_keys_for_filter() -> Vec<String> {
    CONTEXT_EVENT_TYPE_KEYS
        .iter()
        .map(|event_type| (*event_type).to_owned())
        .collect()
}

pub(super) fn normalize_reviewed_event_type_key(value: &str) -> Result<String, ApiError> {
    let value = value.trim();
    if value.is_empty() {
        return Err(ApiError::bad_request(
            "reviewed_mechanic must not be empty when provided",
        ));
    }
    Ok(canonical_event_type_key(value).to_owned())
}

pub(super) fn normalize_event_type_keys(values: Vec<String>) -> Vec<String> {
    values
        .into_iter()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .map(|value| canonical_event_type_key(&value).to_owned())
        .collect()
}
