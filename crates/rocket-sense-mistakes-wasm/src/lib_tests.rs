use super::*;
use rocket_sense_mistakes::Marker;
use serde_json::{json, Map, Value};

fn sample_raw_replay() -> RawReplayData {
    // Minimal synthetic replay with two players (one Blue, one Orange) and
    // monotonically increasing metadata frames starting at a non-zero offset.
    let mut metadata_frames = Vec::new();
    let mut ball_frames = Vec::new();
    let mut p0_frames = Vec::new();
    let mut p1_frames = Vec::new();

    for i in 0..120 {
        let t = 10.0 + (i as f64) * 0.1;
        metadata_frames.push(json!({ "time": t }));
        ball_frames.push(json!({
            "Data": {
                "rigid_body": {
                    "sleeping": false,
                    "location": { "x": 0.0, "y": 0.0, "z": 93.0 },
                    "rotation": { "x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0 }
                }
            }
        }));
        p0_frames.push(json!({
            "Data": {
                "rigid_body": {
                    "sleeping": false,
                    "location": { "x": -1000.0, "y": -2000.0, "z": 17.0 },
                    "rotation": { "x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0 }
                },
                "boost_amount": 85.0,
                "player_name": "Alice",
                "is_team_0": true
            }
        }));
        p1_frames.push(json!({
            "Data": {
                "rigid_body": {
                    "sleeping": false,
                    "location": { "x": 1000.0, "y": 2000.0, "z": 17.0 },
                    "rotation": { "x": 0.0, "y": 0.0, "z": 1.0, "w": 0.0 }
                },
                "boost_amount": 170.0,
                "player_name": "Bob",
                "is_team_0": false
            }
        }));
    }

    let raw_json = json!({
        "frame_data": {
            "ball_data": { "frames": ball_frames },
            "players": [
                [{ "Steam": 76561198000000001u64 }, { "frames": p0_frames }],
                [{ "PlayStation": { "online_id": "bob-psn" } }, { "frames": p1_frames }]
            ],
            "metadata_frames": metadata_frames
        },
        "meta": {
            "team_zero": [
                { "remote_id": { "Steam": 76561198000000001u64 }, "name": "Alice" }
            ],
            "team_one": [
                { "remote_id": { "PlayStation": { "online_id": "bob-psn" } }, "name": "Bob" }
            ]
        },
        "demolish_infos": [],
        "boost_pad_events": [],
        "boost_pads": [],
        "goal_events": [],
        "replay_tick_marks": []
    });

    serde_json::from_value(raw_json).expect("synthetic RawReplayData should deserialize")
}

#[test]
fn frame_index_at_time_matches_binary_search_semantics() {
    let empty: &[f64] = &[];
    assert_eq!(frame_index_at_time_slice(empty, 0.0), None);

    // Non-zero first-frame offset (10.0s), step 0.5s.
    let times = [10.0, 10.5, 11.0, 11.5];
    assert_eq!(frame_index_at_time_slice(&times, -0.01), None);
    assert_eq!(frame_index_at_time_slice(&times, 0.0), Some(0));
    assert_eq!(frame_index_at_time_slice(&times, 0.49), Some(0));
    assert_eq!(frame_index_at_time_slice(&times, 0.5), Some(1));
    assert_eq!(frame_index_at_time_slice(&times, 1.25), Some(2));
    assert_eq!(frame_index_at_time_slice(&times, 1.5), Some(3));
    assert_eq!(frame_index_at_time_slice(&times, 99.0), Some(3));
    assert_eq!(frame_index_at_time_slice(&times, f64::NAN), None);
}

#[test]
fn indexed_marker_matches_marker_schema_plus_frame_indices() {
    let mut evidence = Map::new();
    evidence.insert("mean_dist_to_ball".to_owned(), json!(0.42));

    let full_marker = Marker {
        kind: "too_far_from_play",
        time: 1.0,
        t_start: 0.5,
        t_end: 1.5,
        player_idx: 0,
        player: "Alice".to_owned(),
        with_player: Some("Bob".to_owned()),
        severity: 0.75,
        score: 0.88,
        model_keep_threshold: Some(0.5),
        features: vec![0.1, 0.2],
        features_version: 1,
        evidence: Some(evidence),
    };
    let times = [10.0, 10.5, 11.0, 11.5];

    let mut expected = serde_json::to_value(&full_marker).expect("Marker should serialize");
    let expected_obj = expected.as_object_mut().expect("Marker JSON is an object");
    expected_obj.insert("start_frame".to_owned(), json!(1));
    expected_obj.insert("end_frame".to_owned(), json!(3));
    expected_obj.insert("event_frame".to_owned(), json!(2));

    let actual = serde_json::to_value(IndexedMarker::from_marker(full_marker, &times))
        .expect("IndexedMarker should serialize");
    assert_eq!(actual, expected);

    // Optional marker fields stay omitted when None, while unresolved frame
    // indices serialize explicitly as null.
    let sparse_marker = Marker {
        kind: "poor_landing",
        time: -1.0,
        t_start: -2.0,
        t_end: 0.0,
        player_idx: 1,
        player: "Bob".to_owned(),
        with_player: None,
        severity: 0.6,
        score: 0.6,
        model_keep_threshold: None,
        features: vec![0.3],
        features_version: 1,
        evidence: None,
    };
    let sparse_actual = serde_json::to_value(IndexedMarker::from_marker(sparse_marker, &times))
        .expect("sparse IndexedMarker should serialize");
    let obj = sparse_actual
        .as_object()
        .expect("sparse IndexedMarker JSON is an object");
    assert!(!obj.contains_key("with_player"));
    assert!(!obj.contains_key("model_keep_threshold"));
    assert!(!obj.contains_key("evidence"));
    assert_eq!(obj.get("start_frame"), Some(&Value::Null));
    assert_eq!(obj.get("event_frame"), Some(&Value::Null));
    assert_eq!(obj.get("end_frame"), Some(&json!(0)));
}

#[test]
fn parsed_replay_view_batch_matches_single_player_and_lists_players() {
    let raw = sample_raw_replay();
    let parsed = ParsedReplayView::from_raw(&raw);

    let players = parsed.focus_players();
    assert_eq!(players.len(), 2);
    assert_eq!(players[0].key, "steam:76561198000000001");
    assert_eq!(players[0].name, "Alice");
    assert!(players[0].is_team_zero);
    assert_eq!(players[1].key, "ps4:bob-psn");
    assert_eq!(players[1].name, "Bob");
    assert!(!players[1].is_team_zero);

    assert_eq!(parsed.frame_index_at_time(0.0), Some(0));
    assert_eq!(parsed.frame_index_at_time(1.0), Some(10));

    let profile = DetectorProfile::resolve(None);
    let models = ModelSet::default();
    let batch = parsed.detect_all_response(&profile, &models);
    let batch_json = serde_json::to_value(&batch).expect("batch response should serialize");

    assert_eq!(
        batch_json["detector_version"],
        json!(rocket_sense_mistakes::DETECTOR_VERSION)
    );
    assert_eq!(
        batch_json["features_version"],
        json!(rocket_sense_mistakes::kinds::FEATURE_SCHEMA_VERSION)
    );
    assert_eq!(batch_json["model_count"], json!(0));

    let batch_players = batch_json["players"]
        .as_array()
        .expect("players should be an array");
    assert_eq!(batch_players.len(), 2);
    assert_eq!(
        batch_players[0]["player_key"],
        json!("steam:76561198000000001")
    );
    assert_eq!(batch_players[0]["player_name"], json!("Alice"));
    assert_eq!(batch_players[0]["team"], json!(0));
    assert_eq!(batch_players[1]["player_key"], json!("ps4:bob-psn"));
    assert_eq!(batch_players[1]["player_name"], json!("Bob"));
    assert_eq!(batch_players[1]["team"], json!(1));

    for (idx, focus) in players.iter().enumerate() {
        let single = parsed
            .detect_player_response(focus.key, &profile, &models)
            .expect("single-player detection should succeed");
        assert_eq!(single.focus_player_idx, idx);
        assert_eq!(single.focus_player_key, focus.key);
        assert_eq!(single.focus_player_name, focus.name);
        let expected_markers: Vec<Value> = single
            .markers
            .into_iter()
            .map(|m| {
                serde_json::to_value(IndexedMarker::from_marker(m, &parsed.frame_times))
                    .expect("marker should serialize")
            })
            .collect();
        assert_eq!(
            batch_players[idx]["markers"],
            Value::Array(expected_markers)
        );
    }

    assert!(parsed
        .detect_player_response("nonexistent:player", &profile, &models)
        .is_err());
}
