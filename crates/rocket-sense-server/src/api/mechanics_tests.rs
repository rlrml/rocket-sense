use super::*;

#[test]
fn event_identity_response_is_a_compact_stable_contract() {
    let event_id = Uuid::parse_str("019f0605-064c-7a91-b408-65b227ab06ca").unwrap();
    let replay_id = Uuid::parse_str("019ee9cb-40a1-7c30-9a2e-a846172dd869").unwrap();
    let response = EventIdentityResponse {
        event_id,
        replay_id,
        event_type: "goal_context".to_owned(),
        frame: Some(1338),
        time_seconds: Some(74.766_761_779_785_16),
        url: event_rocket_sense_url(
            Some("https://rocket-sense.example"),
            replay_id,
            "goal_context",
            event_id,
        ),
    };

    assert_eq!(
        serde_json::to_value(response).unwrap(),
        serde_json::json!({
            "eventId": "019f0605-064c-7a91-b408-65b227ab06ca",
            "replayId": "019ee9cb-40a1-7c30-9a2e-a846172dd869",
            "eventType": "goal_context",
            "frame": 1338,
            "timeSeconds": 74.76676177978516,
            "url": "https://rocket-sense.example/replays/019ee9cb-40a1-7c30-9a2e-a846172dd869/stats/goals?event=019f0605-064c-7a91-b408-65b227ab06ca"
        })
    );
}

#[test]
fn event_review_playlist_url_preserves_filter_fields() {
    let replay_id = Uuid::parse_str("0196f449-e997-7413-af77-28082e6478f0").unwrap();
    let uploader_id = Uuid::parse_str("019e5336-5e24-7281-8267-189914aa46b5").unwrap();
    let group_id = Uuid::parse_str("019e5336-650b-770a-bd81-7d09c6e4afe9").unwrap();
    let project_id = Uuid::parse_str("019e5336-7351-7839-b952-bfc954274e78").unwrap();
    let filters = MechanicEventFilters::from_query(MechanicEventsQuery {
        q: Some("Grand Finals".to_owned()),
        event_ids: Vec::new(),
        mechanic: vec![" wavedash ".to_owned(), "speed_flip".to_owned()],
        event_category: vec!["event".to_owned()],
        detector: vec!["stats_timeline".to_owned()],
        player_names: vec!["Zen".to_owned()],
        player_ids: vec!["steam:abc123".to_owned()],
        playlist: vec!["ranked-doubles".to_owned()],
        game_modes: vec!["private".to_owned()],
        maps: vec!["stadium_p".to_owned()],
        pro: Some(true),
        uploader: Some(uploader_id.to_string()),
        group: Some(group_id.to_string()),
        project: Some(project_id.to_string()),
        review_status: Some("unreviewed".to_owned()),
        min_confidence: Some(0.7),
        replay_id: Some(replay_id),
        player_id: Some("steam:abc123".to_owned()),
        created_after: Some("2026-06-01T00:00:00Z".parse().unwrap()),
        created_before: Some("2026-06-02T00:00:00Z".parse().unwrap()),
        replay_date_after: Some("2026-05-01T00:00:00Z".parse().unwrap()),
        replay_date_before: Some("2026-05-02T00:00:00Z".parse().unwrap()),
        event_created_after: Some("2026-04-01T00:00:00Z".parse().unwrap()),
        event_created_before: Some("2026-04-02T00:00:00Z".parse().unwrap()),
        payload_kinds: vec!["reverse".to_owned()],
        payload_directions: vec!["left".to_owned(), "right".to_owned()],
        payload_setup_rotation_directions: vec!["left".to_owned(), "right".to_owned()],
        count: Some(1000),
        offset: Some(25),
        ..MechanicEventsQuery::default()
    })
    .unwrap();

    let url = event_review_playlist_url(&filters);

    assert!(url.starts_with("/api/v1/events/review-playlist?"));
    let query = url.split_once('?').unwrap().1;
    let pairs = url::form_urlencoded::parse(query.as_bytes())
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect::<Vec<_>>();
    assert!(pairs.contains(&("q".to_owned(), "Grand Finals".to_owned())));
    assert!(pairs.contains(&("event-type".to_owned(), "wavedash".to_owned())));
    assert!(pairs.contains(&("event-type".to_owned(), "speed_flip".to_owned())));
    assert!(pairs.contains(&("event-category".to_owned(), "event".to_owned())));
    assert!(pairs.contains(&("detector".to_owned(), "stats_timeline".to_owned())));
    assert!(pairs.contains(&("player-name".to_owned(), "Zen".to_owned())));
    assert!(pairs.contains(&("player-id".to_owned(), "steam:abc123".to_owned())));
    assert!(pairs.contains(&("playlist".to_owned(), "ranked-doubles".to_owned())));
    assert!(pairs.contains(&("playlist".to_owned(), "private".to_owned())));
    assert!(pairs.contains(&("map".to_owned(), "stadium_p".to_owned())));
    assert!(pairs.contains(&("pro".to_owned(), "true".to_owned())));
    assert!(pairs.contains(&("uploader".to_owned(), uploader_id.to_string())));
    assert!(pairs.contains(&("group".to_owned(), group_id.to_string())));
    assert!(pairs.contains(&("project".to_owned(), project_id.to_string())));
    assert!(pairs.contains(&("review-status".to_owned(), "unreviewed".to_owned())));
    assert!(pairs.contains(&("min-confidence".to_owned(), "0.7".to_owned())));
    assert!(pairs.contains(&(
        "replay-id".to_owned(),
        "0196f449-e997-7413-af77-28082e6478f0".to_owned()
    )));
    assert!(pairs.contains(&("created-after".into(), "2026-06-01T00:00:00+00:00".into())));
    assert!(pairs.contains(&("created-before".into(), "2026-06-02T00:00:00+00:00".into())));
    assert!(pairs.contains(&(
        "replay-date-after".into(),
        "2026-05-01T00:00:00+00:00".into()
    )));
    assert!(pairs.contains(&(
        "replay-date-before".into(),
        "2026-05-02T00:00:00+00:00".into()
    )));
    assert!(pairs.contains(&(
        "event-created-after".into(),
        "2026-04-01T00:00:00+00:00".into()
    )));
    assert!(pairs.contains(&(
        "event-created-before".into(),
        "2026-04-02T00:00:00+00:00".into()
    )));
    assert!(pairs.contains(&("payload-kind".into(), "reverse".into())));
    assert!(pairs.contains(&("payload-direction".into(), "left".into())));
    assert!(pairs.contains(&("payload-direction".into(), "right".into())));
    assert!(pairs.contains(&("payload-setup-rotation-direction".into(), "left".into())));
    assert!(pairs.contains(&("payload-setup-rotation-direction".into(), "right".into())));
    assert!(pairs.contains(&("count".into(), "1000".into())));
    assert!(pairs.contains(&("offset".into(), "25".into())));
}

