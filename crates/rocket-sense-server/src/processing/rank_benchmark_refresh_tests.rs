use super::*;
use std::collections::{BTreeMap, BTreeSet};

const EXPECTED_GOAL_GAME_BUCKETS: &[&str] = &["0", "1", "2", "3", "4", "5_plus"];
const EXPECTED_TEAM_GOAL_BUCKETS: &[&str] = &["0", "1", "2", "3", "4", "5", "6", "7_plus"];
const EXPECTED_TOTAL_GOAL_BUCKETS: &[&str] = &[
    "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11_plus",
];
const EXPECTED_MARGIN_BUCKETS: &[&str] = &[
    "neg4_plus",
    "neg3",
    "neg2",
    "neg1",
    "0",
    "pos1",
    "pos2",
    "pos3",
    "pos4_plus",
];

const EXPECTED_BOOST_KEYS: &[&str] = &[
    "boost:collected",
    "boost:stolen",
    "boost:used",
    "boost:used_supersonic",
    "boost:overfill",
    "boost:big_pads",
    "boost:small_pads",
    "boost:stolen_big_pads",
    "boost:stolen_small_pads",
    "boost:avg_amount",
    "boost:time_empty_share",
    "boost:time_full_share",
    "boost:time_supersonic_share",
];

const EXPECTED_MOVEMENT_KEYS: &[&str] = &[
    "movement:avg_speed",
    "movement:supersonic_share",
    "movement:boost_speed_share",
    "movement:slow_share",
    "movement:ground_share",
    "movement:low_air_share",
    "movement:high_air_share",
    "movement:powerslides",
    "movement:distance",
];

const EXPECTED_POSSESSION_KEYS: &[&str] = &[
    "possession:count",
    "possession:touch_count",
    "possession:advance_distance",
    "possession:duration_share",
    "possession:carry_time_share",
    "possession:air_dribble_time_share",
];

const EXPECTED_POSITIONING_KEYS: &[&str] = &[
    "positioning:defensive_third_share",
    "positioning:neutral_third_share",
    "positioning:offensive_third_share",
    "positioning:behind_ball_share",
    "positioning:ahead_of_ball_share",
    "positioning:most_back_share",
    "positioning:most_forward_share",
    "positioning:distance_to_ball",
    "positioning:distance_to_teammates",
];

fn expected_static_player_metric_keys() -> BTreeSet<String> {
    let mut keys = BTreeSet::new();
    keys.insert("score".to_owned());
    keys.insert("outcome:win_share".to_owned());
    for b in EXPECTED_GOAL_GAME_BUCKETS {
        keys.insert(format!("core:goal_games:{b}"));
    }
    for b in EXPECTED_MARGIN_BUCKETS {
        keys.insert(format!("outcome:margin:{b}"));
    }
    for b in EXPECTED_TEAM_GOAL_BUCKETS {
        keys.insert(format!("outcome:team_goals:{b}"));
        keys.insert(format!("outcome:opponent_team_goals:{b}"));
    }
    for b in EXPECTED_TOTAL_GOAL_BUCKETS {
        keys.insert(format!("outcome:total_goals:{b}"));
    }
    for k in EXPECTED_BOOST_KEYS
        .iter()
        .chain(EXPECTED_MOVEMENT_KEYS)
        .chain(EXPECTED_POSSESSION_KEYS)
        .chain(EXPECTED_POSITIONING_KEYS)
    {
        keys.insert((*k).to_owned());
    }
    keys
}

