use crate::{
    app::AppState,
    auth::{AuthUser, OptionalAuthUser},
};
use axum::{
    extract::{Path, RawQuery, State},
    http::StatusCode,
    response::Redirect,
    Json,
};
use serde_json::Value;
use sqlx::{PgPool, Row};
use uuid::Uuid;

use super::{
    catalog::{canonical_event_type_category, mechanic_timeline_kind},
    enforce_mechanic_scope_visibility,
    events::find_mechanic_events,
    filters::{unescape_like_pattern, MechanicEventFilters},
    require_db,
    types::{
        ApiError, CreateEventReviewPlaylistRequest, EventReviewPlaylist, MechanicEventResponse,
        MechanicEventsQuery, PlaylistBound, PlaylistItem, PlaylistItemClip, PlaylistItemMeta,
        PlaylistItemPerspective, PlaylistItemTarget, PlaylistMeta, PlaylistPage, PlaylistPlayback,
        PlaylistReplay, SavedEventReviewPlaylistResponse, SavedEventReviewPlaylistsResponse,
    },
    upsert_user,
};

const EVENT_REVIEW_PREROLL_SECONDS: f64 = 4.0;
const EVENT_REVIEW_POSTROLL_SECONDS: f64 = 3.0;

pub(super) async fn open_event_review(RawQuery(raw_query): RawQuery) -> Result<Redirect, ApiError> {
    let query = MechanicEventsQuery::from_raw_query(raw_query.as_deref())?;
    let filters = MechanicEventFilters::from_query(query)?;
    Ok(Redirect::temporary(&event_review_player_url(&filters)))
}

pub async fn event_review_playlist(
    OptionalAuthUser(viewer): OptionalAuthUser,
    State(state): State<AppState>,
    RawQuery(raw_query): RawQuery,
) -> Result<Json<EventReviewPlaylist>, ApiError> {
    let query = MechanicEventsQuery::from_raw_query(raw_query.as_deref())?;
    let db = require_db(&state)?;
    let filters = MechanicEventFilters::from_query(query)?;
    enforce_mechanic_scope_visibility(&state, db, &filters, viewer.as_ref()).await?;
    let events = find_mechanic_events(db, &filters, viewer.as_ref().map(|user| user.id))
        .await
        .map_err(ApiError::internal)?;

    Ok(Json(build_review_playlist(
        events,
        "Rocket Sense events review".to_owned(),
        &filters,
        None,
    )))
}

pub async fn list_saved_event_playlists(
    State(state): State<AppState>,
) -> Result<Json<SavedEventReviewPlaylistsResponse>, ApiError> {
    let db = require_db(&state)?;
    let rows = sqlx::query(
        r#"
        SELECT id, project_id, name, description, query, created_by_user_id, created_at, updated_at
        FROM mechanic_review_playlists
        ORDER BY updated_at DESC, id DESC
        "#,
    )
    .fetch_all(db)
    .await
    .map_err(ApiError::internal)?;
    let playlists = rows
        .into_iter()
        .map(saved_playlist_from_row)
        .collect::<Result<Vec<_>, _>>()?;

    Ok(Json(SavedEventReviewPlaylistsResponse {
        count: playlists.len() as u32,
        playlists,
    }))
}