#[test]
fn event_review_open_targets_stats_evaluation_player() {
    let filters = MechanicEventFilters::from_query(MechanicEventsQuery {
        event_ids: Vec::new(),
        mechanic: vec!["wavedash".to_owned(), "speed_flip".to_owned()],
        event_category: Vec::new(),
        detector: Vec::new(),
        review_status: None,
        min_confidence: None,
        replay_id: None,
        player_id: None,
        count: Some(10),
        offset: None,
        ..MechanicEventsQuery::default()
    })
    .unwrap();

    let url = event_review_player_url(&filters);

    assert!(url.starts_with("/subtr-actor/?reviewPlaylist="));
    assert!(!url.starts_with("/subtr-actor/review"));
    assert!(url.contains("event-type%3Dwavedash"));
    assert!(url.contains("event-type%3Dspeed_flip"));

    let params = url_query_pairs(&url);
    let config = params
        .iter()
        .find_map(|(key, value)| (key == "cfg").then_some(value))
        .expect("review player URL should include a cfg value for mechanic filters");
    let config: Value = serde_json::from_str(config).expect("cfg should be raw JSON");
    assert_eq!(
        config["overlays"]["mechanics"],
        serde_json::json!(["speed_flip", "wavedash"])
    );
    assert_eq!(config["overlays"]["timelineEvents"], serde_json::json!([]));
    assert_eq!(config["overlays"]["boostPads"], serde_json::json!(true));
}

#[test]
fn event_review_player_config_ignores_non_mechanic_event_types() {
    let filters = MechanicEventFilters::from_query(MechanicEventsQuery {
        event_ids: Vec::new(),
        mechanic: vec![
            "touch".to_owned(),
            "flip_reset".to_owned(),
            "speed_flip".to_owned(),
        ],
        event_category: Vec::new(),
        detector: Vec::new(),
        review_status: None,
        min_confidence: None,
        replay_id: None,
        player_id: None,
        count: Some(10),
        offset: None,
        ..MechanicEventsQuery::default()
    })
    .unwrap();

    assert_eq!(
        event_review_mechanic_timeline_kinds(&filters),
        ["flip_reset", "speed_flip"]
    );
}

#[test]
fn event_review_player_url_omits_cfg_without_mechanic_filters() {
    let filters = MechanicEventFilters::from_query(MechanicEventsQuery {
        event_ids: Vec::new(),
        mechanic: vec!["touch".to_owned()],
        event_category: vec!["event".to_owned()],
        detector: Vec::new(),
        review_status: None,
        min_confidence: None,
        replay_id: None,
        player_id: None,
        count: Some(10),
        offset: None,
        ..MechanicEventsQuery::default()
    })
    .unwrap();

    let url = event_review_player_url(&filters);
    let params = url_query_pairs(&url);

    assert!(params.iter().any(|(key, _)| key == "reviewPlaylist"));
    assert!(!params.iter().any(|(key, _)| key == "cfg"));
}

#[test]
fn event_review_playlist_query_sorts_most_recent_replays_first() {
    let filters = MechanicEventFilters::from_query(MechanicEventsQuery {
        count: Some(10),
        ..MechanicEventsQuery::default()
    })
    .unwrap();

    let builder = find_mechanic_events_query(&filters, MechanicEventVisibility::Public);
    let sql = builder.sql();

    assert!(sql.contains("replay.visibility = 'public'"));
    assert!(
        sql.contains(
            "ORDER BY replay.replay_date DESC NULLS LAST, replay.created_at DESC, replay.id, COALESCE(event.event_time, event.start_time, 0), event.id"
        ),
        "event review playlist should default to most recent replay first, got: {sql}"
    );
}

#[test]
fn direct_event_query_allows_unlisted_but_gates_private_replays() {
    let filters = MechanicEventFilters::from_query(MechanicEventsQuery {
        event_ids: vec![Uuid::parse_str("019e5336-5e24-7281-8267-189914aa46b5").unwrap()],
        count: Some(10),
        ..MechanicEventsQuery::default()
    })
    .unwrap();
    let viewer_id = Uuid::parse_str("0196f449-e997-7413-af77-28082e6478f0").unwrap();
    let builder = find_mechanic_events_query(&filters, MechanicEventVisibility::Viewer(viewer_id));
    let sql = builder.sql();

    assert!(sql.contains("replay.visibility <> 'private'"));
    assert!(sql.contains("replay.uploaded_by_user_id"));
    assert!(sql.contains("FROM replay_shares s"));
}

