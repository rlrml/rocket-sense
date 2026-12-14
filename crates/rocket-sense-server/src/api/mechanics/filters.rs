use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

use crate::api::{
    query::{parse_bool_filter, parse_datetime_filter},
    replay_set::{normalize_terms, ReplaySetFilterInput, ReplaySetFilters},
};

use super::{
    catalog::normalize_event_type_keys,
    types::{ApiError, MechanicEventsQuery},
};

pub(super) const DEFAULT_EVENT_REVIEW_PAGE_SIZE: u32 = 100;
pub(super) const MAX_EVENT_REVIEW_PAGE_SIZE: u32 = 5_000;

impl MechanicEventsQuery {
    pub(super) fn from_raw_query(query: Option<&str>) -> Result<Self, ApiError> {
        let mut parsed = Self::default();

        for (key, value) in query
            .into_iter()
            .flat_map(|query| url::form_urlencoded::parse(query.as_bytes()))
        {
            let value = value.trim();
            let key = key.strip_suffix("[]").unwrap_or(key.as_ref());
            match key {
                "q" => parsed.q = non_empty_string(value),
                "title" => parsed.title = non_empty_string(value),
                "event-id" if !value.is_empty() => {
                    parsed
                        .event_ids
                        .push(Uuid::parse_str(value).map_err(ApiError::bad_request)?);
                }
                "event-type" | "eventType" | "mechanic" if !value.is_empty() => {
                    parsed.mechanic.push(value.to_owned())
                }
                "event-category" | "eventCategory" | "category" if !value.is_empty() => {
                    parsed.event_category.push(value.to_owned())
                }
                "detector" if !value.is_empty() => parsed.detector.push(value.to_owned()),
                "player-name" | "player_names" if !value.is_empty() => {
                    parsed.player_names.push(value.to_owned())
                }
                "player-id" | "player_ids" if !value.is_empty() => {
                    parsed.player_ids.push(value.to_owned());
                    if parsed.player_id.is_none() {
                        parsed.player_id = Some(value.to_owned());
                    }
                }
                "primary-player-id" if !value.is_empty() => {
                    parsed.player_ids.push(value.to_owned());
                    parsed.player_id = Some(value.to_owned());
                }
                "tag" | "tags" if !value.is_empty() => parsed.tags.push(value.to_owned()),
                "playlist" if !value.is_empty() => parsed.playlist.push(value.to_owned()),
                "game-mode" | "game_modes" if !value.is_empty() => {
                    parsed.game_modes.push(value.to_owned())
                }
                "game-type" | "game_types" | "replay-game-type" if !value.is_empty() => {
                    parsed.game_types.push(value.to_owned())
                }
                "team-size" | "team_sizes" if !value.is_empty() => {
                    parsed.team_sizes.push(value.to_owned())
                }
                "map" | "maps" if !value.is_empty() => parsed.maps.push(value.to_owned()),
                "pro" if !value.is_empty() => {
                    parsed.pro = Some(parse_bool_filter("pro", value)?);
                }
                "uploader" => parsed.uploader = non_empty_string(value),
                "group" => parsed.group = non_empty_string(value),
                "project" => parsed.project = non_empty_string(value),
                "review-status" => parsed.review_status = non_empty_string(value),
                "min-confidence" => {
                    parsed.min_confidence = if value.is_empty() {
                        None
                    } else {
                        Some(value.parse::<f64>().map_err(ApiError::bad_request)?)
                    };
                }
                "replay-id" => {
                    parsed.replay_id = if value.is_empty() {
                        None
                    } else {
                        Some(Uuid::parse_str(value).map_err(ApiError::bad_request)?)
                    };
                }
                "created-after" | "created_after" if !value.is_empty() => {
                    parsed.created_after = Some(parse_datetime_filter("created-after", value)?);
                }
                "created-before" | "created_before" if !value.is_empty() => {
                    parsed.created_before = Some(parse_datetime_filter("created-before", value)?);
                }
                "replay-date-after" | "replay_date_after" if !value.is_empty() => {
                    parsed.replay_date_after =
                        Some(parse_datetime_filter("replay-date-after", value)?);
                }
                "replay-date-before" | "replay_date_before" if !value.is_empty() => {
                    parsed.replay_date_before =
                        Some(parse_datetime_filter("replay-date-before", value)?);
                }
                "event-created-after" | "event_created_after" if !value.is_empty() => {
                    parsed.event_created_after =
                        Some(parse_datetime_filter("event-created-after", value)?);
                }
                "event-created-before" | "event_created_before" if !value.is_empty() => {
                    parsed.event_created_before =
                        Some(parse_datetime_filter("event-created-before", value)?);
                }
                "payload-kind" | "payloadKind" if !value.is_empty() => {
                    push_csv_values(&mut parsed.payload_kinds, value);
                }
                "payload-direction" | "payloadDirection" if !value.is_empty() => {
                    push_csv_values(&mut parsed.payload_directions, value);
                }
                "payload-setup-rotation-direction" | "payloadSetupRotationDirection"
                    if !value.is_empty() =>
                {
                    push_csv_values(&mut parsed.payload_setup_rotation_directions, value);
                }
                "count" => {
                    parsed.count = if value.is_empty() {
                        None
                    } else {
                        Some(value.parse::<u32>().map_err(ApiError::bad_request)?)
                    };
                }
                "offset" => {
                    parsed.offset = if value.is_empty() {
                        None
                    } else {
                        Some(value.parse::<u32>().map_err(ApiError::bad_request)?)
                    };
                }
                _ => {}
            }
        }

        Ok(parsed)
    }
}

