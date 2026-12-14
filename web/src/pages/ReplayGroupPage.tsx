import { FileVideo, FolderOpen, FolderPlus, Plus, RefreshCw } from "lucide-react";
import { type FormEvent, Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  addReplayGroupShare,
  createReplayGroup,
  getPlayerBoostTotals,
  getPlayerStatAggregates,
  getReplayGroup,
  getReplayGroupPlayerAggregates,
  listReplayGroupEvents,
  listReplayGroupReplays,
  listReplayGroupShares,
  listReplayGroups,
  removeReplayGroupShare,
  syncBallchasingGroup,
  updateReplayGroup,
} from "../api";
import { PrivacyPanel } from "../PrivacyControls";
import {
  buildGoalRows,
  buildGoalTagPlayerData,
  goalEventTypes,
  type GoalRow,
} from "../stats/goals";
import type { LeaderboardMetric, LeaderboardParticipant } from "../stats/groupLeaderboard";
import { buildGroupStatMetrics, GroupStatExplorer, identityKey } from "../stats/groupStatExplorer";
import {
  computeKickoffSummaries,
  kickoffEventTypes,
  type PlayerKickoffSummary,
} from "../stats/kickoffs";
import { statPlayerRank } from "../stats/shared";
import type {
  MechanicEventResponse,
  PlayerBoostTotal,
  ReplayGroupResponse,
  ReplayPlayer,
  ReplayResponse,
  StatAggregateSetResponse,
  TouchAggregateBreakdownResponse,
} from "../types";
import {
  ApiNotice,
  ReplayLink,
  StatusLine,
  buildGroupForest,
  flattenGroupForest,
  formatDate,
  formatDuration,
  formatScore,
  formatShortDate,
  groupAncestors,
  groupScopedPlayerStatsPath,
  groupSubtreeIds,
  isNumber,
  playlistLabel,
  useCurrentUser,
} from "./shared";

// The participant set is every player with an aggregate block in the group (the
// `group-by=player` rows, up to 200) — not just the consistent roster, so a
// tournament group still ranks everyone. Ranks come from the replay rosters when
// available (players outside the consistent set may have none).
function buildExplorerParticipants(
  aggregates: StatAggregateSetResponse | null,
  rankByIdentity: Map<string, ReturnType<typeof statPlayerRank>>,
  groupId: string,
): LeaderboardParticipant[] {
  const out: LeaderboardParticipant[] = [];
  const seen = new Set<string>();
  for (const group of aggregates?.groups ?? []) {
    const player = group.player;
    const id = identityKey(player?.platform, player?.platform_player_id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      key: id,
      name: player?.display_name || id,
      platform: player?.platform ?? null,
      platformPlayerId: player?.platform_player_id ?? null,
      profilePath:
        player?.platform && player.platform_player_id
          ? groupScopedPlayerStatsPath(player.platform, player.platform_player_id, "core", groupId)
          : null,
      rank: rankByIdentity.get(id) ?? null,
      cohort: "player",
    });
  }
  return out;
}

// Above this many participants we skip the per-player boost fan-out (BPM / pad
// rates) — a 200-player tournament group would otherwise fire a request storm.
const GROUP_BOOST_FETCH_CAP = 40;

