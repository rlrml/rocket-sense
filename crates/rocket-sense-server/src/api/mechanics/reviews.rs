use crate::{api::visibility, app::AppState, auth::AuthUser};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use serde_json::Value;
use sqlx::Row;
use uuid::Uuid;

use super::{
    catalog::normalize_reviewed_event_type_key,
    filters::normalize_review_status,
    require_db, require_event_viewer_access,
    types::{
        ApiError, CreateMissedEventReviewRequest, CreateReviewRequest, CreateReviewResponse,
        MissedEventReviewResponse,
    },
    upsert_user,
};

/// Source tag stored in `event_snapshot.source` for human-authored missed
/// events, so they are distinguishable from detector-backed reviews.
pub(crate) const MISSED_EVENT_REVIEW_SOURCE: &str = "rocket-sense:manual-missed";

pub async fn create_mechanic_event_review(
    auth_user: AuthUser,
    State(state): State<AppState>,
    Path(event_id): Path<Uuid>,
    Json(request): Json<CreateReviewRequest>,
) -> Result<(StatusCode, Json<CreateReviewResponse>), ApiError> {
    let db = require_db(&state)?;
    require_event_viewer_access(&state, db, event_id, Some(&auth_user)).await?;
    upsert_user(db, &auth_user)
        .await
        .map_err(ApiError::internal)?;
    let status = normalize_review_status(&request.status)?;
    let reviewed_event_type_key = request
        .reviewed_mechanic
        .as_deref()
        .map(normalize_reviewed_event_type_key)
        .transpose()?;
    validate_review_request(&request)?;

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
                event.created_at,
                event_type.key AS event_type_key,
                event_type.display_name AS event_type_label,
                event_type.category AS event_category,
                payload.payload,
                attributes.attributes,
                mechanic_detail.mechanic,
                mechanic_detail.properties AS mechanic_properties
            FROM play_events event
            JOIN event_types event_type
              ON event_type.id = event.event_type_id
            LEFT JOIN play_event_payloads payload
              ON payload.event_id = event.id
            LEFT JOIN play_event_attributes attributes
              ON attributes.event_id = event.id
            LEFT JOIN play_event_mechanic_details mechanic_detail
              ON mechanic_detail.event_id = event.id
            WHERE event.id = $1
        )
        INSERT INTO event_reviews (
            id,
            event_id,
            replay_id,
            reviewer_user_id,
            status,
            reviewed_event_type_key,
            reviewed_subject_kind,
            reviewed_subject_id,
            reviewed_start_frame,
            reviewed_end_frame,
            reviewed_event_frame,
            confidence,
            notes,
            event_snapshot
        )
        SELECT
            $2,
            target_event.id,
            target_event.replay_id,
            $3,
            $4,
            COALESCE($5, target_event.event_type_key),
            COALESCE($6, target_event.primary_subject_kind),
            COALESCE($7, target_event.primary_subject_id),
            COALESCE($8, target_event.start_frame),
            COALESCE($9, target_event.end_frame),
            COALESCE($10, target_event.event_frame),
            COALESCE($11, target_event.confidence),
            $12,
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
                'payload', COALESCE(target_event.payload, '{}'::jsonb),
                'attributes', COALESCE(target_event.attributes, '{}'::jsonb),
                'mechanicDetails', CASE
                    WHEN target_event.mechanic IS NULL THEN NULL
                    ELSE jsonb_build_object(
                        'mechanic', target_event.mechanic,
                        'properties', target_event.mechanic_properties
                    )
                END,
                'createdAt', target_event.created_at
            ))
        FROM target_event
        RETURNING id, event_id AS mechanic_event_id, replay_id, reviewer_user_id, status, created_at
        "#,
    )
    .bind(event_id)
    .bind(Uuid::now_v7())
    .bind(auth_user.id)
    .bind(&status)
    .bind(reviewed_event_type_key.as_deref())
    .bind(request.reviewed_subject_kind)
    .bind(request.reviewed_subject_id)
    .bind(request.reviewed_start_frame)
    .bind(request.reviewed_end_frame)
    .bind(request.reviewed_event_frame)
    .bind(request.confidence)
    .bind(request.notes)
    .fetch_optional(db)
    .await
    .map_err(ApiError::internal)?
    .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "mechanic event not found"))?;

    Ok((
        StatusCode::CREATED,
        Json(CreateReviewResponse {
            id: row.try_get("id").map_err(ApiError::internal)?,
            mechanic_event_id: row
                .try_get("mechanic_event_id")
                .map_err(ApiError::internal)?,
            replay_id: row.try_get("replay_id").map_err(ApiError::internal)?,
            reviewer_user_id: row
                .try_get("reviewer_user_id")
                .map_err(ApiError::internal)?,
            status: row.try_get("status").map_err(ApiError::internal)?,
            created_at: row.try_get("created_at").map_err(ApiError::internal)?,
        }),
    ))
}