/// Extract static metric keys declared by a SQL fragment:
/// - Single-quoted literal metric keys cast as `::text` (in VALUES lists or SELECT)
/// - Prefix + bucket keys for `core:goal_games:`, `outcome:margin:`,
///   `outcome:team_goals:`, `outcome:opponent_team_goals:`, `outcome:total_goals:`
fn extract_static_metric_keys_from_sql(sql: &str) -> Vec<String> {
    let mut found = Vec::new();

    // Expand bucketed prefix expressions by parsing the actual VALUES tuples in
    // this SQL fragment so a dropped or renamed bucket is caught immediately.
    let extract_values_first_strings = |sql: &str| -> Vec<String> {
        let mut vals = Vec::new();
        let Some(start) = sql.find("VALUES") else {
            return vals;
        };
        let rest = &sql[start..];
        let end = rest.find(") AS b(").unwrap_or(rest.len());
        let body = &rest[..end];
        let mut cursor = body;
        while let Some(open) = cursor.find("('") {
            cursor = &cursor[open + 2..];
            if let Some(close) = cursor.find("'::text") {
                vals.push(cursor[..close].to_owned());
                cursor = &cursor[close + 7..];
            } else {
                break;
            }
        }
        vals
    };

    for prefix in [
        "core:goal_games:",
        "outcome:margin:",
        "outcome:team_goals:",
        "outcome:opponent_team_goals:",
        "outcome:total_goals:",
    ] {
        let needle = format!("'{prefix}' || b.bucket_key");
        if sql.contains(&needle) {
            for bucket in extract_values_first_strings(sql) {
                found.push(format!("{prefix}{bucket}"));
            }
        }
    }

    // Direct literal metric keys (e.g. `'boost:collected'::text`, `'score'::text`,
    // `'outcome:win_share'::text`, `'meta:game_seconds'::text`).
    let mut cursor = sql;
    while let Some(quote_start) = cursor.find('\'') {
        cursor = &cursor[quote_start + 1..];
        let Some(quote_end) = cursor.find('\'') else {
            break;
        };
        let literal = &cursor[..quote_end];
        let after = &cursor[quote_end + 1..];
        cursor = after;

        if !after.starts_with("::text") {
            continue;
        }
        if matches!(literal, "score" | "outcome:win_share" | "meta:game_seconds")
            || literal.starts_with("boost:")
            || literal.starts_with("movement:")
            || literal.starts_with("possession:")
            || literal.starts_with("positioning:")
        {
            found.push(literal.to_owned());
        }
    }

    found
}

#[test]
fn player_partitioned_families_cover_all_static_metrics_without_duplicates() {
    let mut seen: BTreeMap<String, Vec<&'static str>> = BTreeMap::new();

    for &family in SharedMetricFamily::ALL_UNPARAMETERIZED {
        let sql = family.base_sql(TEMP_PL_APPEARANCES);
        for key in extract_static_metric_keys_from_sql(&sql) {
            seen.entry(key).or_default().push(family.name());
        }
    }
    for &family in PlayerOnlyMetricFamily::ALL {
        let sql = family.base_sql();
        for key in extract_static_metric_keys_from_sql(&sql) {
            seen.entry(key).or_default().push(family.name());
        }
    }

    let duplicates: Vec<_> = seen.iter().filter(|(_, owners)| owners.len() > 1).collect();
    assert!(
        duplicates.is_empty(),
        "duplicate player metric keys across partitioned passes: {duplicates:?}"
    );

    let actual_keys: BTreeSet<String> = seen.keys().cloned().collect();
    let expected_keys = expected_static_player_metric_keys();
    let missing: Vec<_> = expected_keys.difference(&actual_keys).collect();
    let unexpected: Vec<_> = actual_keys.difference(&expected_keys).collect();
    assert!(
        missing.is_empty() && unexpected.is_empty(),
        "player static metric mismatch: missing={missing:?}, unexpected={unexpected:?}"
    );
    assert!(
        !actual_keys.contains("meta:game_seconds"),
        "meta:game_seconds must remain team-grain only"
    );
}

#[test]
fn team_partitioned_families_cover_all_static_metrics_without_duplicates() {
    let mut seen: BTreeMap<String, Vec<&'static str>> = BTreeMap::new();

    for &family in SharedMetricFamily::ALL_UNPARAMETERIZED {
        let sql = family.base_sql(TEMP_PL_TEAM_APPEARANCES);
        for key in extract_static_metric_keys_from_sql(&sql) {
            seen.entry(key).or_default().push(family.name());
        }
    }
    for &family in TeamOnlyMetricFamily::ALL {
        let sql = family.base_sql();
        for key in extract_static_metric_keys_from_sql(&sql) {
            seen.entry(key).or_default().push(family.name());
        }
    }

    let duplicates: Vec<_> = seen.iter().filter(|(_, owners)| owners.len() > 1).collect();
    assert!(
        duplicates.is_empty(),
        "duplicate team metric keys across partitioned passes: {duplicates:?}"
    );

    let mut expected_keys = expected_static_player_metric_keys();
    expected_keys.insert("meta:game_seconds".to_owned());

    let actual_keys: BTreeSet<String> = seen.keys().cloned().collect();
    let missing: Vec<_> = expected_keys.difference(&actual_keys).collect();
    let unexpected: Vec<_> = actual_keys.difference(&expected_keys).collect();
    assert!(
        missing.is_empty() && unexpected.is_empty(),
        "team static metric mismatch: missing={missing:?}, unexpected={unexpected:?}"
    );
}

