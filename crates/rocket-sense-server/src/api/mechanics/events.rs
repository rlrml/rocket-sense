use crate::{
    api::{replay_set::append_replay_set_filters, visibility},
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
    catalog::{
        canonical_event_type_category, code_defined_event_types, context_event_type_keys_for_filter,
    },
    enforce_mechanic_scope_visibility,
    filters::{push_payload_text_filter, MechanicEventFilters},
    require_db,
    types::{
        ApiError, EventTypesResponse, MechanicEventResponse, MechanicEventsQuery,
        MechanicEventsResponse,
    },
};

pub async fn list_mechanic_events(
    OptionalAuthUser(viewer): OptionalAuthUser,
    State(state): State<AppState>,
    RawQuery(raw_query): RawQuery,
) -> Result<Json<MechanicEventsResponse>, ApiError> {
    let query = MechanicEventsQuery::from_raw_query(raw_query.as_deref())?;
    let db = require_db(&state)?;
    let filters = MechanicEventFilters::from_query(query)?;
    enforce_mechanic_scope_visibility(&state, db, &filters, viewer.as_ref()).await?;
    let events = find_mechanic_events(db, &filters, viewer.as_ref().map(|user| user.id))
        .await
        .map_err(ApiError::internal)?;
    let count = events.len() as u32;
    let next_offset = (count == filters.count).then_some(filters.offset + count);

    Ok(Json(MechanicEventsResponse {
        events,
        count,
        offset: filters.offset,
        next_offset,
    }))
}

