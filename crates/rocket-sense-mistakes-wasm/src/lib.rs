//! WebAssembly bindings for the mistake-detection pipeline.
//!
//! The browser reprocess worker parses replays with `@rlrml/subtr-actor`
//! (`get_replay_frames_data`). These bindings consume that parsed object and
//! run the 15 heuristic detectors (for one focus player or all players in a
//! single pass) before the completed analysis scaffold is uploaded.

use rocket_sense_mistakes::model::ModelSet;
use rocket_sense_mistakes::pipeline::{predict_mistakes, resolve_focus_idx};
use rocket_sense_mistakes::profile::DetectorProfile;
use rocket_sense_mistakes::subtr_adapter::{
    player_track_keys, replay_view_from_raw, RawReplayData,
};
use rocket_sense_mistakes::view::{ReplayView, Team};
use serde::Serialize;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
pub fn main() {
    console_error_panic_hook::set_once();
}

#[derive(Serialize)]
struct FocusPlayer<'a> {
    key: &'a str,
    name: &'a str,
    is_team_zero: bool,
}

#[derive(Serialize)]
struct DetectResponse<'a> {
    detector_version: &'static str,
    features_version: u32,
    focus_player_idx: usize,
    focus_player_key: &'a str,
    focus_player_name: &'a str,
    /// How many kinds were gated by a reranker model in this run (0 = pure
    /// heuristic path).
    model_count: usize,
    markers: Vec<rocket_sense_mistakes::Marker>,
}

/// Marker payload enriched with resolved metadata frame indices for the
/// uploaded analysis scaffold (`build_eager_mistake_events_from_json`).
#[derive(Serialize)]
struct IndexedMarker {
    kind: &'static str,
    time: f64,
    t_start: f64,
    t_end: f64,
    player_idx: usize,
    player: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    with_player: Option<String>,
    severity: f64,
    score: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    model_keep_threshold: Option<f64>,
    features: Vec<f64>,
    features_version: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    evidence: Option<serde_json::Map<String, serde_json::Value>>,
    start_frame: Option<i32>,
    end_frame: Option<i32>,
    event_frame: Option<i32>,
}

impl IndexedMarker {
    fn from_marker(marker: rocket_sense_mistakes::Marker, frame_times: &[f64]) -> Self {
        let start_frame = frame_index_at_time_slice(frame_times, marker.t_start);
        let end_frame = frame_index_at_time_slice(frame_times, marker.t_end);
        let event_frame = frame_index_at_time_slice(frame_times, marker.time);
        let rocket_sense_mistakes::Marker {
            kind,
            time,
            t_start,
            t_end,
            player_idx,
            player,
            with_player,
            severity,
            score,
            model_keep_threshold,
            features,
            features_version,
            evidence,
        } = marker;
        IndexedMarker {
            kind,
            time,
            t_start,
            t_end,
            player_idx,
            player,
            with_player,
            severity,
            score,
            model_keep_threshold,
            features,
            features_version,
            evidence,
            start_frame,
            end_frame,
            event_frame,
        }
    }
}

#[derive(Serialize)]
struct BatchPlayerMistakes<'a> {
    player_key: &'a str,
    player_name: &'a str,
    team: u8,
    markers: Vec<IndexedMarker>,
}

#[derive(Serialize)]
struct BatchDetectResponse<'a> {
    detector_version: &'static str,
    features_version: u32,
    model_count: usize,
    players: Vec<BatchPlayerMistakes<'a>>,
}

/// The loaded reranker models (`mistake_models.json`). Parse once, then pass
/// to every [`detect_mistakes_with_models`] / [`detect_all_players_with_models`]
/// call — the artifact is several MB of JSON and re-parsing it per focus change
/// or reprocess job would be wasted work.
#[wasm_bindgen]
pub struct MistakeModels {
    inner: ModelSet,
}