#[test]
fn admin_event_query_does_not_add_a_visibility_predicate() {
    let filters = MechanicEventFilters::from_query(MechanicEventsQuery {
        count: Some(10),
        ..MechanicEventsQuery::default()
    })
    .unwrap();
    let builder = find_mechanic_events_query(&filters, MechanicEventVisibility::Admin);
    let sql = builder.sql();

    assert!(!sql.contains("replay.visibility"));
    assert!(!sql.contains("FROM replay_shares s"));
}

#[test]
fn event_review_playlist_query_filters_payload_classifications() {
    let filters = MechanicEventFilters::from_query(MechanicEventsQuery {
        mechanic: vec!["flick".to_owned()],
        payload_kinds: vec!["reverse".to_owned()],
        payload_directions: vec!["left".to_owned(), "right".to_owned()],
        payload_setup_rotation_directions: vec!["left".to_owned(), "right".to_owned()],
        count: Some(10),
        ..MechanicEventsQuery::default()
    })
    .unwrap();

    let builder = find_mechanic_events_query(&filters, MechanicEventVisibility::Public);
    let sql = builder.sql();

    assert!(sql.contains("payload.payload ->> $"));
    assert!(sql.contains("= ANY($"));
}

#[test]
fn event_review_unreviewed_query_uses_anti_join_and_single_replay_join_key() {
    let filters = MechanicEventFilters::from_query(MechanicEventsQuery {
        review_status: Some("unreviewed".to_owned()),
        count: Some(100),
        ..MechanicEventsQuery::default()
    })
    .unwrap();

    let builder = find_mechanic_events_query(&filters, MechanicEventVisibility::Public);
    let sql = builder.sql();

    assert!(sql.contains("ON event.analysis_run_id = replay.canonical_analysis_run_id"));
    assert!(
        !sql.contains("ON replay.id = event.replay_id"),
        "redundant replay_id join predicate causes Postgres to underestimate join rows and seq-scan play_events: {sql}"
    );
    assert!(sql.contains("NOT EXISTS (SELECT 1 FROM event_reviews"));
    assert!(!sql.contains("LEFT JOIN LATERAL"));
}

#[test]
fn mechanic_events_query_splits_comma_separated_payload_filters() {
    let query = MechanicEventsQuery::from_raw_query(Some(
        "event-type=flick&payload-kind=reverse,side&payload-direction=left,right&payload-setup-rotation-direction=left,right",
    ))
    .unwrap();

    assert_eq!(query.payload_kinds, ["reverse", "side"]);
    assert_eq!(query.payload_directions, ["left", "right"]);
    assert_eq!(query.payload_setup_rotation_directions, ["left", "right"]);
}

#[test]
fn mechanic_events_query_accepts_repeated_event_type_fields() {
    let replay_id = Uuid::parse_str("0196f449-e997-7413-af77-28082e6478f0").unwrap();
    let query = MechanicEventsQuery::from_raw_query(Some(
        "q=grand&event-type=wavedash&event-type=speed_flip&event-category=event&detector=stats_timeline&event-id=019e5336-5e24-7281-8267-189914aa46b5&event-id=019e5336-650b-770a-bd81-7d09c6e4afe9&player-name=Zen&player-name=Alpha&player-id=steam%3Aabc123&playlist=ranked-doubles&game-mode=private&map=stadium_p&pro=true&uploader=019e5336-5e24-7281-8267-189914aa46b5&group=019e5336-650b-770a-bd81-7d09c6e4afe9&project=019e5336-7351-7839-b952-bfc954274e78&review-status=unreviewed&min-confidence=0.7&replay-id=0196f449-e997-7413-af77-28082e6478f0&created-after=2026-06-01T00%3A00%3A00Z&created-before=2026-06-02T00%3A00%3A00Z&replay-date-after=2026-05-01T00%3A00%3A00Z&replay-date-before=2026-05-02T00%3A00%3A00Z&event-created-after=2026-04-01T00%3A00%3A00Z&event-created-before=2026-04-02T00%3A00%3A00Z&payload-kind=reverse&payload-setup-rotation-direction=left&payload-setup-rotation-direction=right&count=1000&offset=25",
    ))
    .unwrap();

    assert_eq!(query.q.as_deref(), Some("grand"));
    assert_eq!(query.mechanic, ["wavedash", "speed_flip"]);
    assert_eq!(query.event_category, ["event"]);
    assert_eq!(query.detector, ["stats_timeline"]);
    assert_eq!(query.event_ids.len(), 2);
    assert_eq!(query.player_names, ["Zen", "Alpha"]);
    assert_eq!(query.player_ids, ["steam:abc123"]);
    assert_eq!(query.playlist, ["ranked-doubles"]);
    assert_eq!(query.game_modes, ["private"]);
    assert_eq!(query.maps, ["stadium_p"]);
    assert_eq!(query.pro, Some(true));
    assert_eq!(
        query.uploader.as_deref(),
        Some("019e5336-5e24-7281-8267-189914aa46b5")
    );
    assert_eq!(
        query.group.as_deref(),
        Some("019e5336-650b-770a-bd81-7d09c6e4afe9")
    );
    assert_eq!(
        query.project.as_deref(),
        Some("019e5336-7351-7839-b952-bfc954274e78")
    );
    assert_eq!(query.review_status.as_deref(), Some("unreviewed"));
    assert_eq!(query.min_confidence, Some(0.7));
    assert_eq!(query.replay_id, Some(replay_id));
    assert_eq!(query.payload_kinds, ["reverse"]);
    assert_eq!(query.payload_setup_rotation_directions, ["left", "right"]);
    assert_eq!(query.player_id.as_deref(), Some("steam:abc123"));
    assert_eq!(
        query.created_after.unwrap().to_rfc3339(),
        "2026-06-01T00:00:00+00:00"
    );
    assert_eq!(
        query.replay_date_after.unwrap().to_rfc3339(),
        "2026-05-01T00:00:00+00:00"
    );
    assert_eq!(
        query.event_created_after.unwrap().to_rfc3339(),
        "2026-04-01T00:00:00+00:00"
    );
    assert_eq!(query.count, Some(1000));
    assert_eq!(query.offset, Some(25));
}

