use super::current_processing_version;
use crate::rank_benchmark::{
    BenchmarkWindow, CalcStyle, SeasonSelector, MIN_APPEARANCE_SECONDS, MIN_PLAYER_GAMES,
    SEASON_CURRENT_MIN_SAMPLE,
};
use anyhow::{anyhow, Context, Result};
use chrono::{DateTime, Utc};
use sqlx::{PgPool, Postgres, QueryBuilder, Row};
use std::time::Instant;

const RANK_BENCHMARK_REFRESH_INITIAL_DELAY: std::time::Duration =
    std::time::Duration::from_secs(2 * 60);
const RANK_BENCHMARK_REFRESH_INTERVAL: std::time::Duration =
    std::time::Duration::from_secs(24 * 60 * 60);

/// Maximum number of `event_type_id`s processed in a single SQL pass per
/// playlist so each `percentile_cont(0.5)` sort stays small and bounded in
/// `work_mem`.
const EVENT_TYPE_CHUNK_SIZE: usize = 8;

/// Maximum number of `goaltag:*` kinds processed in a single SQL pass per
/// playlist.
const GOAL_TAG_KIND_CHUNK_SIZE: usize = 8;

/// Temp table names used inside one window-refresh transaction (all created
/// `ON COMMIT DROP` so pool connections remain clean on commit or rollback).
const TEMP_STATS_STAGE: &str = "_rb_stats_stage";
const TEMP_POPULATION_STAGE: &str = "_rb_population_stage";
const TEMP_WINDOW_APPEARANCES: &str = "_rb_appearances";
const TEMP_PL_APPEARANCES: &str = "_rb_pl_appearances";
const TEMP_PL_QUALIFYING_PLAYERS: &str = "_rb_pl_qualifying_players";
const TEMP_PL_TEAM_UNITS: &str = "_rb_pl_team_units";
const TEMP_PL_TEAM_APPEARANCES: &str = "_rb_pl_team_appearances";
const TEMP_GOAL_TAG_COUNTS: &str = "_rb_goal_tag_counts";

/// A [`BenchmarkWindow`] resolved against the database into concrete bounds and
/// a display label, ready to drive both the predicate and the
/// `rank_benchmark_meta` row.
struct ResolvedBenchmarkWindow {
    window_key: String,
    kind: &'static str,
    season_code: Option<String>,
    window_start: Option<DateTime<Utc>>,
    window_end: Option<DateTime<Utc>>,
    label: String,
}

/// Periodically recompute the rank-median benchmark cohort for every configured
/// window. A single pooled full-recompute (not per-replay durable work), so it
/// mirrors [`start_event_stream_gc_sweeper`] rather than using the apalis queue.
/// Started only when `ROCKET_SENSE_RANK_BENCHMARK` is set, so exactly one
/// service instance runs it.
pub(super) fn start_rank_benchmark_refresh_job(
    pool: PgPool,
    windows: Vec<BenchmarkWindow>,
    calc: CalcStyle,
) {
    if windows.is_empty() {
        tracing::warn!("rank benchmark refresh job not started: no windows configured");
        return;
    }
    tokio::spawn(async move {
        tokio::time::sleep(RANK_BENCHMARK_REFRESH_INITIAL_DELAY).await;
        loop {
            match refresh_rank_benchmark(&pool, &windows, calc).await {
                Ok(refreshed) => {
                    tracing::info!(refreshed, "rank benchmark refresh complete");
                }
                Err(error) => {
                    tracing::warn!(
                        error = %format!("{error:#}"),
                        "rank benchmark refresh failed"
                    );
                }
            }
            tokio::time::sleep(RANK_BENCHMARK_REFRESH_INTERVAL).await;
        }
    });
}

/// Recompute the rank-median benchmark for each configured window, replacing
/// that window's rows transactionally. Returns the number of windows refreshed.
pub async fn refresh_rank_benchmark(
    pool: &PgPool,
    windows: &[BenchmarkWindow],
    calc: CalcStyle,
) -> Result<u64> {
    let mut refreshed = 0u64;
    for window in windows {
        let Some(resolved) = resolve_benchmark_window(pool, window).await? else {
            tracing::warn!(
                window = %window.window_key(),
                "skipping rank benchmark window with no qualifying replays"
            );
            continue;
        };
        refresh_rank_benchmark_window(pool, window, &resolved, calc)
            .await
            .with_context(|| format!("refreshing rank benchmark window {}", resolved.window_key))?;
        refreshed += 1;
    }
    Ok(refreshed)
}

/// Resolve a window into concrete bounds. Rolling windows resolve in-process;
/// season windows query the `replays.season`/`replay_date` ranges (and apply the
/// `season:current` min-sample fallback). Returns `None` when a season window
/// has no qualifying replays to bound it.
async fn resolve_benchmark_window(
    pool: &PgPool,
    window: &BenchmarkWindow,
) -> Result<Option<ResolvedBenchmarkWindow>> {
    match window {
        BenchmarkWindow::Rolling { months } => {
            let window_end = Utc::now();
            let window_start = window_end
                .checked_sub_months(chrono::Months::new(*months))
                .ok_or_else(|| anyhow!("rolling window {months} months overflowed"))?;
            Ok(Some(ResolvedBenchmarkWindow {
                window_key: window.window_key(),
                kind: window.kind(),
                season_code: None,
                window_start: Some(window_start),
                window_end: Some(window_end),
                label: window.default_label(),
            }))
        }
        BenchmarkWindow::Season(selector) => {
            let resolved_code = match selector {
                SeasonSelector::Code(code) => code.clone(),
                SeasonSelector::Current => match resolve_current_season(pool).await? {
                    Some(code) => code,
                    None => return Ok(None),
                },
            };
            // Bound the season by its actual replay-date range (informational; the
            // predicate filters on the season code itself).
            let bounds = sqlx::query(
                r#"
                SELECT MIN(replay_date) AS lo, MAX(replay_date) AS hi, COUNT(*) AS cnt
                FROM replays
                WHERE season = $1
                  AND canonical_analysis_run_id IS NOT NULL
                  AND NOT exclude_from_aggregates
                "#,
            )
            .bind(&resolved_code)
            .fetch_one(pool)
            .await?;
            let count: i64 = bounds.try_get("cnt")?;
            if count == 0 {
                return Ok(None);
            }
            Ok(Some(ResolvedBenchmarkWindow {
                window_key: window.window_key(),
                kind: window.kind(),
                season_code: Some(resolved_code.clone()),
                window_start: bounds.try_get("lo")?,
                window_end: bounds.try_get("hi")?,
                label: format!("Season {resolved_code}"),
            }))
        }
    }
}

/// Pick the season `season:current` resolves to: the most recent season (by its
/// `replay_date` range, not the text code) that already has enough replays,
/// falling back to the most recent prior season while a new one is still thin.
pub(crate) async fn resolve_current_season(pool: &PgPool) -> Result<Option<String>> {
    let rows = sqlx::query(
        r#"
        SELECT season, COUNT(*) AS cnt
        FROM replays
        WHERE season IS NOT NULL
          AND btrim(season) <> ''
          AND canonical_analysis_run_id IS NOT NULL
          AND NOT exclude_from_aggregates
          AND replay_date IS NOT NULL
        GROUP BY season
        ORDER BY MAX(replay_date) DESC
        "#,
    )
    .fetch_all(pool)
    .await?;
    let mut most_recent: Option<String> = None;
    for row in &rows {
        let season: String = row.try_get("season")?;
        let count: i64 = row.try_get("cnt")?;
        if most_recent.is_none() {
            most_recent = Some(season.clone());
        }
        if count >= SEASON_CURRENT_MIN_SAMPLE {
            return Ok(Some(season));
        }
    }
    // No season clears the threshold; use the most recent one we have, if any.
    Ok(most_recent)
}

/// Additive-vs-gauge classification for the TEAM grain, applied generically to
/// the same `metric_key` universe the player grain materializes (each metric's
/// `(numerator, denom)` expression is defined in [`SharedMetricFamily`]; this is
/// the single place the team-side semantics of those keys are encoded):
///
/// * ADDITIVE metrics (event counts incl. `score` and `goaltag:*`, boost
///   counters/pads/overfill, `possession:count`/`touch_count`/
///   `advance_distance`, `movement:powerslides`, `movement:distance`, and
///   `fact:*` counts): the team's per-game numerator is the SUM of its
///   players' numerators, and the rate denominator is the TEAM's active
///   seconds (the replay's live-play length) -- a team of 3 does not get 3x
///   the minutes. Pooled mean = SUM(team numerators) / SUM(team seconds);
///   median = percentile over per-team-game rates.
///
/// * GAUGE / share metrics (`boost:avg_amount`, every `*_share` key,
///   `movement:avg_speed`, `positioning:distance_to_ball`,
///   `positioning:distance_to_teammates`): the team's per-game value is the
///   weight-pooled mean across its players (SUM of the players' weighted
///   numerators / SUM of their weights, i.e. the active/tracked-time-weighted
///   team average), served as a level exactly like the player grain.
///
/// The synthetic team-only `meta:game_seconds` metric is emitted separately
/// (numerator = team seconds, denom = 1) so its "rate" IS the team-game
/// length in seconds, letting readers convert per-minute rates to per-game.
///
/// `tm` is the `team_metric` CTE row; keep the predicate generic (suffix +
/// explicit gauge keys) so new metrics classify correctly by naming convention.
const TEAM_GAUGE_METRIC_PREDICATE_SQL: &str = "(tm.metric_key ~ '_share$' OR tm.metric_key IN \
     ('boost:avg_amount', 'movement:avg_speed', 'positioning:distance_to_ball', 'positioning:distance_to_teammates'))";

/// Distinct `event_type_id`s present in `player_replay_event_counts`.
///
/// Uses an `EXISTS` semi-join from the small `event_types` lookup table against
/// `player_replay_event_counts_event_type_idx` so PostgreSQL performs one B-tree
/// probe per event type (~50 probes) instead of scanning the entire index.
const EVENT_TYPE_UNIVERSE_SQL: &str = r#"
SELECT et.id
FROM event_types et
WHERE EXISTS (
    SELECT 1
    FROM player_replay_event_counts c
    WHERE c.event_type_id = et.id
)
ORDER BY et.id
"#;