#[test]
fn dynamic_metric_families_emit_expected_key_expressions_for_both_grains() {
    for table in [TEMP_PL_APPEARANCES, TEMP_PL_TEAM_APPEARANCES] {
        let event_sql = SharedMetricFamily::EventCounts.base_sql(table);
        assert!(event_sql.contains(&format!("FROM {table} a")));
        assert!(event_sql.contains("et.key AS metric_key"));
        assert!(event_sql.contains("WHERE id = ANY($3::int4[])"));
        assert!(event_sql.contains("LEFT JOIN player_replay_event_counts c"));

        let goal_tag_sql = SharedMetricFamily::GoalTags.base_sql(table);
        assert!(goal_tag_sql.contains(&format!("FROM {table} a")));
        assert!(goal_tag_sql.contains("'goaltag:' || k.kind AS metric_key"));
        assert!(goal_tag_sql.contains("unnest($3::text[])"));
        assert!(goal_tag_sql.contains(&format!("LEFT JOIN {TEMP_GOAL_TAG_COUNTS} gtc")));

        let stat_facts_sql = SharedMetricFamily::StatFacts.base_sql(table);
        assert!(stat_facts_sql.contains(&format!("FROM {table} a")));
        assert!(stat_facts_sql.contains("'fact:' || f.stat_key AS metric_key"));
        assert!(stat_facts_sql.contains("JOIN player_replay_stat_facts f"));
    }
}

#[test]
fn goal_tag_counts_query_is_scoped_to_window_appearances_not_full_replays_table() {
    assert!(
        GOAL_TAG_COUNTS_INSERT_SQL.contains("FROM _rb_appearances"),
        "goal_tag_counts must derive its replay set from _rb_appearances"
    );
    assert!(
        GOAL_TAG_COUNTS_INSERT_SQL.contains("JOIN _rb_appearances pa"),
        "goal_tag_counts must restrict scorers to _rb_appearances before reading payloads"
    );
    assert!(
        GOAL_TAG_COUNTS_INSERT_SQL.contains("AND ev.replay_id = pr.replay_id")
            && GOAL_TAG_COUNTS_INSERT_SQL.contains("AND ev.analysis_run_id = pr.analysis_run_id"),
        "goal_tag_counts must constrain play_events by both replay_id and analysis_run_id"
    );
    assert!(
        !GOAL_TAG_COUNTS_INSERT_SQL.contains("JOIN replays "),
        "goal_tag_counts must never perform an unwindowed scan of the replays table"
    );
}

#[test]
fn event_type_universe_uses_exists_probe_instead_of_full_table_distinct() {
    assert!(EVENT_TYPE_UNIVERSE_SQL.contains("FROM event_types et"));
    assert!(EVENT_TYPE_UNIVERSE_SQL.contains("WHERE EXISTS"));
    assert!(EVENT_TYPE_UNIVERSE_SQL.contains("FROM player_replay_event_counts c"));
    assert!(
        !EVENT_TYPE_UNIVERSE_SQL.contains("SELECT DISTINCT event_type_id"),
        "event_type_universe should avoid scanning the entire event counts index"
    );
}

#[test]
fn non_demo_flag_matches_exact_families_with_non_demo_denominators() {
    let with_non_demo: Vec<_> = [
        SharedMetricFamily::Score,
        SharedMetricFamily::Boost,
        SharedMetricFamily::Movement,
        SharedMetricFamily::StatFacts,
        SharedMetricFamily::Possession,
        SharedMetricFamily::Positioning,
        SharedMetricFamily::EventCounts,
        SharedMetricFamily::GoalTags,
    ]
    .into_iter()
    .filter(|family| family.has_non_demo())
    .collect();

    assert_eq!(
        with_non_demo,
        vec![
            SharedMetricFamily::Score,
            SharedMetricFamily::EventCounts,
            SharedMetricFamily::GoalTags,
        ]
    );
}

