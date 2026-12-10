use crate::{
    app::AppState,
    auth::{AuthUser, OptionalAuthUser},
};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use serde_json::Value;
use sqlx::Row;
use uuid::Uuid;

use super::{
    require_db, require_event_viewer_access,
    types::{
        ApiError, CreateEventTagRequest, EventTagResponse, EventTagSummary, EventTagsResponse,
    },
    upsert_user,
};

// Free-form user tags on events.
//
// Tags are deliberately lighter than `event_reviews`: no status enum, just a
// label a user sticks on a moment. Their payoff is the export — filtering by
// tag yields a self-contained `subtr_actor_case` (replay download URL + identity
// + frame/time window + detected payload + nearby events) you can hand straight
// to subtr-actor and say "consider this".

/// Normalize/validate a tag. Kept to a URL- and identifier-safe charset so it
/// can live in a `DELETE /events/{id}/tags/{tag}` path segment and map cleanly
/// onto subtr-actor test names.
pub(super) fn normalize_tag(value: &str) -> Result<String, ApiError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(ApiError::bad_request("tag must not be empty"));
    }
    if trimmed.chars().count() > 64 {
        return Err(ApiError::bad_request("tag must be at most 64 characters"));
    }
    if !trimmed
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || matches!(character, '_' | '-' | '.'))
    {
        return Err(ApiError::bad_request(
            "tag may only contain ASCII letters, digits, '_', '-', and '.'",
        ));
    }
    Ok(trimmed.to_owned())
}

/// Apply a tag to a detected event. Idempotent per (event, tag, user): a repeat
/// refreshes notes/context/snapshot rather than stacking duplicate rows.
pub async fn create_event_tag(
    auth_user: AuthUser,
    State(state): State<AppState>,
    Path(event_id): Path<Uuid>,
    Json(request): Json<CreateEventTagRequest>,
) -> Result<(StatusCode, Json<EventTagResponse>), ApiError> {
    let db = require_db(&state)?;
    require_event_viewer_access(&state, db, event_id, Some(&auth_user)).await?;
    upsert_user(db, &auth_user)
        .await
        .map_err(ApiError::internal)?;
    let tag = normalize_tag(&request.tag)?;
    let context = match request.context {
        Some(Value::Object(map)) => Value::Object(map),
        Some(Value::Null) | None => serde_json::json!({}),
        Some(_) => return Err(ApiError::bad_request("context must be a JSON object")),
    };
    let notes = request
        .notes
        .map(|notes| notes.trim().to_owned())
        .filter(|notes| !notes.is_empty());

    let row = sqlx::query(
        r#"
        WITH target_event AS (
            SELECT
                event.id,
                event.replay_id,
                event.analysis_run_id,
                event.source,
                event.source_stream,
                event.source_index,
                event.source_event_id,
                event.primary_subject_kind,
                event.primary_subject_id,
                event.team,
                event.start_frame,
                event.end_frame,
                event.event_frame,
                event.start_time,
                event.end_time,
                event.event_time,
                event.duration_seconds,
                event.confidence,
                event_type.key AS event_type_key,
                event_type.display_name AS event_type_label,
                event_type.category AS event_category,
                payload.payload
            FROM play_events event
            JOIN event_types event_type
              ON event_type.id = event.event_type_id
            LEFT JOIN play_event_payloads payload
              ON payload.event_id = event.id
            WHERE event.id = $1
        )
        INSERT INTO event_tags (
            id,
            event_id,
            replay_id,
            tag,
            tagger_user_id,
            event_frame,
            start_frame,
            end_frame,
            event_time,
            notes,
            context,
            event_snapshot
        )
        SELECT
            $2,
            target_event.id,
            target_event.replay_id,
            $3,
            $4,
            target_event.event_frame,
            target_event.start_frame,
            target_event.end_frame,
            target_event.event_time,
            $5,
            $6,
            jsonb_strip_nulls(jsonb_build_object(
                'id', target_event.id,
                'analysisRunId', target_event.analysis_run_id,
                'replayId', target_event.replay_id,
                'eventType', jsonb_build_object(
                    'key', target_event.event_type_key,
                    'displayName', target_event.event_type_label,
                    'category', target_event.event_category
                ),
                'source', target_event.source,
                'sourceStream', target_event.source_stream,
                'sourceIndex', target_event.source_index,
                'sourceEventId', target_event.source_event_id,
                'primarySubject', CASE
                    WHEN target_event.primary_subject_kind IS NULL THEN NULL
                    ELSE jsonb_build_object(
                        'kind', target_event.primary_subject_kind,
                        'id', target_event.primary_subject_id
                    )
                END,
                'team', target_event.team,
                'frames', jsonb_strip_nulls(jsonb_build_object(
                    'start', target_event.start_frame,
                    'end', target_event.end_frame,
                    'event', target_event.event_frame
                )),
                'times', jsonb_strip_nulls(jsonb_build_object(
                    'start', target_event.start_time,
                    'end', target_event.end_time,
                    'event', target_event.event_time,
                    'duration', target_event.duration_seconds
                )),
                'confidence', target_event.confidence,
                'payload', COALESCE(target_event.payload, '{}'::jsonb)
            ))
        FROM target_event
        ON CONFLICT (event_id, tag, tagger_user_id) WHERE event_id IS NOT NULL
        DO UPDATE SET
            notes = EXCLUDED.notes,
            context = EXCLUDED.context,
            event_snapshot = EXCLUDED.event_snapshot,
            created_at = now()
        RETURNING id, event_id, replay_id, tag, tagger_user_id, notes, created_at
        "#,
    )
    .bind(event_id)
    .bind(Uuid::now_v7())
    .bind(&tag)
    .bind(auth_user.id)
    .bind(notes.as_deref())
    .bind(context)
    .fetch_optional(db)
    .await
    .map_err(ApiError::internal)?
    .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "event not found"))?;

    Ok((
        StatusCode::CREATED,
        Json(EventTagResponse {
            id: row.try_get("id").map_err(ApiError::internal)?,
            event_id: row.try_get("event_id").map_err(ApiError::internal)?,
            replay_id: row.try_get("replay_id").map_err(ApiError::internal)?,
            tag: row.try_get("tag").map_err(ApiError::internal)?,
            tagger_user_id: row.try_get("tagger_user_id").map_err(ApiError::internal)?,
            notes: row.try_get("notes").map_err(ApiError::internal)?,
            created_at: row.try_get("created_at").map_err(ApiError::internal)?,
        }),
    ))
}

