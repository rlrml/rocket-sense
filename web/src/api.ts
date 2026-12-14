import { InFlightDeduplicator, LruCache, TtlLruCache } from "./apiCache";
import type {
  AccessTokenResponse,
  AdminUserResponse,
  AdminUsersResponse,
  AuthOptionsResponse,
  BoostPadControlResponse,
  BoostTracksResponse,
  CurrentUserResponse,
  EventStatSummaryResponse,
  EventTypesResponse,
  FavoritesResponse,
  GameOutcomeRow,
  GameOutcomesResponse,
  GroupBoostTotalsResponse,
  LinkedIdentitiesResponse,
  ListReplayGroupsResponse,
  ListReplayGroupManagersResponse,
  ListReplaysResponse,
  ListSharesResponse,
  Visibility,
  UploadsLeaderboardResponse,
  AppearancesLeaderboardResponse,
  EventLeaderboardResponse,
  StatLeaderboardResponse,
  MechanicEventsResponse,
  CreateMistakeReviewRequest,
  MistakeReviewListResponse,
  MistakeReviewResponse,
  MovementSummaryResponse,
  PlayerIdentityReport,
  PlayerIdentityTag,
  PlayerProfileResponse,
  PlayerReportsResponse,
  PlayerBoostTotalsResponse,
  PlayerStatOverviewResponse,
  PlayerTimelineResponse,
  ProcessingVersionBreakdownResponse,
  ProcessingVersionResponse,
  RankBenchmarkCohortsResponse,
  CreateReviewCampaignResponse,
  ReviewCampaignDetailResponse,
  ReviewCampaignListResponse,
  RankTrendsResponse,
  RecentlyProcessedReplaysResponse,
  ReplayProcessingDiagnosticsResponse,
  ReplayProcessingQueueResponse,
  ReprocessFailedQueueJobsResponse,
  ReplayFilterOptionsResponse,
  ReplayGroupResponse,
  ReplayGroupReplayUpdateResponse,
  ReplayResponse,
  ReprocessReplayResponse,
  StatAggregateSetResponse,
  PossessionSummaryResponse,
  PositioningSummaryResponse,
  UserProfileResponse,
} from "./types";

const tokenKey = "rocket_sense_access_token";
const maxCachedReplays = 300;
const maxCachedReplayEvents = 64;
const maxCachedMetadataResponses = 32;
const maxCachedDataResponses = 128;
const staticMetadataTtlMs = 5 * 60_000;
const filterOptionsTtlMs = 60_000;
const statsReadTtlMs = 30_000;
const eventPageSize = 5000;
const maxReplayEvents = 50000;
export const authChangeEvent = "rocket-sense-auth-change";

const replayCache = new LruCache<string, ReplayResponse>(maxCachedReplays);
const replayEventsCache = new LruCache<string, MechanicEventsResponse>(maxCachedReplayEvents);
const staticMetadataCache = new TtlLruCache<string, unknown>(maxCachedMetadataResponses);
const dataReadCache = new TtlLruCache<string, unknown>(maxCachedDataResponses);
const inFlightGets = new InFlightDeduplicator();

export function invalidateAllApiCaches(): void {
  replayCache.clear();
  replayEventsCache.clear();
  staticMetadataCache.clear();
  dataReadCache.clear();
  inFlightGets.invalidate();
}

function invalidateDataCaches(): void {
  dataReadCache.clear();
  inFlightGets.invalidate();
}

function clearCrossReplayEventsCache(): void {
  replayEventsCache.deleteWhere((key) => key.startsWith("group:") || key.startsWith("player:"));
}

function invalidateReplayMutation(replayId: string): void {
  replayCache.delete(replayId);
  replayEventsCache.deleteWhere((key) => {
    if (key.startsWith("group:") || key.startsWith("player:")) {
      return true;
    }
    const scope = key.split("::")[0];
    return scope.split("@")[0] === replayId;
  });
  invalidateDataCaches();
}

if (typeof window !== "undefined") {
  window.addEventListener(authChangeEvent, invalidateAllApiCaches);
}

type ApiRequestOptions = RequestInit & {
  includeAccessToken?: boolean;
};

export function getAccessToken(): string | null {
  if (typeof localStorage === "undefined") {
    return null;
  }
  return localStorage.getItem(tokenKey);
}

export function setAccessToken(token: string): void {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(tokenKey, token);
  }
  invalidateAllApiCaches();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(authChangeEvent));
  }
}

export function clearAccessToken(): void {
  if (typeof localStorage !== "undefined") {
    localStorage.removeItem(tokenKey);
  }
  invalidateAllApiCaches();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(authChangeEvent));
  }
}

export async function logout(): Promise<void> {
  try {
    await fetch("/api/v1/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    });
  } catch {
    // Local logout should still complete if the session-clearing request fails.
  } finally {
    clearAccessToken();
  }
}

function canonicalPathForCache(path: string): string {
  const queryIndex = path.indexOf("?");
  if (queryIndex === -1) return path;
  const params = new URLSearchParams(path.slice(queryIndex + 1));
  params.sort();
  const sorted = params.toString();
  return sorted ? `${path.slice(0, queryIndex)}?${sorted}` : path.slice(0, queryIndex);
}

function requestCacheKey(path: string, includeAccessToken: boolean, token: string | null): string {
  const authScope = includeAccessToken && token ? `auth:${token}` : "anon";
  return `${authScope}:${canonicalPathForCache(path)}`;
}

async function executeRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { includeAccessToken = true, ...fetchOptions } = options;
  const token = getAccessToken();
  const headers = new Headers(fetchOptions.headers);
  if (includeAccessToken && token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const response = await fetch(path, { ...fetchOptions, headers });
  if (!response.ok) {
    const body = await response.text();
    const message = apiErrorMessage(body);
    throw new Error(message || `${response.status} ${response.statusText}`);
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return response.json() as Promise<T>;
}

function request<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const method = (options.method ?? "GET").toUpperCase();
  if (method !== "GET") {
    // A read joined after a write must not receive a response started before it.
    return executeRequest<T>(path, options).finally(() => inFlightGets.invalidate());
  }
  if (options.cache === "no-store" || options.signal) {
    return executeRequest<T>(path, options);
  }
  const key = requestCacheKey(path, options.includeAccessToken ?? true, getAccessToken());
  return inFlightGets.run(key, () => executeRequest<T>(path, options));
}

function cachedGet<T>(
  path: string,
  ttlMs: number,
  cache: TtlLruCache<string, unknown> = dataReadCache,
  options: ApiRequestOptions = {},
): Promise<T> {
  if (options.cache === "no-store" || options.signal) {
    return executeRequest<T>(path, options);
  }
  const key = requestCacheKey(path, options.includeAccessToken ?? true, getAccessToken());
  const cached = cache.get(key);
  if (cached !== undefined) {
    return Promise.resolve(cached as T);
  }
  const generation = inFlightGets.generation;
  return inFlightGets.run(key, async () => {
    const value = await executeRequest<T>(path, options);
    if (inFlightGets.generation === generation) {
      cache.set(key, value, ttlMs);
    }
    return value;
  });
}

function apiErrorMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (typeof parsed.error === "string") {
      return parsed.error;
    }
  } catch {
    // Fall through to the raw response body for non-JSON errors.
  }
  return body;
}

