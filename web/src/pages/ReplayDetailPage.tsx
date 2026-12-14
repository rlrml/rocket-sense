import { Cpu, Play, RefreshCw, Trash2 } from "lucide-react";
import { Suspense, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  addReplayShare,
  deleteReplay,
  getPlayerMovementSummary,
  getPlayerPositioningSummary,
  getReplay,
  getReplayStatAggregates,
  listReplayEvents,
  listReplayShares,
  removeReplayShare,
  reprocessReplay,
  reprocessReplayClient,
  setReplayVisibility,
} from "../api";
import { subtrActorPlayerUrl } from "../playerLink";
import { PrivacyPanel } from "../PrivacyControls";
import { LocalReprocessProgressBar } from "../reprocessProgress";
import {
  completedStatGroups,
  eventTypesForGroup,
  statGroupById,
  type StatGroup,
} from "../stats/registry";
import type { LocalReprocessProgress } from "../stats/replayModel";
import type {
  MechanicEventResponse,
  ReplayPlayerMovementSummary,
  ReplayPlayerPositioningSummary,
  ReplayResponse,
  StatAggregateSetResponse,
} from "../types";
import {
  ApiNotice,
  EventRows,
  Metric,
  PlayerTimingSection,
  ReplayAggregateExclusionIcon,
  ReplayStatusChip,
  RequeueResultChip,
  type RequeueResult,
  StatRows,
  StatusLine,
  filterEventsForGroup,
  filterStatsForGroup,
  formatDate,
  formatGameDuration,
  formatScore,
  playlistLabel,
  useCurrentUser,
} from "./shared";

// Outcomes distributes game results for one target player (career/period view),
// which has no replay- or group-level analogue — keep it off those pages.
const replayStatsSectionGroups: StatGroup[] = completedStatGroups.filter(
  (group) => group.id !== "outcomes",
);