/// Remove a tag the calling user applied to an event.
pub async fn delete_event_tag(
    auth_user: AuthUser,
    State(state): State<AppState>,
    Path((event_id, tag)): Path<(Uuid, String)>,
) -> Result<StatusCode, ApiError> {
    let db = require_db(&state)?;
    require_event_viewer_access(&state, db, event_id, Some(&auth_user)).await?;
    let tag = normalize_tag(&tag)?;
    let result = sqlx::query(
        "DELETE FROM event_tags WHERE event_id = $1 AND tag = $2 AND tagger_user_id = $3",
    )
    .bind(event_id)
    .bind(&tag)
    .bind(auth_user.id)
    .execute(db)
    .await
    .map_err(ApiError::internal)?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "tag not found"));
    }
    Ok(StatusCode::NO_CONTENT)
}

/// The tag vocabulary in use, with how many distinct events carry each tag.
pub async fn list_event_tags(
    State(state): State<AppState>,
) -> Result<Json<EventTagsResponse>, ApiError> {
    let db = require_db(&state)?;
    let rows = sqlx::query(
        r#"
        SELECT tag, COUNT(DISTINCT COALESCE(event_id::text, id::text)) AS event_count
        FROM event_tags
        GROUP BY tag
        ORDER BY event_count DESC, tag
        "#,
    )
    .fetch_all(db)
    .await
    .map_err(ApiError::internal)?;
    let tags = rows
        .into_iter()
        .map(|row| {
            Ok(EventTagSummary {
                tag: row.try_get("tag").map_err(ApiError::internal)?,
                event_count: row.try_get("event_count").map_err(ApiError::internal)?,
            })
        })
        .collect::<Result<Vec<_>, ApiError>>()?;
    Ok(Json(EventTagsResponse { tags }))
}

/// All tags applied to a single event.
pub async fn list_event_tags_for_event(
    OptionalAuthUser(viewer): OptionalAuthUser,
    State(state): State<AppState>,
    Path(event_id): Path<Uuid>,
) -> Result<Json<Vec<EventTagResponse>>, ApiError> {
    let db = require_db(&state)?;
    require_event_viewer_access(&state, db, event_id, viewer.as_ref()).await?;
    let rows = sqlx::query(
        r#"
        SELECT id, event_id, replay_id, tag, tagger_user_id, notes, created_at
        FROM event_tags
        WHERE event_id = $1
        ORDER BY created_at, tag
        "#,
    )
    .bind(event_id)
    .fetch_all(db)
    .await
    .map_err(ApiError::internal)?;
    let tags = rows
        .into_iter()
        .map(|row| {
            Ok(EventTagResponse {
                id: row.try_get("id").map_err(ApiError::internal)?,
                event_id: row.try_get("event_id").map_err(ApiError::internal)?,
                replay_id: row.try_get("replay_id").map_err(ApiError::internal)?,
                tag: row.try_get("tag").map_err(ApiError::internal)?,
                tagger_user_id: row.try_get("tagger_user_id").map_err(ApiError::internal)?,
                notes: row.try_get("notes").map_err(ApiError::internal)?,
                created_at: row.try_get("created_at").map_err(ApiError::internal)?,
            })
        })
        .collect::<Result<Vec<_>, ApiError>>()?;
    Ok(Json(tags))
}