export function listReplays(searchParams: URLSearchParams): Promise<ListReplaysResponse> {
  const params = new URLSearchParams(searchParams);
  if (!params.has("count")) {
    params.set("count", "50");
  }
  return request<ListReplaysResponse>(`/api/v1/replays?${params.toString()}`).then((response) => {
    cacheReplays(response.replays);
    return response;
  });
}

export function getUserProfile(userId: string): Promise<UserProfileResponse> {
  return request<UserProfileResponse>(`/api/v1/users/${encodeURIComponent(userId)}`);
}

export function getRankTrends(searchParams: URLSearchParams): Promise<RankTrendsResponse> {
  const query = searchParams.toString();
  return cachedGet<RankTrendsResponse>(
    `/api/v1/stats/rank-trends${query ? `?${query}` : ""}`,
    statsReadTtlMs,
  );
}

// The career-stats "rank average" cohorts for the viewed player's filter
// context. player-id drives the default current-rank estimate; the caller adds
// the rank-benchmark-rank / -grouping / -window selection params.
export function getRankBenchmarkCohorts(
  platform: string,
  platformPlayerId: string,
  searchParams: URLSearchParams,
): Promise<RankBenchmarkCohortsResponse> {
  const params = new URLSearchParams(searchParams);
  params.set("player-id", `${platform}:${platformPlayerId}`);
  return cachedGet<RankBenchmarkCohortsResponse>(
    `/api/v1/stats/rank-benchmark?${params.toString()}`,
    statsReadTtlMs,
  );
}

export function listReplayFilterOptions(): Promise<ReplayFilterOptionsResponse> {
  return cachedGet<ReplayFilterOptionsResponse>(
    "/api/v1/replays/filter-options",
    filterOptionsTtlMs,
  );
}

export type ReplayGroupListScope = "mine" | "all";

export function listReplayGroups(
  options: { scope?: ReplayGroupListScope; q?: string } = {},
): Promise<ListReplayGroupsResponse> {
  const params = new URLSearchParams();
  if (options.scope) {
    params.set("scope", options.scope);
  }
  const q = options.q?.trim();
  if (q) {
    params.set("q", q);
  }
  const query = params.toString();
  return cachedGet<ListReplayGroupsResponse>(
    `/api/v1/replay-groups${query ? `?${query}` : ""}`,
    statsReadTtlMs,
  );
}

export function getUploadsLeaderboard(
  searchParams: URLSearchParams,
): Promise<UploadsLeaderboardResponse> {
  const params = new URLSearchParams(searchParams);
  return request<UploadsLeaderboardResponse>(`/api/v1/leaderboards/uploads?${params.toString()}`);
}

export function getAppearancesLeaderboard(
  searchParams: URLSearchParams,
): Promise<AppearancesLeaderboardResponse> {
  const params = new URLSearchParams(searchParams);
  return request<AppearancesLeaderboardResponse>(
    `/api/v1/leaderboards/appearances?${params.toString()}`,
  );
}

export function getEventLeaderboard(
  searchParams: URLSearchParams,
): Promise<EventLeaderboardResponse> {
  const params = new URLSearchParams(searchParams);
  return request<EventLeaderboardResponse>(`/api/v1/leaderboards/event?${params.toString()}`);
}

export function getStatLeaderboard(
  searchParams: URLSearchParams,
): Promise<StatLeaderboardResponse> {
  const params = new URLSearchParams(searchParams);
  return request<StatLeaderboardResponse>(`/api/v1/leaderboards/stat?${params.toString()}`);
}

