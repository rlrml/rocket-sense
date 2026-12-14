use crate::{
    api::{query::parse_i32_filter, replay_set::append_replay_set_filters},
    app::AppState,
    auth::OptionalAuthUser,
};
use axum::{
    extract::{RawQuery, State},
    Json,
};
use sqlx::{PgPool, Postgres, QueryBuilder, Row};
use uuid::Uuid;

use super::{
    enforce_mechanic_scope_visibility,
    filters::{push_payload_text_filter, MechanicEventFilters},
    playlists::playlist_spec_from_filters,
    require_db,
    types::{ApiError, EventReviewEvaluationResponse, MechanicEventsQuery},
};

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct EventEvaluationOptions {
    pub(super) candidate_analysis_run_id: Option<Uuid>,
    pub(super) frame_tolerance: i32,
    pub(super) time_tolerance_seconds: f64,
}

impl Default for EventEvaluationOptions {
    fn default() -> Self {
        Self {
            candidate_analysis_run_id: None,
            frame_tolerance: 90,
            time_tolerance_seconds: 3.0,
        }
    }
}

impl EventEvaluationOptions {
    pub(super) fn from_raw_query(query: Option<&str>) -> Result<Self, ApiError> {
        let mut options = Self::default();

        for (key, value) in query
            .into_iter()
            .flat_map(|query| url::form_urlencoded::parse(query.as_bytes()))
        {
            let value = value.trim();
            if value.is_empty() {
                continue;
            }
            match key.strip_suffix("[]").unwrap_or(key.as_ref()) {
                "candidate-analysis-run"
                | "candidate-analysis-run-id"
                | "analysis-run"
                | "analysis-run-id" => {
                    options.candidate_analysis_run_id =
                        Some(Uuid::parse_str(value).map_err(|_| {
                            ApiError::bad_request("analysis-run-id must be a UUID")
                        })?);
                }
                "frame-tolerance" | "frameTolerance" => {
                    options.frame_tolerance = parse_i32_filter("frame-tolerance", value)?;
                    if options.frame_tolerance < 0 {
                        return Err(ApiError::bad_request(
                            "frame-tolerance must be greater than or equal to zero",
                        ));
                    }
                }
                "time-tolerance" | "time-tolerance-seconds" | "timeToleranceSeconds" => {
                    options.time_tolerance_seconds = value.parse::<f64>().map_err(|_| {
                        ApiError::bad_request("time-tolerance-seconds must be a number")
                    })?;
                    if options.time_tolerance_seconds < 0.0 {
                        return Err(ApiError::bad_request(
                            "time-tolerance-seconds must be greater than or equal to zero",
                        ));
                    }
                }
                _ => {}
            }
        }

        Ok(options)
    }
}

pub async fn event_review_evaluation(
    OptionalAuthUser(viewer): OptionalAuthUser,
    State(state): State<AppState>,
    RawQuery(raw_query): RawQuery,
) -> Result<Json<EventReviewEvaluationResponse>, ApiError> {
    let query = MechanicEventsQuery::from_raw_query(raw_query.as_deref())?;
    let db = require_db(&state)?;
    let filters = MechanicEventFilters::from_query(query)?;
    enforce_mechanic_scope_visibility(&state, db, &filters, viewer.as_ref()).await?;
    let options = EventEvaluationOptions::from_raw_query(raw_query.as_deref())?;
    let evaluation = evaluate_reviewed_events(db, &filters, &options)
        .await
        .map_err(ApiError::internal)?;

    Ok(Json(evaluation))
}