#[test]
fn review_status_accepts_accepted_as_confirmed_alias() {
    assert_eq!(normalize_review_status("accepted").unwrap(), "confirmed");
    assert_eq!(
        normalize_review_status_filter("accepted")
            .unwrap()
            .as_deref(),
        Some("confirmed")
    );
}

#[test]
fn review_status_accepts_bad_candidate() {
    assert_eq!(
        normalize_review_status(" bad_candidate ").unwrap(),
        "bad_candidate"
    );
    assert_eq!(
        normalize_review_status_filter("BAD_CANDIDATE")
            .unwrap()
            .as_deref(),
        Some("bad_candidate")
    );
}

#[test]
fn reviewed_mechanic_normalizes_to_event_type_key() {
    assert_eq!(
        normalize_reviewed_event_type_key("speed_flip").unwrap(),
        "speed_flip"
    );
    assert_eq!(
        normalize_reviewed_event_type_key("mechanic.center").unwrap(),
        "center"
    );
    assert_eq!(
        normalize_reviewed_event_type_key("rotation_role_first_man").unwrap(),
        "rotation_role"
    );
    assert_eq!(
        normalize_reviewed_event_type_key("ball_depth_behind_ball").unwrap(),
        "ball_depth"
    );
    assert_eq!(normalize_reviewed_event_type_key("touch").unwrap(), "touch");
}

#[test]
fn event_type_catalog_is_code_defined_and_canonical() {
    let event_types = code_defined_event_types();
    let event_type = |key: &str| event_types.iter().find(|event_type| event_type.key == key);

    assert_eq!(event_type("center").unwrap().category, "basic");
    assert!(event_type("mechanic.center").is_none());
    assert_eq!(event_type("air_dribble").unwrap().category, "mechanic");
    assert!(event_type("goal_tag_air_dribble_goal").is_none());
    assert_eq!(event_type("dodge").unwrap().category, "basic");
    assert_eq!(event_type("touch").unwrap().category, "other");
    // beaten_to_ball is a first-class subtr-actor event (its own stream, no
    // longer a whiff subtype); it must reach the review catalog so campaigns can
    // label it, mirroring whiff's "other" category.
    assert_eq!(event_type("whiff").unwrap().category, "other");
    assert_eq!(event_type("beaten_to_ball").unwrap().category, "other");
    assert_eq!(event_type("boost_pickup").unwrap().category, "other");
    assert!(event_type("boost_pickup_both").is_none());
    assert_eq!(event_type("rotation_role").unwrap().category, "positioning");
    assert!(event_type("rotation_role_first_man").is_none());
    assert_eq!(event_type("ball_depth").unwrap().category, "positioning");
    assert!(event_type("ball_depth_behind_ball").is_none());
    assert_eq!(event_type("goal").unwrap().category, "core");

    assert!(event_type("timeline").is_none());
    assert!(event_type("mechanics").is_none());
    assert!(event_type("boost_pickups").is_none());
    assert!(event_type("rotation_role_span").is_none());
}

#[test]
fn event_evaluation_options_parse_candidate_run_and_tolerances() {
    let analysis_run_id = Uuid::parse_str("019e5336-5e24-7281-8267-189914aa46b5").unwrap();
    let options = EventEvaluationOptions::from_raw_query(Some(
        "analysis-run-id=019e5336-5e24-7281-8267-189914aa46b5&frame-tolerance=45&time-tolerance-seconds=1.25",
    ))
    .unwrap();

    assert_eq!(options.candidate_analysis_run_id, Some(analysis_run_id));
    assert_eq!(options.frame_tolerance, 45);
    assert_eq!(options.time_tolerance_seconds, 1.25);
}

#[test]
fn event_evaluation_options_reject_negative_tolerances() {
    let error = EventEvaluationOptions::from_raw_query(Some("frame-tolerance=-1")).unwrap_err();
    assert_eq!(error.status, StatusCode::BAD_REQUEST);
    assert!(error.message.contains("frame-tolerance"));

    let error =
        EventEvaluationOptions::from_raw_query(Some("time-tolerance-seconds=-0.1")).unwrap_err();
    assert_eq!(error.status, StatusCode::BAD_REQUEST);
    assert!(error.message.contains("time-tolerance-seconds"));
}

#[test]
fn reviewed_ratio_is_empty_when_denominator_is_zero() {
    assert_eq!(ratio(0, 0), None);
    assert_eq!(ratio(3, 4), Some(0.75));
}