fn non_empty_string(value: &str) -> Option<String> {
    (!value.is_empty()).then(|| value.to_owned())
}

fn push_csv_values(target: &mut Vec<String>, raw: &str) {
    for part in raw.split(',') {
        let trimmed = part.trim();
        if !trimmed.is_empty() {
            target.push(trimmed.to_owned());
        }
    }
}

#[derive(Debug)]
pub(super) struct MechanicEventFilters {
    /// Replay-level filters shared with `api::replay_set`. Always built with
    /// `include_incomplete_games = true` so events in incomplete replays remain
    /// reviewable, and without `player_name_patterns` because mechanics filters
    /// match the event's primary player rather than any replay participant.
    pub(super) replay_set: ReplaySetFilters,
    pub(super) event_ids: Vec<Uuid>,
    pub(super) mechanics: Vec<String>,
    pub(super) event_categories: Vec<String>,
    pub(super) detectors: Vec<String>,
    pub(super) player_name_patterns: Vec<String>,
    pub(super) player_ids: Vec<String>,
    /// Free-form user tags (`event_tags.tag`); an event matches if it carries
    /// any of these.
    pub(super) tags: Vec<String>,
    pub(super) review_status: Option<String>,
    pub(super) min_confidence: Option<f64>,
    pub(super) replay_id: Option<Uuid>,
    pub(super) event_created_after: Option<DateTime<Utc>>,
    pub(super) event_created_before: Option<DateTime<Utc>>,
    pub(super) payload_kinds: Vec<String>,
    pub(super) payload_directions: Vec<String>,
    pub(super) payload_setup_rotation_directions: Vec<String>,
    pub(super) count: u32,
    pub(super) offset: u32,
}

impl Default for MechanicEventFilters {
    fn default() -> Self {
        Self {
            replay_set: ReplaySetFilters {
                include_incomplete_games: true,
                ..ReplaySetFilters::default()
            },
            event_ids: Vec::new(),
            mechanics: Vec::new(),
            event_categories: Vec::new(),
            detectors: Vec::new(),
            player_name_patterns: Vec::new(),
            player_ids: Vec::new(),
            tags: Vec::new(),
            review_status: None,
            min_confidence: None,
            replay_id: None,
            event_created_after: None,
            event_created_before: None,
            payload_kinds: Vec::new(),
            payload_directions: Vec::new(),
            payload_setup_rotation_directions: Vec::new(),
            count: DEFAULT_EVENT_REVIEW_PAGE_SIZE,
            offset: 0,
        }
    }
}

