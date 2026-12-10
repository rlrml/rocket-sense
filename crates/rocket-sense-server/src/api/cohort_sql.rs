use sqlx::{Postgres, QueryBuilder};

use super::replay_set::{append_replay_set_filters, PlayerStatFilter, ReplaySetFilters};

#[cfg(test)]
#[path = "cohort_sql_tests.rs"]
mod tests;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CohortLabels {
    pub(crate) player: &'static str,
    pub(crate) teammates: &'static str,
    pub(crate) opponents: &'static str,
}

/// Singular cohort labels used by movement and positioning summaries.
pub(crate) const SINGULAR_COHORT_LABELS: CohortLabels = CohortLabels {
    player: "self",
    teammates: "teammate",
    opponents: "opponent",
};

/// Plural cohort labels used by possession, boost, touch, and stat summaries.
pub(crate) const PLURAL_COHORT_LABELS: CohortLabels = CohortLabels {
    player: "player",
    teammates: "teammates",
    opponents: "opponents",
};

/// Pushes a SQL `CASE ... END` expression that classifies a materialized
/// per-(replay, player) row (`row_alias` with `platform`, `platform_player_id`,
/// and `team` columns) into the target player, teammate, or opponent cohort
/// relative to `target_team_expr`. Rows that do not belong to any cohort (for
/// example non-target rows with a NULL team or when the target's team is NULL)
/// evaluate to `NULL`.
pub(crate) fn push_player_cohort_case_expression<'args>(
    builder: &mut QueryBuilder<'args, Postgres>,
    row_alias: &str,
    target_team_expr: &str,
    player: &'args PlayerStatFilter,
    labels: CohortLabels,
) {
    builder.push("CASE WHEN ");
    builder.push(row_alias);
    builder.push(".platform = ");
    builder.push_bind(&player.platform);
    builder.push(" AND ");
    builder.push(row_alias);
    builder.push(".platform_player_id = ");
    builder.push_bind(&player.platform_player_id);
    builder.push(" THEN '");
    builder.push(labels.player);
    builder.push("'::text WHEN ");
    builder.push(row_alias);
    builder.push(".team = ");
    builder.push(target_team_expr);
    builder.push(" THEN '");
    builder.push(labels.teammates);
    builder.push("'::text WHEN ");
    builder.push(row_alias);
    builder.push(".team IS NOT NULL AND ");
    builder.push(target_team_expr);
    builder.push(" IS NOT NULL AND ");
    builder.push(row_alias);
    builder.push(".team <> ");
    builder.push(target_team_expr);
    builder.push(" THEN '");
    builder.push(labels.opponents);
    builder.push("'::text ELSE NULL END");
}

/// Pushes a SQL `CASE ... END` expression that classifies a `replay_players`
/// row (`actor_alias`) relative to a target appearance (`target_alias` with
/// `id` and `team` columns) into player / teammates / opponents.
pub(crate) fn push_roster_cohort_case_expression(
    builder: &mut QueryBuilder<'_, Postgres>,
    actor_alias: &str,
    target_alias: &str,
    labels: CohortLabels,
) {
    builder.push("CASE WHEN ");
    builder.push(actor_alias);
    builder.push(".id = ");
    builder.push(target_alias);
    builder.push(".id THEN '");
    builder.push(labels.player);
    builder.push("'::text WHEN ");
    builder.push(actor_alias);
    builder.push(".team = ");
    builder.push(target_alias);
    builder.push(".team AND ");
    builder.push(actor_alias);
    builder.push(".id <> ");
    builder.push(target_alias);
    builder.push(".id THEN '");
    builder.push(labels.teammates);
    builder.push("'::text WHEN ");
    builder.push(actor_alias);
    builder.push(".team IS NOT NULL AND ");
    builder.push(target_alias);
    builder.push(".team IS NOT NULL AND ");
    builder.push(actor_alias);
    builder.push(".team <> ");
    builder.push(target_alias);
    builder.push(".team THEN '");
    builder.push(labels.opponents);
    builder.push("'::text ELSE NULL END");
}

/// Pushes a `WITH target_appearances AS MATERIALIZED (...), <cohort_cte_name> AS (...)`
/// prelude for any materialized `player_replay_*` table keyed by
/// `(replay_id, analysis_run_id, platform, platform_player_id, team)`.
///
/// Uses a single join from `target_appearances` to `table_name` and classifies
/// each row via [`push_player_cohort_case_expression`] instead of three
/// `UNION ALL` self-joins.
pub(crate) fn push_materialized_cohort_ctes<'args>(
    builder: &mut QueryBuilder<'args, Postgres>,
    table_name: &str,
    row_alias: &str,
    cohort_cte_name: &str,
    filters: &'args ReplaySetFilters,
    player: &'args PlayerStatFilter,
    labels: CohortLabels,
) {
    builder.push("\n        WITH target_appearances AS MATERIALIZED (\n            SELECT ");
    builder.push(row_alias);
    builder.push(".replay_id, ");
    builder.push(row_alias);
    builder.push(".team AS target_team, ");
    builder.push(row_alias);
    builder.push(".analysis_run_id AS run_id\n            FROM ");
    builder.push(table_name);
    builder.push(" ");
    builder.push(row_alias);
    builder.push("\n            JOIN replays r\n              ON r.id = ");
    builder.push(row_alias);
    builder.push(".replay_id\n             AND r.canonical_analysis_run_id = ");
    builder.push(row_alias);
    builder.push(".analysis_run_id\n            WHERE ");
    builder.push(row_alias);
    builder.push(".platform = ");
    builder.push_bind(&player.platform);
    builder.push(" AND ");
    builder.push(row_alias);
    builder.push(".platform_player_id = ");
    builder.push_bind(&player.platform_player_id);
    append_replay_set_filters(builder, filters, "r");
    builder.push("\n        ),\n        ");
    builder.push(cohort_cte_name);
    builder.push(" AS (\n            SELECT classified.*\n            FROM (\n                SELECT\n                    ");
    push_player_cohort_case_expression(builder, row_alias, "ta.target_team", player, labels);
    builder.push(" AS cohort,\n                    ");
    builder.push(row_alias);
    builder.push(".*\n                FROM target_appearances ta\n                JOIN ");
    builder.push(table_name);
    builder.push(" ");
    builder.push(row_alias);
    builder.push("\n                  ON ");
    builder.push(row_alias);
    builder.push(".replay_id = ta.replay_id\n                 AND ");
    builder.push(row_alias);
    builder.push(".analysis_run_id = ta.run_id\n            ) classified\n            WHERE classified.cohort IS NOT NULL\n        )\n        ");
}