#[wasm_bindgen]
impl MistakeModels {
    /// Parse a `mistake_models.json` artifact document. Throws when the
    /// document is invalid or its `schema_version` doesn't match this
    /// detector build (a stale artifact must fail loudly, not score
    /// garbage); per-kind blobs that fail to parse are skipped like the
    /// Python loader.
    #[wasm_bindgen(constructor)]
    pub fn new(artifact_json: &str) -> Result<MistakeModels, JsValue> {
        let inner = ModelSet::from_json_str(artifact_json)
            .map_err(|e| JsValue::from_str(&format!("failed to load mistake models: {e}")))?;
        Ok(MistakeModels { inner })
    }

    /// Number of kinds with a loaded model.
    #[wasm_bindgen(getter)]
    pub fn model_count(&self) -> usize {
        self.inner.len()
    }
}

/// A parsed replay view built once from `@rlrml/subtr-actor`'s
/// `get_replay_frames_data` output.
///
/// Deserializing `raw_replay_data` across the JS→WASM boundary and constructing
/// `ReplayView` dominates per-player calls. Holding a `ParsedReplayView` lets a
/// caller list players, resolve frame indices, and detect mistakes for one or
/// all players without paying that cost more than once.
#[wasm_bindgen]
pub struct ParsedReplayView {
    view: ReplayView,
    track_keys: Vec<String>,
    frame_times: Vec<f64>,
}

impl ParsedReplayView {
    pub(crate) fn from_raw(raw: &RawReplayData) -> Self {
        let view = replay_view_from_raw(raw);
        let track_keys = player_track_keys(raw);
        let frame_times = raw
            .frame_data
            .metadata_frames
            .iter()
            .map(|frame| frame.time)
            .collect();
        ParsedReplayView {
            view,
            track_keys,
            frame_times,
        }
    }

    fn focus_players(&self) -> Vec<FocusPlayer<'_>> {
        self.view
            .players
            .iter()
            .zip(&self.track_keys)
            .map(|(player, key)| FocusPlayer {
                key: key.as_str(),
                name: player.name.as_str(),
                is_team_zero: matches!(player.team, Team::Blue),
            })
            .collect()
    }

    fn resolve_focus(&self, focus_player: &str) -> Option<usize> {
        // Exact track-id match first (stable identity), then the Python
        // name-resolution fallback.
        let focus_lower = focus_player.trim().to_lowercase();
        self.track_keys
            .iter()
            .position(|key| *key == focus_lower)
            .or_else(|| resolve_focus_idx(&self.view, focus_player))
    }

    fn detect_player_response(
        &self,
        focus_player: &str,
        profile: &DetectorProfile,
        models: &ModelSet,
    ) -> Result<DetectResponse<'_>, String> {
        let focus_idx = self
            .resolve_focus(focus_player)
            .ok_or_else(|| format!("focus player not found: {focus_player}"))?;
        let markers = predict_mistakes(&self.view, focus_idx, profile, models);
        Ok(DetectResponse {
            detector_version: rocket_sense_mistakes::DETECTOR_VERSION,
            features_version: rocket_sense_mistakes::kinds::FEATURE_SCHEMA_VERSION,
            focus_player_idx: focus_idx,
            model_count: models.len(),
            focus_player_key: self
                .track_keys
                .get(focus_idx)
                .map(String::as_str)
                .unwrap_or_default(),
            focus_player_name: &self.view.players[focus_idx].name,
            markers,
        })
    }

    fn detect_all_response(
        &self,
        profile: &DetectorProfile,
        models: &ModelSet,
    ) -> BatchDetectResponse<'_> {
        let players = self
            .view
            .players
            .iter()
            .zip(&self.track_keys)
            .enumerate()
            .map(|(focus_idx, (player, key))| {
                let markers = predict_mistakes(&self.view, focus_idx, profile, models)
                    .into_iter()
                    .map(|marker| IndexedMarker::from_marker(marker, &self.frame_times))
                    .collect();
                BatchPlayerMistakes {
                    player_key: key.as_str(),
                    player_name: player.name.as_str(),
                    team: match player.team {
                        Team::Blue => 0,
                        Team::Orange => 1,
                    },
                    markers,
                }
            })
            .collect();
        BatchDetectResponse {
            detector_version: rocket_sense_mistakes::DETECTOR_VERSION,
            features_version: rocket_sense_mistakes::kinds::FEATURE_SCHEMA_VERSION,
            model_count: models.len(),
            players,
        }
    }
}

