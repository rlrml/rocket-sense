use crate::api::query::{deserialize_string_vec, deserialize_uuid_vec};
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{de, Deserialize, Deserializer, Serialize};
use serde_json::Value;
use uuid::Uuid;

#[derive(Debug, Default, Deserialize)]
pub struct MechanicEventsQuery {
    pub q: Option<String>,
    pub title: Option<String>,
    #[serde(
        default,
        rename = "event-id",
        deserialize_with = "deserialize_uuid_vec"
    )]
    pub event_ids: Vec<Uuid>,
    #[serde(default, deserialize_with = "deserialize_string_vec")]
    pub mechanic: Vec<String>,
    #[serde(
        default,
        rename = "event-category",
        deserialize_with = "deserialize_string_vec"
    )]
    pub event_category: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_string_vec")]
    pub detector: Vec<String>,
    #[serde(
        default,
        rename = "player-name",
        alias = "player-name[]",
        alias = "player_names",
        alias = "player_names[]",
        deserialize_with = "deserialize_string_vec"
    )]
    pub player_names: Vec<String>,
    #[serde(
        default,
        rename = "player-id",
        alias = "player-id[]",
        alias = "player_ids",
        alias = "player_ids[]",
        deserialize_with = "deserialize_string_vec"
    )]
    pub player_ids: Vec<String>,
    #[serde(
        default,
        alias = "playlist[]",
        deserialize_with = "deserialize_string_vec"
    )]
    pub playlist: Vec<String>,
    #[serde(
        default,
        rename = "game-mode",
        alias = "game-mode[]",
        alias = "game_modes",
        alias = "game_modes[]",
        deserialize_with = "deserialize_string_vec"
    )]
    pub game_modes: Vec<String>,
    #[serde(
        default,
        rename = "game-type",
        alias = "game-type[]",
        alias = "game_types",
        alias = "game_types[]",
        deserialize_with = "deserialize_string_vec"
    )]
    pub game_types: Vec<String>,
    #[serde(
        default,
        rename = "team-size",
        alias = "team-size[]",
        alias = "team_sizes",
        alias = "team_sizes[]",
        deserialize_with = "deserialize_string_vec"
    )]
    pub team_sizes: Vec<String>,
    #[serde(
        default,
        rename = "map",
        alias = "map[]",
        alias = "maps",
        alias = "maps[]",
        deserialize_with = "deserialize_string_vec"
    )]
    pub maps: Vec<String>,
    pub pro: Option<bool>,
    pub uploader: Option<String>,
    pub group: Option<String>,
    pub project: Option<String>,
    #[serde(rename = "review-status")]
    pub review_status: Option<String>,
    #[serde(
        default,
        rename = "min-confidence",
        deserialize_with = "deserialize_optional_f64"
    )]
    pub min_confidence: Option<f64>,
    #[serde(
        default,
        rename = "replay-id",
        deserialize_with = "deserialize_optional_uuid"
    )]
    pub replay_id: Option<Uuid>,
    #[serde(rename = "primary-player-id")]
    pub player_id: Option<String>,
    #[serde(
        default,
        rename = "tag",
        alias = "tag[]",
        alias = "tags",
        alias = "tags[]",
        deserialize_with = "deserialize_string_vec"
    )]
    pub tags: Vec<String>,
    #[serde(rename = "created-after")]
    pub created_after: Option<DateTime<Utc>>,
    #[serde(rename = "created-before")]
    pub created_before: Option<DateTime<Utc>>,
    #[serde(rename = "replay-date-after")]
    pub replay_date_after: Option<DateTime<Utc>>,
    #[serde(rename = "replay-date-before")]
    pub replay_date_before: Option<DateTime<Utc>>,
    #[serde(rename = "event-created-after")]
    pub event_created_after: Option<DateTime<Utc>>,
    #[serde(rename = "event-created-before")]
    pub event_created_before: Option<DateTime<Utc>>,
    #[serde(
        default,
        rename = "payload-kind",
        alias = "payloadKind",
        deserialize_with = "deserialize_string_vec"
    )]
    pub payload_kinds: Vec<String>,
    #[serde(
        default,
        rename = "payload-direction",
        alias = "payloadDirection",
        deserialize_with = "deserialize_string_vec"
    )]
    pub payload_directions: Vec<String>,
    #[serde(
        default,
        rename = "payload-setup-rotation-direction",
        alias = "payloadSetupRotationDirection",
        deserialize_with = "deserialize_string_vec"
    )]
    pub payload_setup_rotation_directions: Vec<String>,
    pub count: Option<u32>,
    pub offset: Option<u32>,
}