impl MechanicEventFilters {
    pub(super) fn from_query(query: MechanicEventsQuery) -> Result<Self, ApiError> {
        let replay_set = ReplaySetFilters::from_input(
            ReplaySetFilterInput {
                q: query.q,
                title: query.title,
                playlists: query.playlist,
                game_modes: query.game_modes,
                game_types: query.game_types,
                team_sizes: query.team_sizes,
                maps: query.maps,
                pro: query.pro,
                uploader: query.uploader,
                group: query.group,
                project: query.project,
                created_after: query.created_after,
                created_before: query.created_before,
                replay_date_after: query.replay_date_after,
                replay_date_before: query.replay_date_before,
                include_incomplete_games: Some(true),
                ..ReplaySetFilterInput::default()
            },
            None,
        )?;
        let mut player_ids = normalize_terms(query.player_ids);
        if let Some(player_id) = query.player_id {
            player_ids.push(player_id);
        }
        player_ids = normalize_terms(player_ids);
        player_ids.sort();
        player_ids.dedup();
        let review_status = match query.review_status {
            Some(status) => normalize_review_status_filter(&status)?,
            None => None,
        };
        if let Some(confidence) = query.min_confidence {
            if !(0.0..=1.0).contains(&confidence) {
                return Err(ApiError::bad_request(
                    "min-confidence must be between 0.0 and 1.0",
                ));
            }
        }

        Ok(Self {
            replay_set,
            event_ids: query.event_ids,
            mechanics: normalize_event_type_keys(query.mechanic),
            event_categories: normalize_terms(query.event_category),
            detectors: normalize_terms(query.detector),
            player_name_patterns: normalize_terms(query.player_names)
                .into_iter()
                .map(|term| format!("%{}%", escape_like_term(&term)))
                .collect(),
            player_ids,
            tags: normalize_terms(query.tags),
            review_status,
            min_confidence: query.min_confidence,
            replay_id: query.replay_id,
            event_created_after: query.event_created_after,
            event_created_before: query.event_created_before,
            payload_kinds: normalize_terms(query.payload_kinds),
            payload_directions: normalize_terms(query.payload_directions),
            payload_setup_rotation_directions: normalize_terms(
                query.payload_setup_rotation_directions,
            ),
            count: query
                .count
                .unwrap_or(DEFAULT_EVENT_REVIEW_PAGE_SIZE)
                .clamp(1, MAX_EVENT_REVIEW_PAGE_SIZE),
            offset: query.offset.unwrap_or(0),
        })
    }

    fn from_query_value(query: &Value) -> Result<Self, ApiError> {
        Self::from_filter_value(query, None)
    }

    pub(super) fn from_playlist_spec(spec: &Value) -> Result<Self, ApiError> {
        let Some(object) = spec.as_object() else {
            return Err(ApiError::bad_request("playlist spec must be an object"));
        };

        let Some(source) = object.get("source") else {
            return Self::from_query_value(spec);
        };
        let Some(source) = source.as_object() else {
            return Err(ApiError::bad_request(
                "playlist spec source must be an object",
            ));
        };
        let kind = json_string(source.get("kind"))?
            .unwrap_or_else(|| "query".to_owned())
            .trim()
            .to_owned();
        let entity = json_string(source.get("entity"))?
            .unwrap_or_else(|| "event".to_owned())
            .trim()
            .to_owned();
        if entity != "event" && entity != "mechanic_event" {
            return Err(ApiError::bad_request(
                "playlist spec source entity must be event",
            ));
        }

        let page = object.get("page");
        match kind.as_str() {
            "query" => {
                let empty_filters = Value::Object(serde_json::Map::new());
                let filters = source.get("filters").unwrap_or(&empty_filters);
                Self::from_filter_value(filters, page)
            }
            "snapshot" => {
                let event_ids = json_uuid_vec(
                    source
                        .get("itemIds")
                        .or_else(|| source.get("item-ids"))
                        .or_else(|| source.get("eventIds")),
                )?;
                let empty_filters = Value::Object(serde_json::Map::new());
                let mut filters = Self::from_filter_value(&empty_filters, page)?;
                filters.event_ids = event_ids;
                if !filters.event_ids.is_empty() {
                    filters.count = filters
                        .count
                        .max(filters.event_ids.len() as u32)
                        .min(MAX_EVENT_REVIEW_PAGE_SIZE);
                }
                Ok(filters)
            }
            _ => Err(ApiError::bad_request(
                "playlist spec source kind must be query or snapshot",
            )),
        }
    }