#[wasm_bindgen]
impl ParsedReplayView {
    /// Deserialize `raw_replay_data` and construct the detector `ReplayView`,
    /// player track keys, and frame-time index once.
    #[wasm_bindgen(constructor)]
    pub fn new(raw_replay_data: JsValue) -> Result<ParsedReplayView, JsValue> {
        let raw: RawReplayData = serde_wasm_bindgen::from_value(raw_replay_data)
            .map_err(|e| JsValue::from_str(&format!("failed to read replay frame data: {e}")))?;
        Ok(Self::from_raw(&raw))
    }

    /// List the player identities the detector can focus on, in view order:
    /// `[{ key, name, is_team_zero }]`.
    pub fn list_players(&self) -> Result<JsValue, JsValue> {
        serialize_js(&self.focus_players(), "players")
    }

    /// Resolve a player-clock timestamp (seconds since the first frame) to the
    /// last metadata frame index at or before that time, matching the server's
    /// `mistake_frame_index`.
    pub fn frame_index_at_time(&self, replay_time: f64) -> Option<i32> {
        frame_index_at_time_slice(&self.frame_times, replay_time)
    }

    /// Run pure-heuristic mistake detection for one focus player.
    pub fn detect_for_player(
        &self,
        focus_player: &str,
        profile_config: JsValue,
    ) -> Result<JsValue, JsValue> {
        let profile = resolve_profile_config(profile_config)?;
        let response = self
            .detect_player_response(focus_player, &profile, &ModelSet::default())
            .map_err(|e| JsValue::from_str(&e))?;
        serialize_js(&response, "markers")
    }

    /// Run model-gated mistake detection for one focus player.
    pub fn detect_for_player_with_models(
        &self,
        focus_player: &str,
        profile_config: JsValue,
        models: &MistakeModels,
    ) -> Result<JsValue, JsValue> {
        let profile = resolve_profile_config(profile_config)?;
        let response = self
            .detect_player_response(focus_player, &profile, &models.inner)
            .map_err(|e| JsValue::from_str(&e))?;
        serialize_js(&response, "markers")
    }

    /// Run pure-heuristic mistake detection for every player in the replay,
    /// returning the scaffold `mistakes` block with resolved frame indices.
    pub fn detect_all(&self, profile_config: JsValue) -> Result<JsValue, JsValue> {
        let profile = resolve_profile_config(profile_config)?;
        let response = self.detect_all_response(&profile, &ModelSet::default());
        serialize_js(&response, "batch markers")
    }

    /// Run model-gated mistake detection for every player in the replay,
    /// returning the scaffold `mistakes` block with resolved frame indices.
    pub fn detect_all_with_models(
        &self,
        profile_config: JsValue,
        models: &MistakeModels,
    ) -> Result<JsValue, JsValue> {
        let profile = resolve_profile_config(profile_config)?;
        let response = self.detect_all_response(&profile, &models.inner);
        serialize_js(&response, "batch markers")
    }
}

fn frame_index_at_time_slice(frame_times: &[f64], replay_time: f64) -> Option<i32> {
    let time_offset = *frame_times.first()?;
    let absolute_time = time_offset + replay_time;
    frame_times
        .partition_point(|&time| time <= absolute_time)
        .checked_sub(1)
        .and_then(|index| i32::try_from(index).ok())
}

fn resolve_profile_config(profile_config: JsValue) -> Result<DetectorProfile, JsValue> {
    let profile_value: Option<serde_json::Value> =
        if profile_config.is_undefined() || profile_config.is_null() {
            None
        } else {
            Some(serde_wasm_bindgen::from_value(profile_config).map_err(|e| {
                JsValue::from_str(&format!("failed to read detector profile config: {e}"))
            })?)
        };
    Ok(DetectorProfile::resolve(profile_value.as_ref()))
}