/// Populate `_rb_goal_tag_counts` once per window. Joins through
/// `_rb_appearances` so `play_events` and `play_event_payloads` are scanned ONLY
/// for qualifying canonical replays and qualifying scorers in the active window
/// (never the full DB). The kinds found here form the window-wide `goaltag:*`
/// universe, 0-filled across every playlist partition.
const GOAL_TAG_COUNTS_INSERT_SQL: &str = r#"
INSERT INTO _rb_goal_tag_counts (
    analysis_run_id, replay_id, player_subject_id, kind, goals
)
WITH pl_replays AS (
    SELECT DISTINCT analysis_run_id, replay_id
    FROM _rb_appearances
)
SELECT ev.analysis_run_id,
       scorer_rp.replay_id,
       pa.player_subject_id,
       tag->>'kind' AS kind,
       COUNT(*) AS goals
FROM pl_replays pr
JOIN event_types goal_et ON goal_et.key = 'goal_context'
JOIN play_events ev
  ON ev.event_type_id = goal_et.id
 AND ev.replay_id = pr.replay_id
 AND ev.analysis_run_id = pr.analysis_run_id
JOIN play_event_subjects scorer
  ON scorer.event_id = ev.id
 AND scorer.role = 'scorer'
JOIN replay_players scorer_rp ON scorer_rp.id = scorer.replay_player_id
JOIN _rb_appearances pa
  ON pa.analysis_run_id = ev.analysis_run_id
 AND pa.replay_id = scorer_rp.replay_id
 AND pa.player_subject_id = concat(scorer_rp.platform, ':', scorer_rp.platform_player_id)
JOIN play_event_payloads payload ON payload.event_id = ev.id
CROSS JOIN LATERAL jsonb_array_elements(
    CASE jsonb_typeof(payload.payload->'tags')
        WHEN 'array' THEN payload.payload->'tags'
        ELSE '[]'::jsonb
    END
) AS tag
WHERE tag->>'kind' IS NOT NULL
  AND scorer_rp.platform IS NOT NULL AND btrim(scorer_rp.platform) <> ''
  AND scorer_rp.platform_player_id IS NOT NULL AND btrim(scorer_rp.platform_player_id) <> ''
GROUP BY ev.analysis_run_id, scorer_rp.replay_id, pa.player_subject_id, tag->>'kind'
"#;

const GOAL_GAME_BUCKETS_VALUES_SQL: &str = r#"(
    VALUES
        ('0'::text, 0, 0),
        ('1'::text, 1, 1),
        ('2'::text, 2, 2),
        ('3'::text, 3, 3),
        ('4'::text, 4, 4),
        ('5_plus'::text, 5, NULL::integer)
) AS b(bucket_key, min_goals, max_goals)"#;

const TEAM_GOAL_BUCKETS_VALUES_SQL: &str = r#"(
    VALUES
        ('0'::text, 0, 0),
        ('1'::text, 1, 1),
        ('2'::text, 2, 2),
        ('3'::text, 3, 3),
        ('4'::text, 4, 4),
        ('5'::text, 5, 5),
        ('6'::text, 6, 6),
        ('7_plus'::text, 7, NULL::integer)
) AS b(bucket_key, min_goals, max_goals)"#;

const TOTAL_GOAL_BUCKETS_VALUES_SQL: &str = r#"(
    VALUES
        ('0'::text, 0, 0),
        ('1'::text, 1, 1),
        ('2'::text, 2, 2),
        ('3'::text, 3, 3),
        ('4'::text, 4, 4),
        ('5'::text, 5, 5),
        ('6'::text, 6, 6),
        ('7'::text, 7, 7),
        ('8'::text, 8, 8),
        ('9'::text, 9, 9),
        ('10'::text, 10, 10),
        ('11_plus'::text, 11, NULL::integer)
) AS b(bucket_key, min_goals, max_goals)"#;

const MARGIN_BUCKETS_VALUES_SQL: &str = r#"(
    VALUES
        ('neg4_plus'::text, NULL::integer, -4),
        ('neg3'::text, -3, -3),
        ('neg2'::text, -2, -2),
        ('neg1'::text, -1, -1),
        ('0'::text, 0, 0),
        ('pos1'::text, 1, 1),
        ('pos2'::text, 2, 2),
        ('pos3'::text, 3, 3),
        ('pos4_plus'::text, 4, NULL::integer)
) AS b(bucket_key, min_margin, max_margin)"#;

/// Metric families whose 1x per-appearance expressions feed BOTH the player
/// grain and (by summing player numerators/denoms per team-game) the team
/// grain. Sharing one SQL definition per family guarantees player and team
/// numerators can never drift apart.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SharedMetricFamily {
    Score,
    Boost,
    Movement,
    StatFacts,
    Possession,
    Positioning,
    EventCounts,
    GoalTags,
}

impl SharedMetricFamily {
    /// Fixed-parameter shared families executed once per playlist (the two
    /// chunked families, `EventCounts` and `GoalTags`, take a `$3` chunk array).
    const ALL_UNPARAMETERIZED: &'static [Self] = &[
        Self::Score,
        Self::Boost,
        Self::Movement,
        Self::StatFacts,
        Self::Possession,
        Self::Positioning,
    ];

    fn name(self) -> &'static str {
        match self {
            Self::Score => "score",
            Self::Boost => "boost",
            Self::Movement => "movement",
            Self::StatFacts => "stat_facts",
            Self::Possession => "possession",
            Self::Positioning => "positioning",
            Self::EventCounts => "event_counts",
            Self::GoalTags => "goal_tags",
        }
    }

    /// Whether this family emits a non-NULL `denom_non_demo` on the player
    /// grain. Skipping the second `percentile_cont(0.5)` sort on families with
    /// always-NULL `denom_non_demo` halves ordered-set sort work.
    fn has_non_demo(self) -> bool {
        matches!(self, Self::Score | Self::EventCounts | Self::GoalTags)
    }

    /// 1x per-appearance base SELECT returning:
    /// `(analysis_run_id, replay_id, player_subject_id, team, rank_tier,
    ///   appearance_outcome, metric_key, numerator, denom, denom_non_demo)`.
    ///
    /// `appearances_table` is `_rb_pl_appearances` for player-grain passes and
    /// `_rb_pl_team_appearances` for team-grain passes.
    fn base_sql(self, appearances_table: &str) -> String {
        match self {
            Self::Score => format!(
                r#"
                SELECT a.analysis_run_id, a.replay_id, a.player_subject_id, a.team,
                       a.rank_tier, a.appearance_outcome,
                       'score'::text AS metric_key,
                       a.score * 60.0::double precision AS numerator,
                       a.active_seconds AS denom,
                       a.non_demo_active_seconds AS denom_non_demo
                FROM {appearances_table} a
                WHERE a.score IS NOT NULL
                "#
            ),
            Self::Boost => format!(
                r#"
                SELECT a.analysis_run_id, a.replay_id, a.player_subject_id, a.team,
                       a.rank_tier, a.appearance_outcome,
                       m.metric_key, m.numerator, m.denom,
                       NULL::double precision AS denom_non_demo
                FROM {appearances_table} a
                JOIN player_replay_boost b
                  ON b.analysis_run_id = a.analysis_run_id
                 AND b.player_subject_id = a.player_subject_id
                CROSS JOIN LATERAL (VALUES
                    ('boost:collected'::text, b.boost_collected * 60.0::double precision, a.active_seconds),
                    ('boost:stolen'::text, b.boost_stolen * 60.0::double precision, a.active_seconds),
                    ('boost:used'::text, b.boost_used * 60.0::double precision, a.active_seconds),
                    ('boost:used_supersonic'::text, b.boost_used_supersonic * 60.0::double precision, a.active_seconds),
                    ('boost:overfill'::text, b.boost_overfill * 60.0::double precision, a.active_seconds),
                    ('boost:big_pads'::text, b.big_pads * 60.0::double precision, a.active_seconds),
                    ('boost:small_pads'::text, b.small_pads * 60.0::double precision, a.active_seconds),
                    ('boost:stolen_big_pads'::text, b.stolen_big_pads * 60.0::double precision, a.active_seconds),
                    ('boost:stolen_small_pads'::text, b.stolen_small_pads * 60.0::double precision, a.active_seconds),
                    ('boost:avg_amount'::text, b.boost_amount_weighted_sum, NULLIF(b.tracked_seconds, 0.0::double precision)),
                    ('boost:time_empty_share'::text, b.time_empty, NULLIF(b.tracked_seconds, 0.0::double precision)),
                    ('boost:time_full_share'::text, b.time_full, NULLIF(b.tracked_seconds, 0.0::double precision)),
                    ('boost:time_supersonic_share'::text, b.time_over, NULLIF(b.tracked_seconds, 0.0::double precision))
                ) AS m(metric_key, numerator, denom)
                "#
            ),
            Self::Movement => format!(
                r#"
                SELECT a.analysis_run_id, a.replay_id, a.player_subject_id, a.team,
                       a.rank_tier, a.appearance_outcome,
                       m.metric_key, m.numerator, m.denom,
                       NULL::double precision AS denom_non_demo
                FROM {appearances_table} a
                JOIN player_replay_movement mv
                  ON mv.analysis_run_id = a.analysis_run_id
                 AND mv.player_subject_id = a.player_subject_id
                CROSS JOIN LATERAL (VALUES
                    ('movement:avg_speed'::text, mv.speed_weighted, NULLIF(mv.speed_weight, 0.0::double precision)),
                    ('movement:supersonic_share'::text, mv.supersonic_seconds, NULLIF(mv.active_seconds, 0.0::double precision)),
                    ('movement:boost_speed_share'::text, mv.boost_seconds, NULLIF(mv.active_seconds, 0.0::double precision)),
                    ('movement:slow_share'::text, mv.slow_seconds, NULLIF(mv.active_seconds, 0.0::double precision)),
                    ('movement:ground_share'::text, mv.ground_seconds, NULLIF(mv.active_seconds, 0.0::double precision)),
                    ('movement:low_air_share'::text, mv.low_air_seconds, NULLIF(mv.active_seconds, 0.0::double precision)),
                    ('movement:high_air_share'::text, mv.high_air_seconds, NULLIF(mv.active_seconds, 0.0::double precision)),
                    ('movement:powerslides'::text, mv.powerslide_count * 60.0::double precision, a.active_seconds),
                    ('movement:distance'::text, mv.total_distance * 60.0::double precision, a.active_seconds)
                ) AS m(metric_key, numerator, denom)
                "#
            ),
            Self::StatFacts => format!(
                r#"
                SELECT a.analysis_run_id, a.replay_id, a.player_subject_id, a.team,
                       a.rank_tier, a.appearance_outcome,
                       'fact:' || f.stat_key AS metric_key,
                       f.value * 60.0::double precision AS numerator,
                       NULLIF(f.active_time_seconds, 0.0::double precision) AS denom,
                       NULL::double precision AS denom_non_demo
                FROM {appearances_table} a
                JOIN player_replay_stat_facts f
                  ON f.analysis_run_id = a.analysis_run_id
                 AND f.player_subject_id = a.player_subject_id
                "#
            ),
            Self::Possession => format!(
                r#"
                SELECT a.analysis_run_id, a.replay_id, a.player_subject_id, a.team,
                       a.rank_tier, a.appearance_outcome,
                       m.metric_key, m.numerator, m.denom,
                       NULL::double precision AS denom_non_demo
                FROM {appearances_table} a
                JOIN player_replay_possession p
                  ON p.analysis_run_id = a.analysis_run_id
                 AND p.player_subject_id = a.player_subject_id
                CROSS JOIN LATERAL (VALUES
                    ('possession:count'::text, p.possession_count * 60.0::double precision, a.active_seconds),
                    ('possession:touch_count'::text, p.touch_count * 60.0::double precision, a.active_seconds),
                    ('possession:advance_distance'::text, p.advance_distance * 60.0::double precision, a.active_seconds),
                    ('possession:duration_share'::text, p.duration_seconds, a.active_seconds),
                    ('possession:carry_time_share'::text, p.carry_time, a.active_seconds),
                    ('possession:air_dribble_time_share'::text, p.air_dribble_time, a.active_seconds)
                ) AS m(metric_key, numerator, denom)
                "#
            ),
            Self::Positioning => format!(
                r#"
                SELECT a.analysis_run_id, a.replay_id, a.player_subject_id, a.team,
                       a.rank_tier, a.appearance_outcome,
                       m.metric_key, m.numerator, m.denom,
                       NULL::double precision AS denom_non_demo
                FROM {appearances_table} a
                JOIN player_replay_positioning pos
                  ON pos.analysis_run_id = a.analysis_run_id
                 AND pos.player_subject_id = a.player_subject_id
                CROSS JOIN LATERAL (VALUES
                    ('positioning:defensive_third_share'::text, pos.defensive_third_seconds, NULLIF(pos.tracked_seconds, 0.0::double precision)),
                    ('positioning:neutral_third_share'::text, pos.neutral_third_seconds, NULLIF(pos.tracked_seconds, 0.0::double precision)),
                    ('positioning:offensive_third_share'::text, pos.offensive_third_seconds, NULLIF(pos.tracked_seconds, 0.0::double precision)),
                    ('positioning:behind_ball_share'::text, pos.behind_ball_seconds, NULLIF(pos.tracked_seconds, 0.0::double precision)),
                    ('positioning:ahead_of_ball_share'::text, pos.ahead_of_ball_seconds, NULLIF(pos.tracked_seconds, 0.0::double precision)),
                    ('positioning:most_back_share'::text, pos.role_most_back_seconds, NULLIF(pos.tracked_seconds, 0.0::double precision)),
                    ('positioning:most_forward_share'::text, pos.role_most_forward_seconds, NULLIF(pos.tracked_seconds, 0.0::double precision)),
                    ('positioning:distance_to_ball'::text, pos.distance_to_ball_weighted, NULLIF(pos.distance_to_ball_weight, 0.0::double precision)),
                    ('positioning:distance_to_teammates'::text, pos.distance_to_teammates_weighted, NULLIF(pos.distance_to_teammates_weight, 0.0::double precision))
                ) AS m(metric_key, numerator, denom)
                "#
            ),
            Self::EventCounts => format!(
                r#"
                SELECT a.analysis_run_id, a.replay_id, a.player_subject_id, a.team,
                       a.rank_tier, a.appearance_outcome,
                       et.key AS metric_key,
                       COALESCE(c.event_count, 0) * 60.0::double precision AS numerator,
                       a.active_seconds AS denom,
                       a.non_demo_active_seconds AS denom_non_demo
                FROM {appearances_table} a
                CROSS JOIN (
                    SELECT id, key
                    FROM event_types
                    WHERE id = ANY($3::int4[])
                ) et
                LEFT JOIN player_replay_event_counts c
                  ON c.analysis_run_id = a.analysis_run_id
                 AND c.replay_id = a.replay_id
                 AND c.player_subject_id = a.player_subject_id
                 AND c.event_type_id = et.id
                "#
            ),
            Self::GoalTags => format!(
                r#"
                SELECT a.analysis_run_id, a.replay_id, a.player_subject_id, a.team,
                       a.rank_tier, a.appearance_outcome,
                       'goaltag:' || k.kind AS metric_key,
                       COALESCE(gtc.goals, 0) * 60.0::double precision AS numerator,
                       a.active_seconds AS denom,
                       a.non_demo_active_seconds AS denom_non_demo
                FROM {appearances_table} a
                CROSS JOIN unnest($3::text[]) AS k(kind)
                LEFT JOIN {TEMP_GOAL_TAG_COUNTS} gtc
                  ON gtc.analysis_run_id = a.analysis_run_id
                 AND gtc.replay_id = a.replay_id
                 AND gtc.player_subject_id = a.player_subject_id
                 AND gtc.kind = k.kind
                "#
            ),
        }
    }
}