fn url_query_pairs(url: &str) -> Vec<(String, String)> {
    let query = url.split_once('?').map(|(_, query)| query).unwrap_or("");
    url::form_urlencoded::parse(query.as_bytes())
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect()
}

#[test]
fn mechanic_events_query_still_accepts_legacy_mechanic_fields() {
    let query =
        MechanicEventsQuery::from_raw_query(Some("mechanic=wavedash&mechanic=speed_flip")).unwrap();

    assert_eq!(query.mechanic, ["wavedash", "speed_flip"]);
}

#[test]
fn event_type_filters_include_exact_flat_keys() {
    let filters = MechanicEventFilters::from_query(MechanicEventsQuery {
        event_ids: Vec::new(),
        mechanic: vec![
            "touch".to_owned(),
            "speed_flip".to_owned(),
            "mechanic.center".to_owned(),
        ],
        event_category: vec!["event".to_owned()],
        detector: Vec::new(),
        review_status: None,
        min_confidence: None,
        replay_id: None,
        player_id: None,
        count: None,
        offset: None,
        ..MechanicEventsQuery::default()
    })
    .unwrap();

    assert_eq!(filters.event_type_keys(), ["center", "speed_flip", "touch"]);
    assert_eq!(filters.event_categories, ["event"]);
}

#[test]
fn saved_playlist_spec_normalizes_flat_legacy_filters() {
    let spec = normalize_saved_playlist_spec(serde_json::json!({
        "mechanics": ["double_tap"],
        "reviewStatus": "unreviewed",
        "count": 25,
        "offset": 50
    }))
    .unwrap();

    assert_eq!(spec["source"]["kind"], "query");
    assert_eq!(spec["source"]["entity"], "event");
    assert_eq!(
        spec["source"]["filters"]["eventTypes"],
        serde_json::json!(["double_tap"])
    );
    assert_eq!(spec["source"]["filters"]["reviewStatus"], "unreviewed");
    assert_eq!(spec["page"]["limit"], 25);
    assert_eq!(spec["page"]["offset"], 50);
}

#[test]
fn saved_playlist_spec_accepts_generic_query_source() {
    let spec = normalize_saved_playlist_spec(serde_json::json!({
        "source": {
            "kind": "query",
            "entity": "event",
            "filters": {
                "eventTypes": "flick",
                "eventCategories": "touch",
                "minConfidence": 0.75,
                "payloadKind": "reverse",
                "payloadSetupRotationDirections": ["left", "right"]
            }
        },
        "page": {
            "limit": 75
        }
    }))
    .unwrap();

    assert_eq!(spec["source"]["kind"], "query");
    assert_eq!(
        spec["source"]["filters"]["eventTypes"],
        serde_json::json!(["flick"])
    );
    assert_eq!(
        spec["source"]["filters"]["eventCategories"],
        serde_json::json!(["touch"])
    );
    assert_eq!(spec["source"]["filters"]["minConfidence"], 0.75);
    assert_eq!(
        spec["source"]["filters"]["payloadKinds"],
        serde_json::json!(["reverse"])
    );
    assert_eq!(
        spec["source"]["filters"]["payloadSetupRotationDirections"],
        serde_json::json!(["left", "right"])
    );
    assert_eq!(spec["page"]["limit"], 75);
    assert_eq!(spec["page"]["offset"], 0);
}

#[test]
fn saved_playlist_spec_accepts_snapshot_source() {
    let first = Uuid::parse_str("019e5336-5e24-7281-8267-189914aa46b5").unwrap();
    let second = Uuid::parse_str("019e5336-650b-770a-bd81-7d09c6e4afe9").unwrap();
    let spec = normalize_saved_playlist_spec(serde_json::json!({
        "source": {
            "kind": "snapshot",
            "entity": "event",
            "itemIds": [first, second]
        }
    }))
    .unwrap();

    assert_eq!(spec["source"]["kind"], "snapshot");
    assert_eq!(spec["source"]["entity"], "event");
    assert_eq!(
        spec["source"]["itemIds"],
        serde_json::json!([first, second])
    );
    assert_eq!(spec["page"]["limit"], 100);
}

#[test]
fn saved_playlist_spec_rejects_unknown_entities() {
    let error = normalize_saved_playlist_spec(serde_json::json!({
        "source": {
            "kind": "query",
            "entity": "replay",
            "filters": {}
        }
    }))
    .unwrap_err();

    assert_eq!(error.status, StatusCode::BAD_REQUEST);
    assert!(error.message.contains("event"));
}

#[test]
fn review_playlist_exposes_page_metadata() {
    let filters = MechanicEventFilters {
        event_ids: Vec::new(),
        mechanics: Vec::new(),
        event_categories: Vec::new(),
        detectors: Vec::new(),
        review_status: None,
        min_confidence: None,
        replay_id: None,
        count: 50,
        offset: 100,
        ..MechanicEventFilters::default()
    };

    let playlist = build_review_playlist(Vec::new(), "Review".to_owned(), &filters, None);

    assert_eq!(playlist.playback.time_base, "rawReplay");
    assert_eq!(playlist.page.count, 0);
    assert_eq!(playlist.page.limit, 50);
    assert_eq!(playlist.page.offset, 100);
    assert_eq!(
        playlist.page.previous.as_deref(),
        Some("/api/v1/events/review-playlist?count=50&offset=50")
    );
    assert_eq!(playlist.page.next, None);
}