pub async fn list_event_types() -> Result<Json<EventTypesResponse>, ApiError> {
    Ok(Json(EventTypesResponse {
        event_types: code_defined_event_types(),
    }))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum MechanicEventVisibility {
    Public,
    Viewer(Uuid),
    Admin,
}

pub(super) async fn find_mechanic_events(
    pool: &PgPool,
    filters: &MechanicEventFilters,
    viewer_user_id: Option<Uuid>,
) -> Result<Vec<MechanicEventResponse>, sqlx::Error> {
    let visibility = mechanic_event_visibility(pool, viewer_user_id).await?;
    let mut builder = find_mechanic_events_query(filters, visibility);
    let rows = builder.build().fetch_all(pool).await?;
    rows.into_iter().map(mechanic_event_from_row).collect()
}

async fn mechanic_event_visibility(
    pool: &PgPool,
    viewer_user_id: Option<Uuid>,
) -> Result<MechanicEventVisibility, sqlx::Error> {
    let Some(viewer_user_id) = viewer_user_id else {
        return Ok(MechanicEventVisibility::Public);
    };

    let row = sqlx::query(
        r#"
        SELECT
            COALESCE(
                (SELECT is_admin FROM users WHERE id = $1),
                false
            ) AS is_admin,
            EXISTS (
                SELECT 1
                FROM replays replay
                WHERE replay.uploaded_by_user_id = $1
                  AND replay.visibility <> 'public'
                UNION ALL
                SELECT 1
                FROM replay_shares share
                JOIN replays replay ON replay.id = share.replay_id
                WHERE share.user_id = $1
                  AND replay.visibility <> 'public'
            ) AS has_non_public_access
        "#,
    )
    .bind(viewer_user_id)
    .fetch_one(pool)
    .await?;

    if row.try_get("is_admin")? {
        Ok(MechanicEventVisibility::Admin)
    } else if row.try_get("has_non_public_access")? {
        Ok(MechanicEventVisibility::Viewer(viewer_user_id))
    } else {
        // Avoid the authenticated OR predicate when it cannot add any rows.
        // Keeping the public equality lets PostgreSQL walk the replay-date
        // index and stop at the requested event page.
        Ok(MechanicEventVisibility::Public)
    }
}

pub(super) fn find_mechanic_events_query<'args>(
    filters: &'args MechanicEventFilters,
    visibility_mode: MechanicEventVisibility,
) -> QueryBuilder<'args, Postgres> {
    let unreviewed_only = filters.review_status.as_deref() == Some("unreviewed");
    let mut builder = QueryBuilder::<Postgres>::new(
        r#"
        SELECT
            event.id,
            event.replay_id,
            NULLIF(replay.original_file_name, '') AS replay_label,
            event.analysis_run_id,
            event_type.key AS event_type,
            event_type.display_name AS event_type_label,
            event_type.category AS event_category,
            event_type.key AS mechanic,
            event.source AS detector,
            event.primary_subject_id AS player_id,
            NULLIF(replay_player.name, '') AS player_name,
            event.team,
            event.start_frame,
            event.end_frame,
            event.event_frame,
            event.start_time,
            event.end_time,
            event.event_time,
            event.confidence,
            NULL::text AS reason,
            COALESCE(payload.payload, '{}'::jsonb) AS payload,
            event.created_at,
        "#,
    );
    if unreviewed_only {
        builder.push(
            r#"
            NULL::uuid AS latest_review_id,
            NULL::text AS review_status,
            "#,
        );
    } else {
        builder.push(
            r#"
            review.id AS latest_review_id,
            review.status AS review_status,
            "#,
        );
    }
    // Join `play_events` to `replays` solely via `canonical_analysis_run_id`
    // (each analysis run belongs to a single replay). Repeating
    // `replay.id = event.replay_id` causes PostgreSQL to multiply both
    // selectivities, underestimating join rows by ~N and falling back to a
    // full sequential scan of `play_events` instead of walking
    // `replays_replay_date_id_idx` with incremental sort + LIMIT.
    builder.push(
        r#"
            ARRAY(
                SELECT DISTINCT event_tag.tag
                FROM event_tags event_tag
                WHERE event_tag.event_id = event.id
                ORDER BY event_tag.tag
            ) AS tags
        FROM replays replay
        JOIN play_events event
          ON event.analysis_run_id = replay.canonical_analysis_run_id
        JOIN event_types event_type
          ON event_type.id = event.event_type_id
        LEFT JOIN play_event_payloads payload
          ON payload.event_id = event.id
        LEFT JOIN replay_players replay_player
          ON replay_player.replay_id = event.replay_id
         AND event.primary_subject_kind = 'player'
         AND replay_player.platform IS NOT NULL
         AND replay_player.platform_player_id IS NOT NULL
         AND concat(replay_player.platform, ':', replay_player.platform_player_id) = event.primary_subject_id
        "#,
    );
    if !unreviewed_only {
        builder.push(
            r#"
        LEFT JOIN LATERAL (
            SELECT id, status
            FROM event_reviews
            WHERE event_id = event.id
            ORDER BY created_at DESC
            LIMIT 1
        ) review ON TRUE
            "#,
        );
    }
    builder.push(" WHERE replay.canonical_analysis_run_id IS NOT NULL");

    if visibility_mode != MechanicEventVisibility::Admin {
        let viewer_user_id = match visibility_mode {
            MechanicEventVisibility::Viewer(viewer_user_id) => Some(viewer_user_id),
            MechanicEventVisibility::Public => None,
            MechanicEventVisibility::Admin => unreachable!(),
        };
        if filters.replay_id.is_some() || !filters.event_ids.is_empty() {
            visibility::push_replay_direct_visibility(&mut builder, "replay", viewer_user_id);
        } else {
            visibility::push_replay_list_visibility(&mut builder, "replay", viewer_user_id);
        }
    }

    if filters.event_ids.is_empty() && filters.mechanics.is_empty() {
        let context_event_types = context_event_type_keys_for_filter();
        builder
            .push(" AND event_type.key NOT LIKE 'goal_tag\\_%' ESCAPE '\\'")
            .push(" AND event_type.key <> ALL(")
            .push_bind(context_event_types)
            .push(")");
    }

    if !filters.event_ids.is_empty() {
        builder
            .push(" AND event.id = ANY(")
            .push_bind(&filters.event_ids)
            .push(")");
    }
    if !filters.mechanics.is_empty() {
        let event_type_keys = filters.event_type_keys();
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
            .push(" AND event.primary_subject_kind = 'player' AND replay_player.name ILIKE ")
            .push_bind(pattern)
            .push(" ESCAPE '\\'");
    }
    if !filters.player_ids.is_empty() {
        builder
            .push(" AND event.primary_subject_kind = 'player' AND event.primary_subject_id = ANY(")
            .push_bind(&filters.player_ids)
            .push(")");
    }
    if !filters.tags.is_empty() {
        builder
            .push(
                " AND EXISTS (SELECT 1 FROM event_tags event_tag WHERE event_tag.event_id = event.id AND event_tag.tag = ANY(",
            )
            .push_bind(&filters.tags)
            .push("))");
    }
    append_replay_set_filters(&mut builder, &filters.replay_set, "replay");
    if let Some(replay_id) = filters.replay_id {
        builder.push(" AND replay.id = ").push_bind(replay_id);
    }
    if let Some(confidence) = filters.min_confidence {
        builder
            .push(" AND event.confidence >= ")
            .push_bind(confidence);
    }
    if unreviewed_only {
        builder.push(
            " AND NOT EXISTS (SELECT 1 FROM event_reviews review WHERE review.event_id = event.id)",
        );
    } else if let Some(status) = &filters.review_status {
        if status != "all" {
            builder.push(" AND review.status = ").push_bind(status);
        }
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
    push_payload_text_filter(&mut builder, "kind", &filters.payload_kinds);
    push_payload_text_filter(&mut builder, "direction", &filters.payload_directions);
    push_payload_text_filter(
        &mut builder,
        "setup_rotation_direction",
        &filters.payload_setup_rotation_directions,
    );

    // Keep replay_date as the leading sort key so
    // replays_replay_date_id_idx can stop after the requested page. Using a
    // COALESCE expression here forces PostgreSQL to sort every matching event.
    // Replays without a parsed date remain deterministic at the end of the
    // queue, ordered by upload time and id.
    builder
        .push(
            " ORDER BY replay.replay_date DESC NULLS LAST, replay.created_at DESC, replay.id, COALESCE(event.event_time, event.start_time, 0), event.id",
        )
        .push(" LIMIT ")
        .push_bind(filters.count as i64)
        .push(" OFFSET ")
        .push_bind(filters.offset as i64);

    builder
}