/// Player-grain-only bucket/outcome families (team grain computes its own
/// versions directly from `_rb_pl_team_units` rather than summing players).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PlayerOnlyMetricFamily {
    GoalGames,
    OutcomeWinAndMargin,
    OutcomeOwnTeamGoals,
    OutcomeOpponentTeamGoals,
    OutcomeTotalGoals,
}

impl PlayerOnlyMetricFamily {
    const ALL: &'static [Self] = &[
        Self::GoalGames,
        Self::OutcomeWinAndMargin,
        Self::OutcomeOwnTeamGoals,
        Self::OutcomeOpponentTeamGoals,
        Self::OutcomeTotalGoals,
    ];

    fn name(self) -> &'static str {
        match self {
            Self::GoalGames => "core_goal_games",
            Self::OutcomeWinAndMargin => "outcome_win_and_margin",
            Self::OutcomeOwnTeamGoals => "outcome_team_goals",
            Self::OutcomeOpponentTeamGoals => "outcome_opponent_team_goals",
            Self::OutcomeTotalGoals => "outcome_total_goals",
        }
    }

    fn base_sql(self) -> String {
        match self {
            Self::GoalGames => format!(
                r#"
                SELECT a.analysis_run_id, a.replay_id, a.player_subject_id, a.team,
                       a.rank_tier, a.appearance_outcome,
                       'core:goal_games:' || b.bucket_key AS metric_key,
                       CASE
                           WHEN a.goals >= b.min_goals AND (b.max_goals IS NULL OR a.goals <= b.max_goals)
                           THEN 1.0::double precision ELSE 0.0::double precision
                       END AS numerator,
                       1.0::double precision AS denom,
                       NULL::double precision AS denom_non_demo
                FROM {TEMP_PL_APPEARANCES} a
                CROSS JOIN {GOAL_GAME_BUCKETS_VALUES_SQL}
                "#
            ),
            Self::OutcomeWinAndMargin => format!(
                r#"
                SELECT a.analysis_run_id, a.replay_id, a.player_subject_id, a.team,
                       a.rank_tier, a.appearance_outcome,
                       'outcome:win_share'::text AS metric_key,
                       CASE WHEN a.appearance_outcome = 'win' THEN 1.0::double precision ELSE 0.0::double precision END AS numerator,
                       1.0::double precision AS denom,
                       NULL::double precision AS denom_non_demo
                FROM {TEMP_PL_APPEARANCES} a
                WHERE a.appearance_outcome IS NOT NULL
                UNION ALL
                SELECT a.analysis_run_id, a.replay_id, a.player_subject_id, a.team,
                       a.rank_tier, a.appearance_outcome,
                       'outcome:margin:' || b.bucket_key AS metric_key,
                       CASE
                           WHEN (b.min_margin IS NULL OR a.goal_margin >= b.min_margin)
                            AND (b.max_margin IS NULL OR a.goal_margin <= b.max_margin)
                           THEN 1.0::double precision ELSE 0.0::double precision
                       END AS numerator,
                       1.0::double precision AS denom,
                       NULL::double precision AS denom_non_demo
                FROM {TEMP_PL_APPEARANCES} a
                CROSS JOIN {MARGIN_BUCKETS_VALUES_SQL}
                WHERE a.goal_margin IS NOT NULL
                "#
            ),
            Self::OutcomeOwnTeamGoals => format!(
                r#"
                SELECT a.analysis_run_id, a.replay_id, a.player_subject_id, a.team,
                       a.rank_tier, a.appearance_outcome,
                       'outcome:team_goals:' || b.bucket_key AS metric_key,
                       CASE
                           WHEN a.team_score >= b.min_goals
                            AND (b.max_goals IS NULL OR a.team_score <= b.max_goals)
                           THEN 1.0::double precision ELSE 0.0::double precision
                       END AS numerator,
                       1.0::double precision AS denom,
                       NULL::double precision AS denom_non_demo
                FROM {TEMP_PL_APPEARANCES} a
                CROSS JOIN {TEAM_GOAL_BUCKETS_VALUES_SQL}
                WHERE a.team_score IS NOT NULL
                "#
            ),
            Self::OutcomeOpponentTeamGoals => format!(
                r#"
                SELECT a.analysis_run_id, a.replay_id, a.player_subject_id, a.team,
                       a.rank_tier, a.appearance_outcome,
                       'outcome:opponent_team_goals:' || b.bucket_key AS metric_key,
                       CASE
                           WHEN a.opponent_score >= b.min_goals
                            AND (b.max_goals IS NULL OR a.opponent_score <= b.max_goals)
                           THEN 1.0::double precision ELSE 0.0::double precision
                       END AS numerator,
                       1.0::double precision AS denom,
                       NULL::double precision AS denom_non_demo
                FROM {TEMP_PL_APPEARANCES} a
                CROSS JOIN {TEAM_GOAL_BUCKETS_VALUES_SQL}
                WHERE a.opponent_score IS NOT NULL
                "#
            ),
            Self::OutcomeTotalGoals => format!(
                r#"
                SELECT a.analysis_run_id, a.replay_id, a.player_subject_id, a.team,
                       a.rank_tier, a.appearance_outcome,
                       'outcome:total_goals:' || b.bucket_key AS metric_key,
                       CASE
                           WHEN a.team_score + a.opponent_score >= b.min_goals
                            AND (b.max_goals IS NULL OR a.team_score + a.opponent_score <= b.max_goals)
                           THEN 1.0::double precision ELSE 0.0::double precision
                       END AS numerator,
                       1.0::double precision AS denom,
                       NULL::double precision AS denom_non_demo
                FROM {TEMP_PL_APPEARANCES} a
                CROSS JOIN {TOTAL_GOAL_BUCKETS_VALUES_SQL}
                WHERE a.team_score IS NOT NULL AND a.opponent_score IS NOT NULL
                "#
            ),
        }
    }
}