#[test]
fn review_playlist_exposes_next_page_when_page_is_full() {
    let replay_id = Uuid::parse_str("0196f449-e997-7413-af77-28082e6478f0").unwrap();
    let analysis_run_id = Uuid::parse_str("019e5336-650b-770a-bd81-7d09c6e4afe9").unwrap();
    let filters = MechanicEventFilters {
        event_ids: Vec::new(),
        mechanics: vec!["speed_flip".to_owned()],
        event_categories: Vec::new(),
        detectors: Vec::new(),
        review_status: Some("unreviewed".to_owned()),
        min_confidence: None,
        replay_id: None,
        count: 2,
        offset: 4,
        ..MechanicEventFilters::default()
    };
    let events = (0..2)
        .map(|index| MechanicEventResponse {
            id: Uuid::now_v7(),
            replay_id,
            replay_label: None,
            analysis_run_id,
            event_type: "speed_flip".to_owned(),
            event_type_label: "Speed Flip".to_owned(),
            event_category: "event".to_owned(),
            mechanic: "speed_flip".to_owned(),
            detector: "stats_timeline".to_owned(),
            player_id: None,
            player_name: None,
            team: None,
            start_frame: None,
            end_frame: None,
            event_frame: None,
            start_time: Some(index as f64),
            end_time: Some(index as f64 + 1.0),
            event_time: Some(index as f64),
            confidence: None,
            reason: None,
            payload: serde_json::json!({}),
            review_status: None,
            latest_review_id: None,
            tags: Vec::new(),
            created_at: Utc::now(),
        })
        .collect();

    let playlist = build_review_playlist(events, "Review".to_owned(), &filters, None);

    assert_eq!(
        playlist.page.next.as_deref(),
        Some("/api/v1/events/review-playlist?event-type=speed_flip&review-status=unreviewed&count=2&offset=6")
    );
    assert_eq!(
        playlist.page.previous.as_deref(),
        Some("/api/v1/events/review-playlist?event-type=speed_flip&review-status=unreviewed&count=2&offset=2")
    );
}

#[test]
fn review_playlist_items_apply_explicit_preroll_and_postroll() {
    let event_id = Uuid::parse_str("019e5336-5e24-7281-8267-189914aa46b5").unwrap();
    let replay_id = Uuid::parse_str("0196f449-e997-7413-af77-28082e6478f0").unwrap();
    let analysis_run_id = Uuid::parse_str("019e5336-650b-770a-bd81-7d09c6e4afe9").unwrap();
    let item = playlist_item(
        0,
        MechanicEventResponse {
            id: event_id,
            replay_id,
            replay_label: Some("ranked-doubles.replay".to_owned()),
            analysis_run_id,
            event_type: "speed_flip".to_owned(),
            event_type_label: "Speed Flip".to_owned(),
            event_category: "event".to_owned(),
            mechanic: "speed_flip".to_owned(),
            detector: "stats_timeline".to_owned(),
            player_id: Some("steam:abc123".to_owned()),
            player_name: Some("Fast Player".to_owned()),
            team: Some(0),
            start_frame: Some(100),
            end_frame: Some(130),
            event_frame: Some(130),
            start_time: Some(12.5),
            end_time: Some(13.5),
            event_time: Some(13.5),
            confidence: Some(0.84),
            reason: Some("candidate".to_owned()),
            payload: serde_json::json!({ "kind": "speed_flip" }),
            review_status: None,
            latest_review_id: None,
            tags: Vec::new(),
            created_at: Utc::now(),
        },
    );

    assert_eq!(item.start.kind, "time");
    assert_eq!(item.start.value, 8.5);
    assert_eq!(item.end.kind, "time");
    assert_eq!(item.end.value, 16.5);
    assert_eq!(item.label, "Fast Player - Speed Flip review item 1");
    let perspective = item.perspective.as_ref().expect("player perspective");
    assert_eq!(perspective.kind, "player");
    assert_eq!(perspective.player_id.as_deref(), Some("steam:abc123"));
    assert_eq!(perspective.player_name.as_deref(), Some("Fast Player"));
    assert_eq!(perspective.ball_cam, "player");
    assert!(perspective.use_player_camera_settings);
    assert_eq!(item.meta.event_category, "mechanic");
    assert_eq!(item.meta.player_name.as_deref(), Some("Fast Player"));
    assert_eq!(item.meta.clip.start_time, 8.5);
    assert_eq!(item.meta.clip.end_time, 16.5);
    assert_eq!(item.meta.clip.preroll_seconds, 4.0);
    assert_eq!(item.meta.clip.postroll_seconds, 3.0);
    assert_eq!(item.meta.target.start_time, Some(12.5));
    assert_eq!(item.meta.target.end_time, Some(13.5));
}

#[test]
fn review_playlist_items_fall_back_to_time_bounds_without_frames() {
    let event_id = Uuid::parse_str("019e5336-5e24-7281-8267-189914aa46b5").unwrap();
    let replay_id = Uuid::parse_str("0196f449-e997-7413-af77-28082e6478f0").unwrap();
    let analysis_run_id = Uuid::parse_str("019e5336-650b-770a-bd81-7d09c6e4afe9").unwrap();
    let item = playlist_item(
        0,
        MechanicEventResponse {
            id: event_id,
            replay_id,
            replay_label: None,
            analysis_run_id,
            event_type: "speed_flip".to_owned(),
            event_type_label: "Speed Flip".to_owned(),
            event_category: "event".to_owned(),
            mechanic: "speed_flip".to_owned(),
            detector: "stats_timeline".to_owned(),
            player_id: Some("steam:abc123".to_owned()),
            player_name: None,
            team: Some(0),
            start_frame: None,
            end_frame: None,
            event_frame: None,
            start_time: Some(12.5),
            end_time: Some(13.5),
            event_time: Some(13.5),
            confidence: Some(0.84),
            reason: Some("candidate".to_owned()),
            payload: serde_json::json!({ "kind": "speed_flip" }),
            review_status: None,
            latest_review_id: None,
            tags: Vec::new(),
            created_at: Utc::now(),
        },
    );

    assert_eq!(item.start.kind, "time");
    assert_eq!(item.start.value, 8.5);
    assert_eq!(item.end.kind, "time");
    assert_eq!(item.end.value, 16.5);
    assert_eq!(item.label, "Speed Flip review item 1");
    let perspective = item.perspective.as_ref().expect("player perspective");
    assert_eq!(perspective.player_id.as_deref(), Some("steam:abc123"));
    assert_eq!(perspective.player_name, None);
    assert_eq!(item.meta.target.kind, "event");
}