pub async fn create_saved_event_playlist(
    auth_user: AuthUser,
    State(state): State<AppState>,
    Json(request): Json<CreateEventReviewPlaylistRequest>,
) -> Result<(StatusCode, Json<SavedEventReviewPlaylistResponse>), ApiError> {
    let db = require_db(&state)?;
    upsert_user(db, &auth_user)
        .await
        .map_err(ApiError::internal)?;
    let name = request.name.trim();
    if name.is_empty() {
        return Err(ApiError::bad_request("playlist name must not be empty"));
    }
    let description = request
        .description
        .map(|description| description.trim().to_owned())
        .filter(|description| !description.is_empty());
    let raw_spec = request.spec.or(request.query).unwrap_or(Value::Null);
    let spec = normalize_saved_playlist_spec(raw_spec)?;

    let row = sqlx::query(
        r#"
        INSERT INTO mechanic_review_playlists (
            id,
            name,
            description,
            query,
            created_by_user_id
        )
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, project_id, name, description, query, created_by_user_id, created_at, updated_at
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(name)
    .bind(description)
    .bind(spec)
    .bind(auth_user.id)
    .fetch_one(db)
    .await
    .map_err(ApiError::internal)?;

    Ok((StatusCode::CREATED, Json(saved_playlist_from_row(row)?)))
}

pub async fn get_saved_event_playlist(
    State(state): State<AppState>,
    Path(playlist_id): Path<Uuid>,
) -> Result<Json<SavedEventReviewPlaylistResponse>, ApiError> {
    let playlist = get_saved_playlist(require_db(&state)?, playlist_id).await?;
    Ok(Json(playlist))
}

pub async fn saved_event_playlist_manifest(
    OptionalAuthUser(viewer): OptionalAuthUser,
    State(state): State<AppState>,
    Path(playlist_id): Path<Uuid>,
) -> Result<Json<EventReviewPlaylist>, ApiError> {
    let db = require_db(&state)?;
    let playlist = get_saved_playlist(db, playlist_id).await?;
    let filters = MechanicEventFilters::from_playlist_spec(&playlist.spec)?;
    enforce_mechanic_scope_visibility(&state, db, &filters, viewer.as_ref()).await?;
    let events = find_mechanic_events(db, &filters, viewer.as_ref().map(|user| user.id))
        .await
        .map_err(ApiError::internal)?;

    Ok(Json(build_review_playlist(
        events,
        playlist.name,
        &filters,
        Some(playlist.id),
    )))
}

pub(super) fn event_review_player_url(filters: &MechanicEventFilters) -> String {
    let playlist_url = event_review_playlist_url(filters);
    let mut target = String::from("/subtr-actor/?");
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    query.append_pair("reviewPlaylist", &playlist_url);
    if let Some(config) = event_review_player_config_json(filters) {
        query.append_pair("cfg", &config.to_string());
    }
    target.push_str(&query.finish());
    target
}

fn event_review_player_config_json(filters: &MechanicEventFilters) -> Option<Value> {
    let mechanics = event_review_mechanic_timeline_kinds(filters);
    if mechanics.is_empty() {
        return None;
    }

    Some(serde_json::json!({
        "version": 1,
        "playback": {},
        "camera": {},
        "overlays": {
            "timelineEvents": [],
            "timelineRanges": [],
            "mechanics": mechanics,
            "renderEffects": [],
            "followedPlayerHud": false,
            "boostPads": true,
            "boostPickupAnimation": false,
            "hitboxWireframes": false,
            "hitboxOnlyMode": false
        },
        "recording": {},
        "singletonWindows": [],
        "statsWindows": [],
        "moduleConfigs": {}
    }))
}

pub(super) fn event_review_mechanic_timeline_kinds(filters: &MechanicEventFilters) -> Vec<String> {
    let mut mechanics = filters
        .mechanics
        .iter()
        .filter_map(|event_type| mechanic_timeline_kind(event_type))
        .collect::<Vec<_>>();
    mechanics.sort();
    mechanics.dedup();
    mechanics
}

pub(super) fn event_review_playlist_url(filters: &MechanicEventFilters) -> String {
    event_review_playlist_url_with_offset(filters, filters.offset)
}

fn event_review_playlist_url_with_offset(filters: &MechanicEventFilters, offset: u32) -> String {
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    if let Some(pattern) = &filters.replay_set.search_pattern {
        query.append_pair("q", &unescape_like_pattern(pattern));
    }
    for event_id in &filters.event_ids {
        query.append_pair("event-id", &event_id.to_string());
    }
    for mechanic in &filters.mechanics {
        query.append_pair("event-type", mechanic);
    }
    for category in &filters.event_categories {
        query.append_pair("event-category", category);
    }
    for detector in &filters.detectors {
        query.append_pair("detector", detector);
    }
    for pattern in &filters.player_name_patterns {
        query.append_pair("player-name", &unescape_like_pattern(pattern));
    }
    for player_id in &filters.player_ids {
        query.append_pair("player-id", player_id);
    }
    for playlist in &filters.replay_set.playlists {
        query.append_pair("playlist", playlist);
    }
    for tag in &filters.tags {
        query.append_pair("tag", tag);
    }
    for map in &filters.replay_set.maps {
        query.append_pair("map", map);
    }
    if let Some(pro) = filters.replay_set.pro {
        query.append_pair("pro", if pro { "true" } else { "false" });
    }
    if let Some(uploader_user_id) = filters.replay_set.uploader_user_id {
        query.append_pair("uploader", &uploader_user_id.to_string());
    }
    if let Some(group_id) = filters.replay_set.group_id {
        query.append_pair("group", &group_id.to_string());
    }
    if let Some(project_id) = filters.replay_set.project_id {
        query.append_pair("project", &project_id.to_string());
    }
    if let Some(status) = &filters.review_status {
        query.append_pair("review-status", status);
    }
    if let Some(confidence) = filters.min_confidence {
        query.append_pair("min-confidence", &confidence.to_string());
    }
    if let Some(replay_id) = filters.replay_id {
        query.append_pair("replay-id", &replay_id.to_string());
    }
    if let Some(created_after) = filters.replay_set.created_after {
        query.append_pair("created-after", &created_after.to_rfc3339());
    }
    if let Some(created_before) = filters.replay_set.created_before {
        query.append_pair("created-before", &created_before.to_rfc3339());
    }
    if let Some(replay_date_after) = filters.replay_set.replay_date_after {
        query.append_pair("replay-date-after", &replay_date_after.to_rfc3339());
    }
    if let Some(replay_date_before) = filters.replay_set.replay_date_before {
        query.append_pair("replay-date-before", &replay_date_before.to_rfc3339());
    }
    if let Some(event_created_after) = filters.event_created_after {
        query.append_pair("event-created-after", &event_created_after.to_rfc3339());
    }
    if let Some(event_created_before) = filters.event_created_before {
        query.append_pair("event-created-before", &event_created_before.to_rfc3339());
    }
    for kind in &filters.payload_kinds {
        query.append_pair("payload-kind", kind);
    }
    for direction in &filters.payload_directions {
        query.append_pair("payload-direction", direction);
    }
    for direction in &filters.payload_setup_rotation_directions {
        query.append_pair("payload-setup-rotation-direction", direction);
    }
    query.append_pair("count", &filters.count.to_string());
    query.append_pair("offset", &offset.to_string());

    let query_string = query.finish();
    if query_string.is_empty() {
        "/api/v1/events/review-playlist".to_owned()
    } else {
        format!("/api/v1/events/review-playlist?{query_string}")
    }
}

pub(super) fn normalize_saved_playlist_spec(spec: Value) -> Result<Value, ApiError> {
    let spec = if spec.is_null() {
        serde_json::json!({})
    } else {
        spec
    };
    let filters = MechanicEventFilters::from_playlist_spec(&spec)?;
    let source_kind = spec
        .as_object()
        .and_then(|object| object.get("source"))
        .and_then(Value::as_object)
        .and_then(|source| source.get("kind"))
        .and_then(Value::as_str)
        .unwrap_or("query");

    if source_kind == "snapshot" {
        Ok(serde_json::json!({
            "source": {
                "kind": "snapshot",
                "entity": "event",
                "itemIds": filters.event_ids,
            },
            "page": {
                "limit": filters.count,
                "offset": filters.offset,
            },
        }))
    } else {
        Ok(playlist_spec_from_filters(&filters))
    }
}

pub(super) fn playlist_spec_from_filters(filters: &MechanicEventFilters) -> Value {
    serde_json::json!({
        "source": {
            "kind": "query",
            "entity": "event",
            "filters": {
                "q": filters.replay_set.search_pattern.as_ref().map(|pattern| unescape_like_pattern(pattern)),
                "eventIds": filters.event_ids,
                "eventTypes": filters.mechanics,
                "eventCategories": filters.event_categories,
                "detectors": filters.detectors,
                "playerNames": filters.player_name_patterns.iter().map(|pattern| unescape_like_pattern(pattern)).collect::<Vec<_>>(),
                "playerIds": filters.player_ids,
                "playlists": filters.replay_set.playlists,
                "tags": filters.tags,
                "gameTypes": filters.replay_set.game_types,
                "teamSizes": filters.replay_set.team_sizes,
                "maps": filters.replay_set.maps,
                "pro": filters.replay_set.pro,
                "uploader": filters.replay_set.uploader_user_id,
                "group": filters.replay_set.group_id,
                "project": filters.replay_set.project_id,
                "reviewStatus": filters.review_status,
                "minConfidence": filters.min_confidence,
                "replayId": filters.replay_id,
                "createdAfter": filters.replay_set.created_after,
                "createdBefore": filters.replay_set.created_before,
                "replayDateAfter": filters.replay_set.replay_date_after,
                "replayDateBefore": filters.replay_set.replay_date_before,
                "eventCreatedAfter": filters.event_created_after,
                "eventCreatedBefore": filters.event_created_before,
                "payloadKinds": filters.payload_kinds,
                "payloadDirections": filters.payload_directions,
                "payloadSetupRotationDirections": filters.payload_setup_rotation_directions,
            },
        },
        "page": {
            "limit": filters.count,
            "offset": filters.offset,
        },
    })
}

fn saved_playlist_from_row(
    row: sqlx::postgres::PgRow,
) -> Result<SavedEventReviewPlaylistResponse, ApiError> {
    let id: Uuid = row.try_get("id").map_err(ApiError::internal)?;
    Ok(SavedEventReviewPlaylistResponse {
        id,
        project_id: row.try_get("project_id").map_err(ApiError::internal)?,
        name: row.try_get("name").map_err(ApiError::internal)?,
        description: row.try_get("description").map_err(ApiError::internal)?,
        spec: normalize_saved_playlist_spec(row.try_get("query").map_err(ApiError::internal)?)?,
        created_by_user_id: row
            .try_get("created_by_user_id")
            .map_err(ApiError::internal)?,
        created_at: row.try_get("created_at").map_err(ApiError::internal)?,
        updated_at: row.try_get("updated_at").map_err(ApiError::internal)?,
        manifest_url: format!("/api/v1/events/playlists/{id}/manifest"),
    })
}

async fn get_saved_playlist(
    pool: &PgPool,
    playlist_id: Uuid,
) -> Result<SavedEventReviewPlaylistResponse, ApiError> {
    let row = sqlx::query(
        r#"
        SELECT id, project_id, name, description, query, created_by_user_id, created_at, updated_at
        FROM mechanic_review_playlists
        WHERE id = $1
        "#,
    )
    .bind(playlist_id)
    .fetch_optional(pool)
    .await
    .map_err(ApiError::internal)?
    .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "events review playlist not found"))?;

    saved_playlist_from_row(row)
}

