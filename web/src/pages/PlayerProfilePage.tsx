import { AlertTriangle, FileVideo, History } from "lucide-react";
import {
  Fragment,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import {
  addPlayerStatsShare,
  deletePlayerIdentityTag,
  getPlayerKickoffSummary,
  getPlayerMovementSummary,
  getPlayerPositioningSummary,
  getPlayerPossessionSummary,
  getPlayerProfile,
  getPlayerProfileByRef,
  getPlayerStatAggregates,
  getPlayerStatOverview,
  getPlayerTimeline,
  getRankBenchmarkCohorts,
  getReplayGroup,
  listPlayerStatsShares,
  removePlayerStatsShare,
  reportPlayerIdentity,
  setPlayerIdentityTag,
  setPlayerStatsVisibility,
} from "../api";
import { lazyWithChunkLoadRecovery } from "../chunkLoadRecovery";
import { PlayerFavoriteButton } from "../favorites";
import { ballchasingPlayerUrl, PlatformIcon, rlTrackerPlayerUrl } from "../platform";
import { playerProfileIdPath } from "../playerIdentity";
import { PrivacyPanel } from "../PrivacyControls";
import { rankGroupIconUrl, rankIconUrl } from "../rank";
import { buildSeasonOptions, LATEST_SEASON_CODE } from "../seasons";
import { aerialPlaylistKinds as aerialPlaylistKindList } from "../stats/aerialKinds";
import { AerialsProfileDetail } from "../stats/aerials";
import { isIgnoredGoalTag } from "../stats/goalTagFilters";
import { GroundPlayProfileDetail } from "../stats/groundPlay";
import {
  KickoffSpawnBreakdown,
  type KickoffShapeFilter,
  type KickoffSideFilter,
} from "../stats/KickoffSpawnBreakdown";
import { buildMovementCohortCards } from "../stats/movement";
import { OutcomesProfileDetail } from "../stats/outcomes";
import {
  applyPeriodToParams,
  formatPeriodLabel,
  GAME_COUNT_BY_KIND,
  lastGamesPeriodBounds,
  latestPeriodAnchor,
  parsePeriodParam,
  PERIOD_PARAM,
  periodBounds,
  sessionPeriodBounds,
  shiftPeriodAnchor,
  type PeriodKind,
  type PeriodSelection,
} from "../stats/periods";
import {
  buildCoreProfileCards,
  buildGoalTagCards,
  buildPlayerRateCards,
  GoalTagSharePanel,
  KickoffSummaryPanel,
  PossessionSummaryPanel,
  RotationTimeSharePanel,
  type CoreProfileView,
} from "../stats/playerPanels";
import { PlayerPositioningCohorts } from "../stats/positioning";
import { completedStatGroups, statGroupById, type StatGroup } from "../stats/registry";
import {
  type ComparisonCard,
  ComparisonCardChart,
  ComparisonCardGrid,
  rankAverageEnabled,
} from "../stats/shared";
import { TouchProfileComparison } from "../stats/touches";
import type {
  CurrentUserResponse,
  EventStatSummaryResponse,
  MovementSummaryResponse,
  PlayerIdentityTag,
  PlayerProfileResponse,
  PlayerStatOverviewResponse,
  PlayerTimelineResponse,
  PlayerTimelineSession,
  PositioningSummaryResponse,
  PossessionSummaryResponse,
  RankBenchmarkCohortsResponse,
  ReplayGroupResponse,
  StatAggregateResponse,
  StatAggregateSetResponse,
} from "../types";
import {
  ApiNotice,
  Metric,
  StatusLine,
  SupplementalLoadingNotice,
  filterStatsForGroup,
  formatDuration,
  formatShortDate,
  rankFilterOptions,
  seasonFilterOptions,
  useCurrentUser,
} from "./shared";

const BoostProfileDetail = lazyWithChunkLoadRecovery(() =>
  import("../stats/boost").then((module) => ({ default: module.BoostProfileDetail })),
);
const PlayerTimelineSection = lazyWithChunkLoadRecovery(() =>
  import("../stats/playerTimeline").then((module) => ({ default: module.PlayerTimelineSection })),
);

// Mirror the aggregate-safe game stats: only show completed groups (Mechanics /
// Rotation are hidden pending a rewrite — see stats/registry.tsx), minus the
// shot map (needs the 3D scene), plus the player-scope-only Outcomes section.
const playerStatsSectionGroups: StatGroup[] = completedStatGroups.filter(
  // Mistakes are processed per replay and need the 3D clip player, so like the
  // shot map they have no career view.
  (group) => group.id !== "shot-map" && group.id !== "coaching",
);

type PlayerStatsByGroupState = {
  scope: string;
  groups: Partial<Record<string, StatAggregateSetResponse>>;
};

type PlayerOverviewSupplementalKey = "overviewCore" | "overviewGoalTags" | "overviewRotation";

type PlayerSupplementalKey =
  | PlayerOverviewSupplementalKey
  | "kickoffTaker"
  | "kickoffSupport"
  | "kickoffFilter"
  | "movementSummary"
  | "possession"
  | "positioningSummary"
  | "rankBenchmark";

type PlayerSupplementalLoadedState = {
  scope: string;
  loaded: Partial<Record<PlayerSupplementalKey, boolean>>;
};

type PlayerSupplementalLoadingState = {
  scope: string;
  loading: Partial<Record<PlayerSupplementalKey, boolean>>;
};

type PlayerSupplementalErrorState = {
  scope: string;
  errors: Partial<Record<PlayerSupplementalKey, string>>;
};

export function PlayerStatsPage({ view = "stats" }: { view?: "stats" | "timeline" } = {}) {
  const { platform = "", platformPlayerId, playerName, statGroup } = useParams();
  const isTimelineView = view === "timeline";
  const location = useLocation();
  const navigate = useNavigate();
  const currentUser = useCurrentUser();
  const routePlayerRef = platformPlayerId ?? playerName ?? "";
  const routeUsesExplicitId = platformPlayerId != null;
  const routeBasePath = routeUsesExplicitId
    ? playerProfileIdPath(platform, routePlayerRef)
    : `/players/${encodeURIComponent(platform)}/${encodeURIComponent(routePlayerRef)}`;
  const [playerSummary, setPlayerSummary] = useState<PlayerProfileResponse | null>(null);
  const resolvedPlatform = playerSummary?.platform ?? platform;
  const resolvedPlatformPlayerId =
    playerSummary?.platform_player_id ?? (routeUsesExplicitId ? routePlayerRef : "");
  const hasResolvedPlayer = resolvedPlatform.length > 0 && resolvedPlatformPlayerId.length > 0;
  const playerStatsSearchParams = useMemo(
    () => playerStatsRequestSearchParams(location.search),
    [location.search],
  );
  const playerStatsSearch = playerStatsSearchParams.toString();
  const rankBenchmarkSearch = useMemo(
    () => rankBenchmarkRequestSearch(playerStatsSearch, location.search),
    [location.search, playerStatsSearch],
  );
  const kickoffSpawnSearch = useMemo(
    () => kickoffSpawnRequestSearch(playerStatsSearch, location.search),
    [location.search, playerStatsSearch],
  );
  const statsScope = useMemo(
    () => `${resolvedPlatform}\n${resolvedPlatformPlayerId}\n${playerStatsSearch}`,
    [playerStatsSearch, resolvedPlatform, resolvedPlatformPlayerId],
  );
  const playerReplayParams = useMemo(
    () => playerReplaySetParams(resolvedPlatform, resolvedPlatformPlayerId, playerStatsSearch),
    [playerStatsSearch, resolvedPlatform, resolvedPlatformPlayerId],
  );
  const activeGroup = useMemo(
    () => statGroupById(statGroup, playerStatsSectionGroups) ?? playerStatsSectionGroups[0]!,
    [statGroup],
  );
  // Mirror the section + segment filters in the address bar so the current view
  // is always shareable, even before the first nav click writes them explicitly.
  useEffect(() => {
    // The timeline view has its own URL shape (no /stats/<group> segment).
    if (isTimelineView) return;
    const canonical = canonicalPlayerStatsPath(routeBasePath, activeGroup.id, location.search);
    const current = `${location.pathname}${location.search}`;
    if (current !== canonical) {
      navigate(canonical, { replace: true });
    }
  }, [activeGroup.id, isTimelineView, location.pathname, location.search, navigate, routeBasePath]);
  // When reached via a replay-group leaderboard drill-down, the `group` param is
  // already threaded into every stat fetch (so the numbers are group-scoped);
  // resolve the group here only to label the banner + offer a way back.
  const groupScopeId = playerStatsSearchParams.get("group");
  const [groupScope, setGroupScope] = useState<ReplayGroupResponse | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!groupScopeId) {
      setGroupScope(null);
      return;
    }
    getReplayGroup(groupScopeId)
      .then((response) => {
        if (!cancelled) setGroupScope(response);
      })
      .catch(() => {
        if (!cancelled) setGroupScope(null);
      });
    return () => {
      cancelled = true;
    };
  }, [groupScopeId]);
  const [statsByGroup, setStatsByGroup] = useState<PlayerStatsByGroupState>({
    scope: "",
    groups: {},
  });
  const [overviews, setOverviews] = useState<
    Partial<Record<PlayerOverviewSupplementalKey, PlayerStatOverviewResponse>>
  >({});
  const [kickoffTakerSummary, setKickoffTakerSummary] = useState<EventStatSummaryResponse | null>(
    null,
  );
  const [kickoffSupportSummary, setKickoffSupportSummary] =
    useState<EventStatSummaryResponse | null>(null);
  const [kickoffFilterSummary, setKickoffFilterSummary] = useState<EventStatSummaryResponse | null>(
    null,
  );
  const [movementSummary, setMovementSummary] = useState<MovementSummaryResponse | null>(null);
  const [possessionSummary, setPossessionSummary] = useState<PossessionSummaryResponse | null>(
    null,
  );
  const [positioningSummary, setPositioningSummary] = useState<PositioningSummaryResponse | null>(
    null,
  );
  const [rankBenchmarkCohorts, setRankBenchmarkCohorts] =
    useState<RankBenchmarkCohortsResponse | null>(null);
  const [supplementalLoaded, setSupplementalLoaded] = useState<PlayerSupplementalLoadedState>({
    scope: "",
    loaded: {},
  });
  const [supplementalLoading, setSupplementalLoading] = useState<PlayerSupplementalLoadingState>({
    scope: "",
    loading: {},
  });
  const [supplementalErrors, setSupplementalErrors] = useState<PlayerSupplementalErrorState>({
    scope: "",
    errors: {},
  });
  const [loading, setLoading] = useState(true);
  const [statsLoading, setStatsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  const scopedStatsByGroup = statsByGroup.scope === statsScope ? statsByGroup.groups : {};
  const stats = scopedStatsByGroup[activeGroup.id] ?? null;
  const overview = playerOverviewForGroup(activeGroup.id, overviews);
  const scopedSupplementalLoaded =
    supplementalLoaded.scope === statsScope ? supplementalLoaded.loaded : {};
  const scopedSupplementalLoading =
    supplementalLoading.scope === statsScope ? supplementalLoading.loading : {};
  const scopedSupplementalErrors =
    supplementalErrors.scope === statsScope ? supplementalErrors.errors : {};
  const activeSupplementalKeys = useMemo(
    () => playerSupplementalKeysForGroup(activeGroup.id),
    [activeGroup.id],
  );
  const activeSupplementalKeyList = activeSupplementalKeys.join("|");
  const activeSupplementalLoading = activeSupplementalKeys.some(
    (key) => scopedSupplementalLoading[key],
  );
  const activeSupplementalError =
    activeSupplementalKeys.map((key) => scopedSupplementalErrors[key]).find(Boolean) ?? null;
  const rlTrackerPlayerName =
    playerSummary?.display_name ??
    playerSummary?.current_display_name ??
    playerSummary?.public_display_name ??
    null;
  const resolvedPlayerDisplayName =
    playerSummary?.display_name ??
    playerSummary?.current_display_name ??
    playerSummary?.public_display_name ??
    routePlayerRef;
  const rlTrackerUrl = useMemo(
    () => rlTrackerPlayerUrl(resolvedPlatform, resolvedPlatformPlayerId, rlTrackerPlayerName),
    [resolvedPlatform, resolvedPlatformPlayerId, rlTrackerPlayerName],
  );
  const ballchasingUrl = useMemo(
    () => ballchasingPlayerUrl(resolvedPlatform, resolvedPlatformPlayerId, rlTrackerPlayerName),
    [resolvedPlatform, resolvedPlatformPlayerId, rlTrackerPlayerName],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPlayerSummary(null);
    const request = routeUsesExplicitId ? getPlayerProfile : getPlayerProfileByRef;
    request(platform, routePlayerRef, playerStatsSearchParams)
      .catch((err: Error) => {
        // The profile endpoint 404s when the filtered replay set is empty, so
        // a period with no games (e.g. "Day" before today's first session)
        // would blank the whole page — including the period selector needed to
        // escape it. Fall back to the period-unscoped profile and let the stat
        // panels render their zero states.
        if (!playerStatsSearchParams.has("period")) throw err;
        const unscoped = new URLSearchParams(playerStatsSearchParams);
        unscoped.delete("period");
        unscoped.delete("replay-date-after");
        unscoped.delete("replay-date-before");
        unscoped.delete("min-season");
        unscoped.delete("max-season");
        return request(platform, routePlayerRef, unscoped);
      })
      .then((response) => {
        if (!cancelled) setPlayerSummary(response);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [platform, playerStatsSearchParams, routePlayerRef, routeUsesExplicitId]);

  useEffect(() => {
    setStatsByGroup({ scope: statsScope, groups: {} });
    setSupplementalLoaded({ scope: statsScope, loaded: {} });
    setSupplementalLoading({ scope: statsScope, loading: {} });
    setSupplementalErrors({ scope: statsScope, errors: {} });
    setStatsError(null);
    setStatsLoading(true);
    setOverviews({});
    setKickoffTakerSummary(null);
    setKickoffSupportSummary(null);
    setKickoffFilterSummary(null);
    setMovementSummary(null);
    setPossessionSummary(null);
    setPositioningSummary(null);
    setRankBenchmarkCohorts(null);
  }, [statsScope]);

  // Refetch only the rank-benchmark supplemental when rank-benchmark-* URL
  // params change, without unmounting the profile or invalidating other tabs.
  useEffect(() => {
    setSupplementalLoaded((current) => {
      if (current.scope !== statsScope || !current.loaded.rankBenchmark) return current;
      const nextLoaded = { ...current.loaded };
      delete nextLoaded.rankBenchmark;
      return { scope: statsScope, loaded: nextLoaded };
    });
    setSupplementalLoading((current) => {
      if (current.scope !== statsScope || !current.loading.rankBenchmark) return current;
      const nextLoading = { ...current.loading };
      delete nextLoading.rankBenchmark;
      return { scope: statsScope, loading: nextLoading };
    });
  }, [rankBenchmarkSearch, statsScope]);

  // Refetch only the kickoff taker/support supplementals when kickoff spawn
  // filters change, without unmounting the profile or busting other caches.
  useEffect(() => {
    setSupplementalLoaded((current) => {
      if (
        current.scope !== statsScope ||
        (!current.loaded.kickoffTaker && !current.loaded.kickoffSupport)
      ) {
        return current;
      }
      const nextLoaded = { ...current.loaded };
      delete nextLoaded.kickoffTaker;
      delete nextLoaded.kickoffSupport;
      return { scope: statsScope, loaded: nextLoaded };
    });
    setSupplementalLoading((current) => {
      if (
        current.scope !== statsScope ||
        (!current.loading.kickoffTaker && !current.loading.kickoffSupport)
      ) {
        return current;
      }
      const nextLoading = { ...current.loading };
      delete nextLoading.kickoffTaker;
      delete nextLoading.kickoffSupport;
      return { scope: statsScope, loading: nextLoading };
    });
  }, [kickoffSpawnSearch, statsScope]);

  useEffect(() => {
    let cancelled = false;
    if (!hasResolvedPlayer || isTimelineView) {
      setStatsLoading(false);
      setStatsError(null);
      return () => {
        cancelled = true;
      };
    }
    if (stats) {
      setStatsLoading(false);
      setStatsError(null);
      return () => {
        cancelled = true;
      };
    }

    setStatsLoading(true);
    setStatsError(null);
    getPlayerStatAggregates(
      resolvedPlatform,
      resolvedPlatformPlayerId,
      playerAggregateSearchParams(activeGroup.id, playerStatsSearch),
      activeGroup.terms,
      playerAggregateRequestOptions(activeGroup.id),
    )
      .then((response) => {
        if (cancelled) return;
        setStatsByGroup((current) => {
          const groups = current.scope === statsScope ? current.groups : {};
          return { scope: statsScope, groups: { ...groups, [activeGroup.id]: response } };
        });
      })
      .catch((err: Error) => {
        if (!cancelled) setStatsError(err.message);
      })
      .finally(() => {
        if (!cancelled) setStatsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeGroup,
    hasResolvedPlayer,
    isTimelineView,
    playerStatsSearch,
    resolvedPlatform,
    resolvedPlatformPlayerId,
    stats,
    statsScope,
  ]);

  function applySupplementalResponse(
    key: PlayerSupplementalKey,
    response:
      | PlayerStatOverviewResponse
      | EventStatSummaryResponse
      | MovementSummaryResponse
      | PossessionSummaryResponse
      | PositioningSummaryResponse
      | RankBenchmarkCohortsResponse,
  ) {
    if (isPlayerOverviewSupplementalKey(key)) {
      setOverviews((current) => ({
        ...current,
        [key]: response as PlayerStatOverviewResponse,
      }));
    } else if (key === "kickoffTaker") {
      setKickoffTakerSummary(response as EventStatSummaryResponse);
    } else if (key === "kickoffSupport") {
      setKickoffSupportSummary(response as EventStatSummaryResponse);
    } else if (key === "kickoffFilter") {
      setKickoffFilterSummary(response as EventStatSummaryResponse);
    } else if (key === "movementSummary") {
      setMovementSummary(response as MovementSummaryResponse);
    } else if (key === "possession") {
      setPossessionSummary(response as PossessionSummaryResponse);
    } else if (key === "rankBenchmark") {
      setRankBenchmarkCohorts(response as RankBenchmarkCohortsResponse);
    } else {
      setPositioningSummary(response as PositioningSummaryResponse);
    }
  }

  function markSupplementalLoaded(key: PlayerSupplementalKey) {
    setSupplementalLoaded((current) => {
      const loaded = current.scope === statsScope ? current.loaded : {};
      return { scope: statsScope, loaded: { ...loaded, [key]: true } };
    });
  }

  function markSupplementalLoading(key: PlayerSupplementalKey, loading: boolean) {
    setSupplementalLoading((current) => {
      const currentLoading = current.scope === statsScope ? current.loading : {};
      return {
        scope: statsScope,
        loading: { ...currentLoading, [key]: loading },
      };
    });
  }

  function markSupplementalError(key: PlayerSupplementalKey, message: string | null) {
    setSupplementalErrors((current) => {
      const errors = current.scope === statsScope ? current.errors : {};
      const nextErrors = { ...errors };
      if (message) {
        nextErrors[key] = message;
      } else {
        delete nextErrors[key];
      }
      return { scope: statsScope, errors: nextErrors };
    });
  }

  useEffect(() => {
    const missingKeys = activeSupplementalKeys.filter(
      (key) => !scopedSupplementalLoaded[key] && !scopedSupplementalLoading[key],
    );
    if (!hasResolvedPlayer || isTimelineView) return;
    if (missingKeys.length === 0) return;

    let cancelled = false;
    for (const key of missingKeys) {
      const supplementalSearch =
        key === "rankBenchmark"
          ? rankBenchmarkSearch
          : key === "kickoffTaker" || key === "kickoffSupport"
            ? kickoffSpawnSearch
            : playerStatsSearch;
      markSupplementalLoading(key, true);
      markSupplementalError(key, null);
      fetchPlayerSupplemental(
        key,
        activeGroup.id,
        resolvedPlatform,
        resolvedPlatformPlayerId,
        supplementalSearch,
      )
        .then((response) => {
          if (!cancelled) applySupplementalResponse(key, response);
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            markSupplementalError(
              key,
              err instanceof Error ? err.message : "Failed to load supplemental stats.",
            );
          }
        })
        .finally(() => {
          if (!cancelled) {
            markSupplementalLoaded(key);
          }
          // Always clear the loading bit even if the user switched tabs mid-flight,
          // otherwise returning to a tab sharing this supplemental stays stuck loading.
          markSupplementalLoading(key, false);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [
    activeGroup.id,
    activeSupplementalKeyList,
    hasResolvedPlayer,
    isTimelineView,
    kickoffSpawnSearch,
    playerStatsSearch,
    rankBenchmarkSearch,
    resolvedPlatform,
    resolvedPlatformPlayerId,
    scopedSupplementalLoaded,
    statsScope,
  ]);

  return (
    <section className="page player-stats-page">
      <header className="page-header">
        <div>
          {groupScopeId ? (
            <p className="eyebrow">
              <Link
                className="primary-link"
                to={`/replay-groups/${encodeURIComponent(groupScopeId)}/stats/${activeGroup.id}`}
              >
                ← {groupScope?.name ?? "Replay group"}
              </Link>
              <span className="eyebrow-scope-note"> · stats scoped to this group</span>
            </p>
          ) : (
            <p className="eyebrow">Player stats</p>
          )}
          <h1 className="player-profile-title">
            {playerSummary ? (
              <PlatformIcon
                platform={playerSummary.platform}
                platformPlayerId={playerSummary.platform_player_id}
                rlTrackerPlayerName={rlTrackerPlayerName}
                linkToRlTracker
              />
            ) : null}
            <span>{resolvedPlayerDisplayName}</span>
          </h1>
        </div>
        <div className="button-row">
          {hasResolvedPlayer && rlTrackerUrl ? (
            <a
              className="secondary-button"
              href={rlTrackerUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalSiteLogo site="trn" />
              TRN
            </a>
          ) : null}
          {hasResolvedPlayer && ballchasingUrl ? (
            <a
              className="secondary-button"
              href={ballchasingUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalSiteLogo site="ballchasing" />
              Ballchasing
            </a>
          ) : null}
          {hasResolvedPlayer ? (
            <Link className="secondary-button" to={`/replays?${playerReplayParams.toString()}`}>
              <FileVideo size={16} />
              Replays
            </Link>
          ) : null}
          {hasResolvedPlayer ? (
            <PlayerFavoriteButton
              enabled={currentUser != null}
              platform={resolvedPlatform}
              platformPlayerId={resolvedPlatformPlayerId}
            />
          ) : null}
          {playerSummary ? (
            <PlayerModerationControls
              currentUser={currentUser}
              player={playerSummary}
              onPlayerChange={setPlayerSummary}
            />
          ) : null}
        </div>
      </header>
      {playerSummary && playerSummary.viewer_can_manage ? (
        <PrivacyPanel
          visibility={playerSummary.visibility}
          onVisibilityChange={async (next) => {
            await setPlayerStatsVisibility(
              playerSummary.platform,
              playerSummary.platform_player_id,
              next,
            );
            setPlayerSummary({ ...playerSummary, visibility: next });
          }}
          listShares={() =>
            listPlayerStatsShares(playerSummary.platform, playerSummary.platform_player_id)
          }
          addShare={(target) =>
            addPlayerStatsShare(playerSummary.platform, playerSummary.platform_player_id, target)
          }
          removeShare={(target) =>
            removePlayerStatsShare(playerSummary.platform, playerSummary.platform_player_id, target)
          }
          currentUserId={currentUser?.id ?? null}
        />
      ) : null}
      <StatusLine loading={loading} error={error} />
      {playerSummary ? (
        <>
          <div className="summary-grid">
            <div className="metric">
              <span>Replays</span>
              <strong className="metric-with-action">
                {playerSummary.replay_count.toLocaleString()}
                <Link
                  className="metric-action-chip"
                  to={`/replays?${playerReplayParams.toString()}`}
                  title="View player replays"
                >
                  <FileVideo size={14} />
                </Link>
              </strong>
            </div>
            <Metric label="Active" value={formatDuration(stats?.active_time_seconds ?? null)} />
            <Metric label="First seen" value={formatShortDate(playerSummary.first_seen_at)} />
            <Metric label="Last seen" value={formatShortDate(playerSummary.last_seen_at)} />
          </div>
          {playerSummary.names.length > 0 ? (
            <div className="player-name-aliases">
              {playerSummary.names.map((name) => (
                <span key={name.name} title={`${name.replay_count.toLocaleString()} replays`}>
                  {name.name}
                </span>
              ))}
            </div>
          ) : null}
          {playerSummary.tags.length > 0 ? (
            <div className="player-tag-chips">
              {playerSummary.tags.map((tag) => (
                <span
                  key={tag.tag}
                  className={tag.exclude_from_aggregates ? "is-excluding" : undefined}
                  title={tag.note ?? undefined}
                >
                  {humanizeSlug(tag.tag)}
                  {tag.exclude_from_aggregates ? " · excluded" : ""}
                </span>
              ))}
            </div>
          ) : null}

          <PlayerStatsSegmentBar rankBenchmark={rankBenchmarkCohorts} />
          {hasResolvedPlayer ? (
            <PlayerPeriodSelect
              platform={resolvedPlatform}
              platformPlayerId={resolvedPlatformPlayerId}
              routeBasePath={routeBasePath}
              requestSearch={playerStatsSearch}
              onTimeline={isTimelineView}
            />
          ) : null}
          {isTimelineView ? (
            <>
              <PlayerStatSectionsNav
                routeBasePath={routeBasePath}
                search={location.search}
                activeId="timeline"
              />
              {hasResolvedPlayer ? (
                <Suspense fallback={<StatusLine loading error={null} />}>
                  <PlayerTimelineSection
                    platform={resolvedPlatform}
                    platformPlayerId={resolvedPlatformPlayerId}
                    routeBasePath={routeBasePath}
                    requestSearch={playerStatsSearch}
                    search={location.search}
                  />
                </Suspense>
              ) : null}
            </>
          ) : null}
          {!isTimelineView ? <StatusLine loading={statsLoading} error={null} /> : null}
          {statsError ? <ApiNotice label="Player stats" message={statsError} /> : null}
          {!isTimelineView && stats ? (
            <PlayerAggregateStatsSections
              activeGroup={activeGroup}
              kickoffFilterSummary={kickoffFilterSummary}
              kickoffSupportSummary={kickoffSupportSummary}
              kickoffTakerSummary={kickoffTakerSummary}
              movementSummary={movementSummary}
              possessionSummary={possessionSummary}
              positioningSummary={positioningSummary}
              rankBenchmarkCohorts={rankBenchmarkCohorts}
              supplementalError={activeSupplementalError}
              supplementalLoading={activeSupplementalLoading}
              overview={overview}
              platform={resolvedPlatform}
              platformPlayerId={resolvedPlatformPlayerId}
              playerName={resolvedPlayerDisplayName}
              routeBasePath={routeBasePath}
              search={location.search}
              stats={stats}
            />
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function PlayerModerationControls({
  currentUser,
  player,
  onPlayerChange,
}: {
  currentUser: CurrentUserResponse | null;
  player: PlayerProfileResponse;
  onPlayerChange: (player: PlayerProfileResponse) => void;
}) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const smurfTag = player.tags.find((tag) => tag.tag === "smurf");

  async function reportSmurf() {
    setPending(true);
    setMessage(null);
    try {
      await reportPlayerIdentity(player.platform, player.platform_player_id, {
        report_type: "smurf",
      });
      setMessage("Smurf report submitted.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Failed to report player.");
    } finally {
      setPending(false);
    }
  }

  async function toggleSmurfTag() {
    setPending(true);
    setMessage(null);
    try {
      if (smurfTag) {
        await deletePlayerIdentityTag(player.platform, player.platform_player_id, "smurf");
        onPlayerChange({
          ...player,
          tags: player.tags.filter((tag) => tag.tag !== "smurf"),
        });
        setMessage("Smurf tag removed.");
      } else {
        const tag = await setPlayerIdentityTag(
          player.platform,
          player.platform_player_id,
          "smurf",
          {
            exclude_from_aggregates: true,
          },
        );
        onPlayerChange({
          ...player,
          tags: upsertPlayerTag(player.tags, tag),
        });
        setMessage("Smurf tag applied.");
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Failed to update player tag.");
    } finally {
      setPending(false);
    }
  }

  if (!currentUser) return null;

  return (
    <div className="player-moderation-controls">
      {currentUser.is_admin ? (
        <button
          className={`secondary-button ${smurfTag ? "is-danger" : ""}`.trim()}
          type="button"
          disabled={pending}
          onClick={toggleSmurfTag}
          title={
            smurfTag
              ? "Remove the smurf tag and restore aggregate eligibility after benchmark refresh"
              : "Mark this player as a smurf and exclude them from aggregate leaderboards"
          }
        >
          <AlertTriangle size={16} />
          {smurfTag ? "Unmark smurf" : "Mark smurf"}
        </button>
      ) : (
        <button type="button" disabled={pending} onClick={reportSmurf}>
          <AlertTriangle size={16} />
          Report smurf
        </button>
      )}
      {message ? <span className="player-moderation-message">{message}</span> : null}
    </div>
  );
}

function upsertPlayerTag(tags: PlayerIdentityTag[], next: PlayerIdentityTag): PlayerIdentityTag[] {
  const existing = tags.findIndex((tag) => tag.tag === next.tag);
  if (existing < 0) return [...tags, next].sort((a, b) => a.tag.localeCompare(b.tag));
  return tags.map((tag, index) => (index === existing ? next : tag));
}

function humanizeSlug(value: string): string {
  return value
    .split(/[-_]/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function playerReplaySetParams(
  platform: string,
  platformPlayerId: string,
  search: string,
): URLSearchParams {
  const params = stripKickoffSpawnParams(new URLSearchParams(search));
  params.delete("offset");
  params.set("player-id", `${platform}:${platformPlayerId}`);
  return params;
}

function ExternalSiteLogo({ site }: { site: "trn" | "ballchasing" }) {
  const logo =
    site === "trn"
      ? {
          src: "https://cdn-1.webcatalog.io/catalog/tracker-network/tracker-network-icon-filled-256.png?v=1780880112878",
          className: "external-site-logo-trn",
          label: "Tracker Network",
        }
      : {
          src: "https://ballchasing.com/static/logo-sm.png",
          className: "external-site-logo-ballchasing",
          label: "ballchasing.com",
        };
  return (
    <img
      className={`external-site-logo ${logo.className}`}
      src={logo.src}
      alt=""
      title={logo.label}
    />
  );
}

// The player timeline URL, dropping any active period scope (the timeline has
// its own timeframe selector; carrying a period's date/season bounds over would
// invisibly clip the chart).
function playerTimelinePath(routeBasePath: string, search: string): string {
  const params = stripKickoffSpawnParams(new URLSearchParams(search));
  if (params.has("period")) {
    params.delete("period");
    params.delete("replay-date-after");
    params.delete("replay-date-before");
    params.delete("min-season");
    params.delete("max-season");
  }
  const query = params.toString();
  return `${routeBasePath}/timeline${query ? `?${query}` : ""}`;
}

// The stat-section tabs shared by the career stats pages and the timeline tab.
function PlayerStatSectionsNav({
  routeBasePath,
  search,
  activeId,
}: {
  routeBasePath: string;
  search: string;
  activeId: string;
}) {
  return (
    <nav className="stat-group-nav" aria-label="Player stat sections">
      {playerStatsSectionGroups.map((group) => {
        const GroupIcon = group.icon;
        return (
          <Link
            key={group.id}
            className={`stat-group-link ${group.id === activeId ? "active" : ""}`}
            to={playerStatGroupPath(routeBasePath, group.id, search)}
          >
            <GroupIcon size={16} />
            <span>{group.label}</span>
          </Link>
        );
      })}
      <Link
        className={`stat-group-link ${activeId === "timeline" ? "active" : ""}`}
        to={playerTimelinePath(routeBasePath, search)}
      >
        <History size={16} />
        <span>Timeline</span>
      </Link>
    </nav>
  );
}

function playerStatGroupPath(routeBasePath: string, groupId: string, search: string): string {
  const params = new URLSearchParams(search);
  if (groupId !== "kickoffs") {
    stripKickoffSpawnParams(params);
  }
  const query = params.toString();
  const path = `${routeBasePath}/stats/${encodeURIComponent(groupId)}`;
  return query ? `${path}?${query}` : path;
}

function stripKickoffSpawnParams(params: URLSearchParams): URLSearchParams {
  params.delete("kickoff-shape");
  params.delete("kickoff_shape");
  params.delete("kickoff-side");
  params.delete("kickoff_side");
  return params;
}

// The fully explicit URL for the section + segment filters currently in view.
// The section nav and segment bar already write these on interaction, but the
// initial render falls back to implicit defaults (e.g. Core / 2v2 / Ranked with
// a bare `…/stats` URL). Normalizing to this path keeps the address bar an exact
// mirror of what's on screen, so any view is shareable from first load.
function canonicalPlayerStatsPath(routeBasePath: string, groupId: string, search: string): string {
  const params = new URLSearchParams(search);
  if (groupId !== "kickoffs") {
    stripKickoffSpawnParams(params);
  }
  const teamSize = playerSegmentValue(params, "team-size");
  params.set("team-size", teamSize === "" ? allPlayerTeamSizes : teamSize);
  const gameType = playerSegmentValue(params, "game-type");
  params.set("game-type", gameType === "" ? anyPlayerGameType : gameType);
  const query = params.toString();
  const path = `${routeBasePath}/stats/${encodeURIComponent(groupId)}`;
  return query ? `${path}?${query}` : path;
}

function playerAggregateSearchParams(groupId: string, search: string): URLSearchParams {
  const params = new URLSearchParams(search);
  return groupId === "kickoffs" ? params : stripKickoffSpawnParams(params);
}

function playerAggregateRequestOptions(groupId: string): {
  includeRotationHistogram: boolean;
} {
  return {
    includeRotationHistogram: groupId === "positioning" || groupId === "rotation",
  };
}

function kickoffShapeFilterFromSearch(search: string): KickoffShapeFilter {
  const value = new URLSearchParams(search).get("kickoff-shape");
  return value === "diagonal" || value === "center_offset" || value === "center" ? value : "all";
}

function kickoffSideFilterFromSearch(search: string): KickoffSideFilter {
  const value = new URLSearchParams(search).get("kickoff-side");
  return value === "left" || value === "right" ? value : "all";
}

const playerOverviewSupplementalKeys = [
  "overviewCore",
  "overviewGoalTags",
  "overviewRotation",
] as const;

function isPlayerOverviewSupplementalKey(
  key: PlayerSupplementalKey,
): key is PlayerOverviewSupplementalKey {
  return (playerOverviewSupplementalKeys as readonly string[]).includes(key);
}

function overviewSupplementalKeyForGroup(groupId: string): PlayerOverviewSupplementalKey | null {
  if (groupId === "goals") {
    return "overviewGoalTags";
  }
  if (groupId === "positioning" || groupId === "rotation") {
    return "overviewRotation";
  }
  if (groupId === "core") {
    return "overviewCore";
  }
  return null;
}

function playerOverviewForGroup(
  groupId: string,
  overviews: Partial<Record<PlayerOverviewSupplementalKey, PlayerStatOverviewResponse>>,
): PlayerStatOverviewResponse | null {
  const key = overviewSupplementalKeyForGroup(groupId);
  if (!key) return null;
  if (key === "overviewCore") {
    return (
      overviews.overviewCore ?? overviews.overviewGoalTags ?? overviews.overviewRotation ?? null
    );
  }
  return overviews[key] ?? null;
}

function playerSupplementalKeysForGroup(groupId: string): PlayerSupplementalKey[] {
  const overviewKey = overviewSupplementalKeyForGroup(groupId);
  const keys = playerSupplementalBaseKeysForGroup(groupId, overviewKey);
  // The rank-average cohorts back the rate cards (every non-kickoff group) and
  // the movement/boost/possession/positioning cohort charts, so fetch them for
  // any group that renders those. Kickoffs has no rate cards. Gated centrally so
  // the provisional cohort can be disabled in one place (AGENTS.md).
  if (rankAverageEnabled() && groupId !== "kickoffs") {
    keys.push("rankBenchmark");
  }
  return keys;
}

function playerSupplementalBaseKeysForGroup(
  groupId: string,
  overviewKey: PlayerOverviewSupplementalKey | null,
): PlayerSupplementalKey[] {
  if (groupId === "core" && overviewKey) {
    return [overviewKey];
  }
  if (groupId === "movement") {
    return ["movementSummary"];
  }
  if (groupId === "positioning") {
    // overview backs the rotation time-share panel; positioningSummary backs the
    // You/Teammates/Opponents comparison graphs.
    return overviewKey ? [overviewKey, "positioningSummary"] : ["positioningSummary"];
  }
  if ((groupId === "goals" || groupId === "rotation") && overviewKey) {
    return [overviewKey];
  }
  if (groupId === "kickoffs") {
    return ["kickoffTaker", "kickoffSupport", "kickoffFilter"];
  }
  if (groupId === "possession" || groupId === "possession-territory") {
    return ["possession"];
  }
  return [];
}

function fetchPlayerSupplemental(
  key: PlayerSupplementalKey,
  _groupId: string,
  platform: string,
  platformPlayerId: string,
  search: string,
): Promise<
  | PlayerStatOverviewResponse
  | EventStatSummaryResponse
  | MovementSummaryResponse
  | PossessionSummaryResponse
  | PositioningSummaryResponse
  | RankBenchmarkCohortsResponse
> {
  if (key === "rankBenchmark") {
    const params = playerStatsRequestSearchParams(search);
    copyParams(params, new URLSearchParams(search), RANK_BENCHMARK_PARAMS);
    return getRankBenchmarkCohorts(platform, platformPlayerId, params);
  }
  if (key === "kickoffTaker" || key === "kickoffSupport") {
    const params = playerStatsRequestSearchParams(search);
    copyParams(params, new URLSearchParams(search), KICKOFF_SPAWN_PARAMS);
    return getPlayerKickoffSummary(
      platform,
      platformPlayerId,
      params,
      key === "kickoffTaker" ? "taker" : "support",
    );
  }
  const params = playerStatsRequestSearchParams(search);
  if (isPlayerOverviewSupplementalKey(key)) {
    params.set("include-goal-tags", String(key === "overviewGoalTags"));
    params.set("include-rotation", String(key === "overviewRotation"));
    return getPlayerStatOverview(platform, platformPlayerId, params);
  }
  if (key === "kickoffFilter") {
    // This summary powers the spawn-shape controls. Keep it role-neutral so
    // support appearances still contribute to the available kickoff types; the
    // taker/support panels above fetch their own role-scoped summaries.
    return getPlayerKickoffSummary(platform, platformPlayerId, stripKickoffSpawnParams(params));
  }
  if (key === "positioningSummary") {
    return getPlayerPositioningSummary(platform, platformPlayerId, params);
  }
  if (key === "movementSummary") {
    return getPlayerMovementSummary(platform, platformPlayerId, params);
  }
  return getPlayerPossessionSummary(platform, platformPlayerId, params);
}

type PlayerStatsOutcomeKey = "wins" | "losses";

type PlayerStatsOutcomeBundle = {
  key: PlayerStatsOutcomeKey;
  label: string;
  stats: StatAggregateSetResponse | null;
  overview: PlayerStatOverviewResponse | null;
  kickoffTakerSummary: EventStatSummaryResponse | null;
  kickoffSupportSummary: EventStatSummaryResponse | null;
  kickoffFilterSummary: EventStatSummaryResponse | null;
  movementSummary: MovementSummaryResponse | null;
  possessionSummary: PossessionSummaryResponse | null;
  positioningSummary: PositioningSummaryResponse | null;
  rankBenchmarkCohorts: RankBenchmarkCohortsResponse | null;
  search: string;
};

type PlayerStatsOutcomeLoadState = {
  bundles: PlayerStatsOutcomeBundle[];
  loading: boolean;
  error: string | null;
};

const playerOutcomeOptions: Array<{
  key: PlayerStatsOutcomeKey;
  label: string;
  queryValue: "win" | "loss";
}> = [
  { key: "wins", label: "Wins", queryValue: "win" },
  { key: "losses", label: "Losses", queryValue: "loss" },
];

function emptyPlayerStatsOutcomeBundle(
  key: PlayerStatsOutcomeKey,
  label: string,
  search: string,
): PlayerStatsOutcomeBundle {
  return {
    key,
    label,
    stats: null,
    overview: null,
    kickoffTakerSummary: null,
    kickoffSupportSummary: null,
    kickoffFilterSummary: null,
    movementSummary: null,
    possessionSummary: null,
    positioningSummary: null,
    rankBenchmarkCohorts: null,
    search,
  };
}

function bundleWithSupplementalResponse(
  bundle: PlayerStatsOutcomeBundle,
  key: PlayerSupplementalKey,
  response:
    | PlayerStatOverviewResponse
    | EventStatSummaryResponse
    | MovementSummaryResponse
    | PossessionSummaryResponse
    | PositioningSummaryResponse
    | RankBenchmarkCohortsResponse,
): PlayerStatsOutcomeBundle {
  if (isPlayerOverviewSupplementalKey(key)) {
    return { ...bundle, overview: response as PlayerStatOverviewResponse };
  }
  if (key === "kickoffTaker") {
    return { ...bundle, kickoffTakerSummary: response as EventStatSummaryResponse };
  }
  if (key === "kickoffSupport") {
    return { ...bundle, kickoffSupportSummary: response as EventStatSummaryResponse };
  }
  if (key === "kickoffFilter") {
    return { ...bundle, kickoffFilterSummary: response as EventStatSummaryResponse };
  }
  if (key === "movementSummary") {
    return { ...bundle, movementSummary: response as MovementSummaryResponse };
  }
  if (key === "possession") {
    return { ...bundle, possessionSummary: response as PossessionSummaryResponse };
  }
  if (key === "rankBenchmark") {
    return { ...bundle, rankBenchmarkCohorts: response as RankBenchmarkCohortsResponse };
  }
  return { ...bundle, positioningSummary: response as PositioningSummaryResponse };
}

function usePlayerOutcomeStatBundles({
  activeGroup,
  enabled,
  platform,
  platformPlayerId,
  search,
}: {
  activeGroup: StatGroup;
  enabled: boolean;
  platform: string;
  platformPlayerId: string;
  search: string;
}): PlayerStatsOutcomeLoadState {
  const [state, setState] = useState<PlayerStatsOutcomeLoadState>({
    bundles: [],
    loading: false,
    error: null,
  });
  const supplementalKeys = useMemo(
    () => playerSupplementalKeysForGroup(activeGroup.id),
    [activeGroup.id],
  );
  const supplementalKeyList = supplementalKeys.join("|");

  useEffect(() => {
    let cancelled = false;
    if (!enabled) {
      setState({ bundles: [], loading: false, error: null });
      return () => {
        cancelled = true;
      };
    }

    setState({ bundles: [], loading: true, error: null });
    Promise.all(
      playerOutcomeOptions.map(async (option) => {
        const outcomeSearch = searchWithPlayerOutcome(search, option.queryValue);
        const [stats, supplementalResponses] = await Promise.all([
          getPlayerStatAggregates(
            platform,
            platformPlayerId,
            playerAggregateSearchParams(activeGroup.id, outcomeSearch),
            activeGroup.terms,
            playerAggregateRequestOptions(activeGroup.id),
          ),
          Promise.all(
            supplementalKeys.map(async (key) => ({
              key,
              response: await fetchPlayerSupplemental(
                key,
                activeGroup.id,
                platform,
                platformPlayerId,
                outcomeSearch,
              ),
            })),
          ),
        ]);
        let bundle: PlayerStatsOutcomeBundle = {
          ...emptyPlayerStatsOutcomeBundle(option.key, option.label, outcomeSearch),
          stats,
        };
        for (const { key, response } of supplementalResponses) {
          bundle = bundleWithSupplementalResponse(bundle, key, response);
        }
        return bundle;
      }),
    )
      .then((bundles) => {
        if (!cancelled) setState({ bundles, loading: false, error: null });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({
            bundles: [],
            loading: false,
            error: err instanceof Error ? err.message : "Failed to load win/loss stats.",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeGroup,
    enabled,
    platform,
    platformPlayerId,
    search,
    supplementalKeyList,
    supplementalKeys,
  ]);

  return state;
}

// Top-level career segmentation: team size and competitive context are
// orthogonal dimensions (see docs/stats-principles.md) and govern every
// panel on the player stats page through the shared replay-set params.
const defaultPlayerTeamSize = "2";
const defaultPlayerGameType = "ranked";
const allPlayerTeamSizes = "all";
const anyPlayerGameType = "any";

const teamSizeSegmentOptions = [
  { value: "", label: "All modes" },
  { value: "1", label: "1v1" },
  { value: "2", label: "2v2" },
  { value: "3", label: "3v3" },
  { value: "4", label: "4v4" },
];

const gameTypeSegmentOptions = [
  { value: "", label: "Any context" },
  { value: "ranked", label: "Ranked" },
  { value: "casual", label: "Casual" },
  { value: "tournament", label: "Tournament" },
];

const RANK_BENCHMARK_PARAMS = [
  "rank-benchmark-rank",
  "rank-benchmark-grouping",
  "rank-benchmark-window",
] as const;

const KICKOFF_SPAWN_PARAMS = ["kickoff-shape", "kickoff-side"] as const;

function copyParams(
  target: URLSearchParams,
  source: URLSearchParams,
  keys: readonly string[],
): void {
  for (const key of keys) {
    target.delete(key);
    for (const value of source.getAll(key)) {
      target.append(key, value);
    }
  }
}

function rankBenchmarkRequestSearch(baseSearch: string, fullSearch: string): string {
  const params = new URLSearchParams(baseSearch);
  copyParams(params, new URLSearchParams(fullSearch), RANK_BENCHMARK_PARAMS);
  return params.toString();
}

function kickoffSpawnRequestSearch(baseSearch: string, fullSearch: string): string {
  const params = new URLSearchParams(baseSearch);
  copyParams(params, new URLSearchParams(fullSearch), KICKOFF_SPAWN_PARAMS);
  return params.toString();
}

function playerStatsRequestSearchParams(search: string): URLSearchParams {
  const params = new URLSearchParams(search);
  // Strip UI-only / supplemental-specific query params so toggling split view,
  // rank benchmarks, or kickoff spawn filters does not unmount the profile or
  // cache-bust unrelated backend endpoints.
  params.delete("split-outcome");
  for (const key of RANK_BENCHMARK_PARAMS) {
    params.delete(key);
  }
  for (const key of KICKOFF_SPAWN_PARAMS) {
    params.delete(key);
  }

  const teamSize = params.get("team-size");
  if (teamSize == null) {
    params.set("team-size", defaultPlayerTeamSize);
  } else if (teamSize === "" || teamSize === allPlayerTeamSizes) {
    params.delete("team-size");
  }

  const gameType = params.get("game-type");
  if (gameType == null) {
    params.set("game-type", defaultPlayerGameType);
  } else if (gameType === "" || gameType === anyPlayerGameType) {
    params.delete("game-type");
  }

  return params;
}

// Link a goal-tag panel to the embedded goal playlist, carrying the active stats
// filter context (playlist, game mode, dates, …) so the in-page player shows the
// same goals the rates were computed from. The playlist itself filters by the
// goal `kind` client-side, so only the replay/match filters need to ride along.
function playerGoalPlaylistHref(
  routeBasePath: string,
  search: string,
  options: { goalTag?: string } = {},
): string {
  const source = stripKickoffSpawnParams(new URLSearchParams(search));
  const params = new URLSearchParams();
  for (const key of [
    "q",
    "title",
    "playlist",
    "game-mode",
    "game-type",
    "team-size",
    "map",
    "pro",
    "uploader",
    "group",
    "project",
    "created-after",
    "created-before",
    "replay-date-after",
    "replay-date-before",
  ]) {
    for (const value of source.getAll(key)) {
      if (value) params.append(key, value);
    }
  }
  const base = options.goalTag
    ? `${routeBasePath}/goals/${encodeURIComponent(options.goalTag)}`
    : `${routeBasePath}/goals`;
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

const aerialPlaylistKinds = new Set(aerialPlaylistKindList);

// Link an aerial mechanic to the embedded aerial clip playlist, carrying the
// active stats filter context (playlist, game mode, dates, …) so the in-page
// player shows the same mechanics the rates were computed from. The playlist
// filters by the mechanic's event type server-side via listPlayerEvents.
function playerAerialPlaylistHref(
  routeBasePath: string,
  search: string,
  aerialKind: string,
): string {
  const source = stripKickoffSpawnParams(new URLSearchParams(search));
  const params = new URLSearchParams();
  for (const key of [
    "q",
    "title",
    "playlist",
    "game-mode",
    "game-type",
    "team-size",
    "map",
    "pro",
    "uploader",
    "group",
    "project",
    "created-after",
    "created-before",
    "replay-date-after",
    "replay-date-before",
  ]) {
    for (const value of source.getAll(key)) {
      if (value) params.append(key, value);
    }
  }
  const base = `${routeBasePath}/aerials/${encodeURIComponent(aerialKind)}`;
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

function playerSegmentValue(params: URLSearchParams, key: "team-size" | "game-type"): string {
  const value = params.get(key);
  if (key === "team-size") {
    if (value == null) return defaultPlayerTeamSize;
    return value === allPlayerTeamSizes ? "" : value;
  }
  if (value == null) return defaultPlayerGameType;
  return value === anyPlayerGameType ? "" : value;
}

function playerSegmentParamPath(
  pathname: string,
  search: string,
  key: "team-size" | "game-type",
  value: string,
): string {
  const params = new URLSearchParams(search);
  if (value === "") {
    params.set(key, key === "team-size" ? allPlayerTeamSizes : anyPlayerGameType);
  } else {
    params.set(key, value);
  }
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function outcomeSplitParamPath(pathname: string, search: string, enabled: boolean): string {
  const params = new URLSearchParams(search);
  params.delete("player-outcome");
  if (enabled) {
    params.set("split-outcome", "true");
  } else {
    params.delete("split-outcome");
  }
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function playerOutcomeSplitEnabled(search: string): boolean {
  const value = new URLSearchParams(search).get("split-outcome");
  return value === "true" || value === "1" || value === "wins-losses";
}

// Whether the stat views should read from the materialized tables. The server
// default materializes, so a bare URL (no `materialized` param) reads as enabled;
// only an explicit opt-out forces a live recompute from events.
function materializedStatsEnabled(search: string): boolean {
  const value = new URLSearchParams(search).get("materialized");
  if (value == null) {
    return true;
  }
  return value !== "false" && value !== "0";
}

// Toggle the `materialized` param in the URL. Enabling drops the param to keep
// URLs clean (the server default re-materializes); disabling pins `false` so the
// override is explicit and shareable.
function materializedStatsParamPath(pathname: string, search: string, enabled: boolean): string {
  const params = new URLSearchParams(search);
  if (enabled) {
    params.delete("materialized");
  } else {
    params.set("materialized", "false");
  }
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function searchWithPlayerOutcome(search: string, outcome: "win" | "loss"): string {
  const params = playerStatsRequestSearchParams(search);
  const raw = new URLSearchParams(search);
  copyParams(params, raw, RANK_BENCHMARK_PARAMS);
  copyParams(params, raw, KICKOFF_SPAWN_PARAMS);
  params.set("player-outcome", outcome);
  const query = params.toString();
  return query ? `?${query}` : "";
}

// Backend query params for the rank-average comparison. The dropdown writes
// these straight into the URL so they flow through the shared stats search
// string into the /stats/rank-benchmark request unchanged.
const RANK_BENCHMARK_RANK_PARAM = "rank-benchmark-rank";
const RANK_BENCHMARK_GROUPING_PARAM = "rank-benchmark-grouping";
const RANK_BENCHMARK_WINDOW_PARAM = "rank-benchmark-window";

// Explicitly-selected rank values, or null when the URL carries none (so the
// server's estimated default applies). An empty array means the user
// deselected every rank (sentinel `none`).
function selectedRankValuesFromSearch(search: string): number[] | null {
  const raw = new URLSearchParams(search).getAll(RANK_BENCHMARK_RANK_PARAM);
  if (raw.length === 0) return null;
  const values: number[] = [];
  let explicitNone = false;
  for (const item of raw) {
    for (const token of item.split(",")) {
      const trimmed = token.trim();
      if (!trimmed) continue;
      if (trimmed.toLowerCase() === "none") {
        explicitNone = true;
        continue;
      }
      const parsed = Number.parseInt(trimmed, 10);
      if (Number.isFinite(parsed)) values.push(parsed);
    }
  }
  if (values.length === 0 && !explicitNone) return null;
  return values;
}

function rankBenchmarkGroupingFromSearch(search: string): "group" | "tier" {
  return new URLSearchParams(search).get(RANK_BENCHMARK_GROUPING_PARAM) === "tier"
    ? "tier"
    : "group";
}

function rankAverageParamPath(
  pathname: string,
  search: string,
  mutate: (params: URLSearchParams) => void,
): string {
  const params = new URLSearchParams(search);
  mutate(params);
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

// Multi-select rank-average control: an always-visible row of rank chips (icons)
// that toggle on/off, so multiple ranks can be compared at once, plus the time
// window and group/tier grouping. Defaults to the server's estimate of the
// player's current rank. Sits beside the other top-level toggles.
function RankAverageSelect({
  rankBenchmark,
}: {
  rankBenchmark: RankBenchmarkCohortsResponse | null;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  if (!rankAverageEnabled() || !rankBenchmark || rankBenchmark.available_ranks.length === 0) {
    return null;
  }
  const grouping = rankBenchmarkGroupingFromSearch(location.search);
  const explicit = selectedRankValuesFromSearch(location.search);
  const defaultValue = rankBenchmark.default_rank_value;
  const selected = new Set<number>(explicit ?? (defaultValue != null ? [defaultValue] : []));

  const toggleRank = (rankValue: number) => {
    const next = new Set(selected);
    if (next.has(rankValue)) {
      next.delete(rankValue);
    } else {
      next.add(rankValue);
    }
    navigate(
      rankAverageParamPath(location.pathname, location.search, (params) => {
        params.delete(RANK_BENCHMARK_RANK_PARAM);
        if (next.size === 0) {
          params.set(RANK_BENCHMARK_RANK_PARAM, "none");
        } else {
          params.set(RANK_BENCHMARK_RANK_PARAM, [...next].sort((a, b) => a - b).join(","));
        }
      }),
    );
  };

  const rankIcon = (rankValue: number): string | null =>
    grouping === "tier" ? rankIconUrl(rankValue) : rankGroupIconUrl(rankValue);

  return (
    <nav className="stat-group-nav rank-average-select" aria-label="Rank average comparison">
      <span className="segment-bar-label">Rank avg</span>
      {rankBenchmark.available_ranks.map((rank) => {
        const iconUrl = rankIcon(rank.rank_value);
        const isDefault = defaultValue === rank.rank_value;
        const count =
          rank.distinct_player_count != null
            ? ` · n=${rank.distinct_player_count.toLocaleString()}`
            : "";
        return (
          <button
            key={rank.rank_value}
            type="button"
            aria-pressed={selected.has(rank.rank_value)}
            className={`stat-group-link rank-average-chip ${selected.has(rank.rank_value) ? "active" : ""}`}
            title={`${rank.label}${count}${isDefault ? " · estimated current rank" : ""}`}
            onClick={() => toggleRank(rank.rank_value)}
          >
            {iconUrl ? (
              <img src={iconUrl} alt={rank.label} className="rank-average-chip-icon" />
            ) : (
              <span>{rank.label}</span>
            )}
            {isDefault ? <span className="rank-average-chip-default" aria-hidden /> : null}
          </button>
        );
      })}
      <span className="rank-average-controls">
        {rankBenchmark.available_windows.length > 1 ? (
          <select
            className="rank-average-window-select"
            aria-label="Rank average time window"
            value={rankBenchmark.window ?? ""}
            onChange={(event) =>
              navigate(
                rankAverageParamPath(location.pathname, location.search, (params) => {
                  params.set(RANK_BENCHMARK_WINDOW_PARAM, event.target.value);
                }),
              )
            }
          >
            {rankBenchmark.available_windows.map((window) => (
              <option key={window.key} value={window.key}>
                {window.label}
              </option>
            ))}
          </select>
        ) : null}
        <button
          type="button"
          className={`stat-group-link rank-average-grouping-toggle ${grouping === "tier" ? "active" : ""}`}
          title="Toggle between pooled rank groups and exact division tiers"
          onClick={() =>
            navigate(
              rankAverageParamPath(location.pathname, location.search, (params) => {
                // Rank values live in a different id space per grouping, so reset
                // the selection to the new grouping's default.
                params.delete(RANK_BENCHMARK_RANK_PARAM);
                if (grouping === "group") {
                  params.set(RANK_BENCHMARK_GROUPING_PARAM, "tier");
                } else {
                  params.delete(RANK_BENCHMARK_GROUPING_PARAM);
                }
              }),
            )
          }
        >
          {grouping === "tier" ? "Tiers" : "Groups"}
        </button>
      </span>
    </nav>
  );
}

function PlayerStatsSegmentBar({
  rankBenchmark,
}: {
  rankBenchmark: RankBenchmarkCohortsResponse | null;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const teamSize = playerSegmentValue(params, "team-size");
  const gameType = playerSegmentValue(params, "game-type");
  const splitOutcome = playerOutcomeSplitEnabled(location.search);

  // Rank/season ranges live directly in the URL query (`min-rank`, `max-rank`,
  // `min-season`, `max-season`); the aggregate/overview/possession/etc. requests
  // forward the whole search string, so setting the param is all that's needed.
  const setRangeParam = (key: string, value: string) => {
    const next = new URLSearchParams(location.search);
    if (value) {
      next.set(key, value);
    } else {
      next.delete(key);
    }
    const query = next.toString();
    navigate(query ? `${location.pathname}?${query}` : location.pathname);
  };

  return (
    <div className="player-segment-bar">
      <nav className="stat-group-nav" aria-label="Mode segment">
        <span className="segment-bar-label">Mode</span>
        {teamSizeSegmentOptions.map((option) => (
          <Link
            key={option.value || "all"}
            className={`stat-group-link ${teamSize === option.value ? "active" : ""}`}
            to={playerSegmentParamPath(
              location.pathname,
              location.search,
              "team-size",
              option.value,
            )}
          >
            {option.label}
          </Link>
        ))}
      </nav>
      <nav className="stat-group-nav" aria-label="Competitive context segment">
        <span className="segment-bar-label">Context</span>
        {gameTypeSegmentOptions.map((option) => (
          <Link
            key={option.value || "all"}
            className={`stat-group-link ${gameType === option.value ? "active" : ""}`}
            to={playerSegmentParamPath(
              location.pathname,
              location.search,
              "game-type",
              option.value,
            )}
          >
            {option.label}
          </Link>
        ))}
      </nav>
      <nav className="stat-group-nav" aria-label="Rank range">
        <span className="segment-bar-label">Rank</span>
        <label className="segment-bar-select">
          <span className="segment-bar-select-label">Min</span>
          <select
            value={params.get("min-rank") ?? ""}
            onChange={(event) => setRangeParam("min-rank", event.currentTarget.value)}
          >
            {rankFilterOptions.map((option) => (
              <option key={`min-rank-${option.value}`} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="segment-bar-select">
          <span className="segment-bar-select-label">Max</span>
          <select
            value={params.get("max-rank") ?? ""}
            onChange={(event) => setRangeParam("max-rank", event.currentTarget.value)}
          >
            {rankFilterOptions.map((option) => (
              <option key={`max-rank-${option.value}`} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </nav>
      <nav className="stat-group-nav" aria-label="Season range">
        <span className="segment-bar-label">Season</span>
        <label className="segment-bar-select">
          <span className="segment-bar-select-label">Min</span>
          <select
            value={params.get("min-season") ?? ""}
            onChange={(event) => setRangeParam("min-season", event.currentTarget.value)}
          >
            {seasonFilterOptions.map((option) => (
              <option key={`min-season-${option.value}`} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="segment-bar-select">
          <span className="segment-bar-select-label">Max</span>
          <select
            value={params.get("max-season") ?? ""}
            onChange={(event) => setRangeParam("max-season", event.currentTarget.value)}
          >
            {seasonFilterOptions.map((option) => (
              <option key={`max-season-${option.value}`} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </nav>
      <nav className="stat-group-nav" aria-label="Outcome split">
        <span className="segment-bar-label">Outcome</span>
        <Link
          className={`stat-group-link ${splitOutcome ? "" : "active"}`}
          to={outcomeSplitParamPath(location.pathname, location.search, false)}
        >
          Combined
        </Link>
        <Link
          className={`stat-group-link ${splitOutcome ? "active" : ""}`}
          to={outcomeSplitParamPath(location.pathname, location.search, true)}
        >
          Wins / losses
        </Link>
      </nav>
      <RankAverageSelect rankBenchmark={rankBenchmark} />
      {teamSize === "" ? (
        <p className="muted-text segment-bar-note">
          Showing all modes blended — rates mix 1v1/2v2/3v3 dynamics. Pick a mode for cleaner
          numbers.
        </p>
      ) : null}
    </div>
  );
}

// Season codes in timeline order (from subtr-actor's SEASON_BOUNDARIES) for period prev/next.
const orderedSeasonCodes: string[] = buildSeasonOptions("")
  .map((option) => option.value)
  .filter(Boolean);

const playerPeriodKindChips: Array<{ kind: PeriodKind | null; label: string }> = [
  { kind: null, label: "Career" },
  { kind: "year", label: "Year" },
  { kind: "season", label: "Season" },
  { kind: "30d", label: "30 days" },
  { kind: "week", label: "Week" },
  { kind: "day", label: "Day" },
  { kind: "last10", label: "Last 10" },
  { kind: "last100", label: "Last 100" },
  { kind: "session", label: "Session" },
];

// Time-period selector for the career stats pages: chips pick the most recent
// career/year/season/30-days/week/day/last-N-games/session window, and prev/next
// arrows step calendar and season/session windows into history. The selection
// writes `period=` plus the concrete `replay-date-*` (or `min/max-season`)
// bounds, which every stat fetch already forwards — see stats/periods.ts.
// Session and last-N bounds come from the timeline endpoint, fetched lazily the
// first time such a window is picked.
function PlayerPeriodSelect({
  platform,
  platformPlayerId,
  routeBasePath,
  requestSearch,
  onTimeline,
}: {
  platform: string;
  platformPlayerId: string;
  routeBasePath: string;
  requestSearch: string;
  /** True when rendered on the timeline tab, where the "View on timeline" link
   * would point at the current page. */
  onTimeline: boolean;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const active = useMemo(
    () => parsePeriodParam(new URLSearchParams(location.search).get(PERIOD_PARAM)),
    [location.search],
  );

  // The player's timeline (sessions + ordered games) backs the data-driven
  // windows: session stepping and the last-N-games chips. Fetched without the
  // active period's own bounds (it must cover games outside the selection) and
  // cached per player + filter scope.
  const timelineFetchKey = useMemo(() => {
    const params = new URLSearchParams(requestSearch);
    params.delete("timeline-window");
    params.delete("timeline-buckets");
    if (params.has(PERIOD_PARAM)) {
      params.delete(PERIOD_PARAM);
      params.delete("replay-date-after");
      params.delete("replay-date-before");
      params.delete("min-season");
      params.delete("max-season");
    }
    params.sort();
    return params.toString();
  }, [requestSearch]);
  const [timelineCache, setTimelineCache] = useState<{
    scope: string;
    timeline: PlayerTimelineResponse;
  } | null>(null);
  const scope = `${platform}\n${platformPlayerId}\n${timelineFetchKey}`;
  const timeline = timelineCache?.scope === scope ? timelineCache.timeline : null;
  const sessions = timeline?.sessions ?? null;

  // Deduped by scope: the cache-state update re-runs the mount effect while
  // the first request is still in flight, so concurrent callers must share one
  // promise instead of each firing their own fetch.
  const timelinePromiseRef = useRef<{
    scope: string;
    promise: Promise<PlayerTimelineResponse>;
  } | null>(null);
  const fetchTimeline = useCallback((): Promise<PlayerTimelineResponse> => {
    if (timelineCache?.scope === scope) return Promise.resolve(timelineCache.timeline);
    if (timelinePromiseRef.current?.scope === scope) return timelinePromiseRef.current.promise;
    const promise = getPlayerTimeline(
      platform,
      platformPlayerId,
      new URLSearchParams(timelineFetchKey),
    )
      .then((response) => {
        setTimelineCache({ scope, timeline: response });
        return response;
      })
      .finally(() => {
        if (timelinePromiseRef.current?.scope === scope) timelinePromiseRef.current = null;
      });
    timelinePromiseRef.current = { scope, promise };
    return promise;
  }, [platform, platformPlayerId, scope, timelineFetchKey, timelineCache]);

  // Arriving on a session-scoped link needs the list too (for prev/next).
  useEffect(() => {
    if (active?.kind !== "session" || sessions != null || !platform || !platformPlayerId) return;
    fetchTimeline().catch(() => {
      // Stepping is disabled while the list is missing; the scoped stats
      // themselves are unaffected (the URL already carries the bounds).
    });
  }, [active?.kind, fetchTimeline, platform, platformPlayerId, sessions]);

  const applySelection = (
    selection: PeriodSelection | null,
    bounds?: ReturnType<typeof periodBounds>,
  ) => {
    const params = new URLSearchParams(location.search);
    applyPeriodToParams(params, selection, bounds);
    const query = params.toString();
    navigate(query ? `${location.pathname}?${query}` : location.pathname);
  };

  const applySession = (session: PlayerTimelineSession) => {
    applySelection(
      { kind: "session", anchor: session.start },
      sessionPeriodBounds(session.start, session.end),
    );
  };

  // Bounds spanning the most recent `count` games, anchored on the latest game.
  const applyLastGames = (kind: PeriodKind, count: number, response: PlayerTimelineResponse) => {
    const isos = response.points.map((point) => point.replay_date);
    const bounds = lastGamesPeriodBounds(isos, count);
    const latest = isos[isos.length - 1];
    if (bounds && latest) applySelection({ kind, anchor: latest }, bounds);
  };

  const selectKind = (kind: PeriodKind | null) => {
    if (kind === active?.kind || (kind == null && active == null)) return;
    if (kind == null) {
      applySelection(null);
      return;
    }
    if (kind === "season") {
      applySelection({ kind, anchor: LATEST_SEASON_CODE });
      return;
    }
    if (kind === "session") {
      fetchTimeline()
        .then((response) => {
          const latest = response.sessions[response.sessions.length - 1];
          if (latest) applySession(latest);
        })
        .catch(() => {});
      return;
    }
    const gameCount = GAME_COUNT_BY_KIND[kind];
    if (gameCount != null) {
      fetchTimeline()
        .then((response) => applyLastGames(kind, gameCount, response))
        .catch(() => {});
      return;
    }
    applySelection({ kind, anchor: latestPeriodAnchor(kind, new Date()) });
  };

  const step = (direction: -1 | 1) => {
    if (!active) return;
    if (active.kind === "season") {
      const index = orderedSeasonCodes.indexOf(active.anchor.toLowerCase());
      const nextCode = index >= 0 ? orderedSeasonCodes[index + direction] : undefined;
      if (nextCode) applySelection({ kind: "season", anchor: nextCode });
      return;
    }
    if (active.kind === "session") {
      if (!sessions) return;
      const index = sessions.findIndex((session) => session.start === active.anchor);
      const next = index >= 0 ? sessions[index + direction] : undefined;
      if (next) applySession(next);
      return;
    }
    const anchor = shiftPeriodAnchor(active, direction);
    if (anchor) applySelection({ kind: active.kind, anchor });
  };

  // Last-N-games windows are anchored to "now" and don't step through history.
  const steppable = active != null && GAME_COUNT_BY_KIND[active.kind] == null;

  const canStep = (direction: -1 | 1): boolean => {
    if (!active || !steppable) return false;
    if (active.kind === "season") {
      const index = orderedSeasonCodes.indexOf(active.anchor.toLowerCase());
      return index >= 0 && orderedSeasonCodes[index + direction] != null;
    }
    if (active.kind === "session") {
      if (!sessions) return false;
      const index = sessions.findIndex((session) => session.start === active.anchor);
      return index >= 0 && sessions[index + direction] != null;
    }
    if (direction > 0) {
      const anchor = shiftPeriodAnchor(active, 1);
      const bounds = anchor ? periodBounds({ kind: active.kind, anchor }) : null;
      return bounds != null && bounds.after.getTime() <= Date.now();
    }
    return shiftPeriodAnchor(active, -1) != null;
  };

  return (
    <nav className="stat-group-nav player-period-select" aria-label="Time period">
      <span className="segment-bar-label">Period</span>
      {playerPeriodKindChips.map((chip) => (
        <button
          key={chip.kind ?? "all"}
          type="button"
          className={`stat-group-link ${(active?.kind ?? null) === chip.kind ? "active" : ""}`}
          onClick={() => selectKind(chip.kind)}
        >
          {chip.label}
        </button>
      ))}
      {active ? (
        <span className="player-period-stepper">
          {steppable ? (
            <button
              type="button"
              className="stat-group-link"
              aria-label="Previous period"
              disabled={!canStep(-1)}
              onClick={() => step(-1)}
            >
              ‹
            </button>
          ) : null}
          <span className="player-period-label">{formatPeriodLabel(active)}</span>
          {steppable ? (
            <button
              type="button"
              className="stat-group-link"
              aria-label="Next period"
              disabled={!canStep(1)}
              onClick={() => step(1)}
            >
              ›
            </button>
          ) : null}
          {onTimeline ? null : (
            <Link className="primary-link" to={playerTimelinePath(routeBasePath, location.search)}>
              View on timeline
            </Link>
          )}
        </span>
      ) : null}
    </nav>
  );
}

// A stat section renders as an ordered list of panels. A "cards" panel is a
// list of comparison cards: the combined view lays them out in a grid, and the
// wins/losses split pairs them card-by-card so each metric keeps its win and
// loss together (stacked on a phone). A "node" panel is an opaque, cohesive
// visualization that pairs as a single unit. All the split/combined layout lives
// in one place (see buildStatsPanels' consumers) so sections only supply data.
type StatPanel =
  | { kind: "node"; key: string; node: ReactNode }
  | { kind: "cards"; key: string; cards: ComparisonCard[] };

// One pairable cell in the wins/losses split (a whole node panel, or one card).
type SplitUnit = { key: string; node: ReactNode };

// Career sub-pages with a Player/Team view toggle: each has a team-aggregated
// rendering (whole-roster production vs the opponent team) plus rank rows from
// the benchmark's team grain (`team_per_stat`). Positioning is deliberately
// absent — it is gauge/share-only, so a pooled "your team" row would just
// blend the player and teammates rows it already shows.
const TEAM_VIEW_SECTION_IDS = new Set(["core", "boost", "possession", "touches", "movement"]);

function PlayerAggregateStatsSections({
  activeGroup,
  kickoffFilterSummary,
  kickoffSupportSummary,
  kickoffTakerSummary,
  overview,
  movementSummary,
  possessionSummary,
  positioningSummary,
  rankBenchmarkCohorts,
  platform,
  platformPlayerId,
  playerName,
  routeBasePath,
  search,
  stats,
  supplementalError,
  supplementalLoading,
}: {
  activeGroup: StatGroup;
  kickoffFilterSummary: EventStatSummaryResponse | null;
  kickoffSupportSummary: EventStatSummaryResponse | null;
  kickoffTakerSummary: EventStatSummaryResponse | null;
  overview: PlayerStatOverviewResponse | null;
  movementSummary: MovementSummaryResponse | null;
  possessionSummary: PossessionSummaryResponse | null;
  positioningSummary: PositioningSummaryResponse | null;
  rankBenchmarkCohorts: RankBenchmarkCohortsResponse | null;
  platform: string;
  platformPlayerId: string;
  playerName: string;
  routeBasePath: string;
  search: string;
  stats: StatAggregateSetResponse;
  supplementalError: string | null;
  supplementalLoading: boolean;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const currentUser = useCurrentUser();
  const materializedEnabled = materializedStatsEnabled(location.search);
  const sectionStats = filterStatsForGroup(stats.stats, activeGroup)
    .slice()
    .sort(comparePlayerStatRates);
  const sectionEventCount = sectionStats.reduce((total, stat) => total + stat.event_count, 0);
  const Icon = activeGroup.icon;
  const requestSearch = playerStatsRequestSearchParams(search).toString();
  const kickoffShapeFilter = kickoffShapeFilterFromSearch(search);
  const kickoffSideFilter = kickoffSideFilterFromSearch(search);
  const kickoffSpawnDimension =
    kickoffFilterSummary?.dimensions.find(
      (dimension) => dimension.key === "kickoff_type" && dimension.values.length > 0,
    ) ??
    kickoffFilterSummary?.dimensions.find(
      (dimension) => dimension.key === "spawn_position" && dimension.values.length > 0,
    );
  const setKickoffFilter = (key: "kickoff-shape" | "kickoff-side", value: string) => {
    const params = new URLSearchParams(location.search);
    if (value === "all") {
      params.delete(key);
    } else {
      params.set(key, value);
    }
    const query = params.toString();
    navigate(query ? `${location.pathname}?${query}` : location.pathname);
  };
  const splitOutcome = playerOutcomeSplitEnabled(search);
  // Per-sub-page Player/Team view toggle. Local state, kept per sub-page id so
  // each page remembers its own selection while browsing; the closure below
  // applies it to both the combined and the wins/losses-split renders. Hidden
  // for 1v1 sets (team == player) and for the sections without a team
  // rendering (positioning is gauge/share-only: a pooled "your team" row would
  // just blend the player and teammates rows already shown).
  const [teamViewBySection, setTeamViewBySection] = useState<
    Partial<Record<string, CoreProfileView>>
  >({});
  const sectionView: CoreProfileView = teamViewBySection[activeGroup.id] ?? "player";
  const setSectionView = (view: CoreProfileView) =>
    setTeamViewBySection((previous) => ({ ...previous, [activeGroup.id]: view }));
  const showSectionViewToggle =
    TEAM_VIEW_SECTION_IDS.has(activeGroup.id) && overview?.team_size !== 1;
  const outcomeState = usePlayerOutcomeStatBundles({
    activeGroup,
    enabled: splitOutcome,
    platform,
    platformPlayerId,
    search,
  });

  type StatsContentInputs = {
    contentKickoffFilterSummary: EventStatSummaryResponse | null;
    contentKickoffSupportSummary: EventStatSummaryResponse | null;
    contentKickoffTakerSummary: EventStatSummaryResponse | null;
    contentMovementSummary: MovementSummaryResponse | null;
    contentOverview: PlayerStatOverviewResponse | null;
    contentPossessionSummary: PossessionSummaryResponse | null;
    contentPositioningSummary: PositioningSummaryResponse | null;
    contentRankBenchmarkCohorts: RankBenchmarkCohortsResponse | null;
    contentSearch: string;
    contentStats: StatAggregateSetResponse;
    contentSupplementalError: string | null;
    contentSupplementalLoading: boolean;
  };

  // Each stat section is composed of several heterogeneous panels. We build them
  // as a keyed list so the combined view can render them in order, and the
  // wins/losses split can pair the same panel for each outcome side by side.
  function buildStatsPanels(
    {
      contentKickoffFilterSummary,
      contentKickoffSupportSummary,
      contentKickoffTakerSummary,
      contentMovementSummary,
      contentOverview,
      contentPossessionSummary,
      contentPositioningSummary,
      contentRankBenchmarkCohorts,
      contentSearch,
      contentStats,
      contentSupplementalError,
      contentSupplementalLoading,
    }: StatsContentInputs,
    // In the wins/losses split we pass a canonical ordering derived from the
    // overall (non-split) stats so every outcome side sorts identically. Without
    // it each side would sort by its own frequency and the cards wouldn't line up.
    order?: {
      index: Map<string, number>;
      rateKeys: Array<{ key: string; display_name: string }>;
      goalTagKeys: Array<{ kind: string; display_name: string }>;
    },
  ): StatPanel[] {
    const orderComparator = order
      ? (left: StatAggregateResponse, right: StatAggregateResponse) =>
          (order.index.get(left.key) ?? Number.POSITIVE_INFINITY) -
            (order.index.get(right.key) ?? Number.POSITIVE_INFINITY) ||
          comparePlayerStatRates(left, right)
      : comparePlayerStatRates;
    const contentSectionStats = filterStatsForGroup(contentStats.stats, activeGroup)
      .slice()
      .sort(orderComparator);
    const contentTopStats = contentSectionStats.slice(0, 20);
    const contentKickoffSpawnDimension = contentKickoffFilterSummary?.dimensions.find(
      (dimension) => dimension.key === "spawn_position" && dimension.values.length > 0,
    );

    const panels: StatPanel[] = [];
    const add = (key: string, node: ReactNode) => panels.push({ kind: "node", key, node });
    const addCards = (key: string, cards: ComparisonCard[]) =>
      panels.push({ kind: "cards", key, cards });

    if (activeGroup.id === "kickoffs" && contentKickoffSpawnDimension && splitOutcome) {
      add(
        "kickoff-spawn",
        <KickoffSpawnBreakdown
          dimension={contentKickoffSpawnDimension}
          shapeFilter={kickoffShapeFilter}
          sideFilter={kickoffSideFilter}
          onShapeFilterChange={(value) => setKickoffFilter("kickoff-shape", value)}
          onSideFilterChange={(value) => setKickoffFilter("kickoff-side", value)}
        />,
      );
    }

    if (
      activeGroup.id !== "kickoffs" &&
      activeGroup.id !== "boost" &&
      activeGroup.id !== "core" &&
      activeGroup.id !== "goals" &&
      activeGroup.id !== "movement" &&
      activeGroup.id !== "possession" &&
      activeGroup.id !== "positioning" &&
      activeGroup.id !== "rotation" &&
      activeGroup.id !== "touches"
    ) {
      // On the aerials section, link each mechanic rate card to a clip playlist
      // of that mechanic across this player's replays (mirrors the goal-tag links
      // on the scoring section). Only the discrete, time-anchored mechanics are
      // watchable, so unrelated aerial stats render plain titles.
      const rateCardTitleHref =
        activeGroup.id === "aerials"
          ? (key: string) =>
              aerialPlaylistKinds.has(key)
                ? playerAerialPlaylistHref(routeBasePath, contentSearch, key)
                : undefined
          : undefined;
      const rateCards = buildPlayerRateCards(
        order ? contentSectionStats : contentTopStats,
        playerName,
        contentRankBenchmarkCohorts?.cohorts ?? [],
        contentRankBenchmarkCohorts?.window_label,
        order?.rateKeys,
        rateCardTitleHref,
      );
      if (rateCards.length > 0) {
        addCards("rate-comparison", rateCards);
      }
    }

    if (activeGroup.id === "boost") {
      add(
        "boost-profile",
        <Suspense fallback={<StatusLine loading error={null} />}>
          <BoostProfileDetail
            platform={platform}
            platformPlayerId={platformPlayerId}
            playerName={playerName}
            search={contentSearch}
            rankCohorts={contentRankBenchmarkCohorts?.cohorts ?? []}
            rankWindowLabel={contentRankBenchmarkCohorts?.window_label}
            view={sectionView}
          />
        </Suspense>,
      );
    }

    if (activeGroup.id === "ground-play") {
      add(
        "ground-play-profile",
        <GroundPlayProfileDetail
          platform={platform}
          platformPlayerId={platformPlayerId}
          playerName={playerName}
          search={contentSearch}
        />,
      );
    }

    if (activeGroup.id === "outcomes") {
      add(
        "outcomes-profile",
        <OutcomesProfileDetail
          platform={platform}
          platformPlayerId={platformPlayerId}
          playerName={playerName}
          rankCohorts={contentRankBenchmarkCohorts?.cohorts ?? []}
          rankWindowLabel={contentRankBenchmarkCohorts?.window_label}
          search={contentSearch}
        />,
      );
    }

    if (activeGroup.id === "aerials") {
      add(
        "aerials-profile",
        <AerialsProfileDetail
          platform={platform}
          platformPlayerId={platformPlayerId}
          playerName={playerName}
          search={contentSearch}
          playlistHref={playerAerialPlaylistHref(routeBasePath, contentSearch, "wall_aerial")}
        />,
      );
    }

    if (activeGroup.id === "core" && contentOverview) {
      addCards(
        "core",
        buildCoreProfileCards({
          overview: contentOverview,
          playerName,
          stats: contentSectionStats,
          view: sectionView,
          rankCohorts: contentRankBenchmarkCohorts?.cohorts ?? [],
          rankWindowLabel: contentRankBenchmarkCohorts?.window_label,
          activeTimeSeconds: contentStats.active_time_seconds,
        }),
      );
    }

    if (activeGroup.id === "movement" && contentMovementSummary) {
      addCards(
        "movement-cohorts",
        buildMovementCohortCards({
          response: contentMovementSummary,
          playerName,
          rankCohorts: contentRankBenchmarkCohorts?.cohorts ?? [],
          rankWindowLabel: contentRankBenchmarkCohorts?.window_label,
          view: sectionView,
        }),
      );
    }
    if (activeGroup.id === "movement" && contentSupplementalLoading) {
      add("movement-loading", <SupplementalLoadingNotice label="Movement comparisons" />);
    }
    if (activeGroup.id === "movement" && contentSupplementalError) {
      add(
        "movement-error",
        <ApiNotice label="Movement comparisons" message={contentSupplementalError} />,
      );
    }

    if (activeGroup.id === "goals" && contentOverview) {
      // Combined: the full panel (with its "Goal types" header). Split: drop the
      // header — which doesn't belong per-outcome — and pair each goal type on
      // its own row via the shared card path, using the canonical order so both
      // sides show the same goal types.
      if (splitOutcome) {
        addCards(
          "goals",
          buildGoalTagCards({
            overview: contentOverview,
            playerName,
            orderedKeys: order?.goalTagKeys,
            goalTypeHref: (kind) =>
              playerGoalPlaylistHref(routeBasePath, contentSearch, { goalTag: kind }),
            rankCohorts: contentRankBenchmarkCohorts?.cohorts ?? [],
            rankWindowLabel: contentRankBenchmarkCohorts?.window_label,
          }),
        );
      } else {
        add(
          "goal-share",
          <GoalTagSharePanel
            overview={contentOverview}
            playerName={playerName}
            goalTypeHref={(kind) =>
              playerGoalPlaylistHref(routeBasePath, contentSearch, { goalTag: kind })
            }
            allGoalsHref={playerGoalPlaylistHref(routeBasePath, contentSearch)}
            rankCohorts={contentRankBenchmarkCohorts?.cohorts ?? []}
            rankWindowLabel={contentRankBenchmarkCohorts?.window_label}
          />,
        );
      }
    }
    if (activeGroup.id === "goals" && contentSupplementalLoading) {
      add("goal-loading", <SupplementalLoadingNotice label="Goal types" />);
    }
    if (activeGroup.id === "goals" && contentSupplementalError) {
      add("goal-error", <ApiNotice label="Goal types" message={contentSupplementalError} />);
    }

    if (activeGroup.id === "kickoffs" && contentKickoffTakerSummary) {
      add(
        "kickoff-taker",
        <KickoffSummaryPanel role="taker" summary={contentKickoffTakerSummary} />,
      );
    }
    if (activeGroup.id === "kickoffs" && contentKickoffSupportSummary) {
      add(
        "kickoff-support",
        <KickoffSummaryPanel role="support" summary={contentKickoffSupportSummary} />,
      );
    }

    if (activeGroup.id === "possession" && contentPossessionSummary) {
      add(
        "possession-summary",
        <PossessionSummaryPanel
          playerName={playerName}
          summary={contentPossessionSummary}
          rankCohorts={contentRankBenchmarkCohorts?.cohorts ?? []}
          rankWindowLabel={contentRankBenchmarkCohorts?.window_label}
          view={sectionView}
        />,
      );
    }
    if (activeGroup.id === "possession" && contentSupplementalLoading) {
      add("possession-loading", <SupplementalLoadingNotice label="Possession comparisons" />);
    }
    if (activeGroup.id === "possession" && contentSupplementalError) {
      add(
        "possession-error",
        <ApiNotice label="Possession comparisons" message={contentSupplementalError} />,
      );
    }

    if (activeGroup.id === "touches" && contentStats.touch_breakdown) {
      add(
        "touch-profile",
        <TouchProfileComparison
          breakdown={contentStats.touch_breakdown}
          playerName={playerName}
          rankCohorts={contentRankBenchmarkCohorts?.cohorts ?? []}
          rankWindowLabel={contentRankBenchmarkCohorts?.window_label}
          view={sectionView}
        />,
      );
    }

    if (activeGroup.id === "positioning" && contentPositioningSummary) {
      add(
        "positioning-cohorts",
        <PlayerPositioningCohorts
          response={contentPositioningSummary}
          playerName={playerName}
          rankCohorts={contentRankBenchmarkCohorts?.cohorts ?? []}
          rankWindowLabel={contentRankBenchmarkCohorts?.window_label}
        />,
      );
    }
    if ((activeGroup.id === "positioning" || activeGroup.id === "rotation") && contentOverview) {
      add(
        "rotation-share",
        <RotationTimeSharePanel
          overview={contentOverview}
          playerName={playerName}
          stats={contentStats}
        />,
      );
    }

    return panels;
  }

  function renderStatPanel(panel: StatPanel): ReactNode {
    return panel.kind === "cards" ? <ComparisonCardGrid cards={panel.cards} /> : panel.node;
  }

  function renderStatsContent(inputs: StatsContentInputs) {
    return (
      <>
        {buildStatsPanels(inputs).map((panel) => (
          <Fragment key={panel.key}>{renderStatPanel(panel)}</Fragment>
        ))}
      </>
    );
  }

  // Flatten a section's panels into the units the wins/losses split pairs: a
  // "cards" panel contributes one unit per card (so each metric pairs on its own
  // row and stacks win-above-loss on a phone); a "node" panel contributes itself.
  function splitUnits(panels: StatPanel[]): SplitUnit[] {
    return panels.flatMap((panel): SplitUnit[] =>
      panel.kind === "cards"
        ? panel.cards.map((card) => ({
            key: `${panel.key}::${card.key}`,
            node: <ComparisonCardChart card={card} />,
          }))
        : [{ key: panel.key, node: panel.node }],
    );
  }

  const outcomeBundleInputs = (bundle: PlayerStatsOutcomeBundle): StatsContentInputs | null =>
    bundle.stats
      ? {
          contentKickoffFilterSummary: bundle.kickoffFilterSummary,
          contentKickoffSupportSummary: bundle.kickoffSupportSummary,
          contentKickoffTakerSummary: bundle.kickoffTakerSummary,
          contentMovementSummary: bundle.movementSummary,
          contentOverview: bundle.overview,
          contentPossessionSummary: bundle.possessionSummary,
          contentPositioningSummary: bundle.positioningSummary,
          contentRankBenchmarkCohorts: bundle.rankBenchmarkCohorts,
          contentSearch: bundle.search,
          contentStats: bundle.stats,
          contentSupplementalError: null,
          contentSupplementalLoading: false,
        }
      : null;

  return (
    <section className="stat-detail player-aggregate-stats">
      <PlayerStatSectionsNav
        routeBasePath={routeBasePath}
        search={search}
        activeId={activeGroup.id}
      />

      <header className="stat-detail-header">
        <div>
          <p className="eyebrow">Stats section</p>
          <h2>
            <Icon size={20} />
            {activeGroup.label}
          </h2>
          <p>{activeGroup.description}</p>
          {currentUser?.is_admin ? (
            <label
              className="toggle-row stat-materialized-toggle"
              title="Admin only: read these stats from the materialized tables (fast) or recompute them live from events (slow, source of truth)."
            >
              <input
                type="checkbox"
                checked={materializedEnabled}
                onChange={(event) =>
                  navigate(
                    materializedStatsParamPath(
                      location.pathname,
                      location.search,
                      event.target.checked,
                    ),
                  )
                }
              />
              <span>Materialized stats{materializedEnabled ? "" : " (live)"}</span>
            </label>
          ) : null}
        </div>
        {activeGroup.id === "kickoffs" ? (
          <div className="stat-detail-counts">
            <Metric
              label="Taker attempts"
              value={kickoffTakerSummary?.event_count.toLocaleString() ?? "Unknown"}
            />
            <Metric
              label="Support appearances"
              value={kickoffSupportSummary?.event_count.toLocaleString() ?? "Unknown"}
            />
          </div>
        ) : (
          <div className="stat-detail-counts">
            <Metric label="Stats" value={sectionStats.length.toLocaleString()} />
            <Metric label="Events" value={sectionEventCount.toLocaleString()} />
          </div>
        )}
      </header>

      {showSectionViewToggle ? (
        <div className="boost-page-controls">
          <div className="boost-comparison-tabs" role="tablist" aria-label="Stat view mode">
            <button
              className={sectionView === "player" ? "active" : ""}
              onClick={() => setSectionView("player")}
              role="tab"
              title="Compare the player to teammate and opponent per-player averages"
              type="button"
              aria-selected={sectionView === "player"}
            >
              Player
            </button>
            <button
              className={sectionView === "team" ? "active" : ""}
              onClick={() => setSectionView("team")}
              role="tab"
              title="Compare whole-team production for the profile player's team and opponent team"
              type="button"
              aria-selected={sectionView === "team"}
            >
              Team
            </button>
          </div>
        </div>
      ) : null}

      {!splitOutcome && activeGroup.id === "kickoffs" && kickoffSpawnDimension ? (
        <KickoffSpawnBreakdown
          dimension={kickoffSpawnDimension}
          shapeFilter={kickoffShapeFilter}
          sideFilter={kickoffSideFilter}
          onShapeFilterChange={(value) => setKickoffFilter("kickoff-shape", value)}
          onSideFilterChange={(value) => setKickoffFilter("kickoff-side", value)}
        />
      ) : null}

      {splitOutcome ? (
        <>
          <StatusLine loading={outcomeState.loading} error={outcomeState.error} />
          {(() => {
            // Canonical ordering shared by every outcome side, taken from the
            // overall (non-split) stats so the wins and losses cards sort the
            // same way and pair up row-for-row instead of each ranking by its
            // own frequency. rateKeys also defines which cards appear on both
            // sides, so a stat present on one side renders a placeholder on the
            // other rather than shifting the grid out of alignment.
            // Union the goal types across outcomes (ordered by combined count) so
            // a goal type scored only in wins still appears as a 0 card in losses
            // and vice versa, keeping the two grids aligned card-for-card.
            const goalTagTotals = new Map<
              string,
              { kind: string; display_name: string; count: number }
            >();
            for (const bundle of outcomeState.bundles) {
              for (const tag of bundle.overview?.goal_tags ?? []) {
                if (isIgnoredGoalTag(tag.kind)) continue;
                const existing = goalTagTotals.get(tag.kind);
                if (existing) {
                  existing.count += tag.count;
                } else {
                  goalTagTotals.set(tag.kind, {
                    kind: tag.kind,
                    display_name: tag.display_name,
                    count: tag.count,
                  });
                }
              }
            }
            const splitOrder = {
              index: new Map(sectionStats.map((stat, idx) => [stat.key, idx] as const)),
              rateKeys: sectionStats
                .filter((stat) => stat.per_active_minute != null)
                .map((stat) => ({ key: stat.key, display_name: stat.display_name })),
              goalTagKeys: [...goalTagTotals.values()]
                .sort((a, b) => b.count - a.count || a.display_name.localeCompare(b.display_name))
                .map(({ kind, display_name }) => ({ kind, display_name })),
            };
            const readyBundles = outcomeState.bundles
              .map((bundle) => {
                const inputs = outcomeBundleInputs(bundle);
                return inputs
                  ? { bundle, inputs, units: splitUnits(buildStatsPanels(inputs, splitOrder)) }
                  : null;
              })
              .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
            if (readyBundles.length === 0) return null;

            // Union the unit keys across outcomes, preserving first-seen order, so
            // each metric pairs its wins and losses variants on the same row.
            const orderedKeys: string[] = [];
            const seenKeys = new Set<string>();
            for (const entry of readyBundles) {
              for (const unit of entry.units) {
                if (!seenKeys.has(unit.key)) {
                  seenKeys.add(unit.key);
                  orderedKeys.push(unit.key);
                }
              }
            }

            return (
              <div className="player-outcome-split">
                <header className="player-outcome-split-summary">
                  {readyBundles.map(({ bundle }) => (
                    <div
                      className="player-outcome-summary-cell"
                      data-outcome={bundle.key}
                      key={bundle.key}
                    >
                      <h3>{bundle.label}</h3>
                      <span>
                        {bundle.stats?.replay_count.toLocaleString()}{" "}
                        {bundle.stats?.replay_count === 1 ? "game" : "games"}
                      </span>
                    </div>
                  ))}
                </header>
                {orderedKeys.map((key) => (
                  <div className="player-outcome-pair" key={key}>
                    {readyBundles.map(({ bundle, units }) => {
                      const unit = units.find((entry) => entry.key === key);
                      return (
                        <div
                          className="player-outcome-pair-cell"
                          data-outcome={bundle.key}
                          key={bundle.key}
                        >
                          <span className="player-outcome-pair-tag">{bundle.label}</span>
                          {unit ? (
                            unit.node
                          ) : (
                            <p className="muted-text player-outcome-pair-empty">
                              No {bundle.label.toLowerCase()} data
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            );
          })()}
        </>
      ) : (
        renderStatsContent({
          contentKickoffFilterSummary: kickoffFilterSummary,
          contentKickoffSupportSummary: kickoffSupportSummary,
          contentKickoffTakerSummary: kickoffTakerSummary,
          contentMovementSummary: movementSummary,
          contentOverview: overview,
          contentPossessionSummary: possessionSummary,
          contentPositioningSummary: positioningSummary,
          contentRankBenchmarkCohorts: rankBenchmarkCohorts,
          contentSearch: requestSearch,
          contentStats: stats,
          contentSupplementalError: supplementalError,
          contentSupplementalLoading: supplementalLoading,
        })
      )}
    </section>
  );
}

function comparePlayerStatRates(left: StatAggregateResponse, right: StatAggregateResponse): number {
  const leftRate = left.per_active_minute ?? -1;
  const rightRate = right.per_active_minute ?? -1;
  return (
    rightRate - leftRate ||
    right.event_count - left.event_count ||
    left.display_name.localeCompare(right.display_name)
  );
}