#[test]
fn review_playlist_items_support_non_mechanic_events() {
    let event_id = Uuid::parse_str("019e5336-5e24-7281-8267-189914aa46b5").unwrap();
    let replay_id = Uuid::parse_str("0196f449-e997-7413-af77-28082e6478f0").unwrap();
    let analysis_run_id = Uuid::parse_str("019e5336-650b-770a-bd81-7d09c6e4afe9").unwrap();
    let item = playlist_item(
        0,
        MechanicEventResponse {
            id: event_id,
            replay_id,
            replay_label: None,
            analysis_run_id,
            event_type: "touch".to_owned(),
            event_type_label: "Ball Touch".to_owned(),
            event_category: "event".to_owned(),
            mechanic: "touch".to_owned(),
            detector: "subtr-actor:stats-timeline".to_owned(),
            player_id: Some("steam:abc123".to_owned()),
            player_name: Some("Toucher".to_owned()),
            team: Some(1),
            start_frame: Some(120),
            end_frame: Some(120),
            event_frame: Some(120),
            start_time: Some(2.0),
            end_time: Some(2.0),
            event_time: Some(2.0),
            confidence: None,
            reason: None,
            payload: serde_json::json!({ "player": { "type": "steam", "value": 123 } }),
            review_status: None,
            latest_review_id: None,
            tags: Vec::new(),
            created_at: Utc::now(),
        },
    );

    assert_eq!(item.label, "Toucher - Ball Touch review item 1");
    assert_eq!(item.meta.event_type, "touch");
    assert_eq!(item.meta.event_type_label, "Ball Touch");
    assert_eq!(item.meta.event_category, "other");
    assert_eq!(item.meta.mechanic, "touch");
    assert_eq!(item.meta.mechanic_label, "Ball Touch");
    assert_eq!(item.meta.team.as_deref(), Some("orange"));
}

#[test]
fn stale_event_categories_are_canonicalized_by_event_type_key() {
    assert_eq!(canonical_event_type_key("mechanic.center"), "center");
    assert_eq!(
        canonical_event_type_category("speed_flip", "event"),
        "mechanic"
    );
    assert_eq!(
        canonical_event_type_category("goal_context", "core"),
        "context"
    );
    assert_eq!(
        canonical_event_type_category("core_player_scoreboard", "core"),
        "context"
    );
    assert_eq!(canonical_event_type_category("whiff", "mechanic"), "other");
    assert_eq!(
        canonical_event_type_category("boost_ledger_collected", "event"),
        "boost"
    );
    assert_eq!(
        canonical_event_type_category("rotation_role", "event"),
        "positioning"
    );
    assert_eq!(
        canonical_event_type_category("rotation_role_first_man", "event"),
        "positioning"
    );
    assert_eq!(canonical_event_type_category("touch", "event"), "other");
    assert_eq!(
        canonical_event_type_category("touch_ball_movement", "contact"),
        "other"
    );
    assert_eq!(
        canonical_event_type_category("controlled_play", "event"),
        "other"
    );
}

fn missed_event_review_request() -> CreateMissedEventReviewRequest {
    CreateMissedEventReviewRequest {
        replay_id: Uuid::parse_str("0196f449-e997-7413-af77-28082e6478f0").unwrap(),
        reviewed_mechanic: "flick".to_owned(),
        reviewed_subject_kind: Some("player".to_owned()),
        reviewed_subject_id: Some("steam:76561198298819443".to_owned()),
        reviewed_event_frame: 1187,
        reviewed_start_frame: Some(1182),
        reviewed_end_frame: Some(1190),
        reviewed_event_time: Some(52.89),
        confidence: Some(1.0),
        notes: Some("clear flick the engine missed".to_owned()),
        status: None,
        context: Some(serde_json::json!({ "ball": [-784.0, -3182.0, 204.0] })),
    }
}

#[test]
fn missed_event_review_validates_a_well_formed_request() {
    assert!(validate_missed_event_review_request(&missed_event_review_request()).is_ok());
}

#[test]
fn missed_event_review_rejects_unknown_subject_kind() {
    let mut request = missed_event_review_request();
    request.reviewed_subject_kind = Some("car".to_owned());
    assert!(validate_missed_event_review_request(&request).is_err());
}

#[test]
fn missed_event_review_rejects_event_frame_outside_span() {
    let mut request = missed_event_review_request();
    request.reviewed_event_frame = 2000;
    assert!(validate_missed_event_review_request(&request).is_err());
}

#[test]
fn missed_event_review_rejects_out_of_range_confidence() {
    let mut request = missed_event_review_request();
    request.confidence = Some(1.5);
    assert!(validate_missed_event_review_request(&request).is_err());
}