#[test]
fn player_insert_sql_respects_calc_style_and_non_demo_flag() {
    let boost_base = SharedMetricFamily::Boost.base_sql(TEMP_PL_APPEARANCES);
    let score_base = SharedMetricFamily::Score.base_sql(TEMP_PL_APPEARANCES);

    let app_no_nondemo =
        build_player_family_insert_sql(&boost_base, false, CalcStyle::PerAppearance);
    assert!(app_no_nondemo.contains(&format!("INSERT INTO {TEMP_STATS_STAGE}")));
    assert!(app_no_nondemo.contains("SELECT $1, 'player', $2,"));
    assert!(app_no_nondemo.contains("'mean'"));
    assert!(!app_no_nondemo.contains(TEMP_PL_QUALIFYING_PLAYERS));
    assert_eq!(
        app_no_nondemo.matches("percentile_cont(0.5)").count(),
        1,
        "non-demo percentile_cont should be skipped when has_non_demo is false"
    );

    let app_with_nondemo =
        build_player_family_insert_sql(&score_base, true, CalcStyle::PerAppearance);
    assert!(!app_with_nondemo.contains(TEMP_PL_QUALIFYING_PLAYERS));
    assert_eq!(
        app_with_nondemo.matches("percentile_cont(0.5)").count(),
        2,
        "both active and non-demo percentiles must be computed when has_non_demo is true"
    );

    let player_no_nondemo =
        build_player_family_insert_sql(&boost_base, false, CalcStyle::PerPlayer);
    assert!(player_no_nondemo.contains(&format!("JOIN {TEMP_PL_QUALIFYING_PLAYERS} qp")));
    assert!(player_no_nondemo.contains(
        "GROUP BY bm.rank_grouping, bm.rank_value, bm.outcome, bm.metric_key, bm.player_subject_id"
    ));
    assert_eq!(player_no_nondemo.matches("percentile_cont(0.5)").count(), 1);

    let player_with_nondemo =
        build_player_family_insert_sql(&score_base, true, CalcStyle::PerPlayer);
    assert!(player_with_nondemo.contains(&format!("JOIN {TEMP_PL_QUALIFYING_PLAYERS} qp")));
    assert_eq!(
        player_with_nondemo.matches("percentile_cont(0.5)").count(),
        2
    );
}

#[test]
fn team_insert_sql_preserves_gauge_predicate_and_team_grain_semantics() {
    let boost_base = SharedMetricFamily::Boost.base_sql(TEMP_PL_TEAM_APPEARANCES);
    let derived_sql = build_team_derived_family_insert_sql(&boost_base);
    assert!(derived_sql.contains(&format!("INSERT INTO {TEMP_STATS_STAGE}")));
    assert!(derived_sql.contains(&format!("FROM {TEMP_PL_TEAM_APPEARANCES} a")));
    assert!(derived_sql.contains(&format!("FROM {TEMP_PL_TEAM_UNITS} tu")));
    assert!(derived_sql.contains(TEAM_GAUGE_METRIC_PREDICATE_SQL));
    assert!(derived_sql.contains("THEN tm.denom_sum"));
    assert!(derived_sql.contains("ELSE tu.team_seconds"));
    assert!(derived_sql.contains("SELECT $1, 'team', $2,"));
    assert!(derived_sql.contains("'mean'"));
    assert_eq!(derived_sql.matches("percentile_cont(0.5)").count(), 1);

    let standalone_base = TeamOnlyMetricFamily::GoalGamesAndMeta.base_sql();
    let standalone_sql = build_team_standalone_family_insert_sql(&standalone_base);
    assert!(standalone_sql.contains(&format!("INSERT INTO {TEMP_STATS_STAGE}")));
    assert!(standalone_sql.contains("'meta:game_seconds'::text AS metric_key"));
    assert!(standalone_sql.contains("SELECT $1, 'team', $2,"));
    assert!(standalone_sql.contains("'mean'"));
    assert_eq!(standalone_sql.matches("percentile_cont(0.5)").count(), 1);
}

#[test]
fn population_sql_builders_respect_calc_style_and_stage_table() {
    let per_app = build_player_population_insert_sql(CalcStyle::PerAppearance);
    assert!(per_app.contains(&format!("INSERT INTO {TEMP_POPULATION_STAGE}")));
    assert!(per_app.contains("SELECT $1, 'player', $2,"));
    assert!(!per_app.contains(TEMP_PL_QUALIFYING_PLAYERS));

    let per_player = build_player_population_insert_sql(CalcStyle::PerPlayer);
    assert!(per_player.contains(&format!("INSERT INTO {TEMP_POPULATION_STAGE}")));
    assert!(per_player.contains(&format!("JOIN {TEMP_PL_QUALIFYING_PLAYERS} qp")));

    assert!(TEAM_POPULATION_INSERT_SQL.contains(&format!("INSERT INTO {TEMP_POPULATION_STAGE}")));
    assert!(TEAM_POPULATION_INSERT_SQL.contains("SELECT $1, 'team', $2,"));
    assert!(TEAM_POPULATION_INSERT_SQL.contains(TEMP_PL_TEAM_UNITS));
    assert!(TEAM_POPULATION_INSERT_SQL.contains(TEMP_PL_TEAM_APPEARANCES));
}

