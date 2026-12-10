use crate::{api::visibility, app::AppState, auth::OptionalAuthUser};
use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde_json::Value;
use sqlx::{PgPool, Postgres, QueryBuilder, Row};
use uuid::Uuid;

use super::{
    require_db, require_event_viewer_access,
    tags::normalize_tag,
    types::{ApiError, EventIdentityResponse},
};

/// Compact, stable coordinates for identifying one detected event without the
/// payload, nearby-event context, or replay download metadata in a case export.
pub async fn get_event_identity(
    OptionalAuthUser(viewer): OptionalAuthUser,
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(event_id): Path<Uuid>,
) -> Result<Json<EventIdentityResponse>, ApiError> {
    let db = require_db(&state)?;
    require_event_viewer_access(&state, db, event_id, viewer.as_ref()).await?;
    let row = sqlx::query(
        r#"
        SELECT
            event.replay_id,
            event_type.key AS event_type,
            COALESCE(event.event_frame, event.start_frame) AS frame,
            COALESCE(event.event_time, event.start_time) AS time_seconds
        FROM play_events event
        JOIN event_types event_type ON event_type.id = event.event_type_id
        WHERE event.id = $1
        "#,
    )
    .bind(event_id)
    .fetch_optional(db)
    .await
    .map_err(ApiError::internal)?
    .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "event not found"))?;
    let replay_id: Uuid = row.try_get("replay_id").map_err(ApiError::internal)?;
    let event_type: String = row.try_get("event_type").map_err(ApiError::internal)?;
    let base = request_base_url(&headers);

    Ok(Json(EventIdentityResponse {
        event_id,
        replay_id,
        url: event_rocket_sense_url(base.as_deref(), replay_id, &event_type, event_id),
        event_type,
        frame: row.try_get("frame").map_err(ApiError::internal)?,
        time_seconds: row.try_get("time_seconds").map_err(ApiError::internal)?,
    }))
}

pub(super) fn event_rocket_sense_url(
    base_url: Option<&str>,
    replay_id: Uuid,
    event_type: &str,
    event_id: Uuid,
) -> String {
    let stat_group = if event_type == "goal_context" {
        "goals"
    } else {
        "mechanics"
    };
    format!(
        "{}/replays/{replay_id}/stats/{stat_group}?event={event_id}",
        base_url.unwrap_or("")
    )
}

/// Self-contained "consider this" export for one event.
pub async fn export_event_case(
    OptionalAuthUser(viewer): OptionalAuthUser,
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(event_id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let db = require_db(&state)?;
    require_event_viewer_access(&state, db, event_id, viewer.as_ref()).await?;
    let base = request_base_url(&headers);
    let case = build_subtr_actor_case(db, event_id, base.as_deref())
        .await?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "event not found"))?;
    Ok(Json(case))
}

/// Bulk export: every event carrying a tag, as a set of `subtr_actor_case`s.
pub async fn export_tag_cases(
    OptionalAuthUser(viewer): OptionalAuthUser,
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(tag): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let db = require_db(&state)?;
    let tag = normalize_tag(&tag)?;
    let base = request_base_url(&headers);
    let mut event_query = QueryBuilder::<Postgres>::new(
        "SELECT DISTINCT tag_row.event_id FROM event_tags tag_row \
         JOIN play_events event ON event.id = tag_row.event_id \
         JOIN replays replay ON replay.id = event.replay_id \
         WHERE tag_row.tag = ",
    );
    event_query.push_bind(&tag);
    visibility::push_replay_list_visibility(
        &mut event_query,
        "replay",
        viewer.as_ref().map(|user| user.id),
    );
    event_query.push(" ORDER BY tag_row.event_id");
    let event_ids: Vec<Uuid> = event_query
        .build_query_scalar()
        .fetch_all(db)
        .await
        .map_err(ApiError::internal)?;
    let mut cases = Vec::with_capacity(event_ids.len());
    for event_id in event_ids {
        if let Some(case) = build_subtr_actor_case(db, event_id, base.as_deref()).await? {
            cases.push(case);
        }
    }
    Ok(Json(serde_json::json!({
        "version": 1,
        "kind": "subtr_actor_case_set",
        "tag": tag,
        "count": cases.len(),
        "cases": cases,
    })))
}

/// Reconstruct the request's public origin (`https://host`) so exported URLs
/// are absolute and fetchable outside rocket-sense. Honors the reverse-proxy
/// `x-forwarded-*` headers; falls back to relative URLs when no host is known.
fn request_base_url(headers: &HeaderMap) -> Option<String> {
    let host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(axum::http::header::HOST))
        .and_then(|value| value.to_str().ok())
        .map(|value| value.split(',').next().unwrap_or(value).trim().to_owned())
        .filter(|value| !value.is_empty())?;
    let scheme = headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .map(|value| value.split(',').next().unwrap_or(value).trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "https".to_owned());
    Some(format!("{scheme}://{host}"))
}