#[test]
fn missed_event_snapshot_records_source_subject_and_frames() {
    let request = missed_event_review_request();
    let reviewer = Uuid::parse_str("019e5336-5e24-7281-8267-189914aa46b5").unwrap();
    let snapshot = build_missed_event_snapshot(&request, "flick", "confirmed", reviewer);

    assert_eq!(
        snapshot["source"].as_str(),
        Some(MISSED_EVENT_REVIEW_SOURCE)
    );
    assert_eq!(snapshot["authored"].as_bool(), Some(true));
    assert_eq!(snapshot["eventType"]["key"].as_str(), Some("flick"));
    assert_eq!(snapshot["primarySubject"]["kind"].as_str(), Some("player"));
    assert_eq!(snapshot["frames"]["event"].as_i64(), Some(1187));
    assert_eq!(snapshot["frames"]["start"].as_i64(), Some(1182));
    assert_eq!(snapshot["times"]["event"].as_f64(), Some(52.89));
    assert!(snapshot["context"].is_object());
}

#[test]
fn mechanic_timeline_kinds_cover_all_existing_and_registered_mechanics() {
    for expected in [
        "air_dribble",
        "ball_carry",
        "ceiling_shot",
        "double_tap",
        "flick",
        "flip_reset",
        "half_flip",
        "half_volley",
        "musty_flick",
        "one_timer",
        "pass",
        "pinch",
        "speed_flip",
        "wall_aerial",
        "wall_aerial_shot",
        "wavedash",
    ] {
        assert_eq!(
            mechanic_timeline_kind(expected).as_deref(),
            Some(expected),
            "expected `{expected}` to be a mechanic timeline kind"
        );
    }

    for definition in subtr_actor::all_event_definitions() {
        if !definition.hidden_from_review
            && definition.category == subtr_actor::EventCategory::Mechanic
        {
            assert_eq!(
                mechanic_timeline_kind(definition.id).as_deref(),
                Some(definition.id),
                "registered mechanic `{}` should map to a mechanic timeline kind",
                definition.id
            );
        } else if definition.id != "pass" {
            assert_eq!(
                mechanic_timeline_kind(definition.id),
                None,
                "non-mechanic definition `{}` ({:?}) should not leak into mechanic timeline kinds",
                definition.id,
                definition.category
            );
        }
    }

    for rejected in [
        "touch",
        "goal",
        "whiff",
        "beaten_to_ball",
        "boost_pickup",
        "rotation_role",
        "ball_depth",
        "goal_context",
        "goal_tag_air_dribble_goal",
        "unknown_event",
    ] {
        assert_eq!(
            mechanic_timeline_kind(rejected),
            None,
            "`{rejected}` should not be treated as a mechanic timeline kind"
        );
    }
}

#[test]
fn replay_set_filters_are_reused_for_mechanic_event_queries() {
    let group_id = Uuid::parse_str("019e5336-650b-770a-bd81-7d09c6e4afe9").unwrap();
    let query = MechanicEventsQuery::from_raw_query(Some(
        "q=RLCS&game-type=ranked&game-type=all&team-size=2v2&team-size=3&team-size=all&playlist=ranked-doubles&game-mode=private&map=stadium_p&pro=true&group=019e5336-650b-770a-bd81-7d09c6e4afe9&created-after=2026-06-01T00%3A00%3A00Z&replay-date-before=2026-06-02T00%3A00%3A00Z",
    ))
    .unwrap();
    let filters = MechanicEventFilters::from_query(query).unwrap();

    assert_eq!(filters.replay_set.game_types, ["ranked"]);
    assert_eq!(filters.replay_set.team_sizes, [2, 3]);
    assert_eq!(filters.replay_set.playlists, ["private", "ranked-doubles"]);
    assert_eq!(filters.replay_set.maps, ["stadium_p"]);
    assert_eq!(filters.replay_set.pro, Some(true));
    assert_eq!(filters.replay_set.group_id, Some(group_id));
    assert!(filters.replay_set.include_incomplete_games);

    let builder = find_mechanic_events_query(&filters, MechanicEventVisibility::Public);
    let sql = builder.sql();

    assert!(sql.contains("replay.replay_game_type = ANY("));
    assert!(sql.contains("stats_mode_team_counts"));
    assert!(sql.contains("WITH RECURSIVE group_subtree"));
    assert!(sql.contains("replay.has_pro_player"));
    assert!(sql.contains("replay.map_code = ANY("));
    assert!(sql.contains("replay.playlist = ANY("));
    assert!(
        !sql.contains("exclude_from_aggregates"),
        "event review queries must not drop incomplete games, got: {sql}"
    );
}

#[test]
fn replay_set_filter_validation_errors_propagate_as_bad_request() {
    let bad_game_type = MechanicEventFilters::from_query(MechanicEventsQuery {
        game_types: vec!["bogus".to_owned()],
        ..MechanicEventsQuery::default()
    })
    .unwrap_err();
    assert_eq!(bad_game_type.status, StatusCode::BAD_REQUEST);
    assert!(bad_game_type.message.contains("game-type"));

    let bad_team_size = MechanicEventFilters::from_query(MechanicEventsQuery {
        team_sizes: vec!["9v9".to_owned()],
        ..MechanicEventsQuery::default()
    })
    .unwrap_err();
    assert_eq!(bad_team_size.status, StatusCode::BAD_REQUEST);
    assert!(bad_team_size.message.contains("team-size"));
}