pub async fn create_missed_event_review(
    auth_user: AuthUser,
    State(state): State<AppState>,
    Json(request): Json<CreateMissedEventReviewRequest>,
) -> Result<(StatusCode, Json<MissedEventReviewResponse>), ApiError> {
    let db = require_db(&state)?;
    if !visibility::can_view_replay(&state, db, request.replay_id, Some(&auth_user))
        .await
        .map_err(|error| ApiError::internal(error.message()))?
    {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "replay not found"));
    }
    upsert_user(db, &auth_user)
        .await
        .map_err(ApiError::internal)?;

    let status = match request.status.as_deref() {
        Some(raw) => normalize_review_status(raw)?,
        None => "confirmed".to_owned(),
    };
    let reviewed_event_type_key = normalize_reviewed_event_type_key(&request.reviewed_mechanic)?;
    validate_missed_event_review_request(&request)?;

    let event_snapshot =
        build_missed_event_snapshot(&request, &reviewed_event_type_key, &status, auth_user.id);

    // INSERT ... SELECT FROM replays gates on the replay existing: a bogus
    // replay_id yields zero rows (404) rather than a foreign-key 500.
    let row = sqlx::query(
        r#"
        INSERT INTO event_reviews (
            id,
            event_id,
            replay_id,
            reviewer_user_id,
            status,
            reviewed_event_type_key,
            reviewed_subject_kind,
            reviewed_subject_id,
            reviewed_start_frame,
            reviewed_end_frame,
            reviewed_event_frame,
            confidence,
            notes,
            event_snapshot
        )
        SELECT
            $1,
            NULL,
            replay.id,
            $3,
            $4,
            $5,
            $6,
            $7,
            $8,
            $9,
            $10,
            $11,
            $12,
            $13
        FROM replays replay
        WHERE replay.id = $2
        RETURNING
            id,
            event_id,
            replay_id,
            reviewer_user_id,
            status,
            reviewed_event_type_key,
            reviewed_event_frame,
            created_at
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(request.replay_id)
    .bind(auth_user.id)
    .bind(&status)
    .bind(&reviewed_event_type_key)
    .bind(request.reviewed_subject_kind.as_deref())
    .bind(request.reviewed_subject_id.as_deref())
    .bind(request.reviewed_start_frame)
    .bind(request.reviewed_end_frame)
    .bind(request.reviewed_event_frame)
    .bind(request.confidence)
    .bind(request.notes.as_deref())
    .bind(event_snapshot)
    .fetch_optional(db)
    .await
    .map_err(ApiError::internal)?
    .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "replay not found"))?;

    Ok((
        StatusCode::CREATED,
        Json(MissedEventReviewResponse {
            id: row.try_get("id").map_err(ApiError::internal)?,
            event_id: row.try_get("event_id").map_err(ApiError::internal)?,
            replay_id: row.try_get("replay_id").map_err(ApiError::internal)?,
            reviewer_user_id: row
                .try_get("reviewer_user_id")
                .map_err(ApiError::internal)?,
            status: row.try_get("status").map_err(ApiError::internal)?,
            reviewed_event_type_key: row
                .try_get("reviewed_event_type_key")
                .map_err(ApiError::internal)?,
            reviewed_event_frame: row
                .try_get("reviewed_event_frame")
                .map_err(ApiError::internal)?,
            created_at: row.try_get("created_at").map_err(ApiError::internal)?,
        }),
    ))
}