async fn evaluate_reviewed_events(
    pool: &PgPool,
    filters: &MechanicEventFilters,
    options: &EventEvaluationOptions,
) -> Result<EventReviewEvaluationResponse, sqlx::Error> {
    let event_type_keys = filters.event_type_keys();
    let mut builder = QueryBuilder::<Postgres>::new(
        r#"
        WITH review_label_values AS (
            SELECT
                review.id,
                review.event_id,
                review.replay_id,
                review.status,
                review.created_at,
                COALESCE(
                    review.reviewed_event_type_key,
                    review.event_snapshot #>> '{eventType,key}'
                ) AS event_type_key,
                COALESCE(
                    review.reviewed_subject_kind,
                    review.event_snapshot #>> '{primarySubject,kind}'
                ) AS subject_kind,
                COALESCE(
                    review.reviewed_subject_id,
                    review.event_snapshot #>> '{primarySubject,id}'
                ) AS subject_id,
                COALESCE(
                    review.reviewed_start_frame,
                    NULLIF(review.event_snapshot #>> '{frames,start}', '')::integer
                ) AS start_frame,
                COALESCE(
                    review.reviewed_end_frame,
                    NULLIF(review.event_snapshot #>> '{frames,end}', '')::integer
                ) AS end_frame,
                COALESCE(
                    review.reviewed_event_frame,
                    NULLIF(review.event_snapshot #>> '{frames,event}', '')::integer
                ) AS event_frame,
                NULLIF(review.event_snapshot #>> '{times,start}', '')::double precision AS start_time,
                NULLIF(review.event_snapshot #>> '{times,end}', '')::double precision AS end_time,
                NULLIF(review.event_snapshot #>> '{times,event}', '')::double precision AS event_time
            FROM event_reviews review
            JOIN replays replay
              ON replay.id = review.replay_id
            LEFT JOIN replay_players review_player
              ON review_player.replay_id = review.replay_id
             AND review_player.platform IS NOT NULL
             AND review_player.platform_player_id IS NOT NULL
             AND concat(review_player.platform, ':', review_player.platform_player_id) = COALESCE(
                    review.reviewed_subject_id,
                    review.event_snapshot #>> '{primarySubject,id}'
                 )
            WHERE review.status IN ('confirmed', 'corrected', 'rejected')
        "#,
    );
    push_evaluation_label_filters(&mut builder, filters, &event_type_keys);
    builder.push(
        r#"
        ),
        latest_labels AS (
            SELECT *
            FROM (
                SELECT
                    review_label_values.*,
                    row_number() OVER (
                        PARTITION BY
                            replay_id,
                            event_type_key,
                            COALESCE(subject_kind, ''),
                            COALESCE(subject_id, ''),
                            COALESCE(start_frame, -1),
                            COALESCE(end_frame, -1),
                            COALESCE(event_frame, -1),
                            status
                        ORDER BY created_at DESC, id DESC
                    ) AS label_rank
                FROM review_label_values
                WHERE event_type_key IS NOT NULL
            ) ranked_labels
            WHERE label_rank = 1
        ),
        candidate_events AS (
            SELECT
                event.id,
                event.replay_id,
                event_type.key AS event_type_key,
                event.primary_subject_kind AS subject_kind,
                event.primary_subject_id AS subject_id,
                event.start_frame,
                event.end_frame,
                event.event_frame,
                event.start_time,
                event.end_time,
                event.event_time
            FROM play_events event
            JOIN event_types event_type
              ON event_type.id = event.event_type_id
            JOIN replays replay
              ON replay.id = event.replay_id
            LEFT JOIN play_event_payloads payload
              ON payload.event_id = event.id
            LEFT JOIN replay_players candidate_player
              ON candidate_player.replay_id = event.replay_id
             AND event.primary_subject_kind = 'player'
             AND candidate_player.platform IS NOT NULL
             AND candidate_player.platform_player_id IS NOT NULL
             AND concat(candidate_player.platform, ':', candidate_player.platform_player_id) = event.primary_subject_id
            WHERE (
                (
        "#,
    );
    builder
        .push_bind(options.candidate_analysis_run_id)
        .push(
            r#"::uuid IS NULL
                  AND event.analysis_run_id = replay.canonical_analysis_run_id
                )
                OR event.analysis_run_id =
        "#,
        )
        .push_bind(options.candidate_analysis_run_id)
        .push(
            r#"
            )
        "#,
        );
    push_evaluation_candidate_filters(&mut builder, filters, &event_type_keys);
    builder
        .push(
            r#"
        ),
        label_matches AS (
            SELECT DISTINCT
                label.id AS label_id,
                candidate.id AS candidate_id
            FROM latest_labels label
            JOIN candidate_events candidate
              ON candidate.replay_id = label.replay_id
             AND candidate.event_type_key = label.event_type_key
             AND (
                    label.subject_kind IS NULL
                 OR label.subject_id IS NULL
                 OR (
                        candidate.subject_kind = label.subject_kind
                    AND candidate.subject_id = label.subject_id
                 )
             )
             AND (
                    (
                        COALESCE(candidate.event_frame, candidate.start_frame, candidate.end_frame) IS NOT NULL
                    AND COALESCE(label.event_frame, label.start_frame, label.end_frame) IS NOT NULL
                    AND abs(
                            COALESCE(candidate.event_frame, candidate.start_frame, candidate.end_frame)
                          - COALESCE(label.event_frame, label.start_frame, label.end_frame)
                        ) <=
        "#,
        )
        .push_bind(options.frame_tolerance)
        .push(
            r#"
                    )
                 OR (
                        COALESCE(candidate.event_time, candidate.start_time, candidate.end_time) IS NOT NULL
                    AND COALESCE(label.event_time, label.start_time, label.end_time) IS NOT NULL
                    AND abs(
                            COALESCE(candidate.event_time, candidate.start_time, candidate.end_time)
                          - COALESCE(label.event_time, label.start_time, label.end_time)
                        ) <=
        "#,
        )
        .push_bind(options.time_tolerance_seconds)
        .push(
            r#"
                    )
             )
        ),
        summary AS (
            SELECT
                (SELECT count(*) FROM latest_labels) AS label_count,
                (SELECT count(*) FROM latest_labels WHERE status IN ('confirmed', 'corrected')) AS positive_label_count,
                (SELECT count(*) FROM latest_labels WHERE status = 'rejected') AS rejected_label_count,
                (SELECT count(*) FROM candidate_events) AS candidate_count,
                (
                    SELECT count(DISTINCT match.label_id)
                    FROM label_matches match
                    JOIN latest_labels label
                      ON label.id = match.label_id
                    WHERE label.status IN ('confirmed', 'corrected')
                ) AS matched_positive_label_count,
                (
                    SELECT count(DISTINCT match.label_id)
                    FROM label_matches match
                    JOIN latest_labels label
                      ON label.id = match.label_id
                    WHERE label.status = 'rejected'
                ) AS matched_rejected_label_count,
                (
                    SELECT count(*)
                    FROM candidate_events candidate
                    WHERE NOT EXISTS (
                        SELECT 1
                        FROM label_matches match
                        WHERE match.candidate_id = candidate.id
                    )
                ) AS unlabeled_candidate_count
        )
        SELECT *
        FROM summary
        "#,
        );

    let row = builder.build().fetch_one(pool).await?;
    let positive_label_count: i64 = row.try_get("positive_label_count")?;
    let rejected_label_count: i64 = row.try_get("rejected_label_count")?;
    let matched_positive_label_count: i64 = row.try_get("matched_positive_label_count")?;
    let matched_rejected_label_count: i64 = row.try_get("matched_rejected_label_count")?;
    let label_count = row.try_get("label_count")?;
    let candidate_count = row.try_get("candidate_count")?;
    let unlabeled_candidate_count = row.try_get("unlabeled_candidate_count")?;
    let missed_positive_label_count = positive_label_count - matched_positive_label_count;
    let clean_rejected_label_count = rejected_label_count - matched_rejected_label_count;

    Ok(EventReviewEvaluationResponse {
        label_count,
        positive_label_count,
        rejected_label_count,
        candidate_count,
        matched_positive_label_count,
        missed_positive_label_count,
        matched_rejected_label_count,
        clean_rejected_label_count,
        unlabeled_candidate_count,
        reviewed_precision: ratio(
            matched_positive_label_count,
            matched_positive_label_count + matched_rejected_label_count,
        ),
        reviewed_recall: ratio(matched_positive_label_count, positive_label_count),
        reviewed_false_positive_rate: ratio(matched_rejected_label_count, rejected_label_count),
        candidate_analysis_run_id: options.candidate_analysis_run_id,
        frame_tolerance: options.frame_tolerance,
        time_tolerance_seconds: options.time_tolerance_seconds,
        filters: playlist_spec_from_filters(filters)["source"]["filters"].clone(),
    })
}

fn push_evaluation_label_filters<'a>(
    builder: &mut QueryBuilder<'a, Postgres>,
    filters: &'a MechanicEventFilters,
    event_type_keys: &'a [String],
) {
    if !filters.event_ids.is_empty() {
        builder
            .push(" AND review.event_id = ANY(")
            .push_bind(&filters.event_ids)
            .push(")");
    }
    if !event_type_keys.is_empty() {
        builder
            .push(" AND COALESCE(review.reviewed_event_type_key, review.event_snapshot #>> '{eventType,key}') = ANY(")
            .push_bind(event_type_keys)
            .push(")");
    }
    if !filters.event_categories.is_empty() {
        builder
            .push(" AND review.event_snapshot #>> '{eventType,category}' = ANY(")
            .push_bind(&filters.event_categories)
            .push(")");
    }
    if !filters.detectors.is_empty() {
        builder
            .push(" AND review.event_snapshot #>> '{source}' = ANY(")
            .push_bind(&filters.detectors)
            .push(")");
    }
    for pattern in &filters.player_name_patterns {
        builder
            .push(" AND review_player.name ILIKE ")
            .push_bind(pattern)
            .push(" ESCAPE '\\'");
    }
    if !filters.player_ids.is_empty() {
        builder
            .push(" AND COALESCE(review.reviewed_subject_kind, review.event_snapshot #>> '{primarySubject,kind}') = 'player' AND COALESCE(review.reviewed_subject_id, review.event_snapshot #>> '{primarySubject,id}') = ANY(")
            .push_bind(&filters.player_ids)
            .push(")");
    }
    if let Some(status) = &filters.review_status {
        if status == "unreviewed" {
            builder.push(" AND false");
        } else if status != "all" {
            builder.push(" AND review.status = ").push_bind(status);
        }
    }
    push_review_snapshot_payload_text_filter(builder, "kind", &filters.payload_kinds);
    push_review_snapshot_payload_text_filter(builder, "direction", &filters.payload_directions);
    push_review_snapshot_payload_text_filter(
        builder,
        "setup_rotation_direction",
        &filters.payload_setup_rotation_directions,
    );
    push_evaluation_replay_filters(builder, filters, "review", "replay");
}

fn push_review_snapshot_payload_text_filter<'a>(
    builder: &mut QueryBuilder<'a, Postgres>,
    key: &'static str,
    values: &'a [String],
) {
    if values.is_empty() {
        return;
    }
    let path = match key {
        "kind" => "'{payload,kind}'",
        "direction" => "'{payload,direction}'",
        "setup_rotation_direction" => "'{payload,setup_rotation_direction}'",
        _ => return,
    };
    builder
        .push(" AND review.event_snapshot #>> ")
        .push(path)
        .push(" = ANY(")
        .push_bind(values)
        .push(")");
}

fn push_evaluation_candidate_filters<'a>(
    builder: &mut QueryBuilder<'a, Postgres>,
    filters: &'a MechanicEventFilters,
    event_type_keys: &'a [String],
) {
    if !filters.event_ids.is_empty() {
        builder
            .push(" AND event.id = ANY(")
            .push_bind(&filters.event_ids)
            .push(")");
    }
    if !event_type_keys.is_empty() {
        builder
            .push(" AND event_type.key = ANY(")
            .push_bind(event_type_keys)
            .push(")");
    }
    if !filters.event_categories.is_empty() {
        builder
            .push(" AND event_type.category = ANY(")
            .push_bind(&filters.event_categories)
            .push(")");
    }
    if !filters.detectors.is_empty() {
        builder
            .push(" AND event.source = ANY(")
            .push_bind(&filters.detectors)
            .push(")");
    }
    for pattern in &filters.player_name_patterns {
        builder
            .push(" AND candidate_player.name ILIKE ")
            .push_bind(pattern)
            .push(" ESCAPE '\\'");
    }
    if !filters.player_ids.is_empty() {
        builder
            .push(" AND event.primary_subject_kind = 'player' AND event.primary_subject_id = ANY(")
            .push_bind(&filters.player_ids)
            .push(")");
    }
    if let Some(confidence) = filters.min_confidence {
        builder
            .push(" AND event.confidence >= ")
            .push_bind(confidence);
    }
    if let Some(event_created_after) = filters.event_created_after {
        builder
            .push(" AND event.created_at >= ")
            .push_bind(event_created_after);
    }
    if let Some(event_created_before) = filters.event_created_before {
        builder
            .push(" AND event.created_at <= ")
            .push_bind(event_created_before);
    }
    push_payload_text_filter(builder, "kind", &filters.payload_kinds);
    push_payload_text_filter(builder, "direction", &filters.payload_directions);
    push_payload_text_filter(
        builder,
        "setup_rotation_direction",
        &filters.payload_setup_rotation_directions,
    );
    push_evaluation_replay_filters(builder, filters, "event", "replay");
}

fn push_evaluation_replay_filters<'a>(
    builder: &mut QueryBuilder<'a, Postgres>,
    filters: &'a MechanicEventFilters,
    replay_id_source: &'static str,
    replay_alias: &'static str,
) {
    append_replay_set_filters(builder, &filters.replay_set, replay_alias);
    if let Some(replay_id) = filters.replay_id {
        builder
            .push(" AND ")
            .push(replay_id_source)
            .push(".replay_id = ")
            .push_bind(replay_id);
    }
}

pub(super) fn ratio(numerator: i64, denominator: i64) -> Option<f64> {
    (denominator > 0).then(|| numerator as f64 / denominator as f64)
}