#[test]
fn window_predicate_builder_handles_rolling_and_season_windows() {
    let now = Utc::now();
    let rolling_window = BenchmarkWindow::Rolling { months: 6 };
    let rolling_resolved = ResolvedBenchmarkWindow {
        window_key: "rolling-6m".to_owned(),
        kind: "rolling",
        season_code: None,
        window_start: Some(now),
        window_end: Some(now),
        label: "Last 6 months".to_owned(),
    };
    let mut qb = QueryBuilder::<Postgres>::new("WHERE ");
    push_window_predicate(&mut qb, &rolling_window, &rolling_resolved)
        .expect("rolling predicate should succeed");
    assert_eq!(
        qb.sql(),
        "WHERE r.replay_date IS NOT NULL AND r.replay_date >= $1"
    );

    let season_window = BenchmarkWindow::Season(SeasonSelector::Code("f17".to_owned()));
    let season_resolved = ResolvedBenchmarkWindow {
        window_key: "season:f17".to_owned(),
        kind: "season",
        season_code: Some("f17".to_owned()),
        window_start: Some(now),
        window_end: Some(now),
        label: "Season f17".to_owned(),
    };
    let mut qb = QueryBuilder::<Postgres>::new("WHERE ");
    push_window_predicate(&mut qb, &season_window, &season_resolved)
        .expect("season predicate should succeed");
    assert_eq!(qb.sql(), "WHERE r.season = $1");

    let broken_rolling = ResolvedBenchmarkWindow {
        window_start: None,
        ..rolling_resolved
    };
    let mut qb = QueryBuilder::<Postgres>::new("WHERE ");
    assert!(push_window_predicate(&mut qb, &rolling_window, &broken_rolling).is_err());

    let broken_season = ResolvedBenchmarkWindow {
        season_code: None,
        ..season_resolved
    };
    let mut qb = QueryBuilder::<Postgres>::new("WHERE ");
    assert!(push_window_predicate(&mut qb, &season_window, &broken_season).is_err());
}

#[test]
fn team_gauge_predicate_classifies_shared_static_keys_correctly() {
    let is_gauge = |key: &str| {
        key.ends_with("_share")
            || matches!(
                key,
                "boost:avg_amount"
                    | "movement:avg_speed"
                    | "positioning:distance_to_ball"
                    | "positioning:distance_to_teammates"
            )
    };

    for key in [
        "boost:avg_amount",
        "boost:time_empty_share",
        "boost:time_full_share",
        "boost:time_supersonic_share",
        "movement:avg_speed",
        "movement:supersonic_share",
        "movement:boost_speed_share",
        "movement:slow_share",
        "movement:ground_share",
        "movement:low_air_share",
        "movement:high_air_share",
        "possession:duration_share",
        "possession:carry_time_share",
        "possession:air_dribble_time_share",
        "positioning:defensive_third_share",
        "positioning:neutral_third_share",
        "positioning:offensive_third_share",
        "positioning:behind_ball_share",
        "positioning:ahead_of_ball_share",
        "positioning:most_back_share",
        "positioning:most_forward_share",
        "positioning:distance_to_ball",
        "positioning:distance_to_teammates",
    ] {
        assert!(is_gauge(key), "{key} must classify as gauge");
        if !key.ends_with("_share") {
            assert!(
                TEAM_GAUGE_METRIC_PREDICATE_SQL.contains(&format!("'{key}'")),
                "{key} must be listed explicitly in TEAM_GAUGE_METRIC_PREDICATE_SQL"
            );
        }
    }

    for key in [
        "score",
        "boost:collected",
        "boost:stolen",
        "boost:used",
        "boost:used_supersonic",
        "boost:overfill",
        "boost:big_pads",
        "boost:small_pads",
        "boost:stolen_big_pads",
        "boost:stolen_small_pads",
        "movement:powerslides",
        "movement:distance",
        "possession:count",
        "possession:touch_count",
        "possession:advance_distance",
    ] {
        assert!(!is_gauge(key), "{key} must classify as additive");
    }
}

#[test]
fn chunk_sizes_are_small_and_bounded() {
    assert!((1..=16).contains(&EVENT_TYPE_CHUNK_SIZE));
    assert!((1..=16).contains(&GOAL_TAG_KIND_CHUNK_SIZE));
}