fn deserialize_optional_uuid<'de, D>(deserializer: D) -> Result<Option<Uuid>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<String>::deserialize(deserializer)?;
    value
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .map(|value| Uuid::parse_str(&value).map_err(de::Error::custom))
        .transpose()
}

fn deserialize_optional_f64<'de, D>(deserializer: D) -> Result<Option<f64>, D::Error>
where
    D: Deserializer<'de>,
{
    struct OptionalF64Visitor;

    impl<'de> de::Visitor<'de> for OptionalF64Visitor {
        type Value = Option<f64>;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("a number or empty string")
        }

        fn visit_none<E>(self) -> Result<Self::Value, E>
        where
            E: de::Error,
        {
            Ok(None)
        }

        fn visit_unit<E>(self) -> Result<Self::Value, E>
        where
            E: de::Error,
        {
            Ok(None)
        }

        fn visit_str<E>(self, value: &str) -> Result<Self::Value, E>
        where
            E: de::Error,
        {
            let value = value.trim();
            if value.is_empty() {
                Ok(None)
            } else {
                value.parse::<f64>().map(Some).map_err(E::custom)
            }
        }

        fn visit_string<E>(self, value: String) -> Result<Self::Value, E>
        where
            E: de::Error,
        {
            self.visit_str(&value)
        }

        fn visit_f64<E>(self, value: f64) -> Result<Self::Value, E>
        where
            E: de::Error,
        {
            Ok(Some(value))
        }

        fn visit_i64<E>(self, value: i64) -> Result<Self::Value, E>
        where
            E: de::Error,
        {
            Ok(Some(value as f64))
        }

        fn visit_u64<E>(self, value: u64) -> Result<Self::Value, E>
        where
            E: de::Error,
        {
            Ok(Some(value as f64))
        }
    }

    deserializer.deserialize_any(OptionalF64Visitor)
}

#[derive(Debug, Serialize)]
pub struct MechanicEventsResponse {
    pub events: Vec<MechanicEventResponse>,
    pub count: u32,
    pub offset: u32,
    pub next_offset: Option<u32>,
}

#[derive(Debug, Serialize)]
pub struct EventTypesResponse {
    pub event_types: Vec<EventTypeResponse>,
}