pub(super) fn build_review_playlist(
    events: Vec<MechanicEventResponse>,
    label: String,
    filters: &MechanicEventFilters,
    saved_playlist_id: Option<Uuid>,
) -> EventReviewPlaylist {
    let mut replays = Vec::<(Uuid, Option<String>)>::new();
    for event in &events {
        if !replays
            .iter()
            .any(|(replay_id, _)| *replay_id == event.replay_id)
        {
            replays.push((event.replay_id, event.replay_label.clone()));
        }
    }
    let count = events.len() as u32;
    let next = (count == filters.count).then(|| {
        event_review_playlist_url_with_offset(filters, filters.offset.saturating_add(count))
    });
    let previous = (filters.offset > 0).then(|| {
        event_review_playlist_url_with_offset(filters, filters.offset.saturating_sub(filters.count))
    });

    EventReviewPlaylist {
        version: 1,
        kind: "playlist",
        label,
        playback: PlaylistPlayback {
            advance_mode: "manual",
            end_mode: "stop",
            time_base: "rawReplay",
        },
        page: PlaylistPage {
            next,
            previous,
            count,
            limit: filters.count,
            offset: filters.offset,
        },
        replays: replays
            .into_iter()
            .map(|(replay_id, replay_label)| PlaylistReplay {
                id: replay_id.to_string(),
                path: format!("/api/v1/replays/{replay_id}/file"),
                label: replay_label.unwrap_or_else(|| replay_id.to_string()),
                meta: serde_json::json!({ "rocketSenseReplayId": replay_id }),
            })
            .collect(),
        items: events
            .into_iter()
            .enumerate()
            .map(|(index, event)| playlist_item(index, event))
            .collect(),
        meta: PlaylistMeta {
            spec: playlist_spec_from_filters(filters),
            saved_playlist_id,
        },
    }
}