/// Team-grain-only standalone families (buckets over team scores/outcomes plus
/// the synthetic `meta:game_seconds` metric).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TeamOnlyMetricFamily {
    GoalGamesAndMeta,
    OutcomeWinAndMargin,
    OutcomeOwnTeamGoals,
    OutcomeOpponentTeamGoals,
    OutcomeTotalGoals,
}

impl TeamOnlyMetricFamily {
    const ALL: &'static [Self] = &[
        Self::GoalGamesAndMeta,
        Self::OutcomeWinAndMargin,
        Self::OutcomeOwnTeamGoals,
        Self::OutcomeOpponentTeamGoals,
        Self::OutcomeTotalGoals,
    ];

    fn name(self) -> &'static str {
        match self {
            Self::GoalGamesAndMeta => "team_goal_games_and_meta",
            Self::OutcomeWinAndMargin => "team_outcome_win_and_margin",
            Self::OutcomeOwnTeamGoals => "team_outcome_team_goals",
            Self::OutcomeOpponentTeamGoals => "team_outcome_opponent_team_goals",
            Self::OutcomeTotalGoals => "team_outcome_total_goals",
        }
    }

    fn base_sql(self) -> String {
        match self {
            Self::GoalGamesAndMeta => format!(
                r#"
                SELECT tu.team_rank_tier, tu.team_outcome,
                       'meta:game_seconds'::text AS metric_key,
                       tu.team_seconds AS numerator,
                       1.0::double precision AS denom
                FROM {TEMP_PL_TEAM_UNITS} tu
                UNION ALL
                SELECT tu.team_rank_tier, tu.team_outcome,
                       'core:goal_games:' || b.bucket_key AS metric_key,
                       CASE
                           WHEN tu.team_score >= b.min_goals
                            AND (b.max_goals IS NULL OR tu.team_score <= b.max_goals)
                           THEN 1.0::double precision ELSE 0.0::double precision
                       END AS numerator,
                       1.0::double precision AS denom
                FROM {TEMP_PL_TEAM_UNITS} tu
                CROSS JOIN {GOAL_GAME_BUCKETS_VALUES_SQL}
                WHERE tu.team_score IS NOT NULL
                "#
            ),
            Self::OutcomeWinAndMargin => format!(
                r#"
                SELECT tu.team_rank_tier, tu.team_outcome,
                       'outcome:win_share'::text AS metric_key,
                       CASE WHEN tu.team_outcome = 'win' THEN 1.0::double precision ELSE 0.0::double precision END AS numerator,
                       1.0::double precision AS denom
                FROM {TEMP_PL_TEAM_UNITS} tu
                WHERE tu.team_outcome IS NOT NULL
                UNION ALL
                SELECT tu.team_rank_tier, tu.team_outcome,
                       'outcome:margin:' || b.bucket_key AS metric_key,
                       CASE
                           WHEN (b.min_margin IS NULL OR tu.goal_margin >= b.min_margin)
                            AND (b.max_margin IS NULL OR tu.goal_margin <= b.max_margin)
                           THEN 1.0::double precision ELSE 0.0::double precision
                       END AS numerator,
                       1.0::double precision AS denom
                FROM {TEMP_PL_TEAM_UNITS} tu
                CROSS JOIN {MARGIN_BUCKETS_VALUES_SQL}
                WHERE tu.goal_margin IS NOT NULL
                "#
            ),
            Self::OutcomeOwnTeamGoals => format!(
                r#"
                SELECT tu.team_rank_tier, tu.team_outcome,
                       'outcome:team_goals:' || b.bucket_key AS metric_key,
                       CASE
                           WHEN tu.team_score >= b.min_goals
                            AND (b.max_goals IS NULL OR tu.team_score <= b.max_goals)
                           THEN 1.0::double precision ELSE 0.0::double precision
                       END AS numerator,
                       1.0::double precision AS denom
                FROM {TEMP_PL_TEAM_UNITS} tu
                CROSS JOIN {TEAM_GOAL_BUCKETS_VALUES_SQL}
                WHERE tu.team_score IS NOT NULL
                "#
            ),
            Self::OutcomeOpponentTeamGoals => format!(
                r#"
                SELECT tu.team_rank_tier, tu.team_outcome,
                       'outcome:opponent_team_goals:' || b.bucket_key AS metric_key,
                       CASE
                           WHEN tu.opponent_score >= b.min_goals
                            AND (b.max_goals IS NULL OR tu.opponent_score <= b.max_goals)
                           THEN 1.0::double precision ELSE 0.0::double precision
                       END AS numerator,
                       1.0::double precision AS denom
                FROM {TEMP_PL_TEAM_UNITS} tu
                CROSS JOIN {TEAM_GOAL_BUCKETS_VALUES_SQL}
                WHERE tu.opponent_score IS NOT NULL
                "#
            ),
            Self::OutcomeTotalGoals => format!(
                r#"
                SELECT tu.team_rank_tier, tu.team_outcome,
                       'outcome:total_goals:' || b.bucket_key AS metric_key,
                       CASE
                           WHEN tu.team_score + tu.opponent_score >= b.min_goals
                            AND (b.max_goals IS NULL OR tu.team_score + tu.opponent_score <= b.max_goals)
                           THEN 1.0::double precision ELSE 0.0::double precision
                       END AS numerator,
                       1.0::double precision AS denom
                FROM {TEMP_PL_TEAM_UNITS} tu
                CROSS JOIN {TOTAL_GOAL_BUCKETS_VALUES_SQL}
                WHERE tu.team_score IS NOT NULL AND tu.opponent_score IS NOT NULL
                "#
            ),
        }
    }
}

/// Wrap a 1x per-appearance metric-family SELECT into a player-grain
/// `INSERT INTO _rb_stats_stage` statement.
///
/// Bind parameters:
/// - `$1`: `window_key` (`&str`)
/// - `$2`: `playlist_group_key` (`&str`)
/// - `$3` (optional, for `EventCounts` / `GoalTags`): chunk array
fn build_player_family_insert_sql(
    family_base_sql: &str,
    has_non_demo: bool,
    calc: CalcStyle,
) -> String {
    let (
        bucket_non_demo_col,
        rate_units_cte,
        agg_median_non_demo,
        agg_mean_non_demo,
    ) = match (calc, has_non_demo) {
        (CalcStyle::PerPlayer, true) => (
            ", bm.denom_non_demo",
            format!(
                r#"rate_units AS (
    SELECT bm.rank_grouping, bm.rank_value, bm.outcome, bm.metric_key,
           SUM(bm.numerator) AS numerator,
           SUM(bm.denom) AS denom,
           SUM(bm.denom_non_demo) AS denom_non_demo,
           CASE WHEN SUM(bm.denom) > 0 THEN SUM(bm.numerator) / SUM(bm.denom) END AS per_active_minute,
           CASE WHEN SUM(bm.denom_non_demo) > 0 THEN SUM(bm.numerator) / SUM(bm.denom_non_demo) END AS per_non_demo_active_minute
    FROM bucketed_metrics bm
    JOIN {TEMP_PL_QUALIFYING_PLAYERS} qp
      ON qp.rank_grouping = bm.rank_grouping
     AND qp.rank_value = bm.rank_value
     AND qp.outcome = bm.outcome
     AND qp.player_subject_id = bm.player_subject_id
    GROUP BY bm.rank_grouping, bm.rank_value, bm.outcome, bm.metric_key, bm.player_subject_id
)"#
            ),
            "percentile_cont(0.5) WITHIN GROUP (ORDER BY per_non_demo_active_minute)",
            "CASE WHEN SUM(denom_non_demo) > 0 THEN SUM(numerator) / SUM(denom_non_demo) END",
        ),
        (CalcStyle::PerPlayer, false) => (
            "",
            format!(
                r#"rate_units AS (
    SELECT bm.rank_grouping, bm.rank_value, bm.outcome, bm.metric_key,
           SUM(bm.numerator) AS numerator,
           SUM(bm.denom) AS denom,
           CASE WHEN SUM(bm.denom) > 0 THEN SUM(bm.numerator) / SUM(bm.denom) END AS per_active_minute
    FROM bucketed_metrics bm
    JOIN {TEMP_PL_QUALIFYING_PLAYERS} qp
      ON qp.rank_grouping = bm.rank_grouping
     AND qp.rank_value = bm.rank_value
     AND qp.outcome = bm.outcome
     AND qp.player_subject_id = bm.player_subject_id
    GROUP BY bm.rank_grouping, bm.rank_value, bm.outcome, bm.metric_key, bm.player_subject_id
)"#
            ),
            "NULL::double precision",
            "NULL::double precision",
        ),
        (CalcStyle::PerAppearance, true) => (
            ", bm.denom_non_demo",
            r#"rate_units AS (
    SELECT rank_grouping, rank_value, outcome, metric_key,
           numerator, denom, denom_non_demo,
           CASE WHEN denom > 0 THEN numerator / denom END AS per_active_minute,
           CASE WHEN denom_non_demo > 0 THEN numerator / denom_non_demo END AS per_non_demo_active_minute
    FROM bucketed_metrics
)"#
            .to_owned(),
            "percentile_cont(0.5) WITHIN GROUP (ORDER BY per_non_demo_active_minute)",
            "CASE WHEN SUM(denom_non_demo) > 0 THEN SUM(numerator) / SUM(denom_non_demo) END",
        ),
        (CalcStyle::PerAppearance, false) => (
            "",
            r#"rate_units AS (
    SELECT rank_grouping, rank_value, outcome, metric_key,
           numerator, denom,
           CASE WHEN denom > 0 THEN numerator / denom END AS per_active_minute
    FROM bucketed_metrics
)"#
            .to_owned(),
            "NULL::double precision",
            "NULL::double precision",
        ),
    };

    // Pooled mean across the board (see comment on original `stat_aggregator`):
    // mean matches how the player's own aggregate is computed so the benchmark
    // compares like-for-like; `median_*` columns are still materialized for a
    // future percentile view.
    format!(
        r#"
INSERT INTO {TEMP_STATS_STAGE} (
    window_key, grain, playlist_group_key, rank_grouping, rank_value, outcome, metric_key,
    median_per_active_minute, median_per_non_demo_active_minute,
    mean_per_active_minute, mean_per_non_demo_active_minute, aggregator
)
WITH base_metrics AS (
    {family_base_sql}
),
bucketed_metrics AS (
    SELECT rank.grouping AS rank_grouping,
           rank.value AS rank_value,
           bucket.outcome,
           bm.player_subject_id,
           bm.metric_key,
           bm.numerator,
           bm.denom{bucket_non_demo_col}
    FROM base_metrics bm
    CROSS JOIN LATERAL (
        SELECT 'tier'::text AS grouping, bm.rank_tier AS value
        UNION ALL
        SELECT 'group'::text, CASE WHEN bm.rank_tier = 22 THEN 7 ELSE (bm.rank_tier - 1) / 3 END
    ) rank
    CROSS JOIN LATERAL (
        SELECT 'all'::text AS outcome
        UNION ALL
        SELECT bm.appearance_outcome WHERE bm.appearance_outcome IS NOT NULL
    ) bucket
),
{rate_units_cte}
SELECT $1, 'player', $2,
       rank_grouping, rank_value, outcome, metric_key,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY per_active_minute),
       {agg_median_non_demo},
       CASE WHEN SUM(denom) > 0 THEN SUM(numerator) / SUM(denom) END,
       {agg_mean_non_demo},
       'mean'