/// End-to-end PostgreSQL verification for the partitioned refresh:
/// - `goal_tag_counts` is scoped to the window: out-of-window kinds never
///   appear, while every in-window kind is 0-filled across all playlists.
/// - `CalcStyle::PerPlayer` (`MIN_PLAYER_GAMES` gating) works across partitioned
///   passes and multiple sequential windows (`ON COMMIT DROP` temp tables clean
///   up cleanly between windows).
#[tokio::test]
#[ignore = "requires RS_REPROCESS_TEST_DATABASE_URL"]
async fn partitioned_refresh_scopes_goal_tags_and_supports_per_player_multi_window() {
    let Ok(database_url) = std::env::var("RS_REPROCESS_TEST_DATABASE_URL") else {
        eprintln!("skipping: RS_REPROCESS_TEST_DATABASE_URL not set");
        return;
    };

    let pool = rocket_sense_db::connect(&database_url)
        .await
        .expect("connect to test db");
    rocket_sense_db::run_migrations(&pool)
        .await
        .expect("run migrations");

    let goal_context_et: i32 = sqlx::query_scalar(
        "INSERT INTO event_types (key, display_name, category) \
         VALUES ('goal_context', 'Goal Context', 'context') \
         ON CONFLICT (key) DO UPDATE SET display_name = EXCLUDED.display_name RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .expect("insert goal_context event type");

    let seed_replay = |days_ago: i32, season: &str, team_zero_score: i32, team_one_score: i32| {
        let pool = pool.clone();
        let season = season.to_owned();
        async move {
            let replay_id = uuid::Uuid::now_v7();
            let run_id = uuid::Uuid::now_v7();
            sqlx::query(
                "INSERT INTO replays (id, uploaded_by_user_id, file_sha256, original_file_name, \
                                      byte_size, storage_key, storage_encoding, storage_byte_size) \
                 VALUES ($1, NULL, $2, 'bench.replay', 1, $3, 'zstd', 1)",
            )
            .bind(replay_id)
            .bind(format!("sha-{replay_id}"))
            .bind(format!("replays/{replay_id}.replay"))
            .execute(&pool)
            .await
            .expect("insert replay");
            sqlx::query(
                "INSERT INTO analysis_runs (id, replay_id, status, extractor_name, extractor_version, \
                                            input_file_sha256, event_stream_schema_version) \
                 VALUES ($1, $2, 'succeeded', 'test', '1', $3, '1')",
            )
            .bind(run_id)
            .bind(replay_id)
            .bind(format!("sha-{replay_id}"))
            .execute(&pool)
            .await
            .expect("insert analysis run");
            sqlx::query(
                "UPDATE replays SET canonical_analysis_run_id = $2, \
                        replay_date = now() - ($3::int || ' days')::interval, \
                        season = $4, replay_game_type = 'ranked', \
                        team_zero_score = $5, team_one_score = $6, active_seconds = 300.0 \
                 WHERE id = $1",
            )
            .bind(replay_id)
            .bind(run_id)
            .bind(days_ago)
            .bind(&season)
            .bind(team_zero_score)
            .bind(team_one_score)
            .execute(&pool)
            .await
            .expect("update replay metadata");
            (replay_id, run_id)
        }
    };

    let seed_player = |replay_id: uuid::Uuid, pid: &str, team: i32, rank_tier: i32, score: i32| {
        let pool = pool.clone();
        let pid = pid.to_owned();
        async move {
            let rp_id = uuid::Uuid::now_v7();
            sqlx::query(
                "INSERT INTO replay_players (id, replay_id, name, platform, platform_player_id, \
                                             team, rank_tier, score, goals, active_time_seconds) \
                 VALUES ($1, $2, $3, 'steam', $3, $4, $5, $6, 1, 300.0)",
            )
            .bind(rp_id)
            .bind(replay_id)
            .bind(&pid)
            .bind(team)
            .bind(rank_tier)
            .bind(score)
            .execute(&pool)
            .await
            .expect("insert replay player");
            rp_id
        }
    };

    let seed_goal_tag = |run_id: uuid::Uuid,
                         replay_id: uuid::Uuid,
                         scorer_rp_id: uuid::Uuid,
                         tag_kind: &str| {
        let pool = pool.clone();
        let tag_kind = tag_kind.to_owned();
        async move {
            let event_id = uuid::Uuid::now_v7();
            sqlx::query(
                "INSERT INTO play_events (id, analysis_run_id, replay_id, event_type_id, source, source_stream, source_index, source_event_id) \
                 VALUES ($1, $2, $3, $4, 'goal_context', 'goal_context', 0, $5)",
            )
            .bind(event_id)
            .bind(run_id)
            .bind(replay_id)
            .bind(goal_context_et)
            .bind(event_id.to_string())
            .execute(&pool)
            .await
            .expect("insert goal_context event");
            sqlx::query(
                "INSERT INTO play_event_subjects (event_id, subject_kind, subject_id, replay_player_id, role) \
                 VALUES ($1, 'player', $2, $3, 'scorer')",
            )
            .bind(event_id)
            .bind(scorer_rp_id.to_string())
            .bind(scorer_rp_id)
            .execute(&pool)
            .await
            .expect("insert goal_context scorer subject");
            sqlx::query("INSERT INTO play_event_payloads (event_id, payload) VALUES ($1, $2)")
                .bind(event_id)
                .bind(serde_json::json!({ "tags": [{ "kind": tag_kind }] }))
                .execute(&pool)
                .await
                .expect("insert goal_context payload");
        }
    };

    // 5 recent ranked-2v2 replays for player `grinder` (passes MIN_PLAYER_GAMES = 5)
    // and 1 replay for `casual` (below MIN_PLAYER_GAMES). Tag = `aerial`.
    let mut seeded_replay_ids = Vec::new();
    for i in 0..5 {
        let (r, run) = seed_replay(1 + i, "s17", 2, 1).await;
        seeded_replay_ids.push(r);
        let grinder_rp = seed_player(r, "grinder", 0, 12, 300).await;
        seed_player(r, &format!("mate_{i}"), 0, 12, 200).await;
        seed_player(r, &format!("opp_a_{i}"), 1, 12, 150).await;
        seed_player(r, &format!("opp_b_{i}"), 1, 12, 150).await;
        if i == 0 {
            seed_goal_tag(run, r, grinder_rp, "aerial").await;
        }
    }
    let (r_casual, _run_casual) = seed_replay(2, "s17", 1, 2).await;
    seeded_replay_ids.push(r_casual);
    seed_player(r_casual, "casual", 0, 12, 900).await;
    seed_player(r_casual, "casual_mate", 0, 12, 100).await;
    seed_player(r_casual, "casual_opp_a", 1, 12, 200).await;
    seed_player(r_casual, "casual_opp_b", 1, 12, 200).await;

    // 1 recent ranked-1v1 replay with its own playlist-only goal tag `duel_only`.
    let (r_1v1, run_1v1) = seed_replay(1, "s17", 3, 1).await;
    seeded_replay_ids.push(r_1v1);
    let duel_rp = seed_player(r_1v1, "duelist", 0, 12, 400).await;
    seed_player(r_1v1, "duel_opp", 1, 12, 200).await;
    seed_goal_tag(run_1v1, r_1v1, duel_rp, "duel_only").await;

    // 1 out-of-window (500 days old) ranked-2v2 replay with goal tag `ancient_tag`.
    let (r_old, run_old) = seed_replay(500, "s10", 2, 0).await;
    seeded_replay_ids.push(r_old);
    let old_rp = seed_player(r_old, "ancient_p", 0, 12, 250).await;
    seed_player(r_old, "ancient_m", 0, 12, 250).await;
    seed_player(r_old, "ancient_o1", 1, 12, 100).await;
    seed_player(r_old, "ancient_o2", 1, 12, 100).await;
    seed_goal_tag(run_old, r_old, old_rp, "ancient_tag").await;

    // First pass: PerAppearance over rolling-6m to verify goal-tag scoping across
    // window and playlist boundaries.
    let refreshed = refresh_rank_benchmark(
        &pool,
        &[BenchmarkWindow::Rolling { months: 6 }],
        CalcStyle::PerAppearance,
    )
    .await
    .expect("PerAppearance refresh");
    assert_eq!(refreshed, 1);

    let has_metric = |window_key: &str, playlist: &str, grain: &str, metric: &str| {
        let pool = pool.clone();
        let (window_key, playlist, grain, metric) = (
            window_key.to_owned(),
            playlist.to_owned(),
            grain.to_owned(),
            metric.to_owned(),
        );
        async move {
            let count: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM rank_benchmark_stats \
                 WHERE window_key = $1 AND playlist_group_key = $2 \
                   AND grain = $3 AND metric_key = $4",
            )
            .bind(&window_key)
            .bind(&playlist)
            .bind(&grain)
            .bind(&metric)
            .fetch_one(&pool)
            .await
            .expect("count metric rows");
            count > 0
        }
    };

    assert!(has_metric("rolling-6m", "ranked-2v2", "player", "goaltag:aerial").await);
    assert!(has_metric("rolling-6m", "ranked-2v2", "team", "goaltag:aerial").await);
    assert!(
        !has_metric("rolling-6m", "ranked-2v2", "player", "goaltag:ancient_tag").await,
        "out-of-window goal tags must not leak into rolling-6m"
    );
    assert!(has_metric("rolling-6m", "ranked-1v1", "player", "goaltag:duel_only").await);
    assert!(!has_metric("rolling-6m", "ranked-1v1", "player", "goaltag:ancient_tag").await);

    let goal_tag_mean = |playlist: &str, metric: &str| {
        let pool = pool.clone();
        let (playlist, metric) = (playlist.to_owned(), metric.to_owned());
        async move {
            let mean: Option<f64> = sqlx::query_scalar(
                "SELECT mean_per_active_minute FROM rank_benchmark_stats \
                 WHERE window_key = 'rolling-6m' AND playlist_group_key = $1 \
                   AND grain = 'player' AND rank_grouping = 'tier' AND rank_value = 12 \
                   AND outcome = 'all' AND metric_key = $2",
            )
            .bind(&playlist)
            .bind(&metric)
            .fetch_one(&pool)
            .await
            .expect("goal tag stat row");
            mean
        }
    };
    // In-window kinds are 0-filled in playlists where nobody scored them.
    assert_eq!(
        goal_tag_mean("ranked-1v1", "goaltag:aerial").await,
        Some(0.0)
    );
    assert_eq!(
        goal_tag_mean("ranked-2v2", "goaltag:duel_only").await,
        Some(0.0)
    );
    assert!(goal_tag_mean("ranked-2v2", "goaltag:aerial").await.unwrap() > 0.0);

    // Second pass: PerPlayer across TWO windows in one call (verifying
    // MIN_PLAYER_GAMES gating + clean temp-table reuse across windows).
    let refreshed_multi = refresh_rank_benchmark(
        &pool,
        &[
            BenchmarkWindow::Rolling { months: 6 },
            BenchmarkWindow::Season(SeasonSelector::Code("s17".to_owned())),
        ],
        CalcStyle::PerPlayer,
    )
    .await
    .expect("PerPlayer multi-window refresh");
    assert_eq!(refreshed_multi, 2);

    for window_key in ["rolling-6m", "season:s17"] {
        let (players, replays): (i32, i32) = sqlx::query_as(
            "SELECT distinct_player_count, replay_count FROM rank_benchmark_population \
             WHERE window_key = $1 AND playlist_group_key = 'ranked-2v2' \
               AND grain = 'player' AND rank_grouping = 'tier' AND rank_value = 12 AND outcome = 'all'",
        )
        .bind(window_key)
        .fetch_one(&pool)
        .await
        .expect("PerPlayer population row");
        assert_eq!(
            (players, replays),
            (1, 5),
            "{window_key}: only `grinder` (5 games) should qualify under PerPlayer"
        );

        let score_mean: f64 = sqlx::query_scalar(
            "SELECT mean_per_active_minute FROM rank_benchmark_stats \
             WHERE window_key = $1 AND playlist_group_key = 'ranked-2v2' \
               AND grain = 'player' AND rank_grouping = 'tier' AND rank_value = 12 \
               AND outcome = 'all' AND metric_key = 'score'",
        )
        .bind(window_key)
        .fetch_one(&pool)
        .await
        .expect("PerPlayer score row");
        // grinder scored 300 over 300s = 60.0/min (`casual`'s 900 score must be excluded).
        assert!(
            (score_mean - 60.0).abs() < 1e-9,
            "{window_key}: expected grinder's 60.0/min, got {score_mean}"
        );
    }

    // Clean up seeded synthetic replays and materialized benchmark rows so
    // subsequent ignored tests sharing CI's database start from a clean slate.
    sqlx::query("UPDATE replays SET canonical_analysis_run_id = NULL WHERE id = ANY($1)")
        .bind(&seeded_replay_ids)
        .execute(&pool)
        .await
        .expect("clear canonical_analysis_run_id on seeded replays");
    sqlx::query("DELETE FROM replays WHERE id = ANY($1)")
        .bind(&seeded_replay_ids)
        .execute(&pool)
        .await
        .expect("delete seeded replays");
    for table in [
        "rank_benchmark_stats",
        "rank_benchmark_population",
        "rank_benchmark_meta",
    ] {
        sqlx::query(&format!("DELETE FROM {table}"))
            .execute(&pool)
            .await
            .expect("clear rank benchmark table");
    }
}