    fn from_filter_value(filters: &Value, page: Option<&Value>) -> Result<Self, ApiError> {
        let Some(object) = filters.as_object() else {
            return Err(ApiError::bad_request(
                "playlist spec filters must be an object",
            ));
        };
        let mechanics = json_string_vec(
            object
                .get("eventTypes")
                .or_else(|| object.get("event-types"))
                .or_else(|| object.get("eventType"))
                .or_else(|| object.get("event-type"))
                .or_else(|| object.get("mechanics"))
                .or_else(|| object.get("mechanic")),
        )?;
        let detectors =
            json_string_vec(object.get("detectors").or_else(|| object.get("detector")))?;
        let search = json_string(object.get("q").or_else(|| object.get("title")))?;
        let player_names = json_string_vec(
            object
                .get("playerNames")
                .or_else(|| object.get("player-names"))
                .or_else(|| object.get("playerName"))
                .or_else(|| object.get("player-name")),
        )?;
        let mut player_ids = json_string_vec(
            object
                .get("playerIds")
                .or_else(|| object.get("player-ids"))
                .or_else(|| object.get("playerId"))
                .or_else(|| object.get("player-id"))
                .or_else(|| object.get("primaryPlayerId"))
                .or_else(|| object.get("primary-player-id")),
        )?;
        player_ids.sort();
        player_ids.dedup();
        let playlists = json_string_vec(
            object
                .get("playlists")
                .or_else(|| object.get("playlist"))
                .or_else(|| object.get("gameModes"))
                .or_else(|| object.get("game-modes"))
                .or_else(|| object.get("gameMode"))
                .or_else(|| object.get("game-mode")),
        )?;
        let tags = json_string_vec(object.get("tags").or_else(|| object.get("tag")))?;
        let game_types = json_string_vec(
            object
                .get("gameTypes")
                .or_else(|| object.get("game-types"))
                .or_else(|| object.get("gameType"))
                .or_else(|| object.get("game-type"))
                .or_else(|| object.get("replayGameType"))
                .or_else(|| object.get("replay-game-type")),
        )?;
        let team_sizes = json_string_vec(
            object
                .get("teamSizes")
                .or_else(|| object.get("team-sizes"))
                .or_else(|| object.get("teamSize"))
                .or_else(|| object.get("team-size")),
        )?;
        let maps = json_string_vec(object.get("maps").or_else(|| object.get("map")))?;
        let event_categories = json_string_vec(
            object
                .get("eventCategories")
                .or_else(|| object.get("event-categories"))
                .or_else(|| object.get("eventCategory"))
                .or_else(|| object.get("event-category"))
                .or_else(|| object.get("categories"))
                .or_else(|| object.get("category")),
        )?;
        let event_ids = json_uuid_vec(object.get("eventIds").or_else(|| object.get("event-id")))?;
        let mut payload_kinds = json_string_vec(
            object
                .get("payloadKinds")
                .or_else(|| object.get("payload-kinds"))
                .or_else(|| object.get("payloadKind"))
                .or_else(|| object.get("payload-kind")),
        )?;
        payload_kinds.sort();
        payload_kinds.dedup();
        let mut payload_directions = json_string_vec(
            object
                .get("payloadDirections")
                .or_else(|| object.get("payload-directions"))
                .or_else(|| object.get("payloadDirection"))
                .or_else(|| object.get("payload-direction")),
        )?;
        payload_directions.sort();
        payload_directions.dedup();
        let mut payload_setup_rotation_directions = json_string_vec(
            object
                .get("payloadSetupRotationDirections")
                .or_else(|| object.get("payload-setup-rotation-directions"))
                .or_else(|| object.get("payloadSetupRotationDirection"))
                .or_else(|| object.get("payload-setup-rotation-direction")),
        )?;
        payload_setup_rotation_directions.sort();
        payload_setup_rotation_directions.dedup();
        let review_status = match json_string(
            object
                .get("reviewStatus")
                .or_else(|| object.get("review-status")),
        )? {
            Some(status) => normalize_review_status_filter(&status)?,
            None => None,
        };
        let min_confidence = json_f64(
            object
                .get("minConfidence")
                .or_else(|| object.get("min-confidence")),
        )?;
        if let Some(confidence) = min_confidence {
            if !(0.0..=1.0).contains(&confidence) {
                return Err(ApiError::bad_request(
                    "playlist spec minConfidence must be between 0.0 and 1.0",
                ));
            }
        }
        let replay_id = json_string(object.get("replayId").or_else(|| object.get("replay-id")))?
            .map(|value| Uuid::parse_str(&value))
            .transpose()
            .map_err(|_| ApiError::bad_request("playlist spec replayId must be a UUID"))?;
        let pro = json_bool(object.get("pro"))?;
        let uploader = json_string(object.get("uploader"))?;
        let group = json_string(object.get("group").or_else(|| object.get("groupId")))?;
        let project = json_string(object.get("project").or_else(|| object.get("projectId")))?;
        let created_after = json_datetime(
            "created-after",
            object
                .get("createdAfter")
                .or_else(|| object.get("created-after")),
        )?;
        let created_before = json_datetime(
            "created-before",
            object
                .get("createdBefore")
                .or_else(|| object.get("created-before")),
        )?;
        let replay_date_after = json_datetime(
            "replay-date-after",
            object
                .get("replayDateAfter")
                .or_else(|| object.get("replay-date-after")),
        )?;
        let replay_date_before = json_datetime(
            "replay-date-before",
            object
                .get("replayDateBefore")
                .or_else(|| object.get("replay-date-before")),
        )?;
        let event_created_after = json_datetime(
            "event-created-after",
            object
                .get("eventCreatedAfter")
                .or_else(|| object.get("event-created-after")),
        )?;
        let event_created_before = json_datetime(
            "event-created-before",
            object
                .get("eventCreatedBefore")
                .or_else(|| object.get("event-created-before")),
        )?;
        let page_object = page.and_then(Value::as_object);
        if page.is_some() && page_object.is_none() {
            return Err(ApiError::bad_request(
                "playlist spec page must be an object",
            ));
        }
        let count = json_u32(
            page_object
                .and_then(|page| page.get("limit").or_else(|| page.get("count")))
                .or_else(|| object.get("count")),
        )?
        .unwrap_or(DEFAULT_EVENT_REVIEW_PAGE_SIZE)
        .clamp(1, MAX_EVENT_REVIEW_PAGE_SIZE);
        let offset = json_u32(
            page_object
                .and_then(|page| page.get("offset"))
                .or_else(|| object.get("offset")),
        )?
        .unwrap_or(0);

        let replay_set = ReplaySetFilters::from_input(
            ReplaySetFilterInput {
                q: search,
                playlists,
                game_types,
                team_sizes,
                maps,
                pro,
                uploader,
                group,
                project,
                created_after,
                created_before,
                replay_date_after,
                replay_date_before,
                include_incomplete_games: Some(true),
                ..ReplaySetFilterInput::default()
            },
            None,
        )?;

        Ok(Self {
            replay_set,
            event_ids,
            mechanics: normalize_event_type_keys(mechanics),
            event_categories: normalize_terms(event_categories),
            detectors: normalize_terms(detectors),
            player_name_patterns: normalize_terms(player_names)
                .into_iter()
                .map(|term| format!("%{}%", escape_like_term(&term)))
                .collect(),
            player_ids: normalize_terms(player_ids),
            tags: normalize_terms(tags),
            review_status,
            min_confidence,
            replay_id,
            event_created_after,
            event_created_before,
            payload_kinds: normalize_terms(payload_kinds),
            payload_directions: normalize_terms(payload_directions),
            payload_setup_rotation_directions: normalize_terms(payload_setup_rotation_directions),
            count,
            offset,
        })
    }