FROM rate_units
GROUP BY rank_grouping, rank_value, outcome, metric_key
"#
    )
}

/// Wrap a 1x per-appearance shared metric-family SELECT (run against
/// `_rb_pl_team_appearances`) into a team-grain `INSERT INTO _rb_stats_stage`
/// statement. Applies [`TEAM_GAUGE_METRIC_PREDICATE_SQL`] so additive metrics
/// rate over `team_seconds` while gauges pool weighted player numerators over
/// summed weights.
///
/// Bind parameters:
/// - `$1`: `window_key` (`&str`)
/// - `$2`: `playlist_group_key` (`&str`)
/// - `$3` (optional, for `EventCounts` / `GoalTags`): chunk array
fn build_team_derived_family_insert_sql(family_base_sql: &str) -> String {
    format!(
        r#"
INSERT INTO {TEMP_STATS_STAGE} (
    window_key, grain, playlist_group_key, rank_grouping, rank_value, outcome, metric_key,
    median_per_active_minute, median_per_non_demo_active_minute,
    mean_per_active_minute, mean_per_non_demo_active_minute, aggregator
)
WITH base_metrics AS (
    {family_base_sql}
),
team_metric AS (
    SELECT analysis_run_id, replay_id, team, metric_key,
           SUM(numerator) AS numerator_sum,
           SUM(denom) AS denom_sum
    FROM base_metrics
    GROUP BY analysis_run_id, replay_id, team, metric_key
),
team_unit_metrics AS (
    SELECT tu.team_rank_tier, tu.team_outcome,
           tm.metric_key,
           tm.numerator_sum AS numerator,
           CASE WHEN {TEAM_GAUGE_METRIC_PREDICATE_SQL}
                THEN tm.denom_sum
                ELSE tu.team_seconds
           END AS denom
    FROM {TEMP_PL_TEAM_UNITS} tu
    JOIN team_metric tm
      ON tm.analysis_run_id = tu.analysis_run_id
     AND tm.replay_id = tu.replay_id
     AND tm.team = tu.team
),
team_rate_units AS (
    SELECT rank.grouping AS rank_grouping,
           rank.value AS rank_value,
           bucket.outcome,
           tum.metric_key,
           tum.numerator,
           tum.denom
    FROM team_unit_metrics tum
    CROSS JOIN LATERAL (
        SELECT 'tier'::text AS grouping, tum.team_rank_tier AS value
        UNION ALL
        SELECT 'group'::text, CASE WHEN tum.team_rank_tier = 22 THEN 7 ELSE (tum.team_rank_tier - 1) / 3 END
    ) rank
    CROSS JOIN LATERAL (
        SELECT 'all'::text AS outcome
        UNION ALL
        SELECT tum.team_outcome WHERE tum.team_outcome IS NOT NULL
    ) bucket
)
SELECT $1, 'team', $2,
       rank_grouping, rank_value, outcome, metric_key,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY CASE WHEN denom > 0 THEN numerator / denom END),
       NULL::double precision,
       CASE WHEN SUM(denom) > 0 THEN SUM(numerator) / SUM(denom) END,
       NULL::double precision,
       'mean'
FROM team_rate_units
GROUP BY rank_grouping, rank_value, outcome, metric_key
"#
    )
}

/// Wrap a standalone team-unit metric-family SELECT into a team-grain
/// `INSERT INTO _rb_stats_stage` statement.
///
/// Bind parameters:
/// - `$1`: `window_key` (`&str`)
/// - `$2`: `playlist_group_key` (`&str`)
fn build_team_standalone_family_insert_sql(team_base_sql: &str) -> String {
    format!(
        r#"
INSERT INTO {TEMP_STATS_STAGE} (
    window_key, grain, playlist_group_key, rank_grouping, rank_value, outcome, metric_key,
    median_per_active_minute, median_per_non_demo_active_minute,
    mean_per_active_minute, mean_per_non_demo_active_minute, aggregator
)
WITH team_unit_metrics AS (
    {team_base_sql}
),
team_rate_units AS (
    SELECT rank.grouping AS rank_grouping,
           rank.value AS rank_value,
           bucket.outcome,
           tum.metric_key,
           tum.numerator,
           tum.denom
    FROM team_unit_metrics tum
    CROSS JOIN LATERAL (
        SELECT 'tier'::text AS grouping, tum.team_rank_tier AS value
        UNION ALL
        SELECT 'group'::text, CASE WHEN tum.team_rank_tier = 22 THEN 7 ELSE (tum.team_rank_tier - 1) / 3 END
    ) rank
    CROSS JOIN LATERAL (
        SELECT 'all'::text AS outcome
        UNION ALL
        SELECT tum.team_outcome WHERE tum.team_outcome IS NOT NULL
    ) bucket
)
SELECT $1, 'team', $2,
       rank_grouping, rank_value, outcome, metric_key,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY CASE WHEN denom > 0 THEN numerator / denom END),
       NULL::double precision,
       CASE WHEN SUM(denom) > 0 THEN SUM(numerator) / SUM(denom) END,
       NULL::double precision,
       'mean'
FROM team_rate_units
GROUP BY rank_grouping, rank_value, outcome, metric_key
"#
    )
}

/// Build the player-grain population INSERT statement for one playlist.
///
/// Bind parameters:
/// - `$1`: `window_key` (`&str`)
/// - `$2`: `playlist_group_key` (`&str`)
fn build_player_population_insert_sql(calc: CalcStyle) -> String {
    let qualifying_join = match calc {
        CalcStyle::PerPlayer => format!(
            r#"
JOIN {TEMP_PL_QUALIFYING_PLAYERS} qp
  ON qp.rank_grouping = rank.grouping
 AND qp.rank_value = rank.value
 AND qp.outcome = bucket.outcome
 AND qp.player_subject_id = a.player_subject_id"#
        ),
        CalcStyle::PerAppearance => String::new(),
    };

    format!(
        r#"
INSERT INTO {TEMP_POPULATION_STAGE} (
    window_key, grain, playlist_group_key, rank_grouping, rank_value, outcome,
    distinct_player_count, replay_count
)
SELECT $1, 'player', $2,
       rank.grouping, rank.value, bucket.outcome,
       COUNT(DISTINCT a.player_subject_id)::int,
       COUNT(DISTINCT a.replay_id)::int
FROM {TEMP_PL_APPEARANCES} a
CROSS JOIN LATERAL (
    SELECT 'tier'::text AS grouping, a.rank_tier AS value
    UNION ALL
    SELECT 'group'::text, CASE WHEN a.rank_tier = 22 THEN 7 ELSE (a.rank_tier - 1) / 3 END
) rank
CROSS JOIN LATERAL (
    SELECT 'all'::text AS outcome
    UNION ALL
    SELECT a.appearance_outcome WHERE a.appearance_outcome IS NOT NULL
) bucket{qualifying_join}
GROUP BY rank.grouping, rank.value, bucket.outcome
"#
    )
}

/// Team-grain population INSERT statement for one playlist.
///
/// Bind parameters:
/// - `$1`: `window_key` (`&str`)
/// - `$2`: `playlist_group_key` (`&str`)
const TEAM_POPULATION_INSERT_SQL: &str = r#"
INSERT INTO _rb_population_stage (
    window_key, grain, playlist_group_key, rank_grouping, rank_value, outcome,
    distinct_player_count, replay_count
)
SELECT $1, 'team', $2,
       rank.grouping, rank.value, bucket.outcome,
       COUNT(DISTINCT ta.player_subject_id)::int,
       COUNT(DISTINCT (tu.replay_id, tu.team))::int
FROM _rb_pl_team_units tu
JOIN _rb_pl_team_appearances ta
  ON ta.analysis_run_id = tu.analysis_run_id
 AND ta.replay_id = tu.replay_id
 AND ta.team = tu.team
CROSS JOIN LATERAL (
    SELECT 'tier'::text AS grouping, tu.team_rank_tier AS value
    UNION ALL
    SELECT 'group'::text, CASE WHEN tu.team_rank_tier = 22 THEN 7 ELSE (tu.team_rank_tier - 1) / 3 END
) rank
CROSS JOIN LATERAL (
    SELECT 'all'::text AS outcome
    UNION ALL
    SELECT tu.team_outcome WHERE tu.team_outcome IS NOT NULL
) bucket
GROUP BY rank.grouping, rank.value, bucket.outcome
"#;

