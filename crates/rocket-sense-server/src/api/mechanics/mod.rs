mod catalog;
mod evaluation;
mod events;
mod export;
mod filters;
mod playlists;
mod reviews;
mod tags;
mod types;

use crate::{api::visibility, app::AppState, auth::AuthUser};
use axum::{
    http::StatusCode,
    routing::{delete, get, post},
    Router,
};
use sqlx::PgPool;
use uuid::Uuid;

use self::filters::MechanicEventFilters;

pub use self::evaluation::event_review_evaluation;
pub use self::events::{list_event_types, list_mechanic_events};
pub use self::export::{export_event_case, export_tag_cases, get_event_identity};
pub use self::playlists::{
    create_saved_event_playlist, event_review_playlist, get_saved_event_playlist,
    list_saved_event_playlists, saved_event_playlist_manifest,
};
pub use self::reviews::{create_mechanic_event_review, create_missed_event_review};
pub use self::tags::{
    create_event_tag, delete_event_tag, list_event_tags, list_event_tags_for_event,
};
pub use self::types::{ApiError, PlaylistBound, PlaylistPage, PlaylistPlayback, PlaylistReplay};

#[cfg(test)]
use self::{
    catalog::{
        canonical_event_type_category, canonical_event_type_key, code_defined_event_types,
        mechanic_timeline_kind, normalize_reviewed_event_type_key,
    },
    evaluation::{ratio, EventEvaluationOptions},
    events::{find_mechanic_events_query, MechanicEventVisibility},
    export::event_rocket_sense_url,
    filters::{normalize_review_status, normalize_review_status_filter},
    playlists::{
        build_review_playlist, event_review_mechanic_timeline_kinds, event_review_player_url,
        event_review_playlist_url, normalize_saved_playlist_spec, playlist_item,
    },
    reviews::{
        build_missed_event_snapshot, validate_missed_event_review_request,
        MISSED_EVENT_REVIEW_SOURCE,
    },
    types::{
        CreateMissedEventReviewRequest, EventIdentityResponse, MechanicEventResponse,
        MechanicEventsQuery,
    },
};

#[cfg(test)]
use chrono::Utc;
#[cfg(test)]
use serde_json::Value;

#[cfg(test)]
#[path = "../mechanics_tests.rs"]
mod tests;

pub fn public_router() -> Router<AppState> {
    Router::new()
        .route("/events/review/open", get(playlists::open_event_review))
        .route("/mechanics/review/open", get(playlists::open_event_review))
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/events", get(list_mechanic_events))
        .route("/events/types", get(list_event_types))
        .route("/events/evaluation", get(event_review_evaluation))
        .route("/events/review-playlist", get(event_review_playlist))
        .route(
            "/events/playlists",
            get(list_saved_event_playlists).post(create_saved_event_playlist),
        )
        .route(
            "/events/playlists/{playlist_id}",
            get(get_saved_event_playlist),
        )
        .route(
            "/events/playlists/{playlist_id}/manifest",
            get(saved_event_playlist_manifest),
        )
        .route("/mechanics/events", get(list_mechanic_events))
        .route("/mechanics/types", get(list_event_types))
        .route("/mechanics/evaluation", get(event_review_evaluation))
        .route("/mechanics/review-playlist", get(event_review_playlist))
        .route(
            "/mechanics/playlists",
            get(list_saved_event_playlists).post(create_saved_event_playlist),
        )
        .route(
            "/mechanics/playlists/{playlist_id}",
            get(get_saved_event_playlist),
        )
        .route(
            "/mechanics/playlists/{playlist_id}/manifest",
            get(saved_event_playlist_manifest),
        )
        .route(
            "/mechanics/events/{event_id}/reviews",
            post(create_mechanic_event_review),
        )
        .route(
            "/events/{event_id}/reviews",
            post(create_mechanic_event_review),
        )
        // Author a review for an event the engine never detected (a "missed"
        // event / false negative). Unlike the routes above, no detected event
        // id is required: the review is anchored to the replay and frames.
        .route("/events/reviews", post(create_missed_event_review))
        .route("/mechanics/reviews", post(create_missed_event_review))
        // Free-form user tags on events. Distinct from reviews: a tag is just a
        // label, and its payoff is the tag-filtered playlist + case export used
        // to seed subtr-actor tests. `/events/tags` lists the tag vocabulary;
        // `/events/{id}/tags` applies/removes; the `export` routes emit a
        // self-contained "consider this" case for one event or a whole tag.
        .route("/events/tags", get(list_event_tags))
        .route("/mechanics/tags", get(list_event_tags))
        .route(
            "/events/{event_id}/tags",
            post(create_event_tag).get(list_event_tags_for_event),
        )
        .route("/events/{event_id}/tags/{tag}", delete(delete_event_tag))
        .route("/events/{event_id}/identity", get(get_event_identity))
        .route("/events/{event_id}/export", get(export_event_case))
        .route("/mechanics/{event_id}/export", get(export_event_case))
        .route("/events/tags/{tag}/export", get(export_tag_cases))
        .route("/mechanics/tags/{tag}/export", get(export_tag_cases))
}

async fn enforce_mechanic_scope_visibility(
    state: &AppState,
    db: &PgPool,
    filters: &MechanicEventFilters,
    viewer: Option<&AuthUser>,
) -> Result<(), ApiError> {
    if let Some(replay_id) = filters.replay_id {
        if !visibility::can_view_replay(state, db, replay_id, viewer)
            .await
            .map_err(|error| ApiError::internal(error.message()))?
        {
            return Err(ApiError::new(StatusCode::NOT_FOUND, "replay not found"));
        }
    }
    if let Some(group_id) = filters.replay_set.group_id {
        if !visibility::can_view_group(state, db, group_id, viewer)
            .await
            .map_err(|error| ApiError::internal(error.message()))?
        {
            return Err(ApiError::new(
                StatusCode::NOT_FOUND,
                "replay group not found",
            ));
        }
    }
    Ok(())
}

async fn require_event_viewer_access(
    state: &AppState,
    db: &PgPool,
    event_id: Uuid,
    viewer: Option<&AuthUser>,
) -> Result<(), ApiError> {
    let replay_id: Uuid = sqlx::query_scalar("SELECT replay_id FROM play_events WHERE id = $1")
        .bind(event_id)
        .fetch_optional(db)
        .await
        .map_err(ApiError::internal)?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "event not found"))?;
    if visibility::can_view_replay(state, db, replay_id, viewer)
        .await
        .map_err(|error| ApiError::internal(error.message()))?
    {
        Ok(())
    } else {
        Err(ApiError::new(StatusCode::NOT_FOUND, "event not found"))
    }
}

// Shared with `super::campaigns` and `super::mistakes`, which need the same
// ensure-reviewer-row step before inserting rows with a reviewer FK.
pub(super) async fn upsert_user(pool: &PgPool, auth_user: &AuthUser) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        INSERT INTO users (id, primary_email, display_name)
        VALUES ($1, $2, $3)
        ON CONFLICT (id)
        DO UPDATE SET
            primary_email = EXCLUDED.primary_email,
            display_name = COALESCE(users.display_name, EXCLUDED.display_name),
            updated_at = now()
        "#,
    )
    .bind(auth_user.id)
    .bind(&auth_user.email)
    .bind(&auth_user.display_name)
    .execute(pool)
    .await?;

    Ok(())
}

fn require_db(state: &AppState) -> Result<&PgPool, ApiError> {
    state.db.as_ref().ok_or_else(|| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "postgres connection is required for events review",
        )
    })
}
