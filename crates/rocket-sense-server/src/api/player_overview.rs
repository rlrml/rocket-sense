use crate::{app::AppState, auth::OptionalAuthUser};
use axum::{
    extract::{RawQuery, State},
    routing::get,
    Json, Router,
};
use serde::Serialize;
use sqlx::{Postgres, QueryBuilder, Row};
use utoipa::ToSchema;
use uuid::Uuid;

use super::{
    event_stats::{count_column, display_label, finite_value},
    query::{parse_bool_filter, QueryParams},
    replay_set::{
        append_target_player_replay_set_filters, PlayerStatFilter, ReplaySetFilterInput,
        ReplaySetFilters,
    },
    replays::{require_db, ApiError},
};

#[cfg(test)]
#[path = "player_overview_tests.rs"]
mod tests;

pub fn router() -> Router<AppState> {
    Router::new().route("/stats/player-overview", get(get_player_stat_overview))
}

/// Profile-page rollups that the generic event-count aggregates cannot express:
/// goal tag proportions over the player's goals and rotation role/depth time
/// shares summed from the rotation span streams.
#[derive(Debug, Serialize, ToSchema)]
pub struct PlayerStatOverviewResponse {
    pub replay_count: u64,
    pub goals_scored: u64,
    /// Team size shared by every replay in the filtered set (2 for doubles, 3
    /// for standard), or `None` when the set mixes team sizes. Lets the UI apply
    /// team-size-specific logic such as the 2v2 assist-percentage denominator.
    pub team_size: Option<u32>,
    /// MVP rate (highest score on the winning team) vs the fair-share baseline.
    pub mvp: MvpSummaryResponse,
    /// Headline score rate for the player vs the pooled teammate average.
    pub score: ScoringRateResponse,
    /// Headline goal rate for the player vs the pooled teammate average.
    pub goals: ScoringRateResponse,
    /// Headline assist rate for the player vs the pooled teammate average.
    pub assists: ScoringRateResponse,
    /// Headline shot rate for the player vs the pooled teammate average.
    pub shots: ScoringRateResponse,
    /// Headline save rate for the player vs the pooled teammate average.
    pub saves: ScoringRateResponse,
    pub goal_tags: Vec<GoalTagAggregateResponse>,
    pub rotation_roles: Vec<RotationTimeShareResponse>,
    pub rotation_depths: Vec<RotationTimeShareResponse>,
}

/// A scoreboard counter expressed as a player rate alongside the pooled
/// teammate average, so the UI can render the same per-minute comparison used
/// elsewhere on the profile.
#[derive(Debug, Serialize, ToSchema)]
pub struct ScoringRateResponse {
    pub count: u64,
    pub per_active_minute: Option<f64>,
    pub teammate_count: u64,
    pub teammate_per_active_minute: Option<f64>,
    pub opponent_count: u64,
    pub opponent_per_active_minute: Option<f64>,
}