/// Create all transaction-scoped temp tables (`ON COMMIT DROP`) used by a
/// single window refresh.
async fn create_window_temp_tables(tx: &mut sqlx::Transaction<'_, Postgres>) -> Result<()> {
    let ddl_statements = [
        format!(
            r#"
            CREATE TEMP TABLE {TEMP_STATS_STAGE} (
                window_key text NOT NULL,
                grain text NOT NULL,
                playlist_group_key text NOT NULL,
                rank_grouping text NOT NULL,
                rank_value integer NOT NULL,
                outcome text NOT NULL,
                metric_key text NOT NULL,
                median_per_active_minute double precision,
                median_per_non_demo_active_minute double precision,
                mean_per_active_minute double precision,
                mean_per_non_demo_active_minute double precision,
                aggregator text NOT NULL
            ) ON COMMIT DROP
            "#
        ),
        format!(
            r#"
            CREATE TEMP TABLE {TEMP_POPULATION_STAGE} (
                window_key text NOT NULL,
                grain text NOT NULL,
                playlist_group_key text NOT NULL,
                rank_grouping text NOT NULL,
                rank_value integer NOT NULL,
                outcome text NOT NULL,
                distinct_player_count integer NOT NULL,
                replay_count integer NOT NULL
            ) ON COMMIT DROP
            "#
        ),
        format!(
            r#"
            CREATE TEMP TABLE {TEMP_WINDOW_APPEARANCES} (
                analysis_run_id uuid NOT NULL,
                replay_id uuid NOT NULL,
                player_subject_id text NOT NULL,
                rank_tier integer NOT NULL,
                team integer,
                score integer,
                goals integer NOT NULL,
                team_score integer,
                opponent_score integer,
                goal_margin integer,
                playlist_group_key text NOT NULL,
                active_seconds double precision NOT NULL,
                non_demo_active_seconds double precision NOT NULL,
                replay_active_seconds double precision,
                appearance_outcome text
            ) ON COMMIT DROP
            "#
        ),
        format!(
            "CREATE INDEX _rb_appearances_playlist_idx ON {TEMP_WINDOW_APPEARANCES} (playlist_group_key)"
        ),
        format!(
            r#"
            CREATE TEMP TABLE {TEMP_PL_APPEARANCES} (
                analysis_run_id uuid NOT NULL,
                replay_id uuid NOT NULL,
                player_subject_id text NOT NULL,
                rank_tier integer NOT NULL,
                team integer,
                score integer,
                goals integer NOT NULL,
                team_score integer,
                opponent_score integer,
                goal_margin integer,
                active_seconds double precision NOT NULL,
                non_demo_active_seconds double precision NOT NULL,
                replay_active_seconds double precision,
                appearance_outcome text
            ) ON COMMIT DROP
            "#
        ),
        format!(
            "CREATE INDEX _rb_pl_appearances_run_player_idx ON {TEMP_PL_APPEARANCES} (analysis_run_id, player_subject_id)"
        ),
        format!(
            "CREATE INDEX _rb_pl_appearances_replay_team_idx ON {TEMP_PL_APPEARANCES} (replay_id, team)"
        ),
        format!(
            r#"
            CREATE TEMP TABLE {TEMP_PL_QUALIFYING_PLAYERS} (
                rank_grouping text NOT NULL,
                rank_value integer NOT NULL,
                outcome text NOT NULL,
                player_subject_id text NOT NULL
            ) ON COMMIT DROP
            "#
        ),
        format!(
            "CREATE INDEX _rb_pl_qualifying_players_lookup_idx ON {TEMP_PL_QUALIFYING_PLAYERS} (rank_grouping, rank_value, outcome, player_subject_id)"
        ),
        format!(
            r#"
            CREATE TEMP TABLE {TEMP_PL_TEAM_UNITS} (
                analysis_run_id uuid NOT NULL,
                replay_id uuid NOT NULL,
                team integer NOT NULL,
                team_outcome text,
                team_rank_tier integer NOT NULL,
                team_seconds double precision NOT NULL,
                team_score integer,
                opponent_score integer,
                goal_margin integer
            ) ON COMMIT DROP
            "#
        ),
        format!(
            "CREATE INDEX _rb_pl_team_units_key_idx ON {TEMP_PL_TEAM_UNITS} (analysis_run_id, replay_id, team)"
        ),
        format!(
            r#"
            CREATE TEMP TABLE {TEMP_PL_TEAM_APPEARANCES} (
                analysis_run_id uuid NOT NULL,
                replay_id uuid NOT NULL,
                player_subject_id text NOT NULL,
                rank_tier integer NOT NULL,
                team integer NOT NULL,
                score integer,
                goals integer NOT NULL,
                team_score integer,
                opponent_score integer,
                goal_margin integer,
                active_seconds double precision NOT NULL,
                non_demo_active_seconds double precision NOT NULL,
                replay_active_seconds double precision,
                appearance_outcome text
            ) ON COMMIT DROP
            "#
        ),
        format!(
            "CREATE INDEX _rb_pl_team_appearances_run_player_idx ON {TEMP_PL_TEAM_APPEARANCES} (analysis_run_id, player_subject_id)"
        ),
        format!(
            r#"
            CREATE TEMP TABLE {TEMP_GOAL_TAG_COUNTS} (
                analysis_run_id uuid NOT NULL,
                replay_id uuid NOT NULL,
                player_subject_id text NOT NULL,
                kind text NOT NULL,
                goals bigint NOT NULL
            ) ON COMMIT DROP
            "#
        ),
        format!(
            "CREATE INDEX _rb_goal_tag_counts_lookup_idx ON {TEMP_GOAL_TAG_COUNTS} (kind, analysis_run_id, replay_id, player_subject_id)"
        ),
    ];

    for ddl in &ddl_statements {
        sqlx::query(ddl).execute(&mut **tx).await?;
    }
    Ok(())
}

/// Append the window predicate (`r.replay_date >= ...` or `r.season = ...`) to
/// a `QueryBuilder` whose replay table alias is `r`.
fn push_window_predicate<'args>(
    builder: &mut QueryBuilder<'args, Postgres>,
    window: &BenchmarkWindow,
    resolved: &'args ResolvedBenchmarkWindow,
) -> Result<()> {
    match window {
        BenchmarkWindow::Rolling { .. } => {
            let start = resolved
                .window_start
                .ok_or_else(|| anyhow!("rolling window missing resolved start"))?;
            builder.push("r.replay_date IS NOT NULL AND r.replay_date >= ");
            builder.push_bind(start);
        }
        BenchmarkWindow::Season(_) => {
            let code = resolved
                .season_code
                .as_ref()
                .ok_or_else(|| anyhow!("season window missing resolved code"))?;
            builder.push("r.season = ");
            builder.push_bind(code);
        }
    }
    Ok(())
}

/// Materialize all qualifying per-(replay, player) appearances for the window
/// once into `_rb_appearances`.
async fn populate_window_appearances(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    window: &BenchmarkWindow,
    resolved: &ResolvedBenchmarkWindow,
) -> Result<u64> {
    // Per-(replay, player) appearances within the window. DISTINCT ON the
    // analysis run + player identity so a player holding two roster rows in one
    // replay (rare) counts once, matching `player_replay_event_counts`' grain.
    let mut builder = QueryBuilder::<Postgres>::new(format!(
        r#"
        INSERT INTO {TEMP_WINDOW_APPEARANCES} (
            analysis_run_id, replay_id, player_subject_id, rank_tier, team,
            score, goals, team_score, opponent_score, goal_margin,
            playlist_group_key, active_seconds, non_demo_active_seconds,
            replay_active_seconds, appearance_outcome
        )
        WITH appearance AS (
            SELECT DISTINCT ON (r.canonical_analysis_run_id, concat(rp.platform, ':', rp.platform_player_id))
                r.canonical_analysis_run_id AS analysis_run_id,
                rp.replay_id,
                concat(rp.platform, ':', rp.platform_player_id) AS player_subject_id,
                rp.rank_tier,
                rp.team AS team,
                rp.score AS score,
                COALESCE(rp.goals, 0) AS goals,
                CASE
                    WHEN rp.team = 0 THEN r.team_zero_score
                    WHEN rp.team = 1 THEN r.team_one_score
                END AS team_score,
                CASE
                    WHEN rp.team = 0 THEN r.team_one_score
                    WHEN rp.team = 1 THEN r.team_zero_score
                END AS opponent_score,
        "#
    ));
    crate::api::push_playlist_group_key_expression(&mut builder, "r");
    builder.push(
        r#" AS playlist_group_key,
                COALESCE(rp.active_time_seconds, 0.0) AS active_seconds,
                GREATEST(COALESCE(rp.active_time_seconds, 0.0) - COALESCE(rp.time_demolished_seconds, 0.0), 0.0) AS non_demo_active_seconds,
                r.active_seconds AS replay_active_seconds,
                CASE
                    WHEN r.team_zero_score IS NULL OR r.team_one_score IS NULL OR r.team_zero_score = r.team_one_score THEN NULL
                    WHEN rp.team = 0 AND r.team_zero_score > r.team_one_score THEN 'win'
                    WHEN rp.team = 1 AND r.team_one_score > r.team_zero_score THEN 'win'
                    WHEN rp.team IN (0, 1) THEN 'loss'
                    ELSE NULL
                END AS appearance_outcome
            FROM replay_players rp
            JOIN replays r
              ON r.id = rp.replay_id
             AND r.canonical_analysis_run_id IS NOT NULL
             AND NOT r.exclude_from_aggregates
            WHERE rp.rank_tier >= 1
              AND rp.platform IS NOT NULL
              AND btrim(rp.platform) <> ''
              AND rp.platform_player_id IS NOT NULL
              AND btrim(rp.platform_player_id) <> ''
              AND NOT EXISTS (
                    SELECT 1 FROM player_identity_tags aggregate_excluded_tag
                    WHERE aggregate_excluded_tag.platform = rp.platform
                      AND aggregate_excluded_tag.platform_player_id = rp.platform_player_id
                      AND aggregate_excluded_tag.exclude_from_aggregates
                  )
              AND rp.active_time_seconds >= "#,
    );
    builder.push_bind(MIN_APPEARANCE_SECONDS);
    builder.push(" AND ");
    push_window_predicate(&mut builder, window, resolved)?;
    builder.push(
        r#"
            ORDER BY r.canonical_analysis_run_id, concat(rp.platform, ':', rp.platform_player_id), rp.active_time_seconds DESC NULLS LAST
        )
        SELECT analysis_run_id, replay_id, player_subject_id, rank_tier, team,
               score, goals, team_score, opponent_score,
               CASE
                   WHEN team_score IS NOT NULL AND opponent_score IS NOT NULL
                   THEN team_score - opponent_score
               END AS goal_margin,
               playlist_group_key, active_seconds, non_demo_active_seconds,
               replay_active_seconds, appearance_outcome
        FROM appearance
        WHERE playlist_group_key IS NOT NULL
        "#,
    );

    let inserted = builder.build().execute(&mut **tx).await?.rows_affected();
    sqlx::query(&format!("ANALYZE {TEMP_WINDOW_APPEARANCES}"))
        .execute(&mut **tx)
        .await?;
    Ok(inserted)
}