fn serialize_js<T: Serialize>(value: &T, context: &str) -> Result<JsValue, JsValue> {
    let serializer = serde_wasm_bindgen::Serializer::json_compatible();
    value
        .serialize(&serializer)
        .map_err(|e| JsValue::from_str(&format!("failed to serialize {context}: {e}")))
}

/// Run mistake detection over a parsed replay for one focus player.
///
/// * `raw_replay_data` — the raw frames object returned by
///   `@rlrml/subtr-actor`'s `get_replay_frames_data` (the `raw` field of
///   `@rlrml/player`'s `loadReplay` result).
/// * `focus_player` — a player track id (`platform:id`, as used by
///   `ReplayPlayerTrack.id`) or a display name; ids are tried first.
/// * `profile_config` — optional detector-profile overrides (JSON object
///   mirroring the Python `profile_config`), or undefined for defaults.
///
/// Runs the pure heuristic path (`score == severity`). To gate with the
/// reranker, use [`detect_mistakes_with_models`] — one function per case
/// because wasm-bindgen cannot express `Option<&MistakeModels>` for exported
/// types, and taking `MistakeModels` by value would consume the caller's
/// cached handle.
///
/// Returns `{ detector_version, features_version, focus_player_idx,
/// focus_player_key, focus_player_name, model_count, markers: [...] }` where
/// each marker is `{ kind, time, t_start, t_end, player_idx, player,
/// with_player?, severity, score, model_keep_threshold?, features,
/// features_version, evidence? }` with times in the player clock (seconds,
/// first frame = 0).
#[wasm_bindgen]
pub fn detect_mistakes(
    raw_replay_data: JsValue,
    focus_player: &str,
    profile_config: JsValue,
) -> Result<JsValue, JsValue> {
    let parsed = ParsedReplayView::new(raw_replay_data)?;
    parsed.detect_for_player(focus_player, profile_config)
}

/// [`detect_mistakes`], with per-kind model scores gated by each model's
/// `keep_threshold`. Kinds without a model in `models` fall back to the
/// heuristic path; surviving model-gated markers carry
/// `model_keep_threshold` and `score` is the model's predicted probability
/// rather than the severity.
#[wasm_bindgen]
pub fn detect_mistakes_with_models(
    raw_replay_data: JsValue,
    focus_player: &str,
    profile_config: JsValue,
    models: &MistakeModels,
) -> Result<JsValue, JsValue> {
    let parsed = ParsedReplayView::new(raw_replay_data)?;
    parsed.detect_for_player_with_models(focus_player, profile_config, models)
}

/// Run pure-heuristic mistake detection for every player in one pass over
/// `raw_replay_data`, returning `{ detector_version, features_version,
/// model_count, players: [{ player_key, player_name, team, markers }] }` where
/// each marker includes `start_frame`, `end_frame`, and `event_frame`.
#[wasm_bindgen]
pub fn detect_all_players(
    raw_replay_data: JsValue,
    profile_config: JsValue,
) -> Result<JsValue, JsValue> {
    let parsed = ParsedReplayView::new(raw_replay_data)?;
    parsed.detect_all(profile_config)
}

/// [`detect_all_players`], with per-kind model scores gated by each model's
/// `keep_threshold`. Deserializes `raw_replay_data` and builds `ReplayView`
/// once for all players.
#[wasm_bindgen]
pub fn detect_all_players_with_models(
    raw_replay_data: JsValue,
    profile_config: JsValue,
    models: &MistakeModels,
) -> Result<JsValue, JsValue> {
    let parsed = ParsedReplayView::new(raw_replay_data)?;
    parsed.detect_all_with_models(profile_config, models)
}

/// List the player identities the detector can focus on, in view order:
/// `[{ key, name, is_team_zero }]`.
#[wasm_bindgen]
pub fn list_focus_players(raw_replay_data: JsValue) -> Result<JsValue, JsValue> {
    let parsed = ParsedReplayView::new(raw_replay_data)?;
    parsed.list_players()
}

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