#[derive(Debug, Serialize)]
pub struct EventTypeResponse {
    pub key: String,
    pub display_name: String,
    pub category: String,
    pub description: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct MechanicEventResponse {
    pub id: Uuid,
    pub replay_id: Uuid,
    pub replay_label: Option<String>,
    pub analysis_run_id: Uuid,
    pub event_type: String,
    pub event_type_label: String,
    pub event_category: String,
    pub mechanic: String,
    pub detector: String,
    pub player_id: Option<String>,
    pub player_name: Option<String>,
    pub team: Option<i32>,
    pub start_frame: Option<i32>,
    pub end_frame: Option<i32>,
    pub event_frame: Option<i32>,
    pub start_time: Option<f64>,
    pub end_time: Option<f64>,
    pub event_time: Option<f64>,
    pub confidence: Option<f64>,
    pub reason: Option<String>,
    pub payload: Value,
    pub review_status: Option<String>,
    pub latest_review_id: Option<Uuid>,
    /// Distinct free-form user tags applied to this event (see `event_tags`).
    pub tags: Vec<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct EventReviewPlaylist {
    pub version: u32,
    pub kind: &'static str,
    pub label: String,
    pub playback: PlaylistPlayback,
    pub page: PlaylistPage,
    pub replays: Vec<PlaylistReplay>,
    pub items: Vec<PlaylistItem>,
    pub meta: PlaylistMeta,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistPage {
    pub next: Option<String>,
    pub previous: Option<String>,
    pub count: u32,
    pub limit: u32,
    pub offset: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistPlayback {
    pub advance_mode: &'static str,
    pub end_mode: &'static str,
    pub time_base: &'static str,
}

#[derive(Debug, Serialize)]
pub struct PlaylistReplay {
    pub id: String,
    pub path: String,
    pub label: String,
    pub meta: Value,
}

#[derive(Debug, Serialize)]
pub struct PlaylistItem {
    pub id: String,
    pub replay: String,
    pub start: PlaylistBound,
    pub end: PlaylistBound,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub perspective: Option<PlaylistItemPerspective>,
    pub meta: PlaylistItemMeta,
}

#[derive(Debug, Serialize)]
pub struct PlaylistBound {
    pub kind: &'static str,
    pub value: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistItemPerspective {
    pub kind: &'static str,
    pub player_id: Option<String>,
    pub player_name: Option<String>,
    pub ball_cam: &'static str,
    pub use_player_camera_settings: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistItemMeta {
    pub event_id: Uuid,
    pub event_type: String,
    pub event_type_label: String,
    pub event_category: String,
    pub mechanic: String,
    pub mechanic_label: String,
    pub detector: String,
    pub confidence: Option<f64>,
    pub reason: Option<String>,
    pub player_id: Option<String>,
    pub player_name: Option<String>,
    pub team: Option<String>,
    pub review_status: Option<String>,
    /// Distinct free-form user tags applied to this event, so a tag-filtered
    /// playlist self-documents which tag produced each item.
    pub tags: Vec<String>,
    pub clip: PlaylistItemClip,
    pub target: PlaylistItemTarget,
    pub event: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistItemClip {
    pub start_time: f64,
    pub end_time: f64,
    pub preroll_seconds: f64,
    pub postroll_seconds: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistItemTarget {
    pub kind: &'static str,
    pub player_id: Option<String>,
    pub start_time: Option<f64>,
    pub end_time: Option<f64>,
    pub event_time: Option<f64>,
    pub start_frame: Option<i32>,
    pub end_frame: Option<i32>,
    pub event_frame: Option<i32>,
}

#[derive(Debug, Serialize)]
pub struct PlaylistMeta {
    pub spec: Value,
    pub saved_playlist_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct CreateReviewRequest {
    pub status: String,
    pub notes: Option<String>,
    pub confidence: Option<f64>,
    pub reviewed_mechanic: Option<String>,
    pub reviewed_subject_kind: Option<String>,
    pub reviewed_subject_id: Option<String>,
    pub reviewed_start_frame: Option<i32>,
    pub reviewed_end_frame: Option<i32>,
    pub reviewed_event_frame: Option<i32>,
}

#[derive(Debug, Serialize)]
pub struct CreateReviewResponse {
    pub id: Uuid,
    pub mechanic_event_id: Uuid,
    pub replay_id: Uuid,
    pub reviewer_user_id: Uuid,
    pub status: String,
    pub created_at: DateTime<Utc>,
}

/// Request body for authoring a review of a *missed* event — an instance a
/// human observed during playback that the detector never emitted. There is no
/// detected `event_id`; the label is anchored to the replay plus the mechanic
/// type, subject, and frame location.
#[derive(Debug, Deserialize)]
pub struct CreateMissedEventReviewRequest {
    pub replay_id: Uuid,
    /// Mechanic / event-type the human is asserting happened (normalized to a
    /// canonical event-type key, e.g. `flick`).
    pub reviewed_mechanic: String,
    pub reviewed_subject_kind: Option<String>,
    pub reviewed_subject_id: Option<String>,
    /// Frame the mechanic occurs on. Required: a missed event without a temporal
    /// anchor cannot be matched against detector output later.
    pub reviewed_event_frame: i32,
    pub reviewed_start_frame: Option<i32>,
    pub reviewed_end_frame: Option<i32>,
    /// Optional wall-clock playback time, preserved in the snapshot for context.
    pub reviewed_event_time: Option<f64>,
    pub confidence: Option<f64>,
    pub notes: Option<String>,
    /// Defaults to `confirmed` (a captured missed event is a confirmed positive).
    pub status: Option<String>,
    /// Free-form viewer-supplied context (ball/car positions, nearby detected
    /// events, etc.), stored verbatim under `context` in the snapshot.
    #[serde(default)]
    pub context: Option<Value>,
}

#[derive(Debug, Serialize)]
pub struct MissedEventReviewResponse {
    pub id: Uuid,
    pub event_id: Option<Uuid>,
    pub replay_id: Uuid,
    pub reviewer_user_id: Uuid,
    pub status: String,
    pub reviewed_event_type_key: Option<String>,
    pub reviewed_event_frame: Option<i32>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreateEventReviewPlaylistRequest {
    pub name: String,
    pub description: Option<String>,
    #[serde(default)]
    pub spec: Option<Value>,
    #[serde(default)]
    pub query: Option<Value>,
}

#[derive(Debug, Serialize)]
pub struct SavedEventReviewPlaylistResponse {
    pub id: Uuid,
    pub project_id: Option<Uuid>,
    pub name: String,
    pub description: Option<String>,
    pub spec: Value,
    pub created_by_user_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub manifest_url: String,
}

#[derive(Debug, Serialize)]
pub struct SavedEventReviewPlaylistsResponse {
    pub playlists: Vec<SavedEventReviewPlaylistResponse>,
    pub count: u32,
}

#[derive(Debug, Serialize)]
pub struct EventReviewEvaluationResponse {
    pub label_count: i64,
    pub positive_label_count: i64,
    pub rejected_label_count: i64,
    pub candidate_count: i64,
    pub matched_positive_label_count: i64,
    pub missed_positive_label_count: i64,
    pub matched_rejected_label_count: i64,
    pub clean_rejected_label_count: i64,
    pub unlabeled_candidate_count: i64,
    pub reviewed_precision: Option<f64>,
    pub reviewed_recall: Option<f64>,
    pub reviewed_false_positive_rate: Option<f64>,
    pub candidate_analysis_run_id: Option<Uuid>,
    pub frame_tolerance: i32,
    pub time_tolerance_seconds: f64,
    pub filters: Value,
}

#[derive(Debug, Deserialize)]
pub struct CreateEventTagRequest {
    pub tag: String,
    #[serde(default)]
    pub notes: Option<String>,
    /// Free-form viewer-supplied context, stored verbatim under `context`.
    #[serde(default)]
    pub context: Option<Value>,
}

#[derive(Debug, Serialize)]
pub struct EventTagResponse {
    pub id: Uuid,
    pub event_id: Option<Uuid>,
    pub replay_id: Uuid,
    pub tag: String,
    pub tagger_user_id: Option<Uuid>,
    pub notes: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct EventTagSummary {
    pub tag: String,
    pub event_count: i64,
}

#[derive(Debug, Serialize)]
pub struct EventTagsResponse {
    pub tags: Vec<EventTagSummary>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventIdentityResponse {
    pub event_id: Uuid,
    pub replay_id: Uuid,
    pub event_type: String,
    pub frame: Option<i32>,
    pub time_seconds: Option<f64>,
    pub url: String,
}

#[derive(Debug, Serialize)]
struct ErrorResponse {
    error: String,
}

#[derive(Debug)]
pub struct ApiError {
    pub(super) status: StatusCode,
    pub(super) message: String,
}

impl ApiError {
    pub(super) fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }

    pub(super) fn bad_request(error: impl std::fmt::Display) -> Self {
        Self::new(StatusCode::BAD_REQUEST, error.to_string())
    }

    pub(super) fn internal(error: impl std::fmt::Display) -> Self {
        tracing::error!(error = %error, "mechanics request failed");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal server error")
    }
}

impl From<crate::api::replays::ApiError> for ApiError {
    fn from(error: crate::api::replays::ApiError) -> Self {
        let message = error.message().to_owned();
        let status = error.into_response().status();
        Self::new(status, message)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(ErrorResponse {
                error: self.message,
            }),
        )
            .into_response()
    }
}