/// MVP standing for the player across the filtered replay set. MVP mirrors the
/// in-game crown: the highest scoreboard score on the winning team (no MVP in
/// ties or in replays missing scoreboard scores). Because at most one MVP exists
/// per game, `rate` is also "MVPs per game" expressed as a fraction.
///
/// The winning team is derived from the goal score (`team_*_score`), matching the
/// rest of the app's win/loss logic. A forfeit is therefore credited correctly
/// whenever the quitting team was behind, but a forfeit that ends level (e.g. a
/// 0-0 early leave) reads as a tie and is awarded no MVP — the authoritative
/// `MatchWinner` is in the network frames and is not yet captured. See the
/// follow-up task to surface it and fix win/loss + MVP app-wide.
#[derive(Debug, Serialize, ToSchema)]
pub struct MvpSummaryResponse {
    /// Replays in which the player was MVP.
    pub count: u64,
    /// MVPs per game = `count / replay_count`, or null when no games are in set.
    pub rate: Option<f64>,
    /// Fair-share baseline: the MVP rate expected if the player and their winning
    /// teammates were interchangeable scorers. Computed as the average over the
    /// player's decisive wins of `1 / winning_team_size`, so a 3v3 win contributes
    /// 1/3. The UI draws this as a reference marker so `rate` reads as above or
    /// below expectation rather than against the fixed 1/n field average.
    pub fair_share_rate: Option<f64>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct GoalTagAggregateResponse {
    pub kind: String,
    pub display_name: String,
    pub count: u64,
    /// Fraction of the player's goals carrying this tag, when any goals exist.
    pub share_of_goals: Option<f64>,
    /// Player goals of this type per active minute across the filtered replay set.
    pub per_active_minute: Option<f64>,
    /// Goals of this type scored by the player's teammates, pooled across the
    /// filtered replay set.
    pub teammate_count: u64,
    /// Pooled teammate goals of this type per active minute (the teammate
    /// average to compare the player's rate against).
    pub teammate_per_active_minute: Option<f64>,
    /// Goals of this type scored by opponents, pooled across the filtered replay
    /// set.
    pub opponent_count: u64,
    /// Pooled opponent goals of this type per active minute.
    pub opponent_per_active_minute: Option<f64>,
    pub avg_confidence: Option<f64>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RotationTimeShareResponse {
    pub key: String,
    pub display_name: String,
    pub seconds: f64,
    pub span_count: u64,
}

#[derive(Debug)]
struct PlayerOverviewQuery {
    replay_set: ReplaySetFilters,
    player: PlayerStatFilter,
    include_goal_tags: bool,
    include_rotation: bool,
}

impl PlayerOverviewQuery {
    fn from_raw_query(
        raw_query: Option<&str>,
        auth_user_id: Option<Uuid>,
    ) -> Result<Self, ApiError> {
        let params = QueryParams::from_raw(raw_query);
        let replay_set_input = ReplaySetFilterInput::from_query_params(&params)?;
        let replay_set = ReplaySetFilters::from_input(replay_set_input, auth_user_id)?;
        let player = params
            .first(&["player-id", "player_id"])
            .ok_or_else(|| ApiError::bad_request("player-id is required"))
            .and_then(|player_id| PlayerStatFilter::from_query(&player_id))?;
        let include_goal_tags = params
            .first(&["include-goal-tags", "include_goal_tags"])
            .map(|value| parse_bool_filter("include-goal-tags", &value))
            .transpose()?
            .unwrap_or(true);
        let include_rotation = params
            .first(&["include-rotation", "include_rotation"])
            .map(|value| parse_bool_filter("include-rotation", &value))
            .transpose()?
            .unwrap_or(true);

        Ok(Self {
            replay_set,
            player,
            include_goal_tags,
            include_rotation,
        })
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/stats/player-overview",
    tag = "stats",
    responses(
        (status = 200, description = "Player profile stat overview (goal tags, rotation time shares)", body = PlayerStatOverviewResponse),
        (status = 400, description = "Player overview filters were invalid"),
        (status = 503, description = "Postgres connection is not configured")
    )
)]
pub async fn get_player_stat_overview(
    OptionalAuthUser(auth_user): OptionalAuthUser,
    State(state): State<AppState>,
    RawQuery(raw_query): RawQuery,
) -> Result<Json<PlayerStatOverviewResponse>, ApiError> {
    let db = require_db(&state)?;
    let query = PlayerOverviewQuery::from_raw_query(
        raw_query.as_deref(),
        auth_user.as_ref().map(|user| user.id),
    )?;
    super::visibility::enforce_stat_scope_visibility(
        &state,
        db,
        Some(&query.player),
        &query.replay_set,
        auth_user.as_ref(),
    )
    .await?;
    let response = load_player_stat_overview(db, &query)
        .await
        .map_err(ApiError::internal)?;

    Ok(Json(response))
}

async fn load_player_stat_overview(
    pool: &sqlx::PgPool,
    query: &PlayerOverviewQuery,
) -> Result<PlayerStatOverviewResponse, sqlx::Error> {
    let (roster, mut goal_tags, (rotation_roles, rotation_depths)) = tokio::try_join!(
        load_player_overview_roster_summary(pool, query),
        async {
            if query.include_goal_tags {
                load_goal_tag_aggregates(pool, query).await
            } else {
                Ok(Vec::new())
            }
        },
        async {
            if query.include_rotation {
                load_rotation_time_shares(pool, query).await
            } else {
                Ok((Vec::new(), Vec::new()))
            }
        },
    )?;

    let replay_count = roster.replay_count;
    let goals_scored = roster.counters.player_goals;
    let team_size = roster.team_size;
    let player_active_time_seconds = roster.player_active_time_seconds;
    let teammate_active_time_seconds = roster.teammate_active_time_seconds;
    let opponent_active_time_seconds = roster.opponent_active_time_seconds;
    let counters = roster.counters;
    let mvp_count = roster.mvp_count;
    let mvp_expected = roster.mvp_expected;

    for tag in &mut goal_tags {
        if goals_scored > 0 {
            tag.share_of_goals = Some(tag.count as f64 / goals_scored as f64);
        }
        tag.per_active_minute = goal_tag_per_minute(tag.count, player_active_time_seconds);
        tag.teammate_per_active_minute =
            goal_tag_per_minute(tag.teammate_count, teammate_active_time_seconds);
        tag.opponent_per_active_minute =
            goal_tag_per_minute(tag.opponent_count, opponent_active_time_seconds);
    }

    let scoring_rate =
        |player_count: u64, teammate_count: u64, opponent_count: u64| ScoringRateResponse {
            count: player_count,
            per_active_minute: goal_tag_per_minute(player_count, player_active_time_seconds),
            teammate_count,
            teammate_per_active_minute: goal_tag_per_minute(
                teammate_count,
                teammate_active_time_seconds,
            ),
            opponent_count,
            opponent_per_active_minute: goal_tag_per_minute(
                opponent_count,
                opponent_active_time_seconds,
            ),
        };

    Ok(PlayerStatOverviewResponse {
        replay_count,
        goals_scored,
        team_size,
        mvp: MvpSummaryResponse {
            count: mvp_count,
            rate: per_replay_rate(mvp_count as f64, replay_count),
            fair_share_rate: per_replay_rate(mvp_expected, replay_count),
        },
        score: scoring_rate(
            counters.player_score,
            counters.teammate_score,
            counters.opponent_score,
        ),
        goals: scoring_rate(
            counters.player_goals,
            counters.teammate_goals,
            counters.opponent_goals,
        ),
        assists: scoring_rate(
            counters.player_assists,
            counters.teammate_assists,
            counters.opponent_assists,
        ),
        shots: scoring_rate(
            counters.player_shots,
            counters.teammate_shots,
            counters.opponent_shots,
        ),
        saves: scoring_rate(
            counters.player_saves,
            counters.teammate_saves,
            counters.opponent_saves,
        ),
        goal_tags,
        rotation_roles,
        rotation_depths,
    })
}

/// Push the shared `target_appearances` CTE selecting the target player's
/// `replay_players` rows for the filtered replay set.
fn push_target_appearances_cte<'args>(
    builder: &mut QueryBuilder<'args, Postgres>,
    query: &'args PlayerOverviewQuery,
) {
    builder.push(
        r#"
        WITH target_appearances AS MATERIALIZED (
            SELECT
                rp.id,
                rp.replay_id,
                r.canonical_analysis_run_id AS run_id,
                rp.team,
                rp.active_time_seconds,
                rp.score,
                rp.goals,
                rp.assists,
                rp.shots,
                rp.saves,
                r.team_zero_score,
                r.team_one_score
            FROM replay_players rp
            JOIN replays r ON r.id = rp.replay_id
        "#,
    );
    append_target_player_replay_set_filters(builder, &query.replay_set, &query.player);
    builder.push(
        r#"
        )
        "#,
    );
}

/// Push a `goal_events` CTE (requires `target_appearances`) selecting the ids
/// of canonical `goal_context` events where the target player is the scorer.
fn push_goal_events_cte(builder: &mut QueryBuilder<'_, Postgres>) {
    builder.push(
        r#"
        , goal_events AS MATERIALIZED (
            SELECT event.id, appearance.replay_id
            FROM target_appearances appearance
            JOIN play_event_subjects subject
              ON subject.replay_player_id = appearance.id
             AND subject.role = 'scorer'
            JOIN play_events event
              ON event.id = subject.event_id
             AND event.analysis_run_id = appearance.run_id
            JOIN event_types et
              ON et.id = event.event_type_id
             AND et.key = 'goal_context'
        )
        "#,
    );
}

/// Push a `teammate_goal_events` CTE (requires `target_appearances`) selecting
/// the ids of canonical `goal_context` events scored by any teammate of the
/// target player (same team, same replay) across the filtered replay set.
fn push_teammate_goal_events_cte(builder: &mut QueryBuilder<'_, Postgres>) {
    builder.push(
        r#"
        , teammate_appearances AS MATERIALIZED (
            SELECT DISTINCT teammate.id, r.canonical_analysis_run_id AS run_id
            FROM target_appearances target
            JOIN replay_players teammate
              ON teammate.replay_id = target.replay_id
             AND teammate.team = target.team
             AND teammate.id <> target.id
            JOIN replays r ON r.id = teammate.replay_id
        )
        , teammate_goal_events AS MATERIALIZED (
            SELECT event.id
            FROM teammate_appearances appearance
            JOIN play_event_subjects subject
              ON subject.replay_player_id = appearance.id
             AND subject.role = 'scorer'
            JOIN play_events event
              ON event.id = subject.event_id
             AND event.analysis_run_id = appearance.run_id
            JOIN event_types et
              ON et.id = event.event_type_id
             AND et.key = 'goal_context'
        )
        "#,
    );
}

/// Push an `opponent_goal_events` CTE (requires `target_appearances`) selecting
/// canonical `goal_context` events scored by opponents in the target player's
/// filtered replay set.
fn push_opponent_goal_events_cte(builder: &mut QueryBuilder<'_, Postgres>) {
    builder.push(
        r#"
        , opponent_appearances AS MATERIALIZED (
            SELECT DISTINCT opponent.id, r.canonical_analysis_run_id AS run_id
            FROM target_appearances target
            JOIN replay_players opponent
              ON opponent.replay_id = target.replay_id
             AND opponent.team IS NOT NULL
             AND target.team IS NOT NULL
             AND opponent.team <> target.team
            JOIN replays r ON r.id = opponent.replay_id
        )
        , opponent_goal_events AS MATERIALIZED (
            SELECT event.id
            FROM opponent_appearances appearance
            JOIN play_event_subjects subject
              ON subject.replay_player_id = appearance.id
             AND subject.role = 'scorer'
            JOIN play_events event
              ON event.id = subject.event_id
             AND event.analysis_run_id = appearance.run_id
            JOIN event_types et
              ON et.id = event.event_type_id
             AND et.key = 'goal_context'
        )
        "#,
    );
}

/// Tag-count aggregation over a goal-events CTE: one row per tag `kind` with a
/// count and average confidence. `source_cte` is the name of a CTE exposing an
/// `id` column of `goal_context` event ids.
fn push_goal_tag_count_select(builder: &mut QueryBuilder<'_, Postgres>, source_cte: &str) {
    builder.push(
        r#"
            SELECT
                tag->>'kind' AS kind,
                COUNT(*) AS tag_count,
                AVG((tag#>>'{metadata,confidence}')::double precision) AS avg_confidence
            FROM "#,
    );
    builder.push(source_cte);
    builder.push(
        r#" goal_event
            JOIN play_event_payloads payload ON payload.event_id = goal_event.id
            CROSS JOIN LATERAL jsonb_array_elements(
                CASE jsonb_typeof(payload.payload->'tags')
                    WHEN 'array' THEN payload.payload->'tags'
                    ELSE '[]'::jsonb
                END
            ) AS tag
            WHERE tag->>'kind' IS NOT NULL
            GROUP BY tag->>'kind'
        "#,
    );
}

/// Load per-kind goal tag counts for the player and the pooled teammate set;
/// `share_of_goals` and the per-minute rates are filled in by the caller once
/// the goal total and active-time denominators are known.
async fn load_goal_tag_aggregates(
    pool: &sqlx::PgPool,
    query: &PlayerOverviewQuery,
) -> Result<Vec<GoalTagAggregateResponse>, sqlx::Error> {
    let mut builder = QueryBuilder::<Postgres>::new("");
    push_target_appearances_cte(&mut builder, query);
    push_goal_events_cte(&mut builder);
    push_teammate_goal_events_cte(&mut builder);
    push_opponent_goal_events_cte(&mut builder);
    builder.push(", player_tags AS (");
    push_goal_tag_count_select(&mut builder, "goal_events");
    builder.push("), teammate_tags AS (");
    push_goal_tag_count_select(&mut builder, "teammate_goal_events");
    builder.push("), opponent_tags AS (");
    push_goal_tag_count_select(&mut builder, "opponent_goal_events");
    builder.push(
        r#")
        SELECT
            COALESCE(player_tags.kind, teammate_tags.kind, opponent_tags.kind) AS kind,
            COALESCE(player_tags.tag_count, 0) AS tag_count,
            player_tags.avg_confidence AS avg_confidence,
            COALESCE(teammate_tags.tag_count, 0) AS teammate_tag_count,
            COALESCE(opponent_tags.tag_count, 0) AS opponent_tag_count
        FROM player_tags
        FULL OUTER JOIN teammate_tags ON player_tags.kind = teammate_tags.kind
        FULL OUTER JOIN opponent_tags
          ON opponent_tags.kind = COALESCE(player_tags.kind, teammate_tags.kind)
        ORDER BY COALESCE(player_tags.tag_count, 0) DESC, COALESCE(player_tags.kind, teammate_tags.kind, opponent_tags.kind)
        "#,
    );

    let rows = builder.build().fetch_all(pool).await?;
    rows.into_iter()
        .map(|row| {
            let kind: String = row.try_get("kind")?;
            let count = count_column(&row, "tag_count")?;
            let teammate_count = count_column(&row, "teammate_tag_count")?;
            let opponent_count = count_column(&row, "opponent_tag_count")?;
            Ok(GoalTagAggregateResponse {
                display_name: goal_tag_label(&kind),
                share_of_goals: None,
                per_active_minute: None,
                teammate_per_active_minute: None,
                opponent_per_active_minute: None,
                avg_confidence: finite_value(row.try_get("avg_confidence")?),
                kind,
                count,
                teammate_count,
                opponent_count,
            })
        })
        .collect()
}

#[derive(Debug, Default)]
struct ScoringCounters {
    player_score: u64,
    player_goals: u64,
    player_assists: u64,
    player_shots: u64,
    player_saves: u64,
    teammate_score: u64,
    teammate_goals: u64,
    teammate_assists: u64,
    teammate_shots: u64,
    teammate_saves: u64,
    opponent_score: u64,
    opponent_goals: u64,
    opponent_assists: u64,
    opponent_shots: u64,
    opponent_saves: u64,
}

#[derive(Debug, Default)]
struct PlayerOverviewRosterSummary {
    replay_count: u64,
    team_size: Option<u32>,
    player_active_time_seconds: Option<f64>,
    teammate_active_time_seconds: Option<f64>,
    opponent_active_time_seconds: Option<f64>,
    counters: ScoringCounters,
    mvp_count: u64,
    mvp_expected: f64,
}

/// Consolidated roster query computing replay count, uniform team size,
/// active-time rate denominators, player/teammate/opponent scoreboard counters,
/// and MVP standing from a single `target_appearances` + `replay_roster` scan.
fn build_player_overview_roster_summary_query<'args>(
    query: &'args PlayerOverviewQuery,
) -> QueryBuilder<'args, Postgres> {
    let mut builder = QueryBuilder::<Postgres>::new("");
    push_target_appearances_cte(&mut builder, query);
    // `replay_roster` scans `replay_players` once for all matched replays and
    // feeds team sizes, teammate/opponent denominators + counters, and MVP
    // winning-team stats without re-scanning `replay_players` or `replays`.
    builder.push(
        r#"
        , replay_ids AS MATERIALIZED (
            SELECT DISTINCT replay_id FROM target_appearances
        ),
        replay_roster AS MATERIALIZED (
            SELECT
                member.id,
                member.replay_id,
                member.team,
                member.active_time_seconds,
                member.score,
                member.goals,
                member.assists,
                member.shots,
                member.saves
            FROM replay_ids ri
            JOIN replay_players member ON member.replay_id = ri.replay_id
        ),
        target_team_sizes AS (
            SELECT target.replay_id, COUNT(member.id) AS team_size
            FROM target_appearances target
            JOIN replay_roster member
              ON member.replay_id = target.replay_id
             AND member.team IS NOT NULL
             AND target.team IS NOT NULL
             AND member.team = target.team
            GROUP BY target.replay_id
        ),
        teammate_appearances AS (
            SELECT DISTINCT
                teammate.id,
                teammate.active_time_seconds,
                teammate.score,
                teammate.goals,
                teammate.assists,
                teammate.shots,
                teammate.saves
            FROM target_appearances target
            JOIN replay_roster teammate
              ON teammate.replay_id = target.replay_id
             AND teammate.team = target.team
             AND teammate.id <> target.id
        ),
        opponent_appearances AS (
            SELECT DISTINCT
                opponent.id,
                opponent.active_time_seconds,
                opponent.score,
                opponent.goals,
                opponent.assists,
                opponent.shots,
                opponent.saves
            FROM target_appearances target
            JOIN replay_roster opponent
              ON opponent.replay_id = target.replay_id
             AND opponent.team IS NOT NULL
             AND target.team IS NOT NULL
             AND opponent.team <> target.team
        ),
        mvp_replays AS (
            SELECT DISTINCT ON (ta.replay_id)
                ta.replay_id,
                ta.team AS target_team,
                ta.score AS target_score,
                CASE
                    WHEN ta.team_zero_score IS NULL OR ta.team_one_score IS NULL
                        OR ta.team_zero_score = ta.team_one_score THEN NULL
                    WHEN ta.team_zero_score > ta.team_one_score THEN 0
                    ELSE 1
                END AS winning_team
            FROM target_appearances ta
            ORDER BY ta.replay_id, ta.score DESC NULLS LAST
        ),
        winning_team_stats AS (
            SELECT
                replay_id,
                team,
                COUNT(*) AS win_size,
                MAX(score) AS win_max_score
            FROM replay_roster
            WHERE team IS NOT NULL
            GROUP BY replay_id, team
        ),
        mvp_summary AS (
            SELECT
                COUNT(*) FILTER (
                    WHERE mr.winning_team IS NOT NULL
                      AND mr.target_team = mr.winning_team
                      AND mr.target_score IS NOT NULL
                      AND win.win_max_score IS NOT NULL
                      AND mr.target_score = win.win_max_score
                ) AS mvp_count,
                COALESCE(SUM(
                    CASE
                        WHEN mr.winning_team IS NOT NULL
                            AND mr.target_team = mr.winning_team
                            AND win.win_max_score IS NOT NULL
                            AND win.win_size > 0
                        THEN 1.0 / win.win_size
                        ELSE 0
                    END
                -- `1.0 / win.win_size` is NUMERIC in Postgres, so the whole sum is
                -- too; cast to double precision to match the f64 decode below.
                ), 0)::double precision AS mvp_expected
            FROM mvp_replays mr
            LEFT JOIN winning_team_stats win
              ON mr.winning_team IS NOT NULL
             AND win.replay_id = mr.replay_id
             AND win.team = mr.winning_team
        )
        SELECT
            (SELECT COUNT(DISTINCT replay_id) FROM target_appearances) AS replay_count,
            (SELECT COUNT(DISTINCT team_size) FROM target_team_sizes) AS distinct_team_sizes,
            (SELECT MIN(team_size) FROM target_team_sizes) AS uniform_team_size,
            (SELECT SUM(active_time_seconds) FROM target_appearances) AS player_active_time_seconds,
            (SELECT SUM(active_time_seconds) FROM teammate_appearances) AS teammate_active_time_seconds,
            (SELECT SUM(active_time_seconds) FROM opponent_appearances) AS opponent_active_time_seconds,
            (SELECT COALESCE(SUM(score), 0) FROM target_appearances) AS player_score,
            (SELECT COALESCE(SUM(goals), 0) FROM target_appearances) AS player_goals,
            (SELECT COALESCE(SUM(assists), 0) FROM target_appearances) AS player_assists,
            (SELECT COALESCE(SUM(shots), 0) FROM target_appearances) AS player_shots,
            (SELECT COALESCE(SUM(saves), 0) FROM target_appearances) AS player_saves,
            (SELECT COALESCE(SUM(score), 0) FROM teammate_appearances) AS teammate_score,
            (SELECT COALESCE(SUM(goals), 0) FROM teammate_appearances) AS teammate_goals,
            (SELECT COALESCE(SUM(assists), 0) FROM teammate_appearances) AS teammate_assists,
            (SELECT COALESCE(SUM(shots), 0) FROM teammate_appearances) AS teammate_shots,
            (SELECT COALESCE(SUM(saves), 0) FROM teammate_appearances) AS teammate_saves,
            (SELECT COALESCE(SUM(score), 0) FROM opponent_appearances) AS opponent_score,
            (SELECT COALESCE(SUM(goals), 0) FROM opponent_appearances) AS opponent_goals,
            (SELECT COALESCE(SUM(assists), 0) FROM opponent_appearances) AS opponent_assists,
            (SELECT COALESCE(SUM(shots), 0) FROM opponent_appearances) AS opponent_shots,
            (SELECT COALESCE(SUM(saves), 0) FROM opponent_appearances) AS opponent_saves,
            (SELECT mvp_count FROM mvp_summary) AS mvp_count,
            (SELECT mvp_expected FROM mvp_summary) AS mvp_expected
        "#,
    );
    builder
}

async fn load_player_overview_roster_summary(
    pool: &sqlx::PgPool,
    query: &PlayerOverviewQuery,
) -> Result<PlayerOverviewRosterSummary, sqlx::Error> {
    let mut builder = build_player_overview_roster_summary_query(query);
    let row = builder.build().fetch_one(pool).await?;
    let team_size = if count_column(&row, "distinct_team_sizes")? == 1 {
        row.try_get::<Option<i64>, _>("uniform_team_size")?
            .map(|size| size as u32)
    } else {
        None
    };
    let mvp_expected = finite_value(row.try_get("mvp_expected")?)
        .filter(|value| *value >= 0.0)
        .unwrap_or(0.0);

    Ok(PlayerOverviewRosterSummary {
        replay_count: count_column(&row, "replay_count")?,
        team_size,
        player_active_time_seconds: nonnegative_seconds(row.try_get("player_active_time_seconds")?),
        teammate_active_time_seconds: nonnegative_seconds(
            row.try_get("teammate_active_time_seconds")?,
        ),
        opponent_active_time_seconds: nonnegative_seconds(
            row.try_get("opponent_active_time_seconds")?,
        ),
        counters: ScoringCounters {
            player_score: count_column(&row, "player_score")?,
            player_goals: count_column(&row, "player_goals")?,
            player_assists: count_column(&row, "player_assists")?,
            player_shots: count_column(&row, "player_shots")?,
            player_saves: count_column(&row, "player_saves")?,
            teammate_score: count_column(&row, "teammate_score")?,
            teammate_goals: count_column(&row, "teammate_goals")?,
            teammate_assists: count_column(&row, "teammate_assists")?,
            teammate_shots: count_column(&row, "teammate_shots")?,
            teammate_saves: count_column(&row, "teammate_saves")?,
            opponent_score: count_column(&row, "opponent_score")?,
            opponent_goals: count_column(&row, "opponent_goals")?,
            opponent_assists: count_column(&row, "opponent_assists")?,
            opponent_shots: count_column(&row, "opponent_shots")?,
            opponent_saves: count_column(&row, "opponent_saves")?,
        },
        mvp_count: count_column(&row, "mvp_count")?,
        mvp_expected,
    })
}

/// Per-game rate (numerator over the replay count), or null when no games are in
/// the filtered set.
fn per_replay_rate(numerator: f64, replay_count: u64) -> Option<f64> {
    if replay_count == 0 {
        return None;
    }
    let rate = numerator / replay_count as f64;
    rate.is_finite().then_some(rate)
}

fn nonnegative_seconds(value: Option<f64>) -> Option<f64> {
    finite_value(value).filter(|seconds| *seconds >= 0.0)
}

fn goal_tag_per_minute(count: u64, denominator_seconds: Option<f64>) -> Option<f64> {
    denominator_seconds
        .filter(|seconds| *seconds > 0.0)
        .map(|seconds| count as f64 * 60.0 / seconds)
}

async fn load_rotation_time_shares(
    pool: &sqlx::PgPool,
    query: &PlayerOverviewQuery,
) -> Result<
    (
        Vec<RotationTimeShareResponse>,
        Vec<RotationTimeShareResponse>,
    ),
    sqlx::Error,
> {
    // The dense `rotation_role`/`ball_depth` rows are dropped after
    // materialization, so the profile's rotation time shares are always served
    // from the materialized `player_replay_*` tables.
    load_rotation_time_shares_materialized(pool, query).await
}

fn build_rotation_time_shares_materialized_query<'args>(
    query: &'args PlayerOverviewQuery,
) -> QueryBuilder<'args, Postgres> {
    let mut builder = QueryBuilder::<Postgres>::new(
        r#"
        SELECT
            COALESCE(SUM(pos.behind_ball_seconds), 0.0) AS behind_ball_seconds,
            COUNT(*) FILTER (WHERE pos.behind_ball_seconds > 0.0) AS behind_ball_spans,
            COALESCE(SUM(pos.level_with_ball_seconds), 0.0) AS level_with_ball_seconds,
            COUNT(*) FILTER (WHERE pos.level_with_ball_seconds > 0.0) AS level_with_ball_spans,
            COALESCE(SUM(pos.ahead_of_ball_seconds), 0.0) AS ahead_of_ball_seconds,
            COUNT(*) FILTER (WHERE pos.ahead_of_ball_seconds > 0.0) AS ahead_of_ball_spans
        FROM player_replay_positioning pos
        JOIN replays r
          ON r.id = pos.replay_id
         AND r.canonical_analysis_run_id = pos.analysis_run_id
        WHERE pos.platform = "#,
    );
    builder.push_bind(&query.player.platform);
    builder.push(" AND pos.platform_player_id = ");
    builder.push_bind(&query.player.platform_player_id);
    super::replay_set::append_replay_set_filters(&mut builder, &query.replay_set, "r");
    builder
}