pub(super) fn build_missed_event_snapshot(
    request: &CreateMissedEventReviewRequest,
    reviewed_event_type_key: &str,
    status: &str,
    reviewer_user_id: Uuid,
) -> Value {
    let mut frames = serde_json::Map::new();
    frames.insert(
        "event".to_owned(),
        Value::from(request.reviewed_event_frame),
    );
    if let Some(start) = request.reviewed_start_frame {
        frames.insert("start".to_owned(), Value::from(start));
    }
    if let Some(end) = request.reviewed_end_frame {
        frames.insert("end".to_owned(), Value::from(end));
    }

    let primary_subject = match (
        request.reviewed_subject_kind.as_deref(),
        request.reviewed_subject_id.as_deref(),
    ) {
        (Some(kind), id) => serde_json::json!({ "kind": kind, "id": id }),
        _ => Value::Null,
    };

    let mut snapshot = serde_json::Map::new();
    snapshot.insert("source".to_owned(), Value::from(MISSED_EVENT_REVIEW_SOURCE));
    snapshot.insert("authored".to_owned(), Value::Bool(true));
    snapshot.insert("status".to_owned(), Value::from(status));
    snapshot.insert(
        "replayId".to_owned(),
        Value::from(request.replay_id.to_string()),
    );
    snapshot.insert(
        "reviewerUserId".to_owned(),
        Value::from(reviewer_user_id.to_string()),
    );
    snapshot.insert(
        "eventType".to_owned(),
        serde_json::json!({ "key": reviewed_event_type_key }),
    );
    if !primary_subject.is_null() {
        snapshot.insert("primarySubject".to_owned(), primary_subject);
    }
    snapshot.insert("frames".to_owned(), Value::Object(frames));
    if let Some(time) = request.reviewed_event_time {
        snapshot.insert("times".to_owned(), serde_json::json!({ "event": time }));
    }
    if let Some(confidence) = request.confidence {
        snapshot.insert("confidence".to_owned(), serde_json::json!(confidence));
    }
    if let Some(notes) = request.notes.as_deref() {
        snapshot.insert("notes".to_owned(), Value::from(notes));
    }
    if let Some(context) = request.context.clone() {
        snapshot.insert("context".to_owned(), context);
    }

    Value::Object(snapshot)
}

fn validate_review_request(request: &CreateReviewRequest) -> Result<(), ApiError> {
    if let Some(confidence) = request.confidence {
        if !(0.0..=1.0).contains(&confidence) {
            return Err(ApiError::bad_request(
                "confidence must be between 0.0 and 1.0",
            ));
        }
    }
    if let (Some(start), Some(end)) = (request.reviewed_start_frame, request.reviewed_end_frame) {
        if end < start {
            return Err(ApiError::bad_request(
                "reviewed_end_frame must be greater than or equal to reviewed_start_frame",
            ));
        }
    }
    Ok(())
}

pub(super) fn validate_missed_event_review_request(
    request: &CreateMissedEventReviewRequest,
) -> Result<(), ApiError> {
    if let Some(kind) = request.reviewed_subject_kind.as_deref() {
        if !matches!(
            kind,
            "replay" | "team" | "player" | "ball" | "boost_pad" | "segment"
        ) {
            return Err(ApiError::bad_request(
                "reviewed_subject_kind must be one of replay, team, player, ball, boost_pad, segment",
            ));
        }
    }
    if let Some(confidence) = request.confidence {
        if !(0.0..=1.0).contains(&confidence) {
            return Err(ApiError::bad_request(
                "confidence must be between 0.0 and 1.0",
            ));
        }
    }
    if request.reviewed_event_frame < 0 {
        return Err(ApiError::bad_request(
            "reviewed_event_frame must be non-negative",
        ));
    }
    if let (Some(start), Some(end)) = (request.reviewed_start_frame, request.reviewed_end_frame) {
        if end < start {
            return Err(ApiError::bad_request(
                "reviewed_end_frame must be greater than or equal to reviewed_start_frame",
            ));
        }
    }
    if let Some(start) = request.reviewed_start_frame {
        if request.reviewed_event_frame < start {
            return Err(ApiError::bad_request(
                "reviewed_event_frame must be within [reviewed_start_frame, reviewed_end_frame]",
            ));
        }
    }
    if let Some(end) = request.reviewed_end_frame {
        if request.reviewed_event_frame > end {
            return Err(ApiError::bad_request(
                "reviewed_event_frame must be within [reviewed_start_frame, reviewed_end_frame]",
            ));
        }
    }
    Ok(())
}