    pub(super) fn event_type_keys(&self) -> Vec<String> {
        let mut keys = self.mechanics.clone();
        keys.sort();
        keys.dedup();
        keys
    }
}

pub(super) fn push_payload_text_filter<'a>(
    builder: &mut QueryBuilder<'a, Postgres>,
    key: &'static str,
    values: &'a [String],
) {
    if values.is_empty() {
        return;
    }
    builder
        .push(" AND payload.payload ->> ")
        .push_bind(key)
        .push(" = ANY(")
        .push_bind(values)
        .push(")");
}

fn validate_review_status_filter(status: &str) -> Result<(), ApiError> {
    if matches!(
        status,
        "all"
            | "unreviewed"
            | "accepted"
            | "confirmed"
            | "rejected"
            | "bad_candidate"
            | "corrected"
            | "uncertain"
            | "needs_second_review"
    ) {
        Ok(())
    } else {
        Err(ApiError::bad_request(format!(
            "unsupported review-status `{status}`"
        )))
    }
}

pub(super) fn normalize_review_status_filter(status: &str) -> Result<Option<String>, ApiError> {
    let status = status.trim().to_lowercase();
    if status.is_empty() {
        return Ok(None);
    }
    validate_review_status_filter(&status)?;
    if status == "accepted" {
        Ok(Some("confirmed".to_owned()))
    } else {
        Ok(Some(status))
    }
}