async fn load_rotation_time_shares_materialized(
    pool: &sqlx::PgPool,
    query: &PlayerOverviewQuery,
) -> Result<
    (
        Vec<RotationTimeShareResponse>,
        Vec<RotationTimeShareResponse>,
    ),
    sqlx::Error,
> {
    let mut builder = build_rotation_time_shares_materialized_query(query);
    let row = builder.build().fetch_one(pool).await?;
    let candidates = [
        (
            "ball_depth_behind_ball",
            "Behind Ball",
            "behind_ball_seconds",
            "behind_ball_spans",
        ),
        (
            "ball_depth_level_with_ball",
            "Level With Ball",
            "level_with_ball_seconds",
            "level_with_ball_spans",
        ),
        (
            "ball_depth_ahead_of_ball",
            "Ahead Of Ball",
            "ahead_of_ball_seconds",
            "ahead_of_ball_spans",
        ),
    ];
    let mut depths = Vec::new();
    for (key, label, seconds_col, spans_col) in candidates {
        let seconds = finite_value(row.try_get::<Option<f64>, _>(seconds_col)?)
            .unwrap_or(0.0)
            .max(0.0);
        if seconds > 0.0 {
            depths.push(RotationTimeShareResponse {
                key: key.to_owned(),
                display_name: display_label(label),
                seconds,
                span_count: count_column(&row, spans_col)?,
            });
        }
    }
    depths.sort_by(|a, b| {
        b.seconds
            .total_cmp(&a.seconds)
            .then_with(|| a.key.cmp(&b.key))
    });
    Ok((Vec::new(), depths))
}

fn goal_tag_label(kind: &str) -> String {
    display_label(kind.strip_suffix("_goal").unwrap_or(kind))
}