fn mechanic_event_from_row(
    row: sqlx::postgres::PgRow,
) -> Result<MechanicEventResponse, sqlx::Error> {
    let event_type: String = row.try_get("event_type")?;
    let event_category: String = row.try_get("event_category")?;
    Ok(MechanicEventResponse {
        id: row.try_get("id")?,
        replay_id: row.try_get("replay_id")?,
        replay_label: row.try_get("replay_label")?,
        analysis_run_id: row.try_get("analysis_run_id")?,
        event_category: canonical_event_type_category(&event_type, &event_category).to_owned(),
        event_type,
        event_type_label: row.try_get("event_type_label")?,
        mechanic: row.try_get("mechanic")?,
        detector: row.try_get("detector")?,
        player_id: row.try_get("player_id")?,
        player_name: row.try_get("player_name")?,
        team: row.try_get("team")?,
        start_frame: row.try_get("start_frame")?,
        end_frame: row.try_get("end_frame")?,
        event_frame: row.try_get("event_frame")?,
        start_time: row.try_get("start_time")?,
        end_time: row.try_get("end_time")?,
        event_time: row.try_get("event_time")?,
        confidence: row.try_get("confidence")?,
        reason: row.try_get("reason")?,
        payload: row.try_get("payload")?,
        latest_review_id: row.try_get("latest_review_id")?,
        review_status: row.try_get("review_status")?,
        tags: row.try_get("tags")?,
        created_at: row.try_get("created_at")?,
    })
}