pub(super) fn normalize_review_status(status: &str) -> Result<String, ApiError> {
    let Some(status) = normalize_review_status_filter(status)? else {
        return Err(ApiError::bad_request(
            "review status must be one of confirmed, rejected, bad_candidate, corrected, uncertain, needs_second_review",
        ));
    };
    if status == "all" || status == "unreviewed" {
        return Err(ApiError::bad_request(
            "review status must be one of confirmed, rejected, bad_candidate, corrected, uncertain, needs_second_review",
        ));
    }
    Ok(status)
}

fn escape_like_term(term: &str) -> String {
    term.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

pub(super) fn unescape_like_pattern(pattern: &str) -> String {
    let pattern = pattern
        .strip_prefix('%')
        .and_then(|pattern| pattern.strip_suffix('%'))
        .unwrap_or(pattern);
    let mut output = String::with_capacity(pattern.len());
    let mut escaped = false;
    for character in pattern.chars() {
        if escaped {
            output.push(character);
            escaped = false;
        } else if character == '\\' {
            escaped = true;
        } else {
            output.push(character);
        }
    }
    if escaped {
        output.push('\\');
    }
    output
}

fn json_string_vec(value: Option<&Value>) -> Result<Vec<String>, ApiError> {
    match value {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::String(value)) => Ok(vec![value.clone()]),
        Some(Value::Array(values)) => values
            .iter()
            .map(|value| match value {
                Value::String(value) => Ok(value.clone()),
                _ => Err(ApiError::bad_request(
                    "playlist spec string-list fields must contain only strings",
                )),
            })
            .collect(),
        Some(_) => Err(ApiError::bad_request(
            "playlist spec string-list fields must be a string or array of strings",
        )),
    }
}

fn json_uuid_vec(value: Option<&Value>) -> Result<Vec<Uuid>, ApiError> {
    match value {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::String(value)) => Uuid::parse_str(value)
            .map(|value| vec![value])
            .map_err(|_| ApiError::bad_request("playlist spec eventIds must contain UUIDs")),
        Some(Value::Array(values)) => values
            .iter()
            .map(|value| match value {
                Value::String(value) => Uuid::parse_str(value).map_err(|_| {
                    ApiError::bad_request("playlist spec eventIds must contain UUIDs")
                }),
                _ => Err(ApiError::bad_request(
                    "playlist spec eventIds must contain only strings",
                )),
            })
            .collect(),
        Some(_) => Err(ApiError::bad_request(
            "playlist spec eventIds must be a UUID string or array of UUID strings",
        )),
    }
}

fn json_string(value: Option<&Value>) -> Result<Option<String>, ApiError> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        Some(_) => Err(ApiError::bad_request(
            "playlist spec field must be a string when provided",
        )),
    }
}

fn json_bool(value: Option<&Value>) -> Result<Option<bool>, ApiError> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(value)) => Ok(Some(*value)),
        Some(Value::String(value)) => Ok(Some(parse_bool_filter("playlist spec boolean", value)?)),
        Some(_) => Err(ApiError::bad_request(
            "playlist spec field must be a boolean when provided",
        )),
    }
}

fn json_datetime(name: &str, value: Option<&Value>) -> Result<Option<DateTime<Utc>>, ApiError> {
    json_string(value)?
        .map(|value| parse_datetime_filter(name, &value).map_err(ApiError::from))
        .transpose()
}

fn json_f64(value: Option<&Value>) -> Result<Option<f64>, ApiError> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(value)) => value
            .as_f64()
            .ok_or_else(|| ApiError::bad_request("playlist spec number is out of range"))
            .map(Some),
        Some(_) => Err(ApiError::bad_request(
            "playlist spec field must be a number when provided",
        )),
    }
}

fn json_u32(value: Option<&Value>) -> Result<Option<u32>, ApiError> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(value)) => {
            let value = value
                .as_u64()
                .ok_or_else(|| ApiError::bad_request("playlist spec integer is out of range"))?;
            u32::try_from(value)
                .map(Some)
                .map_err(|_| ApiError::bad_request("playlist spec integer is out of range"))
        }
        Some(_) => Err(ApiError::bad_request(
            "playlist spec field must be an unsigned integer when provided",
        )),
    }
}
