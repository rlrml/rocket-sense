use super::*;

#[test]
fn materialized_cohort_ctes_use_single_join_case_instead_of_union_all() {
    let player = PlayerStatFilter::new("steam", "76561198000000000").unwrap();
    let filters = ReplaySetFilters::default();
    let mut builder = QueryBuilder::<Postgres>::new("");
    push_materialized_cohort_ctes(
        &mut builder,
        "player_replay_movement",
        "movement",
        "cohort",
        &filters,
        &player,
        SINGULAR_COHORT_LABELS,
    );
    let sql = builder.sql();

    assert!(sql.contains("WITH target_appearances AS MATERIALIZED"));
    assert!(sql.contains("JOIN player_replay_movement movement"));
    assert!(sql.contains("THEN 'self'::text"));
    assert!(sql.contains("THEN 'teammate'::text"));
    assert!(sql.contains("THEN 'opponent'::text"));
    assert!(sql.contains("WHERE classified.cohort IS NOT NULL"));
    assert!(!sql.contains("UNION ALL"));
    assert_eq!(
        sql.matches("JOIN player_replay_movement movement").count(),
        1
    );
}

#[test]
fn roster_cohort_case_expression_classifies_player_teammates_and_opponents() {
    let mut builder = QueryBuilder::<Postgres>::new("");
    push_roster_cohort_case_expression(&mut builder, "actor", "target", PLURAL_COHORT_LABELS);
    let sql = builder.sql();

    assert!(sql.contains("actor.id = target.id THEN 'player'::text"));
    assert!(
        sql.contains("actor.team = target.team AND actor.id <> target.id THEN 'teammates'::text")
    );
    assert!(sql.contains("actor.team <> target.team THEN 'opponents'::text"));
    assert!(sql.contains("ELSE NULL END"));
}