export function ReplayStatsPage() {
  const { replayId = "", statGroup } = useParams();
  const navigate = useNavigate();
  const currentUser = useCurrentUser();
  const [reprocessing, setReprocessing] = useState(false);
  const [reprocessResult, setReprocessResult] = useState<RequeueResult | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteResult, setDeleteResult] = useState<RequeueResult | null>(null);
  const [reprocessingLocal, setReprocessingLocal] = useState(false);
  const [localReprocessProgress, setLocalReprocessProgress] =
    useState<LocalReprocessProgress | null>(null);
  const [replay, setReplay] = useState<ReplayResponse | null>(null);
  const [stats, setStats] = useState<StatAggregateSetResponse | null>(null);
  const [events, setEvents] = useState<MechanicEventResponse[]>([]);
  const [movementSummaries, setMovementSummaries] = useState<ReplayPlayerMovementSummary[]>([]);
  const [positioningSummaries, setPositioningSummaries] = useState<
    ReplayPlayerPositioningSummary[]
  >([]);
  const [replayLoading, setReplayLoading] = useState(true);
  const [statsLoading, setStatsLoading] = useState(true);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [movementSummariesLoading, setMovementSummariesLoading] = useState(false);
  const [positioningSummariesLoading, setPositioningSummariesLoading] = useState(false);
  const [replayError, setReplayError] = useState<string | null>(null);
  const [_statsError, setStatsError] = useState<string | null>(null);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [movementSummariesError, setMovementSummariesError] = useState<string | null>(null);
  const [positioningSummariesError, setPositioningSummariesError] = useState<string | null>(null);

  const activeGroup = useMemo(
    () => statGroupById(statGroup, replayStatsSectionGroups) ?? replayStatsSectionGroups[0],
    [statGroup],
  );

  // Load replay metadata once per replayId (leveraging the in-memory LRU cache)
  // rather than forcing a no-store refetch on every stat-tab switch.
  useEffect(() => {
    let cancelled = false;
    setReplayLoading(true);
    setReplayError(null);
    getReplay(replayId)
      .then((response) => {
        if (!cancelled) setReplay(response);
      })
      .catch((err: Error) => {
        if (!cancelled) setReplayError(err.message);
      })
      .finally(() => {
        if (!cancelled) setReplayLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [replayId]);

  const replayProcessedAt = replay?.id === replayId ? replay.processing_version.processed_at : null;
  const replayPlayers = useMemo(
    () => (replay?.id === replayId ? replay.players : null),
    [replay, replayId],
  );

  useEffect(() => {
    let cancelled = false;

    setMovementSummaries([]);
    setPositioningSummaries([]);
    setMovementSummariesError(null);
    setPositioningSummariesError(null);
    setMovementSummariesLoading(false);
    setPositioningSummariesLoading(false);

    setStatsLoading(true);
    setStatsError(null);
    if (!activeGroup.usesAggregateStats) {
      setStats(null);
      setStatsLoading(false);
    } else {
      getReplayStatAggregates(replayId)
        .then((response) => {
          if (!cancelled) setStats(response);
        })
        .catch((err: Error) => {
          if (!cancelled) setStatsError(err.message);
        })
        .finally(() => {
          if (!cancelled) setStatsLoading(false);
        });
    }

    setEventsLoading(true);
    setEventsError(null);
    // Detail sections without server event types must not fall through to an
    // unfiltered fetch of every indexed event.
    const groupEventTypes = eventTypesForGroup(activeGroup.id);
    if (groupEventTypes.length === 0 && activeGroup.Detail) {
      setEvents([]);
      setEventsLoading(false);
    } else {
      const processedAtPromise =
        replayProcessedAt != null
          ? Promise.resolve(replayProcessedAt)
          : getReplay(replayId)
              .then((response) => response.processing_version.processed_at ?? null)
              .catch(() => null);
      processedAtPromise
        .then((processedAt) => listReplayEvents(replayId, groupEventTypes, processedAt))
        .then((response) => {
          if (!cancelled) setEvents(response.events);
        })
        .catch((err: Error) => {
          if (!cancelled) setEventsError(err.message);
        })
        .finally(() => {
          if (!cancelled) setEventsLoading(false);
        });
    }

    const playersPromise =
      replayPlayers != null
        ? Promise.resolve(replayPlayers)
        : getReplay(replayId)
            .then((response) => response.players)
            .catch(() => []);

    if (activeGroup.id === "movement") {
      setMovementSummariesLoading(true);
      playersPromise
        .then((players) => {
          const params = new URLSearchParams({ "replay-id": replayId });
          return Promise.all(
            players
              .filter((player) => player.platform && player.platform_player_id)
              .map(async (player) => {
                const response = await getPlayerMovementSummary(
                  player.platform as string,
                  player.platform_player_id as string,
                  params,
                );
                return {
                  platform: player.platform,
                  platform_player_id: player.platform_player_id,
                  summary: response.player,
                };
              }),
          );
        })
        .then((summaries) => {
          if (!cancelled) setMovementSummaries(summaries);
        })
        .catch((err: Error) => {
          if (!cancelled) setMovementSummariesError(err.message);
        })
        .finally(() => {
          if (!cancelled) setMovementSummariesLoading(false);
        });
    }

    if (activeGroup.id === "positioning") {
      setPositioningSummariesLoading(true);
      playersPromise
        .then((players) => {
          const params = new URLSearchParams({ "replay-id": replayId });
          return Promise.all(
            players
              .filter((player) => player.platform && player.platform_player_id)
              .map(async (player) => {
                const response = await getPlayerPositioningSummary(
                  player.platform as string,
                  player.platform_player_id as string,
                  params,
                );
                return {
                  platform: player.platform,
                  platform_player_id: player.platform_player_id,
                  summary: response.player,
                };
              }),
          );
        })
        .then((summaries) => {
          if (!cancelled) setPositioningSummaries(summaries);
        })
        .catch((err: Error) => {
          if (!cancelled) setPositioningSummariesError(err.message);
        })
        .finally(() => {
          if (!cancelled) setPositioningSummariesLoading(false);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [
    activeGroup.Detail,
    activeGroup.id,
    activeGroup.usesAggregateStats,
    replayId,
    replayPlayers,
    replayProcessedAt,
  ]);

  const activeStats = useMemo(
    () => filterStatsForGroup(stats?.stats ?? [], activeGroup),
    [activeGroup, stats],
  );
  const activeEvents = useMemo(
    () => filterEventsForGroup(events, activeGroup.terms),
    [activeGroup, events],
  );
  const ActiveDetail = activeGroup.Detail;
  const detailEvents = ActiveDetail ? events : activeEvents;

  const canReprocess = Boolean(
    replay &&
    currentUser &&
    (currentUser.is_admin || replay.uploaded_by_user_id === currentUser.id),
  );
  // A replay can be deleted by its uploader or by an admin (mirrors the backend
  // authorization on DELETE /api/v1/replays/{id}).
  const canDelete = canReprocess;

  async function handleDelete() {
    const label = replay?.original_file_name || "this replay";
    const confirmed = window.confirm(
      `Delete ${label}? This permanently removes the game and all of its stats. This cannot be undone.`,
    );
    if (!confirmed) return;
    setDeleting(true);
    setDeleteResult(null);
    try {
      await deleteReplay(replayId);
      navigate("/replays");
    } catch (err) {
      setDeleteResult({
        phase: "error",
        message: err instanceof Error ? err.message : "Delete request failed.",
      });
      setDeleting(false);
    }
  }

  async function handleReprocess(force = false) {
    setReprocessing(true);
    setReprocessResult(null);
    try {
      const result = await reprocessReplay(replayId, { force });
      setReprocessResult(
        result.enqueued
          ? {
              phase: "done",
              message: result.forced
                ? "Force-reprocessing queued — this page will reflect the new results once a worker finishes."
                : "Queued for reprocessing — this page will reflect the new results once a worker finishes.",
            }
          : { phase: "skipped", message: "Already up to date — nothing needed reprocessing." },
      );
    } catch (err) {
      setReprocessResult({
        phase: "error",
        message: err instanceof Error ? err.message : "Reprocess request failed.",
      });
    } finally {
      setReprocessing(false);
    }
  }

  // Reprocess using the browser's own compute: run subtr-actor WASM locally to
  // regenerate the analysis scaffold, then upload it for the server to persist.
  // Unlike the queued server reprocess, this completes synchronously and the new
  // results are live as soon as the request returns.
  async function handleReprocessLocal() {
    setReprocessingLocal(true);
    setLocalReprocessProgress(null);
    setReprocessResult({
      phase: "done",
      message: "Reprocessing locally — parsing replay in your browser…",
    });
    try {
      const { computeStatsTimelineScaffoldJson } = await import("../stats/replayModel");
      const scaffoldJson = await computeStatsTimelineScaffoldJson(
        replayId,
        setLocalReprocessProgress,
      );
      setLocalReprocessProgress({
        stage: "uploading",
        message: "Uploading regenerated analysis",
        progress: null,
      });
      await reprocessReplayClient(replayId, {
        subtrActorGitSha: __SUBTR_ACTOR_REV__,
        scaffoldJson,
      });
      setLocalReprocessProgress(null);
      setReprocessResult({
        phase: "done",
        message: "Reprocessed locally — refresh to see the regenerated analysis.",
      });
    } catch (err) {
      setLocalReprocessProgress(null);
      setReprocessResult({
        phase: "error",
        message: err instanceof Error ? err.message : "Local reprocess failed.",
      });
    } finally {
      setReprocessingLocal(false);
    }
  }

  return (
    <section className="page stats-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Game stats</p>
          <div className="replay-detail-title">
            <h1>{replay?.original_file_name || "Replay stats"}</h1>
            {replay ? <ReplayAggregateExclusionIcon replay={replay} size={18} /> : null}
          </div>
        </div>
        <div className="page-header-actions">
          {replay ? <ReplayStatusChip replay={replay} currentUser={currentUser} /> : null}
          {canReprocess ? (
            <button
              className="secondary-button"
              type="button"
              onClick={() => void handleReprocess()}
              disabled={reprocessing}
            >
              <RefreshCw size={16} />
              {reprocessing ? "Requesting" : "Reprocess"}
            </button>
          ) : null}
          {canReprocess ? (
            <button
              className="secondary-button"
              type="button"
              onClick={() => void handleReprocessLocal()}
              disabled={reprocessingLocal}
              title="Reprocess in your browser using your own compute, then upload the result"
            >
              <Cpu size={16} className={reprocessingLocal ? "spin" : undefined} />
              {reprocessingLocal ? "Reprocessing" : "Reprocess locally"}
            </button>
          ) : null}
          <a className="secondary-button" href={subtrActorPlayerUrl(replayId)}>
            <Play size={16} />
            Watch replay
          </a>
          {canDelete ? (
            <button
              className="secondary-button is-danger"
              type="button"
              onClick={() => void handleDelete()}
              disabled={deleting}
              title="Permanently delete this replay and all of its stats"
            >
              <Trash2 size={16} />
              {deleting ? "Deleting" : "Delete"}
            </button>
          ) : null}
          {reprocessResult ? <RequeueResultChip result={reprocessResult} /> : null}
          {deleteResult ? <RequeueResultChip result={deleteResult} /> : null}
          <LocalReprocessProgressBar progress={localReprocessProgress} />
          {reprocessResult?.phase === "skipped" ? (
            <button
              type="button"
              className="requeue-force-button"
              disabled={reprocessing}
              onClick={() => void handleReprocess(true)}
            >
              Force reprocess anyway
            </button>
          ) : null}
        </div>
      </header>

      {replay && replay.viewer_can_manage ? (
        <PrivacyPanel
          visibility={replay.visibility}
          onVisibilityChange={async (next) => {
            const updated = await setReplayVisibility(replay.id, next);
            setReplay(updated);
          }}
          listShares={() => listReplayShares(replay.id)}
          addShare={(target) => addReplayShare(replay.id, target)}
          removeShare={(target) => removeReplayShare(replay.id, target)}
          currentUserId={currentUser?.id ?? null}
        />
      ) : null}

      <StatusLine loading={replayLoading} error={replayError} />

      {replay ? (
        <>
          <div className="match-context">
            <div>
              <span>Score</span>
              <strong>{formatScore(replay)}</strong>
            </div>
            <div>
              <span>Playlist</span>
              <strong>{playlistLabel(replay.playlist_metadata, replay.playlist)}</strong>
            </div>
            <div>
              <span>Duration</span>
              <strong>{formatGameDuration(replay.summary)}</strong>
            </div>
            <div>
              <span>Date</span>
              <strong>{formatDate(replay.replay_date || replay.created_at)}</strong>
            </div>
          </div>

          <nav className="stat-group-nav" aria-label="Stat groups">
            {replayStatsSectionGroups.map((group) => {
              const Icon = group.icon;
              return (
                <Link
                  key={group.id}
                  className={`stat-group-link ${group.id === activeGroup.id ? "active" : ""}`}
                  to={`/replays/${replayId}/stats/${group.id}`}
                >
                  <Icon size={16} />
                  <span>{group.label}</span>
                </Link>
              );
            })}
          </nav>

          <section className="stat-detail">
            {!ActiveDetail ? (
              <header className="stat-detail-header">
                <div>
                  <p className="eyebrow">{activeGroup.label}</p>
                  <h2>{activeGroup.label} detail</h2>
                  <p>{activeGroup.description}</p>
                </div>
                <div className="stat-detail-counts">
                  <Metric label="Stats" value={activeStats.length.toLocaleString()} />
                  <Metric label="Events" value={activeEvents.length.toLocaleString()} />
                </div>
              </header>
            ) : null}

            {eventsError ? (
              <ApiNotice
                label={ActiveDetail ? `${activeGroup.label} data` : "Indexed events"}
                message={eventsError}
              />
            ) : null}
            {movementSummariesError ? (
              <ApiNotice label="Movement summary" message={movementSummariesError} />
            ) : null}
            {positioningSummariesError ? (
              <ApiNotice label="Positioning summary" message={positioningSummariesError} />
            ) : null}
            {statsLoading ||
            eventsLoading ||
            movementSummariesLoading ||
            positioningSummariesLoading ? (
              <StatusLine loading error={null} />
            ) : null}

            {ActiveDetail ? (
              <Suspense fallback={<StatusLine loading error={null} />}>
                <ActiveDetail
                  events={detailEvents}
                  players={replay.players}
                  durationSeconds={replay.summary.duration_seconds}
                  replayId={replayId}
                  movementSummaries={movementSummaries}
                  positioningSummaries={positioningSummaries}
                />
              </Suspense>
            ) : (
              <>
                <div className="stat-section-grid">
                  <StatRows title="Top stats" stats={activeStats} />
                  <EventRows title="Indexed events" events={activeEvents} />
                </div>
                <PlayerTimingSection groupId={activeGroup.id} players={replay.players} />
              </>
            )}
          </section>
        </>
      ) : null}
    </section>
  );
}