/// Materialize the window's goal-tag counts once and return its distinct kinds.
async fn populate_window_goal_tag_counts(
    tx: &mut sqlx::Transaction<'_, Postgres>,
) -> Result<Vec<String>> {
    let rows = sqlx::query(GOAL_TAG_COUNTS_INSERT_SQL)
        .execute(&mut **tx)
        .await
        .context("materializing window goal tag counts")?
        .rows_affected();
    if rows == 0 {
        return Ok(Vec::new());
    }
    sqlx::query(&format!("ANALYZE {TEMP_GOAL_TAG_COUNTS}"))
        .execute(&mut **tx)
        .await?;
    Ok(sqlx::query_scalar(&format!(
        "SELECT DISTINCT kind FROM {TEMP_GOAL_TAG_COUNTS} ORDER BY kind"
    ))
    .fetch_all(&mut **tx)
    .await?)
}

/// Compute and stage all player-grain and team-grain stats and population rows
/// for a single `playlist_group_key` partition.
async fn refresh_playlist_partition(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    window_key: &str,
    playlist_group_key: &str,
    event_type_ids: &[i32],
    goal_tag_kinds: &[String],
    calc: CalcStyle,
) -> Result<()> {
    // Reset per-playlist staging tables.
    sqlx::query(&format!(
        "TRUNCATE {TEMP_PL_APPEARANCES}, {TEMP_PL_QUALIFYING_PLAYERS}, \
         {TEMP_PL_TEAM_UNITS}, {TEMP_PL_TEAM_APPEARANCES}"
    ))
    .execute(&mut **tx)
    .await?;

    // 1. Slice this playlist's appearances and update planner statistics.
    let appearance_count = sqlx::query(&format!(
        r#"
        INSERT INTO {TEMP_PL_APPEARANCES} (
            analysis_run_id, replay_id, player_subject_id, rank_tier, team,
            score, goals, team_score, opponent_score, goal_margin,
            active_seconds, non_demo_active_seconds, replay_active_seconds, appearance_outcome
        )
        SELECT analysis_run_id, replay_id, player_subject_id, rank_tier, team,
               score, goals, team_score, opponent_score, goal_margin,
               active_seconds, non_demo_active_seconds, replay_active_seconds, appearance_outcome
        FROM {TEMP_WINDOW_APPEARANCES}
        WHERE playlist_group_key = $1
        "#
    ))
    .bind(playlist_group_key)
    .execute(&mut **tx)
    .await?
    .rows_affected();
    sqlx::query(&format!("ANALYZE {TEMP_PL_APPEARANCES}"))
        .execute(&mut **tx)
        .await?;

    // 2. For PerPlayer mode, precompute qualifying (bucket, player) keys once.
    if calc == CalcStyle::PerPlayer {
        sqlx::query(&format!(
            r#"
            INSERT INTO {TEMP_PL_QUALIFYING_PLAYERS} (
                rank_grouping, rank_value, outcome, player_subject_id
            )
            SELECT rank.grouping AS rank_grouping,
                   rank.value AS rank_value,
                   bucket.outcome,
                   a.player_subject_id
            FROM {TEMP_PL_APPEARANCES} a
            CROSS JOIN LATERAL (
                SELECT 'tier'::text AS grouping, a.rank_tier AS value
                UNION ALL
                SELECT 'group'::text, CASE WHEN a.rank_tier = 22 THEN 7 ELSE (a.rank_tier - 1) / 3 END
            ) rank
            CROSS JOIN LATERAL (
                SELECT 'all'::text AS outcome
                UNION ALL
                SELECT a.appearance_outcome WHERE a.appearance_outcome IS NOT NULL
            ) bucket
            GROUP BY rank.grouping, rank.value, bucket.outcome, a.player_subject_id
            HAVING COUNT(DISTINCT a.replay_id) >= $1
            "#
        ))
        .bind(MIN_PLAYER_GAMES)
        .execute(&mut **tx)
        .await?;
        sqlx::query(&format!("ANALYZE {TEMP_PL_QUALIFYING_PLAYERS}"))
            .execute(&mut **tx)
            .await?;
    }

    // 3. Stage player-grain population.
    let player_pop_sql = build_player_population_insert_sql(calc);
    sqlx::query(&player_pop_sql)
        .bind(window_key)
        .bind(playlist_group_key)
        .execute(&mut **tx)
        .await
        .with_context(|| format!("staging player population for {playlist_group_key}"))?;

    // 4. Identify complete, fully ranked team-games and their team appearances.
    let team_unit_count = sqlx::query(&format!(
        r#"
        INSERT INTO {TEMP_PL_TEAM_UNITS} (
            analysis_run_id, replay_id, team, team_outcome, team_rank_tier,
            team_seconds, team_score, opponent_score, goal_margin
        )
        WITH pl_replays AS (
            SELECT DISTINCT replay_id FROM {TEMP_PL_APPEARANCES}
        ),
        team_roster AS (
            SELECT rp.replay_id, rp.team, COUNT(*) AS roster_count
            FROM pl_replays pr
            JOIN replay_players rp ON rp.replay_id = pr.replay_id
            WHERE rp.team IN (0, 1)
              AND (rp.active_time_seconds IS NULL OR rp.active_time_seconds > 0)
            GROUP BY rp.replay_id, rp.team
        ),
        replay_team_size AS (
            SELECT replay_id, MAX(roster_count) AS team_size
            FROM team_roster
            GROUP BY replay_id
        ),
        team_qualified AS (
            SELECT a.analysis_run_id, a.replay_id, a.team,
                   MIN(a.appearance_outcome) AS team_outcome,
                   ROUND(AVG(a.rank_tier))::int AS team_rank_tier,
                   COALESCE(NULLIF(MAX(a.replay_active_seconds), 0.0), MAX(a.active_seconds)) AS team_seconds,
                   MAX(a.team_score) AS team_score,
                   MAX(a.opponent_score) AS opponent_score,
                   COUNT(*) AS qualified_count
            FROM {TEMP_PL_APPEARANCES} a
            WHERE a.team IN (0, 1)
            GROUP BY a.analysis_run_id, a.replay_id, a.team
        )
        SELECT tq.analysis_run_id, tq.replay_id, tq.team,
               tq.team_outcome, tq.team_rank_tier, tq.team_seconds,
               tq.team_score, tq.opponent_score,
               CASE
                   WHEN tq.team_score IS NOT NULL AND tq.opponent_score IS NOT NULL
                   THEN tq.team_score - tq.opponent_score
               END AS goal_margin
        FROM team_qualified tq
        JOIN team_roster tr
          ON tr.replay_id = tq.replay_id AND tr.team = tq.team
         AND tr.roster_count = tq.qualified_count
        JOIN replay_team_size ts
          ON ts.replay_id = tq.replay_id AND ts.team_size = tq.qualified_count
        "#
    ))
    .execute(&mut **tx)
    .await?
    .rows_affected();

    if team_unit_count > 0 {
        sqlx::query(&format!("ANALYZE {TEMP_PL_TEAM_UNITS}"))
            .execute(&mut **tx)
            .await?;

        sqlx::query(&format!(
            r#"
            INSERT INTO {TEMP_PL_TEAM_APPEARANCES} (
                analysis_run_id, replay_id, player_subject_id, rank_tier, team,
                score, goals, team_score, opponent_score, goal_margin,
                active_seconds, non_demo_active_seconds, replay_active_seconds, appearance_outcome
            )
            SELECT a.analysis_run_id, a.replay_id, a.player_subject_id, a.rank_tier, a.team,
                   a.score, a.goals, a.team_score, a.opponent_score, a.goal_margin,
                   a.active_seconds, a.non_demo_active_seconds, a.replay_active_seconds, a.appearance_outcome
            FROM {TEMP_PL_APPEARANCES} a
            JOIN {TEMP_PL_TEAM_UNITS} tu
              ON tu.analysis_run_id = a.analysis_run_id
             AND tu.replay_id = a.replay_id
             AND tu.team = a.team
            "#
        ))
        .execute(&mut **tx)
        .await?;
        sqlx::query(&format!("ANALYZE {TEMP_PL_TEAM_APPEARANCES}"))
            .execute(&mut **tx)
            .await?;

        sqlx::query(TEAM_POPULATION_INSERT_SQL)
            .bind(window_key)
            .bind(playlist_group_key)
            .execute(&mut **tx)
            .await
            .with_context(|| format!("staging team population for {playlist_group_key}"))?;
    }

    tracing::debug!(
        window_key,
        playlist_group_key,
        appearances = appearance_count,
        team_units = team_unit_count,
        event_types = event_type_ids.len(),
        goal_tag_kinds = goal_tag_kinds.len(),
        "running partitioned rank benchmark passes for playlist"
    );

    // 6. Player-grain metric family passes.
    for &family in SharedMetricFamily::ALL_UNPARAMETERIZED {
        let base_sql = family.base_sql(TEMP_PL_APPEARANCES);
        let insert_sql = build_player_family_insert_sql(&base_sql, family.has_non_demo(), calc);
        sqlx::query(&insert_sql)
            .bind(window_key)
            .bind(playlist_group_key)
            .execute(&mut **tx)
            .await
            .with_context(|| {
                format!(
                    "staging player {} metrics for {playlist_group_key}",
                    family.name()
                )
            })?;
    }

    for &family in PlayerOnlyMetricFamily::ALL {
        let base_sql = family.base_sql();
        let insert_sql = build_player_family_insert_sql(&base_sql, false, calc);
        sqlx::query(&insert_sql)
            .bind(window_key)
            .bind(playlist_group_key)
            .execute(&mut **tx)
            .await
            .with_context(|| {
                format!(
                    "staging player {} metrics for {playlist_group_key}",
                    family.name()
                )
            })?;
    }

    if !event_type_ids.is_empty() {
        let base_sql = SharedMetricFamily::EventCounts.base_sql(TEMP_PL_APPEARANCES);
        let insert_sql = build_player_family_insert_sql(
            &base_sql,
            SharedMetricFamily::EventCounts.has_non_demo(),
            calc,
        );
        for chunk in event_type_ids.chunks(EVENT_TYPE_CHUNK_SIZE) {
            sqlx::query(&insert_sql)
                .bind(window_key)
                .bind(playlist_group_key)
                .bind(chunk)
                .execute(&mut **tx)
                .await
                .with_context(|| {
                    format!("staging player event_counts chunk for {playlist_group_key}")
                })?;
        }
    }

    if !goal_tag_kinds.is_empty() {
        let base_sql = SharedMetricFamily::GoalTags.base_sql(TEMP_PL_APPEARANCES);
        let insert_sql = build_player_family_insert_sql(
            &base_sql,
            SharedMetricFamily::GoalTags.has_non_demo(),
            calc,
        );
        for chunk in goal_tag_kinds.chunks(GOAL_TAG_KIND_CHUNK_SIZE) {
            sqlx::query(&insert_sql)
                .bind(window_key)
                .bind(playlist_group_key)
                .bind(chunk)
                .execute(&mut **tx)
                .await
                .with_context(|| {
                    format!("staging player goal_tags chunk for {playlist_group_key}")
                })?;
        }
    }

    // 7. Team-grain metric family passes (skipped if no complete teams exist).
    if team_unit_count > 0 {
        for &family in SharedMetricFamily::ALL_UNPARAMETERIZED {
            let base_sql = family.base_sql(TEMP_PL_TEAM_APPEARANCES);
            let insert_sql = build_team_derived_family_insert_sql(&base_sql);
            sqlx::query(&insert_sql)
                .bind(window_key)
                .bind(playlist_group_key)
                .execute(&mut **tx)
                .await
                .with_context(|| {
                    format!(
                        "staging team {} metrics for {playlist_group_key}",
                        family.name()
                    )
                })?;
        }

        for &family in TeamOnlyMetricFamily::ALL {
            let base_sql = family.base_sql();
            let insert_sql = build_team_standalone_family_insert_sql(&base_sql);
            sqlx::query(&insert_sql)
                .bind(window_key)
                .bind(playlist_group_key)
                .execute(&mut **tx)
                .await
                .with_context(|| {
                    format!(
                        "staging team {} metrics for {playlist_group_key}",
                        family.name()
                    )
                })?;
        }

        if !event_type_ids.is_empty() {
            let base_sql = SharedMetricFamily::EventCounts.base_sql(TEMP_PL_TEAM_APPEARANCES);
            let insert_sql = build_team_derived_family_insert_sql(&base_sql);
            for chunk in event_type_ids.chunks(EVENT_TYPE_CHUNK_SIZE) {
                sqlx::query(&insert_sql)
                    .bind(window_key)
                    .bind(playlist_group_key)
                    .bind(chunk)
                    .execute(&mut **tx)
                    .await
                    .with_context(|| {
                        format!("staging team event_counts chunk for {playlist_group_key}")
                    })?;
            }
        }

        if !goal_tag_kinds.is_empty() {
            let base_sql = SharedMetricFamily::GoalTags.base_sql(TEMP_PL_TEAM_APPEARANCES);
            let insert_sql = build_team_derived_family_insert_sql(&base_sql);
            for chunk in goal_tag_kinds.chunks(GOAL_TAG_KIND_CHUNK_SIZE) {
                sqlx::query(&insert_sql)
                    .bind(window_key)
                    .bind(playlist_group_key)
                    .bind(chunk)
                    .execute(&mut **tx)
                    .await
                    .with_context(|| {
                        format!("staging team goal_tags chunk for {playlist_group_key}")
                    })?;
            }
        }
    }

    Ok(())
}