pub(super) fn playlist_item(index: usize, event: MechanicEventResponse) -> PlaylistItem {
    let event_time = event
        .event_time
        .or(event.end_time)
        .or(event.start_time)
        .unwrap_or(0.0);
    let start_time = event.start_time.unwrap_or(event_time);
    let end_time = event.end_time.unwrap_or(event_time);
    let clip_start = (start_time - EVENT_REVIEW_PREROLL_SECONDS).max(0.0);
    let clip_end = (end_time + EVENT_REVIEW_POSTROLL_SECONDS).max(clip_start + 0.5);
    let (start_bound, end_bound) = playlist_playback_bounds(clip_start, clip_end);
    let event_type_label = event.event_type_label.clone();
    let mechanic_label = event_type_label.clone();
    let player_id = event.player_id.clone();
    let player_name = event.player_name.clone();
    let perspective =
        (player_id.is_some() || player_name.is_some()).then(|| PlaylistItemPerspective {
            kind: "player",
            player_id: player_id.clone(),
            player_name: player_name.clone(),
            ball_cam: "player",
            use_player_camera_settings: true,
        });
    let item_label = "review item";
    let label = event
        .player_name
        .as_deref()
        .map(|player_label| {
            format!(
                "{player_label} - {event_type_label} {item_label} {}",
                index + 1
            )
        })
        .unwrap_or_else(|| format!("{event_type_label} {item_label} {}", index + 1));

    PlaylistItem {
        id: event.id.to_string(),
        replay: event.replay_id.to_string(),
        start: start_bound,
        end: end_bound,
        label,
        perspective,
        meta: PlaylistItemMeta {
            event_id: event.id,
            event_type: event.event_type,
            event_type_label,
            event_category: canonical_event_type_category(&event.mechanic, &event.event_category)
                .to_owned(),
            mechanic: event.mechanic,
            mechanic_label,
            detector: event.detector,
            confidence: event.confidence,
            reason: event.reason,
            player_id: player_id.clone(),
            player_name,
            team: event.team.map(|team| {
                if team == 0 {
                    "blue".to_owned()
                } else {
                    "orange".to_owned()
                }
            }),
            review_status: event.review_status,
            tags: event.tags,
            clip: PlaylistItemClip {
                start_time: clip_start,
                end_time: clip_end,
                preroll_seconds: start_time - clip_start,
                postroll_seconds: clip_end - end_time,
            },
            target: PlaylistItemTarget {
                kind: "event",
                player_id,
                start_time: event.start_time,
                end_time: event.end_time,
                event_time: event.event_time,
                start_frame: event.start_frame,
                end_frame: event.end_frame,
                event_frame: event.event_frame,
            },
            event: event.payload,
        },
    }
}

fn playlist_playback_bounds(clip_start: f64, clip_end: f64) -> (PlaylistBound, PlaylistBound) {
    (
        PlaylistBound {
            kind: "time",
            value: clip_start,
        },
        PlaylistBound {
            kind: "time",
            value: clip_end,
        },
    )
}