// One unified, searchable stat table for the whole group: pull every per-player
// metric source (flat aggregates, derived ratios, event-derived kickoffs, and
// group-scoped boost totals) and hand them to the explorer.
function GroupStatExplorerSection({
  groupId,
  players,
}: {
  groupId: string;
  players: ReplayPlayer[];
}) {
  const [aggregates, setAggregates] = useState<StatAggregateSetResponse | null>(null);
  const [aggregatesLoading, setAggregatesLoading] = useState(true);
  const [kickoffEvents, setKickoffEvents] = useState<MechanicEventResponse[]>([]);
  const [kickoffLoading, setKickoffLoading] = useState(true);
  const [goalRows, setGoalRows] = useState<GoalRow[]>([]);
  const [goalLoading, setGoalLoading] = useState(true);
  const [boost, setBoost] = useState<Map<string, PlayerBoostTotal>>(new Map());
  const [touch, setTouch] = useState<Map<string, TouchAggregateBreakdownResponse>>(new Map());
  const [auxLoading, setAuxLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Aggregates back most of the table and resolve quickly, so they aren't gated
  // behind the much larger group-events fetches (kickoff + possession, and goal
  // events — each paged up to 50k). The table appears as soon as aggregates land;
  // the kickoff / goal-tag columns show a per-column loading state until theirs
  // arrive.
  useEffect(() => {
    let cancelled = false;
    setAggregatesLoading(true);
    setKickoffLoading(true);
    setGoalLoading(true);
    setError(null);
    setAggregates(null);
    setKickoffEvents([]);
    setGoalRows([]);
    getReplayGroupPlayerAggregates(groupId, undefined, [])
      .then((response) => {
        if (!cancelled) setAggregates(response);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setAggregatesLoading(false);
      });
    listReplayGroupEvents(groupId, [...kickoffEventTypes, "possession"])
      .then((response) => {
        if (!cancelled) setKickoffEvents(response.events);
      })
      .catch(() => {
        // Leave the kickoff columns empty on failure; an aggregates error (if any)
        // already surfaces the group-level problem via the notice above.
      })
      .finally(() => {
        if (!cancelled) setKickoffLoading(false);
      });
    listReplayGroupEvents(groupId, goalEventTypes)
      .then((response) => {
        if (!cancelled) setGoalRows(buildGoalRows(response.events));
      })
      .catch(() => {
        // Leave the goal-tag columns empty on failure (same rationale as kickoff).
      })
      .finally(() => {
        if (!cancelled) setGoalLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [groupId]);

  const rankByIdentity = useMemo(() => {
    const map = new Map<string, ReturnType<typeof statPlayerRank>>();
    for (const player of players) {
      const id = identityKey(player.platform, player.platform_player_id);
      if (id && !map.has(id)) map.set(id, statPlayerRank(player));
    }
    return map;
  }, [players]);

  const participants = useMemo(
    () => buildExplorerParticipants(aggregates, rankByIdentity, groupId),
    [aggregates, rankByIdentity, groupId],
  );

  // Whether the boost/touch fan-out runs for this group: at least one resolvable
  // identity and under the request cap. Derived synchronously so the columns can
  // be emitted (and shown as loading) the moment participants are known, rather
  // than waiting on the fetch to populate the maps.
  const auxApplicable = useMemo(() => {
    const count = participants.filter(
      (participant) => participant.platform && participant.platformPlayerId,
    ).length;
    return count > 0 && count <= GROUP_BOOST_FETCH_CAP;
  }, [participants]);

  // Boost totals and the touch breakdown only exist per player (no group-by=player
  // variant), so fan out one request each per participant, scoped to the group.
  // Capped so a huge tournament group doesn't fire hundreds of requests.
  useEffect(() => {
    let cancelled = false;
    setBoost(new Map());
    setTouch(new Map());
    if (!auxApplicable) {
      setAuxLoading(false);
      return;
    }
    setAuxLoading(true);
    const identities = participants
      .map((participant) => ({
        key: participant.key,
        platform: participant.platform,
        id: participant.platformPlayerId,
      }))
      .filter((entry): entry is { key: string; platform: string; id: string } =>
        Boolean(entry.platform && entry.id),
      );
    const params = new URLSearchParams({ group: groupId });
    const touchParams = new URLSearchParams({ group: groupId });
    const AUX_CONCURRENCY = 6;
    const results: Array<{
      key: string;
      boostTotal: PlayerBoostTotal | null;
      touchBreakdown: TouchAggregateBreakdownResponse | null;
    }> = [];
    let nextIndex = 0;

    async function runWorker(): Promise<void> {
      while (!cancelled) {
        const index = nextIndex++;
        if (index >= identities.length) break;
        const entry = identities[index];
        const [boostTotal, touchBreakdown] = await Promise.all([
          getPlayerBoostTotals(entry.platform, entry.id, params)
            .then((response) => response.player)
            .catch(() => null),
          getPlayerStatAggregates(entry.platform, entry.id, touchParams, ["touch"])
            .then((response) => response.touch_breakdown)
            .catch(() => null),
        ]);
        results.push({ key: entry.key, boostTotal, touchBreakdown });
      }
    }

    const workerCount = Math.min(AUX_CONCURRENCY, identities.length);
    Promise.all(Array.from({ length: workerCount }, () => runWorker()))
      .then(() => {
        if (cancelled) return;
        const boostMap = new Map<string, PlayerBoostTotal>();
        const touchMap = new Map<string, TouchAggregateBreakdownResponse>();
        for (const result of results) {
          if (result.boostTotal) boostMap.set(result.key, result.boostTotal);
          if (result.touchBreakdown) touchMap.set(result.key, result.touchBreakdown);
        }
        setBoost(boostMap);
        setTouch(touchMap);
      })
      .finally(() => {
        if (!cancelled) setAuxLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [participants, groupId, auxApplicable]);

  const kickoffSummaries = useMemo(() => {
    const map = new Map<string, PlayerKickoffSummary>();
    for (const summary of computeKickoffSummaries(kickoffEvents, players)) {
      const id = identityKey(summary.platform, summary.platform_player_id);
      if (id) map.set(id, summary);
    }
    return map;
  }, [kickoffEvents, players]);

  const goalTags = useMemo(() => buildGoalTagPlayerData(goalRows, players), [goalRows, players]);

  const metrics = useMemo(
    () =>
      buildGroupStatMetrics({
        aggregates,
        kickoffSummaries,
        boost,
        touch,
        goalTags,
        boostApplicable: auxApplicable,
        touchApplicable: auxApplicable,
      }),
    [aggregates, kickoffSummaries, boost, touch, goalTags, auxApplicable],
  );

  // Which column sources still have a fetch in flight, so the explorer can render
  // a per-column loading shimmer instead of a misleading "—" / "0".
  const loadingSources = useMemo(() => {
    const pending = new Set<string>();
    if (kickoffLoading) pending.add("kickoff");
    if (goalLoading) pending.add("goaltag");
    if (auxApplicable && auxLoading) {
      pending.add("boost");
      pending.add("touch");
    }
    return pending;
  }, [kickoffLoading, goalLoading, auxApplicable, auxLoading]);

  const truncation = aggregates?.groups_truncated ?? null;

  return (
    <>
      {error ? <ApiNotice label="Group stats" message={error} /> : null}
      {truncation ? (
        <ApiNotice
          label="Showing top players"
          message={`This group has ${truncation.total.toLocaleString()} participants, but the leaderboard is capped at the ${truncation.limit.toLocaleString()} with the most games. Players outside the top ${truncation.limit.toLocaleString()} are not shown.`}
        />
      ) : null}
      {aggregatesLoading ? <StatusLine loading error={null} /> : null}
      <GroupStatExplorer
        participants={participants}
        metrics={metrics}
        loadingSources={loadingSources}
        buildEventReviewHref={({ participant, metric }) =>
          groupStatEventReviewUrl(groupId, participant, metric)
        }
      />
    </>
  );
}

function BallchasingMirrorStatus({
  group,
  onSynced,
}: {
  group: ReplayGroupResponse;
  onSynced: () => void;
}) {
  const currentUser = useCurrentUser();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!group.ballchasing_group_id) return null;
  const status = group.ballchasing_sync_status ?? "pending";

  async function sync() {
    setBusy(true);
    setError(null);
    try {
      await syncBallchasingGroup(group.id);
      onSynced();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start sync");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ballchasing-mirror-status">
      <span className={`mirror-status-pill is-${status}`}>Ballchasing: {status}</span>
      <span className="subtle">
        Mirrors{" "}
        <a
          className="primary-link"
          href={`https://ballchasing.com/group/${group.ballchasing_group_id}`}
          target="_blank"
          rel="noreferrer"
        >
          {group.ballchasing_group_id}
        </a>
      </span>
      {group.ballchasing_synced_at ? (
        <span className="subtle">Last synced {formatDate(group.ballchasing_synced_at)}</span>
      ) : null}
      {currentUser ? (
        <button type="button" className="secondary-button" onClick={sync} disabled={busy}>
          <RefreshCw size={16} />
          {busy ? "Starting…" : "Sync now"}
        </button>
      ) : null}
      {status === "failed" && group.ballchasing_sync_error ? (
        <p className="replay-selection-feedback is-error">{group.ballchasing_sync_error}</p>
      ) : null}
      {error ? <p className="replay-selection-feedback is-error">{error}</p> : null}
    </div>
  );
}

function ReplayGroupSubgroups({
  parentGroup,
  childGroups,
  allGroups,
  onChanged,
}: {
  parentGroup: ReplayGroupResponse;
  childGroups: ReplayGroupResponse[];
  allGroups: ReplayGroupResponse[];
  onChanged: () => void;
}) {
  const currentUser = useCurrentUser();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Valid move targets exclude this group and its descendants (which would form
  // a cycle), presented in tree order so the hierarchy is legible.
  const moveTargets = useMemo(() => {
    const blocked = groupSubtreeIds(allGroups, parentGroup.id);
    return flattenGroupForest(buildGroupForest(allGroups)).filter(
      ({ group }) => !blocked.has(group.id),
    );
  }, [allGroups, parentGroup.id]);

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      await createReplayGroup({ name: trimmed, parent_id: parentGroup.id });
      setName("");
      setCreating(false);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create subgroup");
    } finally {
      setBusy(false);
    }
  }

  async function handleMove(parentId: string | null) {
    setBusy(true);
    setError(null);
    try {
      await updateReplayGroup(parentGroup.id, { parent_id: parentId });
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to move group");
    } finally {
      setBusy(false);
    }
  }

  if (childGroups.length === 0 && !currentUser) return null;

  return (
    <div className="replay-group-subgroups">
      <div className="replay-group-subgroups-header">
        <h2>Subgroups</h2>
        {currentUser ? (
          <div className="button-row">
            <label className="replay-selection-group">
              <FolderOpen size={16} />
              <select
                value={parentGroup.parent_group_id ?? ""}
                onChange={(event) => handleMove(event.currentTarget.value || null)}
                disabled={busy}
                title="Nest this group under another group"
              >
                <option value="">Top level (no parent)</option>
                {moveTargets.map(({ group, depth }) => (
                  <option key={group.id} value={group.id}>
                    {`${"  ".repeat(depth)}${depth > 0 ? "└ " : ""}${group.name}`}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="link-button"
              onClick={() => setCreating((value) => !value)}
              disabled={busy}
            >
              <FolderPlus size={16} />
              New subgroup
            </button>
          </div>
        ) : null}
      </div>
      {childGroups.length > 0 ? (
        <>
          <p className="subtle">Stats below include every replay in these subgroups.</p>
          <div className="button-row replay-group-subgroup-list">
            {childGroups.map((child) => (
              <Link
                key={child.id}
                className="secondary-button"
                to={`/replay-groups/${child.id}/stats`}
              >
                <FolderOpen size={16} />
                {child.name}
                <span className="subtle"> ({child.total_replay_count.toLocaleString()})</span>
              </Link>
            ))}
          </div>
        </>
      ) : (
        <p className="subtle">No subgroups yet.</p>
      )}
      {creating ? (
        <form className="replay-group-subgroup-create" onSubmit={handleCreate}>
          <input
            type="text"
            value={name}
            autoFocus
            placeholder="Subgroup name"
            onChange={(event) => setName(event.currentTarget.value)}
            disabled={busy}
          />
          <button type="submit" disabled={busy || name.trim() === ""}>
            <Plus size={16} />
            Create
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              setCreating(false);
              setName("");
              setError(null);
            }}
            disabled={busy}
          >
            Cancel
          </button>
        </form>
      ) : null}
      {error ? <p className="replay-selection-feedback is-error">{error}</p> : null}
    </div>
  );
}

export function ReplayGroupStatsPage() {
  const { groupId = "" } = useParams();
  const currentUser = useCurrentUser();
  const [group, setGroup] = useState<ReplayGroupResponse | null>(null);
  const [replays, setReplays] = useState<ReplayResponse[]>([]);
  const [groupLoading, setGroupLoading] = useState(true);
  const [groupError, setGroupError] = useState<string | null>(null);
  const [allGroups, setAllGroups] = useState<ReplayGroupResponse[]>([]);
  const [groupsNonce, setGroupsNonce] = useState(0);
  const refreshGroups = useCallback(() => setGroupsNonce((value) => value + 1), []);

  useEffect(() => {
    let cancelled = false;
    setGroupLoading(true);
    setGroupError(null);
    setReplays([]);
    // Fetch group metadata and its replay list independently so the page header
    // and stat explorer can mount as soon as group metadata returns instead of
    // blocking on the full replay-list payload.
    const groupPromise = getReplayGroup(groupId)
      .then((groupResponse) => {
        if (!cancelled) setGroup(groupResponse);
      })
      .catch((err: Error) => {
        if (!cancelled) setGroupError(err.message);
      });
    const replaysPromise = listReplayGroupReplays(groupId)
      .then((replayResponse) => {
        if (!cancelled) setReplays(replayResponse.replays);
      })
      .catch((err: Error) => {
        if (!cancelled) setGroupError((prev) => prev ?? err.message);
      });
    Promise.all([groupPromise, replaysPromise]).finally(() => {
      if (!cancelled) setGroupLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [groupId, groupsNonce]);

  // The full group list powers the ancestor breadcrumb and the child-subgroup
  // navigation; it is cheap and refetched when a subgroup is created.
  useEffect(() => {
    let cancelled = false;
    listReplayGroups()
      .then((response) => {
        if (!cancelled) setAllGroups(response.groups);
      })
      .catch(() => {
        if (!cancelled) setAllGroups([]);
      });
    return () => {
      cancelled = true;
    };
  }, [groupsNonce]);

  const ancestors = useMemo(() => groupAncestors(allGroups, groupId), [allGroups, groupId]);
  const childGroups = useMemo(
    () => allGroups.filter((candidate) => candidate.parent_group_id === groupId),
    [allGroups, groupId],
  );

  const participantAnalysis = useMemo(() => analyzeReplayGroupParticipants(replays), [replays]);
  const groupDurationSeconds = useMemo(() => sumReplayDurations(replays), [replays]);
  const dateRange = useMemo(() => replayDateRange(replays), [replays]);

  return (
    <section className="page stats-page replay-group-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">
            <Link className="subtle" to="/replay-groups">
              Replay groups
            </Link>
            {ancestors.map((ancestor) => (
              <Fragment key={ancestor.id}>
                {" / "}
                <Link className="subtle" to={`/replay-groups/${ancestor.id}/stats`}>
                  {ancestor.name}
                </Link>
              </Fragment>
            ))}
          </p>
          <h1>{group?.name || "Replay group"}</h1>
          {group?.description ? <p className="page-header-note">{group.description}</p> : null}
        </div>
        <div className="button-row">
          <Link className="secondary-button" to={`/replays?group=${encodeURIComponent(groupId)}`}>
            <FileVideo size={16} />
            Replays
          </Link>
        </div>
      </header>

      {group && group.viewer_can_manage ? (
        <PrivacyPanel
          visibility={group.visibility}
          onVisibilityChange={async (next) => {
            const updated = await updateReplayGroup(group.id, { visibility: next });
            setGroup(updated);
          }}
          listShares={() => listReplayGroupShares(group.id)}
          addShare={(target) => addReplayGroupShare(group.id, target)}
          removeShare={(target) => removeReplayGroupShare(group.id, target)}
          currentUserId={currentUser?.id ?? null}
        />
      ) : null}

      <StatusLine loading={groupLoading} error={groupError} />

      {group ? <BallchasingMirrorStatus group={group} onSynced={refreshGroups} /> : null}

      {group ? (
        <ReplayGroupSubgroups
          parentGroup={group}
          childGroups={childGroups}
          allGroups={allGroups}
          onChanged={refreshGroups}
        />
      ) : null}

      {group ? (
        <>
          <div className="match-context">
            <div>
              <span>Games</span>
              <strong>{replays.length.toLocaleString()}</strong>
            </div>
            <div>
              <span>Participants</span>
              <strong>
                {participantAnalysis.players.length > 0
                  ? participantAnalysis.players.length.toLocaleString()
                  : "Mixed"}
              </strong>
            </div>
            <div>
              <span>Total duration</span>
              <strong>{formatDuration(groupDurationSeconds)}</strong>
            </div>
            <div>
              <span>Date range</span>
              <strong>{dateRange}</strong>
            </div>
          </div>

          <GroupStatExplorerSection groupId={groupId} players={participantAnalysis.players} />

          <section className="stat-panel">
            <h2>Games in group</h2>
            <div className="table-frame compact-table">
              <table className="replay-group-games-table">
                <thead>
                  <tr>
                    <th>Replay</th>
                    <th>Score</th>
                    <th>Playlist</th>
                    <th>Date</th>
                  </tr>
                </thead>
                <tbody>
                  {replays.map((replay) => (
                    <tr key={replay.id}>
                      <td>
                        <ReplayLink className="primary-link" replayId={replay.id}>
                          {replay.original_file_name || replay.id}
                        </ReplayLink>
                      </td>
                      <td>{formatScore(replay)}</td>
                      <td>{playlistLabel(replay.playlist_metadata, replay.playlist)}</td>
                      <td>{formatDate(replay.replay_date || replay.created_at)}</td>
                    </tr>
                  ))}
                  {replays.length === 0 ? (
                    <tr>
                      <td colSpan={4}>No replays are in this group yet.</td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}
    </section>
  );
}
interface ReplayGroupParticipantAnalysis {
  consistent: boolean;
  players: ReplayPlayer[];
  colorSwitching: boolean;
  reason: string | null;
}

interface MutableReplayGroupParticipant {
  identity: string;
  name: string | null;
  platform: string | null;
  platform_player_id: string | null;
  teams: Set<number>;
  appearance_count: number;
  rank_tier: number | null;
  rank_division: number | null;
  rank_mmr: number | null;
  rank_is_fallback: boolean;
  rank_fallback_replay_date: string | null;
  is_pro: boolean;
  score: number | null;
  goals: number | null;
  assists: number | null;
  saves: number | null;
  shots: number | null;
  active_time_seconds: number | null;
  time_demolished_seconds: number | null;
  non_demo_active_time_seconds: number | null;
  time_most_back_seconds: number | null;
  time_most_forward_seconds: number | null;
}

function analyzeReplayGroupParticipants(replays: ReplayResponse[]): ReplayGroupParticipantAnalysis {
  const players = collectReplayGroupParticipants(replays);
  const colorSwitching = players.some((player) => player.color_switching);

  if (replays.length === 0) {
    return {
      consistent: false,
      players,
      colorSwitching: false,
      reason: "Add replays to this group before using group-level player views.",
    };
  }

  const replayIdentities = replays.map(replayParticipantIdentities);
  const invalidIndex = replayIdentities.findIndex((identities) => identities == null);
  if (invalidIndex >= 0) {
    return {
      consistent: false,
      players,
      colorSwitching,
      reason:
        "At least one replay has duplicate or unidentified participants, so player-level group views are hidden.",
    };
  }

  return {
    consistent: true,
    players,
    colorSwitching,
    reason: null,
  };
}

function collectReplayGroupParticipants(replays: ReplayResponse[]): ReplayPlayer[] {
  const participants = new Map<string, MutableReplayGroupParticipant>();
  for (const replay of replays) {
    for (const player of replay.players) {
      const identity = replayPlayerIdentity(player);
      if (!identity) continue;
      const participant =
        participants.get(identity) ?? newMutableReplayGroupParticipant(identity, player);
      mergeReplayGroupParticipant(participant, player);
      participants.set(identity, participant);
    }
  }

  return [...participants.values()]
    .map(finalizeReplayGroupParticipant)
    .sort(compareReplayGroupPlayers);
}

function replayParticipantIdentities(replay: ReplayResponse): Set<string> | null {
  const identities = new Set<string>();
  for (const player of replay.players) {
    const identity = replayPlayerIdentity(player);
    if (!identity || identities.has(identity)) return null;
    identities.add(identity);
  }
  return identities;
}

function replayPlayerIdentity(player: ReplayPlayer): string | null {
  if (player.platform && player.platform_player_id) {
    return `${normalizeReplayPlatform(player.platform)}:${player.platform_player_id}`;
  }
  const name = player.name?.trim();
  return name ? `name:${name.toLowerCase()}` : null;
}

function newMutableReplayGroupParticipant(
  identity: string,
  player: ReplayPlayer,
): MutableReplayGroupParticipant {
  return {
    identity,
    name: player.name,
    platform: player.platform,
    platform_player_id: player.platform_player_id,
    teams: new Set(),
    appearance_count: 0,
    rank_tier: null,
    rank_division: null,
    rank_mmr: null,
    rank_is_fallback: false,
    rank_fallback_replay_date: null,
    is_pro: false,
    score: null,
    goals: null,
    assists: null,
    saves: null,
    shots: null,
    active_time_seconds: null,
    time_demolished_seconds: null,
    non_demo_active_time_seconds: null,
    time_most_back_seconds: null,
    time_most_forward_seconds: null,
  };
}

function mergeReplayGroupParticipant(
  participant: MutableReplayGroupParticipant,
  player: ReplayPlayer,
) {
  participant.name = player.name ?? participant.name;
  participant.platform = player.platform ?? participant.platform;
  participant.platform_player_id = player.platform_player_id ?? participant.platform_player_id;
  if (player.team === 0 || player.team === 1) participant.teams.add(player.team);
  participant.appearance_count += 1;
  participant.rank_tier = player.rank_tier ?? participant.rank_tier;
  participant.rank_division = player.rank_division ?? participant.rank_division;
  participant.rank_mmr = player.rank_mmr ?? participant.rank_mmr;
  participant.rank_is_fallback = participant.rank_is_fallback || Boolean(player.rank_is_fallback);
  participant.rank_fallback_replay_date =
    player.rank_fallback_replay_date ?? participant.rank_fallback_replay_date;
  participant.is_pro = participant.is_pro || player.is_pro;
  participant.score = sumNullable(participant.score, player.score);
  participant.goals = sumNullable(participant.goals, player.goals);
  participant.assists = sumNullable(participant.assists, player.assists);
  participant.saves = sumNullable(participant.saves, player.saves);
  participant.shots = sumNullable(participant.shots, player.shots);
  participant.active_time_seconds = sumNullable(
    participant.active_time_seconds,
    player.active_time_seconds,
  );
  participant.time_demolished_seconds = sumNullable(
    participant.time_demolished_seconds,
    player.time_demolished_seconds,
  );
  participant.non_demo_active_time_seconds = sumNullable(
    participant.non_demo_active_time_seconds,
    player.non_demo_active_time_seconds,
  );
  participant.time_most_back_seconds = sumNullable(
    participant.time_most_back_seconds,
    player.time_most_back_seconds,
  );
  participant.time_most_forward_seconds = sumNullable(
    participant.time_most_forward_seconds,
    player.time_most_forward_seconds,
  );
}

function finalizeReplayGroupParticipant(participant: MutableReplayGroupParticipant): ReplayPlayer {
  return {
    name: participant.name,
    platform: participant.platform,
    platform_player_id: participant.platform_player_id,
    team: participant.teams.size === 1 ? [...participant.teams][0] : null,
    appearance_count: participant.appearance_count,
    color_switching: participant.teams.size > 1,
    rank_tier: participant.rank_tier,
    rank_division: participant.rank_division,
    rank_mmr: participant.rank_mmr,
    rank_is_fallback: participant.rank_is_fallback,
    rank_fallback_replay_date: participant.rank_fallback_replay_date,
    is_pro: participant.is_pro,
    score: participant.score,
    goals: participant.goals,
    assists: participant.assists,
    saves: participant.saves,
    shots: participant.shots,
    active_time_seconds: participant.active_time_seconds,
    time_demolished_seconds: participant.time_demolished_seconds,
    non_demo_active_time_seconds: participant.non_demo_active_time_seconds,
    time_most_back_seconds: participant.time_most_back_seconds,
    time_most_forward_seconds: participant.time_most_forward_seconds,
  };
}

function compareReplayGroupPlayers(left: ReplayPlayer, right: ReplayPlayer): number {
  if ((right.appearance_count ?? 0) !== (left.appearance_count ?? 0)) {
    return (right.appearance_count ?? 0) - (left.appearance_count ?? 0);
  }
  if ((left.team ?? 9) !== (right.team ?? 9)) return (left.team ?? 9) - (right.team ?? 9);
  return (left.name || left.platform_player_id || "").localeCompare(
    right.name || right.platform_player_id || "",
  );
}

function groupStatEventReviewUrl(
  groupId: string,
  participant: LeaderboardParticipant,
  metric: LeaderboardMetric,
): string | null {
  if (!participant.platform || !participant.platformPlayerId || !metric.eventTypes?.length) {
    return null;
  }

  const params = new URLSearchParams({
    group: groupId,
    "player-id": `${participant.platform}:${participant.platformPlayerId}`,
    "review-status": "all",
    count: "100",
  });
  for (const eventType of metric.eventTypes) {
    params.append("event-type", eventType);
  }
  // Open the in-app embedded review player (which reads the group / player-id /
  // event-type filters from the URL) rather than /events/review/open, which
  // redirects out to the standalone subtr-actor stats player.
  return `/events/review?${params.toString()}`;
}

function normalizeReplayPlatform(value: string): string {
  const lower = value.toLowerCase();
  if (lower === "psynet") return "epic";
  if (lower === "playstation") return "ps4";
  return lower;
}

function sumNullable(
  left: number | null | undefined,
  right: number | null | undefined,
): number | null {
  if (left == null && right == null) return null;
  return (left ?? 0) + (right ?? 0);
}

function sumReplayDurations(replays: ReplayResponse[]): number | null {
  const durations = replays.map((replay) => replay.summary.duration_seconds).filter(isNumber);
  if (durations.length === 0) return null;
  return durations.reduce((total, duration) => total + duration, 0);
}

function replayDateRange(replays: ReplayResponse[]): string {
  let minMs = Infinity;
  let maxMs = -Infinity;
  for (const replay of replays) {
    const ms = Date.parse(replay.replay_date || replay.created_at);
    if (Number.isNaN(ms)) continue;
    if (ms < minMs) minMs = ms;
    if (ms > maxMs) maxMs = ms;
  }
  if (!Number.isFinite(minMs)) return "Unknown";
  const first = formatShortDate(new Date(minMs).toISOString());
  const last = formatShortDate(new Date(maxMs).toISOString());
  return first === last ? first : `${first} - ${last}`;
}