/// Compute the source-replay provenance JSONB summary stored on
/// `rank_benchmark_meta.source_version_summary` (see migration 0085).
async fn load_source_version_summary(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    window: &BenchmarkWindow,
    resolved: &ResolvedBenchmarkWindow,
) -> Result<serde_json::Value> {
    let mut summary_builder = QueryBuilder::<Postgres>::new(
        r#"
        WITH src AS (
            SELECT
                r.processed_with_subtr_actor_version AS subtr_actor_version,
                r.processed_with_subtr_actor_git_sha AS subtr_actor_git_sha,
                r.processed_with_rocket_sense_git_sha AS rocket_sense_git_sha,
                r.processed_with_event_stream_schema_version AS event_stream_schema_version,
                COUNT(*) AS replay_count
            FROM replays r
            WHERE r.canonical_analysis_run_id IS NOT NULL
              AND NOT r.exclude_from_aggregates
              AND EXISTS (
                    SELECT 1 FROM replay_players rp
                    WHERE rp.replay_id = r.id
                      AND rp.rank_tier >= 1
                      AND rp.platform IS NOT NULL
                      AND btrim(rp.platform) <> ''
                      AND rp.platform_player_id IS NOT NULL
                      AND btrim(rp.platform_player_id) <> ''
                      AND rp.active_time_seconds >= "#,
    );
    summary_builder.push_bind(MIN_APPEARANCE_SECONDS);
    summary_builder.push(") AND ");
    push_window_predicate(&mut summary_builder, window, resolved)?;
    summary_builder.push(
        r#"
            GROUP BY 1, 2, 3, 4
        )
        SELECT jsonb_build_object(
            'total_replay_count', COALESCE(SUM(replay_count), 0)::bigint,
            'versions', COALESCE(
                jsonb_agg(
                    jsonb_build_object(
                        'subtr_actor_version', subtr_actor_version,
                        'subtr_actor_git_sha', subtr_actor_git_sha,
                        'rocket_sense_git_sha', rocket_sense_git_sha,
                        'event_stream_schema_version', event_stream_schema_version,
                        'replay_count', replay_count
                    ) ORDER BY replay_count DESC
                ),
                '[]'::jsonb
            )
        )
        FROM src
        "#,
    );
    let summary: serde_json::Value = summary_builder
        .build_query_scalar()
        .fetch_one(&mut **tx)
        .await?;
    Ok(summary)
}

/// Replace one window's `rank_benchmark_*` rows in a single atomic
/// transaction, staging results via bounded per-playlist, per-metric-family
/// passes into `ON COMMIT DROP` temp tables before swapping live rows.
async fn refresh_rank_benchmark_window(
    pool: &PgPool,
    window: &BenchmarkWindow,
    resolved: &ResolvedBenchmarkWindow,
    calc: CalcStyle,
) -> Result<()> {
    let started = Instant::now();
    // Server pipeline snapshot that RUNS this aggregation (recorded on the meta
    // row alongside the source-replay provenance computed below).
    let current = current_processing_version();
    let mut tx = pool.begin().await?;

    create_window_temp_tables(&mut tx).await?;

    let total_appearances = populate_window_appearances(&mut tx, window, resolved).await?;

    let playlists: Vec<String> = sqlx::query_scalar(&format!(
        "SELECT DISTINCT playlist_group_key FROM {TEMP_WINDOW_APPEARANCES} ORDER BY playlist_group_key"
    ))
    .fetch_all(&mut *tx)
    .await?;

    let event_type_ids: Vec<i32> = if playlists.is_empty() {
        Vec::new()
    } else {
        sqlx::query_scalar(EVENT_TYPE_UNIVERSE_SQL)
            .fetch_all(&mut *tx)
            .await?
    };

    let goal_tag_kinds = populate_window_goal_tag_counts(&mut tx).await?;

    tracing::info!(
        window = %resolved.window_key,
        calc = calc.as_str(),
        appearances = total_appearances,
        playlists = playlists.len(),
        event_types = event_type_ids.len(),
        goal_tag_kinds = goal_tag_kinds.len(),
        "starting partitioned rank benchmark refresh"
    );

    for playlist_group_key in &playlists {
        refresh_playlist_partition(
            &mut tx,
            &resolved.window_key,
            playlist_group_key,
            &event_type_ids,
            &goal_tag_kinds,
            calc,
        )
        .await
        .with_context(|| {
            format!(
                "refreshing playlist partition {playlist_group_key} for window {}",
                resolved.window_key
            )
        })?;
    }

    let source_version_summary = load_source_version_summary(&mut tx, window, resolved).await?;

    // Atomic swap on the live benchmark tables at the very end of the
    // transaction so readers never see partial results and row delete locks are
    // held only for the final bulk copy.
    for table in [
        "rank_benchmark_stats",
        "rank_benchmark_population",
        "rank_benchmark_meta",
    ] {
        sqlx::query(&format!("DELETE FROM {table} WHERE window_key = $1"))
            .bind(&resolved.window_key)
            .execute(&mut *tx)
            .await?;
    }

    let stats_rows = sqlx::query(&format!(
        r#"
        INSERT INTO rank_benchmark_stats (
            window_key, grain, playlist_group_key, rank_grouping, rank_value, outcome, metric_key,
            median_per_active_minute, median_per_non_demo_active_minute,
            mean_per_active_minute, mean_per_non_demo_active_minute, aggregator
        )
        SELECT window_key, grain, playlist_group_key, rank_grouping, rank_value, outcome, metric_key,
               median_per_active_minute, median_per_non_demo_active_minute,
               mean_per_active_minute, mean_per_non_demo_active_minute, aggregator
        FROM {TEMP_STATS_STAGE}
        "#
    ))
    .execute(&mut *tx)
    .await?
    .rows_affected();

    let population_rows = sqlx::query(&format!(
        r#"
        INSERT INTO rank_benchmark_population (
            window_key, grain, playlist_group_key, rank_grouping, rank_value, outcome,
            distinct_player_count, replay_count
        )
        SELECT window_key, grain, playlist_group_key, rank_grouping, rank_value, outcome,
               distinct_player_count, replay_count
        FROM {TEMP_POPULATION_STAGE}
        "#
    ))
    .execute(&mut *tx)
    .await?
    .rows_affected();

    sqlx::query(
        r#"
        INSERT INTO rank_benchmark_meta (
            window_key, window_kind, window_start, window_end, season_code, display_label,
            calc_style, computed_at,
            computed_with_subtr_actor_version, computed_with_subtr_actor_git_sha,
            computed_with_rocket_sense_git_sha, computed_with_event_stream_schema_version,
            source_version_summary
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, now(), $8, $9, $10, $11, $12)
        "#,
    )
    .bind(&resolved.window_key)
    .bind(resolved.kind)
    .bind(resolved.window_start)
    .bind(resolved.window_end)
    .bind(&resolved.season_code)
    .bind(&resolved.label)
    .bind(calc.as_str())
    .bind(current.subtr_actor_version)
    .bind(current.subtr_actor_git_sha)
    .bind(current.rocket_sense_git_sha)
    .bind(current.event_stream_schema_version)
    .bind(source_version_summary)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    tracing::info!(
        window = %resolved.window_key,
        playlists = playlists.len(),
        stats_rows,
        population_rows,
        elapsed_ms = started.elapsed().as_millis() as u64,
        "partitioned rank benchmark refresh committed"
    );

    Ok(())
}

#[cfg(test)]
#[path = "rank_benchmark_refresh_tests.rs"]
mod tests;