/// Build the `subtr_actor_case` JSON for an event. Constructed entirely in SQL
/// (`jsonb_build_object`) so there is no per-column Rust decode to drift out of
/// sync with the schema. `base_url` is `""` for relative URLs.
async fn build_subtr_actor_case(
    db: &PgPool,
    event_id: Uuid,
    base_url: Option<&str>,
) -> Result<Option<Value>, ApiError> {
    let base = base_url.unwrap_or("");
    let row = sqlx::query(
        r#"
        SELECT jsonb_build_object(
            'version', 1,
            'kind', 'subtr_actor_case',
            'summary', format(
                '%s%s at frame %s (replay %s) — %s tag(s) applied',
                event_type.display_name,
                CASE
                    WHEN NULLIF(replay_player.name, '') IS NOT NULL
                        THEN ' by ' || replay_player.name
                    ELSE ''
                END,
                COALESCE(event.event_frame, event.start_frame),
                replay.id,
                (SELECT count(*) FROM event_tags et WHERE et.event_id = event.id)
            ),
            'replay', jsonb_strip_nulls(jsonb_build_object(
                'id', replay.id,
                'analysisRunId', event.analysis_run_id,
                'label', NULLIF(replay.original_file_name, ''),
                'fileSha256', replay.file_sha256,
                'fileUrl', $2 || '/api/v1/replays/' || replay.id::text || '/file',
                'rocketSenseUrl', CASE
                    WHEN $2 = '' THEN NULL
                    ELSE $2 || '/replays/' || replay.id::text || '/stats/' ||
                        CASE event_type.key
                            WHEN 'goal_context' THEN 'goals'
                            ELSE 'mechanics'
                        END || '?event=' || event.id::text
                END
            )),
            'subject', CASE
                WHEN event.primary_subject_kind IS NULL THEN NULL
                ELSE jsonb_strip_nulls(jsonb_build_object(
                    'kind', event.primary_subject_kind,
                    'id', event.primary_subject_id,
                    'playerName', NULLIF(replay_player.name, ''),
                    'team', CASE event.team
                        WHEN 0 THEN 'blue'
                        WHEN 1 THEN 'orange'
                        ELSE NULL
                    END
                ))
            END,
            'moment', jsonb_strip_nulls(jsonb_build_object(
                'startFrame', event.start_frame,
                'endFrame', event.end_frame,
                'eventFrame', event.event_frame,
                'startTime', event.start_time,
                'endTime', event.end_time,
                'eventTime', event.event_time,
                'durationSeconds', event.duration_seconds
            )),
            'detectedEvent', jsonb_strip_nulls(jsonb_build_object(
                'id', event.id,
                'eventType', event_type.key,
                'eventTypeLabel', event_type.display_name,
                'eventCategory', event_type.category,
                'detector', event.source,
                'sourceStream', event.source_stream,
                'sourceIndex', event.source_index,
                'confidence', event.confidence,
                'payload', COALESCE(payload.payload, '{}'::jsonb)
            )),
            'tags', COALESCE((
                SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                    'tag', tag_row.tag,
                    'notes', tag_row.notes,
                    'taggerUserId', tag_row.tagger_user_id,
                    'createdAt', tag_row.created_at
                )) ORDER BY tag_row.created_at)
                FROM event_tags tag_row
                WHERE tag_row.event_id = event.id
            ), '[]'::jsonb),
            'nearbyEvents', COALESCE((
                SELECT jsonb_agg(nearby.event_json ORDER BY nearby.anchor_frame)
                FROM (
                    SELECT
                        jsonb_strip_nulls(jsonb_build_object(
                            'id', other.id,
                            'eventType', other_type.key,
                            'detector', other.source,
                            'primarySubjectId', other.primary_subject_id,
                            'startFrame', other.start_frame,
                            'endFrame', other.end_frame,
                            'eventFrame', other.event_frame,
                            'eventTime', other.event_time,
                            'confidence', other.confidence,
                            'payload', COALESCE(other_payload.payload, '{}'::jsonb)
                        )) AS event_json,
                        COALESCE(other.event_frame, other.start_frame, 0) AS anchor_frame
                    FROM play_events other
                    JOIN event_types other_type
                      ON other_type.id = other.event_type_id
                    LEFT JOIN play_event_payloads other_payload
                      ON other_payload.event_id = other.id
                    WHERE other.replay_id = event.replay_id
                      AND other.analysis_run_id = event.analysis_run_id
                      AND other.id <> event.id
                      AND COALESCE(other.event_frame, other.start_frame) IS NOT NULL
                      AND COALESCE(other.event_frame, other.start_frame) BETWEEN
                          COALESCE(event.start_frame, event.event_frame, 0) - 150
                          AND COALESCE(event.end_frame, event.event_frame, 0) + 150
                    ORDER BY anchor_frame
                    LIMIT 60
                ) nearby
            ), '[]'::jsonb)
        ) AS case_json
        FROM play_events event
        JOIN event_types event_type
          ON event_type.id = event.event_type_id
        JOIN replays replay
          ON replay.id = event.replay_id
        LEFT JOIN play_event_payloads payload
          ON payload.event_id = event.id
        LEFT JOIN replay_players replay_player
          ON replay_player.replay_id = event.replay_id
         AND event.primary_subject_kind = 'player'
         AND replay_player.platform IS NOT NULL
         AND replay_player.platform_player_id IS NOT NULL
         AND concat(replay_player.platform, ':', replay_player.platform_player_id) = event.primary_subject_id
        WHERE event.id = $1
        LIMIT 1
        "#,
    )
    .bind(event_id)
    .bind(base)
    .fetch_optional(db)
    .await
    .map_err(ApiError::internal)?;

    match row {
        Some(row) => Ok(Some(row.try_get("case_json").map_err(ApiError::internal)?)),
        None => Ok(None),
    }
}
