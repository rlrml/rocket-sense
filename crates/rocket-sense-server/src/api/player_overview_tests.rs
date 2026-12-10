use super::*;

#[test]
fn player_overview_query_requires_player_id() {
    let error = PlayerOverviewQuery::from_raw_query(Some("playlist=Online"), None)
        .expect_err("player overview should require a player id");
    assert!(format!("{error:?}").contains("player-id"));
}

#[test]
fn player_overview_query_parses_player_and_replay_set_filters() {
    let query = PlayerOverviewQuery::from_raw_query(
        Some("player-id=Steam:76561198000000000&playlist=Online&pro=true&include-goal-tags=false&include-rotation=false"),
        None,
    )
    .expect("player overview query should parse");

    assert_eq!(query.player.platform, "steam");
    assert_eq!(query.player.platform_player_id, "76561198000000000");
    assert_eq!(query.replay_set.playlists, ["Online"]);
    assert_eq!(query.replay_set.pro, Some(true));
    assert!(!query.include_goal_tags);
    assert!(!query.include_rotation);
}

#[test]
fn per_replay_rate_divides_by_games_and_guards_empty_sets() {
    assert_eq!(per_replay_rate(0.0, 0), None);
    assert_eq!(per_replay_rate(5.0, 0), None);
    assert_eq!(per_replay_rate(5.0, 10), Some(0.5));
    // Fair-share expected (e.g. 2 wins worth 1/3 each) over 12 games.
    assert_eq!(per_replay_rate(2.0 / 3.0, 12), Some((2.0 / 3.0) / 12.0));
}

#[test]
fn goal_tag_labels_strip_goal_suffix_and_title_case() {
    assert_eq!(goal_tag_label("aerial_goal"), "Aerial");
    assert_eq!(goal_tag_label("flip_reset_goal"), "Flip Reset");
    assert_eq!(goal_tag_label("kickoff_goal"), "Kickoff");
    assert_eq!(goal_tag_label("weird"), "Weird");
}

#[test]
fn player_overview_roster_summary_consolidates_denominators_counters_and_mvp() {
    let query = PlayerOverviewQuery::from_raw_query(
        Some("player-id=Steam:76561198000000000&team-size=2"),
        None,
    )
    .expect("player overview query should parse");
    let builder = build_player_overview_roster_summary_query(&query);
    let sql = builder.sql();

    assert!(sql.contains("WITH target_appearances AS MATERIALIZED"));
    assert!(sql.contains("replay_roster AS MATERIALIZED"));
    assert!(sql.contains("target_team_sizes"));
    assert!(sql.contains("teammate_appearances"));
    assert!(sql.contains("opponent_appearances"));
    assert!(sql.contains("winning_team_stats"));
    assert!(sql.contains("mvp_summary"));
    assert!(sql.contains("player_active_time_seconds"));
    assert!(sql.contains("teammate_score"));
    assert!(sql.contains("opponent_saves"));
    assert!(sql.contains("mvp_expected"));
    assert_eq!(sql.matches("FROM replay_players rp").count(), 1);
    assert_eq!(sql.matches("JOIN replay_players member").count(), 1);
}

#[test]
fn rotation_time_shares_materialized_scans_positioning_table_once() {
    let query = PlayerOverviewQuery::from_raw_query(
        Some("player-id=Steam:76561198000000000&team-size=2"),
        None,
    )
    .expect("player overview query should parse");
    let builder = build_rotation_time_shares_materialized_query(&query);
    let sql = builder.sql();

    assert!(sql.contains("FROM player_replay_positioning pos"));
    assert!(sql.contains("behind_ball_seconds"));
    assert!(sql.contains("level_with_ball_seconds"));
    assert!(sql.contains("ahead_of_ball_seconds"));
    assert!(!sql.contains("UNION ALL"));
}