export function createReplayGroup(body: {
  name: string;
  description?: string;
  parent_id?: string | null;
}): Promise<ReplayGroupResponse> {
  return request<ReplayGroupResponse>("/api/v1/replay-groups", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then((response) => {
    invalidateDataCaches();
    return response;
  });
}

export function updateReplayGroup(
  groupId: string,
  body: {
    name?: string;
    description?: string | null;
    parent_id?: string | null;
    visibility?: Visibility;
  },
): Promise<ReplayGroupResponse> {
  return request<ReplayGroupResponse>(`/api/v1/replay-groups/${encodeURIComponent(groupId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then((response) => {
    invalidateDataCaches();
    clearCrossReplayEventsCache();
    return response;
  });
}

// Privacy / sharing -------------------------------------------------------

/** Identify a user to share with: provide exactly one of user_id or email. */
export type ShareTarget = { user_id: string } | { email: string };

function jsonBody(method: string, body: unknown): ApiRequestOptions {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

export function setReplayVisibility(
  replayId: string,
  visibility: Visibility,
): Promise<ReplayResponse> {
  return request<ReplayResponse>(
    `/api/v1/replays/${encodeURIComponent(replayId)}/visibility`,
    jsonBody("PATCH", { visibility }),
  ).then((replay) => {
    cacheReplay(replay);
    clearCrossReplayEventsCache();
    invalidateDataCaches();
    return replay;
  });
}

export function listReplayShares(replayId: string): Promise<ListSharesResponse> {
  return request<ListSharesResponse>(`/api/v1/replays/${encodeURIComponent(replayId)}/shares`);
}

export function addReplayShare(replayId: string, target: ShareTarget): Promise<ListSharesResponse> {
  return request<ListSharesResponse>(
    `/api/v1/replays/${encodeURIComponent(replayId)}/shares`,
    jsonBody("POST", target),
  ).then((response) => {
    invalidateDataCaches();
    return response;
  });
}

export function removeReplayShare(
  replayId: string,
  target: ShareTarget,
): Promise<ListSharesResponse> {
  return request<ListSharesResponse>(
    `/api/v1/replays/${encodeURIComponent(replayId)}/shares`,
    jsonBody("DELETE", target),
  ).then((response) => {
    invalidateDataCaches();
    return response;
  });
}

export function listReplayGroupShares(groupId: string): Promise<ListSharesResponse> {
  return request<ListSharesResponse>(`/api/v1/replay-groups/${encodeURIComponent(groupId)}/shares`);
}

export function addReplayGroupShare(
  groupId: string,
  target: ShareTarget,
): Promise<ListSharesResponse> {
  return request<ListSharesResponse>(
    `/api/v1/replay-groups/${encodeURIComponent(groupId)}/shares`,
    jsonBody("POST", target),
  ).then((response) => {
    invalidateDataCaches();
    return response;
  });
}

export function removeReplayGroupShare(
  groupId: string,
  target: ShareTarget,
): Promise<ListSharesResponse> {
  return request<ListSharesResponse>(
    `/api/v1/replay-groups/${encodeURIComponent(groupId)}/shares`,
    jsonBody("DELETE", target),
  ).then((response) => {
    invalidateDataCaches();
    return response;
  });
}

function playerStatsBase(platform: string, platformPlayerId: string): string {
  return `/api/v1/players/${encodeURIComponent(platform)}/id/${encodeURIComponent(
    platformPlayerId,
  )}`;
}

export function setPlayerStatsVisibility(
  platform: string,
  platformPlayerId: string,
  visibility: Visibility,
): Promise<{ platform: string; platform_player_id: string; visibility: Visibility }> {
  return request<{ platform: string; platform_player_id: string; visibility: Visibility }>(
    `${playerStatsBase(platform, platformPlayerId)}/stats-visibility`,
    jsonBody("PUT", { visibility }),
  ).then((response) => {
    invalidateDataCaches();
    return response;
  });
}

export function listPlayerStatsShares(
  platform: string,
  platformPlayerId: string,
): Promise<ListSharesResponse> {
  return request<ListSharesResponse>(`${playerStatsBase(platform, platformPlayerId)}/stats-shares`);
}

export function addPlayerStatsShare(
  platform: string,
  platformPlayerId: string,
  target: ShareTarget,
): Promise<ListSharesResponse> {
  return request<ListSharesResponse>(
    `${playerStatsBase(platform, platformPlayerId)}/stats-shares`,
    jsonBody("POST", target),
  ).then((response) => {
    invalidateDataCaches();
    return response;
  });
}

export function removePlayerStatsShare(
  platform: string,
  platformPlayerId: string,
  target: ShareTarget,
): Promise<ListSharesResponse> {
  return request<ListSharesResponse>(
    `${playerStatsBase(platform, platformPlayerId)}/stats-shares`,
    jsonBody("DELETE", target),
  ).then((response) => {
    invalidateDataCaches();
    return response;
  });
}

export function updateUserSettings(body: {
  default_replay_visibility?: Visibility;
  default_group_visibility?: Visibility;
}): Promise<CurrentUserResponse> {
  return request<CurrentUserResponse>("/api/v1/me/settings", jsonBody("PATCH", body)).then(
    (response) => {
      invalidateDataCaches();
      return response;
    },
  );
}

export function createBallchasingMirror(body: {
  group: string;
  parent_id?: string | null;
  name?: string;
}): Promise<ReplayGroupResponse> {
  return request<ReplayGroupResponse>("/api/v1/replay-groups/ballchasing-mirror", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then((response) => {
    invalidateDataCaches();
    clearCrossReplayEventsCache();
    return response;
  });
}

export function syncBallchasingGroup(groupId: string): Promise<ReplayGroupResponse> {
  return request<ReplayGroupResponse>(
    `/api/v1/replay-groups/${encodeURIComponent(groupId)}/ballchasing-sync`,
    { method: "POST" },
  ).then((response) => {
    invalidateDataCaches();
    clearCrossReplayEventsCache();
    return response;
  });
}

export function addReplaysToGroup(
  groupId: string,
  replayIds: string[],
): Promise<ReplayGroupReplayUpdateResponse> {
  return request<ReplayGroupReplayUpdateResponse>(
    `/api/v1/replay-groups/${encodeURIComponent(groupId)}/replays`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ replay_ids: replayIds }),
    },
  ).then((response) => {
    invalidateDataCaches();
    clearCrossReplayEventsCache();
    return response;
  });
}

export function addMatchingReplaysToGroup(
  groupId: string,
  searchParams: URLSearchParams,
): Promise<ReplayGroupReplayUpdateResponse> {
  return updateMatchingReplayGroupReplays("POST", groupId, searchParams);
}

export function removeReplaysFromGroup(
  groupId: string,
  replayIds: string[],
): Promise<ReplayGroupReplayUpdateResponse> {
  return request<ReplayGroupReplayUpdateResponse>(
    `/api/v1/replay-groups/${encodeURIComponent(groupId)}/replays`,
    {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ replay_ids: replayIds }),
    },
  ).then((response) => {
    invalidateDataCaches();
    clearCrossReplayEventsCache();
    return response;
  });
}

export function removeMatchingReplaysFromGroup(
  groupId: string,
  searchParams: URLSearchParams,
): Promise<ReplayGroupReplayUpdateResponse> {
  return updateMatchingReplayGroupReplays("DELETE", groupId, searchParams);
}

function updateMatchingReplayGroupReplays(
  method: "POST" | "DELETE",
  groupId: string,
  searchParams: URLSearchParams,
): Promise<ReplayGroupReplayUpdateResponse> {
  const params = new URLSearchParams(searchParams);
  params.delete("count");
  params.delete("offset");
  return request<ReplayGroupReplayUpdateResponse>(
    `/api/v1/replay-groups/${encodeURIComponent(groupId)}/replays`,
    {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ replay_filter_query: params.toString() }),
    },
  ).then((response) => {
    invalidateDataCaches();
    clearCrossReplayEventsCache();
    return response;
  });
}

export function listReplayGroupManagers(groupId: string): Promise<ListReplayGroupManagersResponse> {
  return request<ListReplayGroupManagersResponse>(
    `/api/v1/replay-groups/${encodeURIComponent(groupId)}/managers`,
  );
}

// Identify the invitee by email (matched case-insensitively against an existing
// user) or by user_id. The target must already have signed in at least once.
export function addReplayGroupManager(
  groupId: string,
  target: { email: string } | { user_id: string },
): Promise<ListReplayGroupManagersResponse> {
  return request<ListReplayGroupManagersResponse>(
    `/api/v1/replay-groups/${encodeURIComponent(groupId)}/managers`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(target),
    },
  );
}

export function removeReplayGroupManager(
  groupId: string,
  userId: string,
): Promise<ListReplayGroupManagersResponse> {
  return request<ListReplayGroupManagersResponse>(
    `/api/v1/replay-groups/${encodeURIComponent(groupId)}/managers/${encodeURIComponent(userId)}`,
    { method: "DELETE" },
  );
}

// The delete-group endpoint returns 204 with no body, so it bypasses the JSON
// `request` helper that always parses a response body.
export async function deleteReplayGroup(groupId: string): Promise<void> {
  const token = getAccessToken();
  const headers = new Headers();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  const response = await fetch(`/api/v1/replay-groups/${encodeURIComponent(groupId)}`, {
    method: "DELETE",
    headers,
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(apiErrorMessage(body) || `${response.status} ${response.statusText}`);
  }
  invalidateDataCaches();
  clearCrossReplayEventsCache();
}

// Deletes a replay and all of its derived data. Returns 204 with no body, so it
// bypasses the JSON `request` helper. Allowed for the replay's uploader or an admin.
export async function deleteReplay(replayId: string): Promise<void> {
  const token = getAccessToken();
  const headers = new Headers();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  const response = await fetch(`/api/v1/replays/${encodeURIComponent(replayId)}`, {
    method: "DELETE",
    headers,
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(apiErrorMessage(body) || `${response.status} ${response.statusText}`);
  }
  invalidateReplayMutation(replayId);
}

export function listReplayProcessingDiagnostics(
  searchParams: URLSearchParams,
): Promise<ReplayProcessingDiagnosticsResponse> {
  const params = new URLSearchParams(searchParams);
  if (!params.has("count")) {
    params.set("count", "100");
  }
  return request<ReplayProcessingDiagnosticsResponse>(
    `/api/v1/admin/replays/processing-diagnostics?${params.toString()}`,
  );
}

export function listRecentlyProcessedReplays(
  searchParams: URLSearchParams,
): Promise<RecentlyProcessedReplaysResponse> {
  const params = new URLSearchParams(searchParams);
  if (!params.has("count")) {
    params.set("count", "100");
  }
  return request<RecentlyProcessedReplaysResponse>(
    `/api/v1/admin/replays/recently-processed?${params.toString()}`,
  );
}

export function listReplayProcessingQueue(
  searchParams: URLSearchParams,
): Promise<ReplayProcessingQueueResponse> {
  const params = new URLSearchParams(searchParams);
  if (!params.has("count")) {
    params.set("count", "200");
  }
  return request<ReplayProcessingQueueResponse>(`/api/v1/admin/replays/queue?${params.toString()}`);
}

// Admin: force-reprocess every replay that currently has a failed job in the
// queue (both retriable and retry-exhausted failures).
export function reprocessFailedQueueJobs(): Promise<ReprocessFailedQueueJobsResponse> {
  return request<ReprocessFailedQueueJobsResponse>("/api/v1/admin/replays/queue/reprocess-failed", {
    method: "POST",
  }).then((response) => {
    replayCache.clear();
    replayEventsCache.clear();
    invalidateDataCaches();
    return response;
  });
}

type GetReplayOptions = {
  forceRefresh?: boolean;
};

export async function getReplay(
  replayId: string,
  options: GetReplayOptions = {},
): Promise<ReplayResponse> {
  const cached = options.forceRefresh ? null : getCachedReplay(replayId);
  if (cached) return cached;

  const replay = await request<ReplayResponse>(
    `/api/v1/replays/${encodeURIComponent(replayId)}`,
    options.forceRefresh ? { cache: "no-store" } : {},
  );
  cacheReplay(replay);
  return replay;
}

export function getReplayGroup(groupId: string): Promise<ReplayGroupResponse> {
  return request<ReplayGroupResponse>(`/api/v1/replay-groups/${encodeURIComponent(groupId)}`);
}

export function listReplayGroupReplays(groupId: string): Promise<ListReplaysResponse> {
  return request<ListReplaysResponse>(
    `/api/v1/replay-groups/${encodeURIComponent(groupId)}/replays`,
  ).then((response) => {
    cacheReplays(response.replays);
    return response;
  });
}

export function getReplayStatAggregates(replayId: string): Promise<StatAggregateSetResponse> {
  const params = new URLSearchParams({
    "replay-id": replayId,
    count: "200",
  });
  return cachedGet<StatAggregateSetResponse>(
    `/api/v1/stats/aggregates?${params.toString()}`,
    statsReadTtlMs,
  );
}

export function getReplayGroupStatAggregates(
  groupId: string,
  searchParams?: URLSearchParams,
): Promise<StatAggregateSetResponse> {
  const params = new URLSearchParams(searchParams);
  params.set("group", groupId);
  params.set("count", "200");
  withMaterializedStatsDefault(params);
  return cachedGet<StatAggregateSetResponse>(
    `/api/v1/stats/aggregates?${params.toString()}`,
    statsReadTtlMs,
  );
}

// Per-player breakdown across a replay group: one aggregate block per
// participant (in `groups[]`), the data source for the group leaderboard. Each
// block is that player's own stats restricted to the group's replays — i.e. the
// same numbers the career view shows, scoped to the group.
export function getReplayGroupPlayerAggregates(
  groupId: string,
  searchParams?: URLSearchParams,
  statTerms: readonly string[] = [],
): Promise<StatAggregateSetResponse> {
  const params = new URLSearchParams(searchParams);
  params.set("group", groupId);
  params.set("group-by", "player");
  params.set("count", "200");
  for (const term of statTerms) {
    params.append("stat-term", term);
  }
  withMaterializedStatsDefault(params);
  return cachedGet<StatAggregateSetResponse>(
    `/api/v1/stats/aggregates?${params.toString()}`,
    statsReadTtlMs,
  );
}

// Stat reads default to the materialized tables (fast). The server also defaults
// to materializing, but asserting it client-side keeps the UI fast regardless of
// the server's ROCKET_SENSE_MATERIALIZED_STAT_COUNTS setting. An explicit
// `materialized=false` (e.g. the admin live-recompute toggle) always wins.
function withMaterializedStatsDefault(params: URLSearchParams): URLSearchParams {
  if (!params.has("materialized")) {
    params.set("materialized", "true");
  }
  return params;
}

export function getPlayerStatAggregates(
  platform: string,
  platformPlayerId: string,
  searchParams: URLSearchParams,
  statTerms: readonly string[] = [],
  options: {
    includeRotationHistogram?: boolean;
    groupBy?: "playlist" | null;
  } = {},
): Promise<StatAggregateSetResponse> {
  const params = new URLSearchParams(searchParams);
  params.set("player-id", `${platform}:${platformPlayerId}`);
  params.set("include-teammates", "true");
  params.set("count", "200");
  if (options.groupBy) {
    params.set("group-by", options.groupBy);
  }
  if (options.includeRotationHistogram != null) {
    params.set("include-rotation-histogram", String(options.includeRotationHistogram));
  }
  for (const term of statTerms) {
    params.append("stat-term", term);
  }
  withMaterializedStatsDefault(params);
  return cachedGet<StatAggregateSetResponse>(
    `/api/v1/stats/aggregates?${params.toString()}`,
    statsReadTtlMs,
  );
}

export function getProcessingVersion(): Promise<ProcessingVersionResponse> {
  return cachedGet<ProcessingVersionResponse>(
    "/api/v1/processing-version",
    staticMetadataTtlMs,
    staticMetadataCache,
  );
}

export function getPlayerProcessingVersions(
  platform: string,
  platformPlayerId: string,
  searchParams: URLSearchParams,
): Promise<ProcessingVersionBreakdownResponse> {
  const params = new URLSearchParams(searchParams);
  params.set("player-id", `${platform}:${platformPlayerId}`);
  return cachedGet<ProcessingVersionBreakdownResponse>(
    `/api/v1/stats/processing-versions?${params.toString()}`,
    statsReadTtlMs,
  );
}

export function getPlayerStatOverview(
  platform: string,
  platformPlayerId: string,
  searchParams: URLSearchParams,
): Promise<PlayerStatOverviewResponse> {
  const params = new URLSearchParams(searchParams);
  params.set("player-id", `${platform}:${platformPlayerId}`);
  withMaterializedStatsDefault(params);
  return cachedGet<PlayerStatOverviewResponse>(
    `/api/v1/stats/player-overview?${params.toString()}`,
    statsReadTtlMs,
  );
}

export function getPlayerTimeline(
  platform: string,
  platformPlayerId: string,
  searchParams: URLSearchParams,
): Promise<PlayerTimelineResponse> {
  const params = new URLSearchParams(searchParams);
  params.set("player-id", `${platform}:${platformPlayerId}`);
  return cachedGet<PlayerTimelineResponse>(
    `/api/v1/stats/player-timeline?${params.toString()}`,
    statsReadTtlMs,
  );
}

export function getPlayerKickoffSummary(
  platform: string,
  platformPlayerId: string,
  searchParams: URLSearchParams,
  role?: "taker" | "support",
): Promise<EventStatSummaryResponse> {
  const params = new URLSearchParams(searchParams);
  params.set("player-id", `${platform}:${platformPlayerId}`);
  if (role) {
    params.set("role", role);
  }
  params.set("include-samples", "false");
  withMaterializedStatsDefault(params);
  return cachedGet<EventStatSummaryResponse>(
    `/api/v1/stats/events/kickoff/summary?${params.toString()}`,
    statsReadTtlMs,
  );
}

export function getPlayerPossessionSummary(
  platform: string,
  platformPlayerId: string,
  searchParams: URLSearchParams,
): Promise<PossessionSummaryResponse> {
  const params = new URLSearchParams(searchParams);
  params.set("player-id", `${platform}:${platformPlayerId}`);
  withMaterializedStatsDefault(params);
  return cachedGet<PossessionSummaryResponse>(
    `/api/v1/stats/possession/summary?${params.toString()}`,
    statsReadTtlMs,
  );
}

export function getPlayerPositioningSummary(
  platform: string,
  platformPlayerId: string,
  searchParams: URLSearchParams,
): Promise<PositioningSummaryResponse> {
  const params = new URLSearchParams(searchParams);
  params.set("player-id", `${platform}:${platformPlayerId}`);
  withMaterializedStatsDefault(params);
  return cachedGet<PositioningSummaryResponse>(
    `/api/v1/stats/positioning/summary?${params.toString()}`,
    statsReadTtlMs,
  );
}

export function getPlayerMovementSummary(
  platform: string,
  platformPlayerId: string,
  searchParams: URLSearchParams,
): Promise<MovementSummaryResponse> {
  const params = new URLSearchParams(searchParams);
  params.set("player-id", `${platform}:${platformPlayerId}`);
  withMaterializedStatsDefault(params);
  return cachedGet<MovementSummaryResponse>(
    `/api/v1/stats/movement/summary?${params.toString()}`,
    statsReadTtlMs,
  );
}

async function fetchPaginatedEvents(
  cacheKey: string,
  buildPageParams: (offset: number) => URLSearchParams,
): Promise<MechanicEventsResponse> {
  const cached = getCachedReplayEvents(cacheKey);
  if (cached) return cached;

  const dedupKey = `events:${requestCacheKey(cacheKey, true, getAccessToken())}`;
  const generation = inFlightGets.generation;
  return inFlightGets.run(dedupKey, async () => {
    const events: MechanicEventsResponse["events"] = [];
    let offset = 0;
    let nextOffset: number | null = 0;

    while (nextOffset != null && events.length < maxReplayEvents) {
      const params = buildPageParams(offset);
      const response = await executeRequest<MechanicEventsResponse>(
        `/api/v1/events?${params.toString()}`,
      );
      events.push(...response.events);
      nextOffset = response.next_offset;
      offset = nextOffset ?? offset;
    }

    const response = {
      events,
      count: events.length,
      offset: 0,
      next_offset: nextOffset,
    };
    if (inFlightGets.generation === generation) {
      cacheReplayEvents(cacheKey, response);
    }
    return response;
  });
}

export function listReplayEvents(
  replayId: string,
  eventTypes: string[] = [],
  processedAt: string | null = null,
): Promise<MechanicEventsResponse> {
  const cacheKey = replayEventsKey(replayId, eventTypes, processedAt);
  return fetchPaginatedEvents(cacheKey, (offset) => {
    const params = new URLSearchParams({
      "replay-id": replayId,
      count: String(eventPageSize),
      offset: String(offset),
    });
    for (const eventType of eventTypes) {
      params.append("event-type", eventType);
    }
    return params;
  });
}

export function listReplayGroupEvents(
  groupId: string,
  eventTypes: string[] = [],
): Promise<MechanicEventsResponse> {
  const cacheKey = replayEventsKey(`group:${groupId}`, eventTypes, null);
  return fetchPaginatedEvents(cacheKey, (offset) => {
    const params = new URLSearchParams({
      group: groupId,
      count: String(eventPageSize),
      offset: String(offset),
    });
    for (const eventType of eventTypes) {
      params.append("event-type", eventType);
    }
    return params;
  });
}

// Cross-replay variant of listReplayEvents: every event whose primary subject is
// the given player (platform:platform_player_id), e.g. all goals they scored.
export function listPlayerEvents(
  playerId: string,
  eventTypes: string[] = [],
  searchParams: URLSearchParams = new URLSearchParams(),
): Promise<MechanicEventsResponse> {
  const scopedParams = new URLSearchParams(searchParams);
  scopedParams.set("player-id", playerId);
  scopedParams.delete("count");
  scopedParams.delete("offset");
  scopedParams.sort();
  const cacheKey = replayEventsKey(
    `player:${playerId}?${scopedParams.toString()}`,
    eventTypes,
    null,
  );
  return fetchPaginatedEvents(cacheKey, (offset) => {
    const params = new URLSearchParams(scopedParams);
    params.set("count", String(eventPageSize));
    params.set("offset", String(offset));
    for (const eventType of eventTypes) {
      params.append("event-type", eventType);
    }
    return params;
  });
}

export function listEventTypes(): Promise<EventTypesResponse> {
  return cachedGet<EventTypesResponse>(
    "/api/v1/events/types",
    staticMetadataTtlMs,
    staticMetadataCache,
  );
}

export function listBoostTracks(replayId: string): Promise<BoostTracksResponse> {
  return cachedGet<BoostTracksResponse>(
    `/api/v1/replays/${encodeURIComponent(replayId)}/stats/boost-tracks`,
    statsReadTtlMs,
  );
}

export function listReplayGroupBoostTotals(groupId: string): Promise<GroupBoostTotalsResponse> {
  return cachedGet<GroupBoostTotalsResponse>(
    `/api/v1/replay-groups/${encodeURIComponent(groupId)}/stats/boost-totals`,
    statsReadTtlMs,
  );
}

export function getPlayerBoostTotals(
  platform: string,
  platformPlayerId: string,
  searchParams: URLSearchParams,
): Promise<PlayerBoostTotalsResponse> {
  const params = new URLSearchParams(searchParams);
  params.set("player-id", `${platform}:${platformPlayerId}`);
  params.set("include-teammates", "true");
  withMaterializedStatsDefault(params);
  return cachedGet<PlayerBoostTotalsResponse>(
    `/api/v1/stats/boost-totals?${params.toString()}`,
    statsReadTtlMs,
  );
}

// Fetch every per-game outcome row for the player's filtered replay set,
// looping pages until the server reports no next offset (rows are tiny, so the
// Outcomes page computes all distributions client-side from the full set).
export function getPlayerGameOutcomes(
  platform: string,
  platformPlayerId: string,
  searchParams: URLSearchParams = new URLSearchParams(),
): Promise<GameOutcomeRow[]> {
  const scopedParams = new URLSearchParams(searchParams);
  scopedParams.set("player-id", `${platform}:${platformPlayerId}`);
  scopedParams.delete("count");
  scopedParams.delete("offset");

  const cacheKey = requestCacheKey(
    `/api/v1/stats/game-outcomes?${scopedParams.toString()}`,
    true,
    getAccessToken(),
  );
  const cached = dataReadCache.get(cacheKey);
  if (cached !== undefined) {
    return Promise.resolve(cached as GameOutcomeRow[]);
  }
  const generation = inFlightGets.generation;
  return inFlightGets.run(cacheKey, async () => {
    const games: GameOutcomeRow[] = [];
    let offset: number | null = 0;
    while (offset != null) {
      const params = new URLSearchParams(scopedParams);
      params.set("count", "2000");
      params.set("offset", String(offset));
      const response = await executeRequest<GameOutcomesResponse>(
        `/api/v1/stats/game-outcomes?${params.toString()}`,
      );
      games.push(...response.games);
      offset = response.next_offset;
    }
    if (inFlightGets.generation === generation) {
      dataReadCache.set(cacheKey, games, statsReadTtlMs);
    }
    return games;
  });
}

export function getPlayerBoostPadControl(
  platform: string,
  platformPlayerId: string,
  searchParams: URLSearchParams,
): Promise<BoostPadControlResponse> {
  const params = new URLSearchParams(searchParams);
  params.set("player-id", `${platform}:${platformPlayerId}`);
  params.set("include-teammates", "true");
  return cachedGet<BoostPadControlResponse>(
    `/api/v1/stats/boost-pad-control?${params.toString()}`,
    statsReadTtlMs,
  );
}

export function getPlayerProfile(
  platform: string,
  platformPlayerId: string,
  searchParams: URLSearchParams,
): Promise<PlayerProfileResponse> {
  const query = searchParams.toString();
  const suffix = query ? `?${query}` : "";
  return cachedGet<PlayerProfileResponse>(
    `/api/v1/players/${encodeURIComponent(platform)}/id/${encodeURIComponent(platformPlayerId)}${suffix}`,
    statsReadTtlMs,
  );
}

export function getPlayerProfileByRef(
  platform: string,
  playerRef: string,
  searchParams: URLSearchParams,
): Promise<PlayerProfileResponse> {
  const query = searchParams.toString();
  const suffix = query ? `?${query}` : "";
  return cachedGet<PlayerProfileResponse>(
    `/api/v1/players/${encodeURIComponent(platform)}/${encodeURIComponent(playerRef)}${suffix}`,
    statsReadTtlMs,
  );
}

export function reportPlayerIdentity(
  platform: string,
  platformPlayerId: string,
  body: { report_type: string; note?: string },
): Promise<PlayerIdentityReport> {
  return request<PlayerIdentityReport>(
    `/api/v1/players/${encodeURIComponent(platform)}/id/${encodeURIComponent(platformPlayerId)}/reports`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

export function setPlayerIdentityTag(
  platform: string,
  platformPlayerId: string,
  tag: string,
  body: { exclude_from_aggregates?: boolean; note?: string } = {},
): Promise<PlayerIdentityTag> {
  return request<PlayerIdentityTag>(
    `/api/v1/players/${encodeURIComponent(platform)}/id/${encodeURIComponent(platformPlayerId)}/tags/${encodeURIComponent(tag)}`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  ).then((response) => {
    invalidateDataCaches();
    return response;
  });
}

export function deletePlayerIdentityTag(
  platform: string,
  platformPlayerId: string,
  tag: string,
): Promise<void> {
  return request<void>(
    `/api/v1/players/${encodeURIComponent(platform)}/id/${encodeURIComponent(platformPlayerId)}/tags/${encodeURIComponent(tag)}`,
    { method: "DELETE" },
  ).then(() => {
    invalidateDataCaches();
  });
}

export function listPlayerReports(searchParams: URLSearchParams): Promise<PlayerReportsResponse> {
  const params = new URLSearchParams(searchParams);
  return request<PlayerReportsResponse>(`/api/v1/admin/player-reports?${params.toString()}`);
}

export function reviewPlayerReport(
  reportId: string,
  body: { status: "accepted" | "dismissed"; review_note?: string; apply_tag?: boolean },
): Promise<PlayerIdentityReport> {
  return request<PlayerIdentityReport>(
    `/api/v1/admin/player-reports/${encodeURIComponent(reportId)}/review`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  ).then((response) => {
    invalidateDataCaches();
    return response;
  });
}

export function getAuthOptions(): Promise<AuthOptionsResponse> {
  return cachedGet<AuthOptionsResponse>(
    "/api/v1/auth/options",
    staticMetadataTtlMs,
    staticMetadataCache,
  );
}

export function getCurrentUser(): Promise<CurrentUserResponse> {
  return cachedGet<CurrentUserResponse>("/api/v1/me", statsReadTtlMs);
}

export function listAdminUsers(): Promise<AdminUsersResponse> {
  return request<AdminUsersResponse>("/api/v1/admin/users");
}

export function setUserAdminStatus(userId: string, isAdmin: boolean): Promise<AdminUserResponse> {
  return request<AdminUserResponse>(`/api/v1/admin/users/${encodeURIComponent(userId)}/admin`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ is_admin: isAdmin }),
  });
}

export function listLinkedIdentities(): Promise<LinkedIdentitiesResponse> {
  return request<LinkedIdentitiesResponse>("/api/v1/me/linked-identities");
}

export function getFavorites(): Promise<FavoritesResponse> {
  return cachedGet<FavoritesResponse>("/api/v1/me/favorites", statsReadTtlMs);
}

// The favorite mutation endpoints return 204 with no body, so they bypass the
// JSON `request` helper that always parses a response body.
async function favoriteMutation(path: string, method: "PUT" | "DELETE"): Promise<void> {
  const token = getAccessToken();
  const headers = new Headers();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  const response = await fetch(path, { method, headers });
  dataReadCache.deleteWhere((key) => key.endsWith(":/api/v1/me/favorites"));
  inFlightGets.invalidate();
  if (!response.ok) {
    const body = await response.text();
    throw new Error(apiErrorMessage(body) || `${response.status} ${response.statusText}`);
  }
}

export function addFavoritePlayer(platform: string, platformPlayerId: string): Promise<void> {
  return favoriteMutation(
    `/api/v1/me/favorites/players/${encodeURIComponent(platform)}/${encodeURIComponent(platformPlayerId)}`,
    "PUT",
  );
}

export function removeFavoritePlayer(platform: string, platformPlayerId: string): Promise<void> {
  return favoriteMutation(
    `/api/v1/me/favorites/players/${encodeURIComponent(platform)}/${encodeURIComponent(platformPlayerId)}`,
    "DELETE",
  );
}

export function addFavoriteUploader(userId: string): Promise<void> {
  return favoriteMutation(`/api/v1/me/favorites/uploaders/${encodeURIComponent(userId)}`, "PUT");
}

export function removeFavoriteUploader(userId: string): Promise<void> {
  return favoriteMutation(`/api/v1/me/favorites/uploaders/${encodeURIComponent(userId)}`, "DELETE");
}

export function reprocessReplay(
  replayId: string,
  options: { force?: boolean } = {},
): Promise<ReprocessReplayResponse> {
  const query = options.force ? "?force=true" : "";
  return request<ReprocessReplayResponse>(
    `/api/v1/replays/${encodeURIComponent(replayId)}/reprocess${query}`,
    { method: "POST" },
  ).then((response) => {
    invalidateReplayMutation(replayId);
    return response;
  });
}

export interface ReprocessReplaysBatchResponse {
  matched_replays: number;
  enqueued_replays: number;
  skipped_replays: number;
  concurrency: number;
  force: boolean;
}

// Admin: enqueue reprocessing for a set of replays. An empty `replay_ids`
// targets every replay; pass `force` to ignore staleness checks (needed when
// the subtr-actor build changed but the schema version did not).
export function reprocessReplaysBatch(options: {
  replayIds?: string[];
  force?: boolean;
  concurrency?: number;
}): Promise<ReprocessReplaysBatchResponse> {
  return request<ReprocessReplaysBatchResponse>("/api/v1/admin/replays/reprocess", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      replay_ids: options.replayIds ?? [],
      force: options.force ?? false,
      concurrency: options.concurrency,
    }),
  }).then((response) => {
    replayCache.clear();
    replayEventsCache.clear();
    invalidateDataCaches();
    return response;
  });
}

export interface ReprocessReplayClientResponse {
  replay_id: string;
  analysis_run_id: string;
  status: string;
}

// Upload a browser-computed stats-timeline + mistake scaffold for the server to
// persist as a new canonical analysis run (no server-side subtr-actor re-run).
// `scaffoldJson` is spliced into the body directly rather than re-stringified,
// since it can be many megabytes.
export function reprocessReplayClient(
  replayId: string,
  payload: { subtrActorGitSha: string; scaffoldJson: string },
): Promise<ReprocessReplayClientResponse> {
  const body = `{"subtr_actor_git_sha":${JSON.stringify(payload.subtrActorGitSha)},"scaffold":${payload.scaffoldJson}}`;
  return request<ReprocessReplayClientResponse>(
    `/api/v1/replays/${encodeURIComponent(replayId)}/reprocess/client`,
    { method: "POST", headers: { "content-type": "application/json" }, body },
  ).then((response) => {
    invalidateReplayMutation(replayId);
    return response;
  });
}

export async function uploadReplay(file: File): Promise<ReplayResponse> {
  const body = new FormData();
  body.set("file", file);
  const result = await request<{ replay: ReplayResponse }>("/api/v1/replays", {
    method: "POST",
    body,
  });
  cacheReplay(result.replay);
  clearCrossReplayEventsCache();
  invalidateDataCaches();
  return result.replay;
}

export function createDevToken(email: string): Promise<AccessTokenResponse> {
  return request<AccessTokenResponse>("/api/v1/auth/dev-token", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email }),
  });
}

export function createAccountToken(
  options: { includeAccessToken?: boolean } = {},
): Promise<AccessTokenResponse> {
  return request<AccessTokenResponse>("/api/v1/auth/profile-token", {
    method: "POST",
    credentials: "same-origin",
    includeAccessToken: options.includeAccessToken,
  });
}

// --- Review campaigns -------------------------------------------------------

export function listReviewCampaigns(): Promise<ReviewCampaignListResponse> {
  return request<ReviewCampaignListResponse>("/api/v1/campaigns");
}

export function getReviewCampaign(campaignId: string): Promise<ReviewCampaignDetailResponse> {
  return request<ReviewCampaignDetailResponse>(
    `/api/v1/campaigns/${encodeURIComponent(campaignId)}`,
  );
}

export function createReviewCampaign(body: {
  title: string;
  slug?: string;
  question?: string;
  description?: string;
  playlist: unknown;
}): Promise<CreateReviewCampaignResponse> {
  return request<CreateReviewCampaignResponse>("/api/v1/campaigns", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function reviewCampaignPlaylistUrl(campaignId: string): string {
  return `/api/v1/campaigns/${encodeURIComponent(campaignId)}/playlist`;
}

export function reviewCampaignLabelsExportUrl(campaignId: string): string {
  return `/api/v1/campaigns/${encodeURIComponent(campaignId)}/labels.jsonl`;
}

function cacheReplays(replays: ReplayResponse[]): void {
  for (const replay of replays) {
    replayCache.set(replay.id, replay);
  }
}

function cacheReplay(replay: ReplayResponse): void {
  replayCache.set(replay.id, replay);
}

function getCachedReplay(replayId: string): ReplayResponse | null {
  return replayCache.get(replayId) ?? null;
}

function replayEventsKey(
  replayId: string,
  eventTypes: string[],
  processedAt: string | null,
): string {
  const scope = processedAt ? `${replayId}@${processedAt}` : replayId;
  return eventTypes.length > 0 ? `${scope}::${eventTypes.slice().sort().join(",")}` : scope;
}

function cacheReplayEvents(cacheKey: string, response: MechanicEventsResponse): void {
  const scope = cacheKey.split("::")[0];
  const replayId = scope.split("@")[0];
  replayEventsCache.deleteWhere((key) => {
    const keyScope = key.split("::")[0];
    return keyScope !== scope && keyScope.split("@")[0] === replayId;
  });
  replayEventsCache.set(cacheKey, response);
}

function getCachedReplayEvents(cacheKey: string): MechanicEventsResponse | null {
  return replayEventsCache.get(cacheKey) ?? null;
}

// --- Processed mistake reviews ---------------------------------------------
// Detection runs during canonical replay processing; these endpoints attach
// user reviews to the materialized play_events and read back the signed-in
// user's latest review per mistake.

export function listMistakeReviews(replayId: string): Promise<MistakeReviewListResponse> {
  return request<MistakeReviewListResponse>(
    `/api/v1/replays/${encodeURIComponent(replayId)}/mistakes/reviews`,
  );
}

export function createMistakeReview(
  replayId: string,
  body: CreateMistakeReviewRequest,
): Promise<MistakeReviewResponse> {
  return request<MistakeReviewResponse>(
    `/api/v1/replays/${encodeURIComponent(replayId)}/mistakes/reviews`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}
