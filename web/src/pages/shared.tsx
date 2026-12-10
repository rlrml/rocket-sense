import {
  AlertTriangle,
  Check,
  CircleUser,
  FolderMinus,
  FolderPlus,
  ListPlus,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  addMatchingReplaysToGroup,
  addReplayGroupManager,
  addReplayGroupShare,
  addReplaysToGroup,
  createReplayGroup,
  deleteReplayGroup,
  listReplayFilterOptions,
  listReplayGroupManagers,
  listReplayGroupShares,
  removeMatchingReplaysFromGroup,
  removeReplayGroupManager,
  removeReplayGroupShare,
  removeReplaysFromGroup,
  updateReplayGroup,
} from "../api";
import { Chip, type ChipTone } from "../chip";
import { isContextStat } from "../eventTypes";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { mapDisplayName } from "../maps";
import {
  PlayerIdentity,
  playerIdentityKey,
  playerStatProfileIdPath,
  replayLocalTeamLabel,
} from "../playerIdentity";
import { PrivacyPanel } from "../PrivacyControls";
import { ProviderLoginIcon, providerLabel } from "../providerIcons";
import { RankBadge } from "../rank";
import { buildSeasonOptions, compareSeasonCodes, formatSeasonLabel } from "../seasons";
import { StalenessChip } from "../staleness";
import { warmPreviewPlayerForReplay } from "../stats/playerWarmup";
import type { StatGroup } from "../stats/registry";
import type {
  CurrentUserResponse,
  MechanicEventResponse,
  ReplayFilterOption,
  ReplayGroupManagerResponse,
  ReplayGroupResponse,
  ReplayPlayer,
  ReplayPlaylistMetadata,
  ReplayResponse,
  ReplayUploaderResponse,
  StatAggregateResponse,
} from "../types";

export { StatusLine } from "../components/StatusLine";
export { useCurrentUser, useLinkedIdentities, useReplayGroups } from "../hooks/useCurrentUser";

export function ReplayLink({
  replayId,
  className,
  children,
}: {
  replayId: string;
  className?: string;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const href = `/replays/${encodeURIComponent(replayId)}`;

  function warm() {
    void warmPreviewPlayerForReplay(replayId).catch((error: unknown) => {
      console.debug("Replay player pre-navigation warmup failed:", error);
    });
  }

  async function onClick(event: ReactMouseEvent<HTMLAnchorElement>) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.altKey ||
      event.ctrlKey ||
      event.shiftKey
    ) {
      return;
    }
    event.preventDefault();
    try {
      await warmPreviewPlayerForReplay(replayId);
    } catch (error) {
      console.debug("Replay player pre-navigation warmup failed:", error);
    }
    navigate(href);
  }

  return (
    <Link
      className={className}
      to={href}
      onPointerEnter={warm}
      onFocus={warm}
      onTouchStart={warm}
      onClick={(event) => void onClick(event)}
    >
      {children}
    </Link>
  );
}

export interface ReplayListFilterOptions {
  maps: ReplayFilterOption[];
  seasons: ReplayFilterOption[];
}

export const replayStatusOptions = [
  { value: "", label: "Any" },
  { value: "processed", label: "Processed" },
  { value: "processing", label: "Processing" },
  { value: "pending", label: "Pending" },
  { value: "failed", label: "Failed" },
];

export const proFilterOptions = [
  { value: "", label: "Any" },
  { value: "true", label: "Has pro" },
  { value: "false", label: "No pro" },
];

export const playlistFilterOptions = [
  { value: "", label: "Any" },
  { value: "ranked-duels", label: "Ranked Duels" },
  { value: "ranked-doubles", label: "Ranked Doubles" },
  { value: "ranked-standard", label: "Ranked Standard" },
  { value: "casual-duels", label: "Casual Duels" },
  { value: "casual-doubles", label: "Casual Doubles" },
  { value: "casual-standard", label: "Casual Standard" },
  { value: "private", label: "Private" },
  { value: "tournament", label: "Tournament" },
];

// Every ranked tier and its three divisions, matching the slugs the API's
// parse_rank_filter accepts (bronze-1 .. grand-champion-3), bookended by the
// division-less Unranked and Supersonic Legend tiers.
const rankFilterGroups = [
  { slug: "bronze", label: "Bronze" },
  { slug: "silver", label: "Silver" },
  { slug: "gold", label: "Gold" },
  { slug: "platinum", label: "Platinum" },
  { slug: "diamond", label: "Diamond" },
  { slug: "champion", label: "Champion" },
  { slug: "grand-champion", label: "Grand Champion" },
];
const rankDivisionNumerals = ["I", "II", "III"];
export const rankFilterOptions = [
  { value: "", label: "Any" },
  { value: "unranked", label: "Unranked" },
  ...rankFilterGroups.flatMap((group) =>
    rankDivisionNumerals.map((numeral, index) => ({
      value: `${group.slug}-${index + 1}`,
      label: `${group.label} ${numeral}`,
    })),
  ),
  { value: "supersonic-legend", label: "Supersonic Legend" },
];

export interface FilterOptionConfig {
  value: string;
  label: string;
}

export const seasonFilterOptions: FilterOptionConfig[] = buildSeasonOptions("Any", {
  newestFirst: true,
});

export interface FilterFieldConfig {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "search" | "number" | "date";
  name?: string;
  placeholder?: string;
  options?: FilterOptionConfig[];
  min?: string;
  max?: string;
  step?: string;
}

export interface FilterRangeBound {
  // Names this bound on its own ("Min rank", "Uploaded after") rather than
  // leaning on a shared heading, so it reads the same here as it does on the
  // active-filter chips. Keep in step with filterKeyLabel.
  label: string;
  value: string;
  name?: string;
  onChange: (value: string) => void;
}

export interface FilterRangeConfig {
  id: string;
  from: FilterRangeBound;
  to: FilterRangeBound;
  // Ordered low-to-high choices. When set the bounds are selects rather than
  // dates, and position in this list is what "from <= to" is measured against.
  options?: FilterOptionConfig[];
}

export type FilterGridField = FilterFieldConfig | FilterRangeConfig;

export function FilterGrid({
  fields,
  className = "",
}: {
  fields: FilterGridField[];
  className?: string;
}) {
  return (
    <div className={`filter-grid ${className}`.trim()}>
      {fields.map((field) =>
        "from" in field ? (
          <FilterRangeField key={field.id} field={field} />
        ) : (
          <FilterField key={field.id} field={field} />
        ),
      )}
    </div>
  );
}

/* The select equivalent of min/max on a date input: on an ordered scale a bound
   can't cross its partner, so choices past it are disabled rather than left to
   silently match nothing. The "" (Any) sentinel means unbounded either way, so
   it never constrains and is never disabled. */
function rangeOptionDisabled(
  options: FilterOptionConfig[],
  optionValue: string,
  partnerValue: string,
  side: "from" | "to",
): boolean {
  if (optionValue === "" || partnerValue === "") return false;
  const index = options.findIndex((option) => option.value === optionValue);
  const partnerIndex = options.findIndex((option) => option.value === partnerValue);
  if (index < 0 || partnerIndex < 0) return false;
  return side === "from" ? index > partnerIndex : index < partnerIndex;
}

/* Each bound wears its own label, so the pair needs no shared heading and no "–"
   to explain itself — it is two ordinary filter fields that happen to constrain
   each other. The wrapper only keeps them side by side, and keeps them together
   when the grid reflows to fewer columns. */
function FilterRangeField({ field }: { field: FilterRangeConfig }) {
  const options = field.options;

  const renderBound = (side: "from" | "to") => {
    const bound = field[side];
    const partner = field[side === "from" ? "to" : "from"].value;
    const onChange = (event: { currentTarget: { value: string } }) =>
      bound.onChange(event.currentTarget.value);

    return (
      <label key={side}>
        {bound.label}
        {options ? (
          <select value={bound.value} name={bound.name} onChange={onChange}>
            {options.map((option) => (
              <option
                key={option.value}
                value={option.value}
                disabled={rangeOptionDisabled(options, option.value, partner, side)}
              >
                {option.label}
              </option>
            ))}
          </select>
        ) : (
          <input
            type="date"
            value={bound.value}
            name={bound.name}
            max={side === "from" ? partner || undefined : undefined}
            min={side === "to" ? partner || undefined : undefined}
            onChange={onChange}
          />
        )}
      </label>
    );
  };

  return (
    <div className="filter-range">
      {renderBound("from")}
      {renderBound("to")}
    </div>
  );
}

function FilterField({ field }: { field: FilterFieldConfig }) {
  return (
    <label>
      {field.label}
      {field.options ? (
        <select
          value={field.value}
          name={field.name}
          onChange={(event) => field.onChange(event.currentTarget.value)}
        >
          {field.options.map((option) => (
            <option key={`${field.id}-${option.value}`} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          value={field.value}
          name={field.name}
          type={field.type ?? "text"}
          min={field.min}
          max={field.max}
          step={field.step}
          placeholder={field.placeholder}
          onChange={(event) => field.onChange(event.currentTarget.value)}
        />
      )}
    </label>
  );
}

export function useReplayFilterOptions(): ReplayListFilterOptions {
  const [filterOptions, setFilterOptions] = useState<ReplayListFilterOptions>(() => ({
    maps: [],
    seasons: [],
  }));

  useEffect(() => {
    let cancelled = false;
    listReplayFilterOptions()
      .then((response) => {
        if (!cancelled) {
          setFilterOptions({
            ...response,
            seasons: response.seasons.map((option) => ({
              ...option,
              label: formatSeasonLabel(option.value || option.label),
            })),
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFilterOptions({ maps: [], seasons: [] });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return filterOptions;
}

export interface GroupTreeNode {
  group: ReplayGroupResponse;
  depth: number;
  children: GroupTreeNode[];
}

/// Build a forest of groups from a flat list using `parent_group_id`. A group
/// whose parent is missing from the list is treated as a root; the `seen` guard
/// keeps a stray parent cycle from recursing forever.
export function buildGroupForest(groups: ReplayGroupResponse[]): GroupTreeNode[] {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const childrenByParent = new Map<string | null, ReplayGroupResponse[]>();
  for (const group of groups) {
    const parentKey =
      group.parent_group_id && byId.has(group.parent_group_id) ? group.parent_group_id : null;
    const siblings = childrenByParent.get(parentKey) ?? [];
    siblings.push(group);
    childrenByParent.set(parentKey, siblings);
  }
  const build = (parentKey: string | null, depth: number, seen: Set<string>): GroupTreeNode[] =>
    (childrenByParent.get(parentKey) ?? [])
      .filter((group) => !seen.has(group.id))
      .map((group) => {
        seen.add(group.id);
        return { group, depth, children: build(group.id, depth + 1, seen) };
      });
  return build(null, 0, new Set());
}

/// Flatten a group forest into render order. When `expanded` is provided, a
/// node's children are only included if that node's id is in the set, so the
/// default Groups view shows top-level groups collapsed and you expand them to
/// reveal subgroups. Omit `expanded` to flatten the whole tree (used by the
/// group selectors and by search, where every match must stay reachable).
export function flattenGroupForest(
  nodes: GroupTreeNode[],
  expanded?: Set<string>,
): GroupTreeNode[] {
  const out: GroupTreeNode[] = [];
  const walk = (subtree: GroupTreeNode[]) => {
    for (const node of subtree) {
      out.push(node);
      if (!expanded || expanded.has(node.group.id)) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return out;
}

/// Ids of a group and every group nested beneath it. Used to keep a group from
/// being moved under itself or one of its own descendants.
export function groupSubtreeIds(groups: ReplayGroupResponse[], rootId: string): Set<string> {
  const childrenByParent = new Map<string, ReplayGroupResponse[]>();
  for (const group of groups) {
    if (!group.parent_group_id) continue;
    const siblings = childrenByParent.get(group.parent_group_id) ?? [];
    siblings.push(group);
    childrenByParent.set(group.parent_group_id, siblings);
  }
  const ids = new Set<string>();
  const queue = [rootId];
  while (queue.length > 0) {
    const id = queue.pop() as string;
    if (ids.has(id)) continue;
    ids.add(id);
    for (const child of childrenByParent.get(id) ?? []) queue.push(child.id);
  }
  return ids;
}

/// Root-to-parent chain of a group (excludes the group itself).
export function groupAncestors(
  groups: ReplayGroupResponse[],
  groupId: string,
): ReplayGroupResponse[] {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const chain: ReplayGroupResponse[] = [];
  const seen = new Set<string>([groupId]);
  let parentId = byId.get(groupId)?.parent_group_id ?? null;
  while (parentId && !seen.has(parentId)) {
    const parent = byId.get(parentId);
    if (!parent) break;
    seen.add(parent.id);
    chain.unshift(parent);
    parentId = parent.parent_group_id ?? null;
  }
  return chain;
}

export function dateInputFromParam(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().slice(0, 10);
}

export function positiveIntegerParam(
  params: URLSearchParams,
  key: string,
  fallback: number,
): number {
  const parsed = Number.parseInt(params.get(key) ?? "", 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function replayOptionChoices(
  currentValue: string,
  options: ReplayFilterOption[],
): ReplayFilterOption[] {
  const byValue = new Map<string, ReplayFilterOption>();
  for (const option of options) {
    if (!option.value.trim()) continue;
    byValue.set(option.value, option);
  }
  if (currentValue && !byValue.has(currentValue)) {
    byValue.set(currentValue, { value: currentValue, label: currentValue, count: 0 });
  }
  return [...byValue.values()].sort((left, right) => {
    if (left.count !== right.count) return right.count - left.count;
    return left.label.localeCompare(right.label);
  });
}

// Maps are listed alphabetically by the name actually rendered: the display name
// is derived from the map code, so sorting on the code (or on the server's label)
// would leave the visible list looking unsorted.
export function mapOptionChoices(
  currentValue: string,
  options: ReplayFilterOption[],
): ReplayFilterOption[] {
  const byValue = new Map<string, ReplayFilterOption>();
  for (const option of options) {
    if (!option.value.trim()) continue;
    byValue.set(option.value, option);
  }
  if (currentValue && !byValue.has(currentValue)) {
    byValue.set(currentValue, { value: currentValue, label: currentValue, count: 0 });
  }
  return [...byValue.values()]
    .map((option) => ({ ...option, label: mapDisplayName(option.value) }))
    .sort((left, right) => left.label.localeCompare(right.label));
}

// Seasons are a timeline, not a ranking: every season is listed newest-first
// whether or not the library holds replays from it, so the list stays put as
// counts change and an empty season reads as "(0)" rather than going missing.
export function seasonOptionChoices(
  currentValue: string,
  options: ReplayFilterOption[],
): ReplayFilterOption[] {
  const byValue = new Map<string, ReplayFilterOption>();
  for (const { value, label } of buildSeasonOptions("")) {
    if (value) byValue.set(value, { value, label, count: 0 });
  }
  for (const option of options) {
    if (!option.value.trim()) continue;
    // Counts arrive from two sources: the whole-library facets and the replays on
    // the current page. Keeping the larger one stops a 50-row page from restating
    // a 4,444-replay season as "(50)" once that season is the active filter.
    const known = byValue.get(option.value);
    if (known && known.count > option.count) continue;
    byValue.set(option.value, option);
  }
  if (currentValue && !byValue.has(currentValue)) {
    byValue.set(currentValue, {
      value: currentValue,
      label: formatSeasonLabel(currentValue),
      count: 0,
    });
  }
  return [...byValue.values()].sort((left, right) => compareSeasonCodes(right.value, left.value));
}

export function mapOptionsFromReplays(replays: ReplayResponse[]): ReplayFilterOption[] {
  return replayFieldOptions(replays.map((replay) => replay.map_code));
}

export function seasonOptionsFromReplays(replays: ReplayResponse[]): ReplayFilterOption[] {
  return replayFieldOptions(
    replays.map((replay) => replay.summary.season),
    formatSeasonLabel,
  );
}

function replayFieldOptions(
  values: Array<string | null>,
  labelForValue: (value: string) => string = (value) => value,
): ReplayFilterOption[] {
  const counts = new Map<string, number>();
  for (const value of values) {
    if (!value?.trim()) continue;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()].map(([value, count]) => ({
    value,
    label: labelForValue(value),
    count,
  }));
}

export function optionLabel(option: ReplayFilterOption): string {
  return option.count > 0 ? `${option.label} (${option.count.toLocaleString()})` : option.label;
}

// Unlike the other filters, a zero here is information — the season exists, the
// library just has nothing from it — so the count is always spelled out.
export function seasonOptionLabel(option: ReplayFilterOption): string {
  return `${option.label} (${option.count.toLocaleString()})`;
}

// A pill identifying who uploaded the replay, badged with the platform/provider
// glyph for the auth account they signed in with (Steam, Epic, Xbox, Google, ...).
export function UploaderPill({ uploader }: { uploader: ReplayUploaderResponse | null }) {
  if (!uploader) {
    return (
      <Chip tone="muted" title="No uploader on record">
        Unknown uploader
      </Chip>
    );
  }
  const name =
    uploader.display_name?.trim() || uploader.primary_email?.trim() || "Unknown uploader";
  const title = uploader.provider
    ? `View ${name}'s uploads (signed in via ${providerLabel(uploader.provider)})`
    : `View ${name}'s uploads`;
  return (
    <Link className="uploader-pill-link" to={`/users/${encodeURIComponent(uploader.id)}`}>
      <Chip tone="slate" className="uploader-pill" title={title}>
        {uploader.provider ? <ProviderLoginIcon providerId={uploader.provider} /> : null}
        <span className="uploader-pill-name">{name}</span>
      </Chip>
    </Link>
  );
}

// One small badge per game-type parameter: competitive context
// (Ranked/Casual/Private/...), ruleset (Soccar/Hoops/...), and team size
// (1v1/2v2/...). Falls back to the plain playlist label when the playlist
// isn't recognized.
export function GameTypeBadges({
  metadata,
  fallback,
}: {
  metadata: ReplayPlaylistMetadata | null;
  fallback: string | null;
}) {
  const badges: Array<{ key: string; label: string; tone: ChipTone }> = [];
  const context = metadata?.ranked ? "ranked" : metadata?.casual ? "casual" : metadata?.category;
  if (context) {
    const tone: ChipTone =
      context === "ranked" ? "green" : context === "casual" ? "blue" : "purple";
    const label = context === "private" ? "Private match" : titleCase(context);
    badges.push({ key: "context", label, tone });
  }
  if (metadata?.ruleset) {
    badges.push({ key: "ruleset", label: titleCase(metadata.ruleset), tone: "neutral" });
  }
  if (metadata?.team_size) {
    badges.push({
      key: "size",
      label: `${metadata.team_size}v${metadata.team_size}`,
      tone: "slate",
    });
  }
  if (badges.length === 0) {
    badges.push({ key: "playlist", label: playlistLabel(metadata, fallback), tone: "purple" });
  }
  const title = playlistLabel(metadata, fallback);
  return (
    <span className="game-badges" title={title}>
      {badges.map((badge) => (
        <Chip key={badge.key} tone={badge.tone}>
          {badge.label}
        </Chip>
      ))}
    </span>
  );
}

export function titleCase(value: string): string {
  return value
    .replaceAll("_", " ")
    .replaceAll("-", " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

export function ReplayTeams({ replay }: { replay: ReplayResponse }) {
  const mvp = mvpPlayer(replay);
  const byScore = (players: ReplayPlayer[]) =>
    [...players].sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  const blue = byScore(replay.players.filter((player) => player.team === 0));
  const orange = byScore(replay.players.filter((player) => player.team === 1));
  const unknown = replay.players.filter((player) => player.team !== 0 && player.team !== 1);

  return (
    <div className="teams-cell">
      <TeamBlock label="Blue" players={blue} tone="blue" mvp={mvp} />
      <TeamScoreline
        blue={replay.summary.team_scores.blue}
        orange={replay.summary.team_scores.orange}
      />
      <TeamBlock label="Orange" players={orange} tone="orange" mvp={mvp} mirrored />
      {unknown.length > 0 ? (
        <TeamBlock label="Other" players={unknown} tone="neutral" mvp={mvp} />
      ) : null}
    </div>
  );
}

// The match score is the headline of the card, so it sits between the two
// rosters at display size rather than tucked into each team's heading.
export function TeamScoreline({ blue, orange }: { blue?: number | null; orange?: number | null }) {
  const describe = (score: number | null | undefined) => (score == null ? "unknown" : `${score}`);
  return (
    <div className="team-scoreline" title={`Blue ${describe(blue)} – Orange ${describe(orange)}`}>
      <span className="team-scoreline-value team-scoreline-blue">{blue ?? "–"}</span>
      <span className="team-scoreline-dash" aria-hidden="true">
        –
      </span>
      <span className="team-scoreline-value team-scoreline-orange">{orange ?? "–"}</span>
    </div>
  );
}

// Replay headers don't carry an MVP flag; mirror the game's rule of awarding
// it to the highest scoreboard score on the winning team.
function mvpPlayer(replay: ReplayResponse): ReplayPlayer | null {
  const blue = replay.summary.team_scores.blue;
  const orange = replay.summary.team_scores.orange;
  if (blue == null || orange == null || blue === orange) return null;
  const winningTeam = blue > orange ? 0 : 1;
  let best: ReplayPlayer | null = null;
  for (const player of replay.players) {
    if (player.team !== winningTeam || player.score == null) continue;
    if (!best || player.score > (best.score ?? -1)) best = player;
  }
  return best;
}

function TeamBlock({
  label,
  players,
  tone,
  mvp,
  mirrored = false,
}: {
  label: string;
  players: ReplayPlayer[];
  tone: "blue" | "orange" | "neutral";
  mvp?: ReplayPlayer | null;
  // Renders the roster right-to-left so both teams' names hug the outer edges
  // of the card and the scoreline owns the middle.
  mirrored?: boolean;
}) {
  const classes = ["team-block", `replay-team-${tone}`, mirrored ? "team-block-mirrored" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={classes}>
      <div className="team-heading">{label}</div>
      <div className="player-stack">
        {players.length > 0 ? (
          players.map((player, index) => (
            <PlayerLine
              key={`${player.platform}-${player.platform_player_id}-${index}`}
              player={player}
              isMvp={player === mvp}
            />
          ))
        ) : (
          <span className="subtle">No players</span>
        )}
      </div>
    </div>
  );
}

function PlayerLine({ player, isMvp }: { player: ReplayPlayer; isMvp?: boolean }) {
  const hasStats = [player.goals, player.assists, player.saves, player.shots, player.score].some(
    (value) => value != null,
  );
  const suffix = (
    <>
      <RankBadge
        tier={player.rank_tier}
        division={player.rank_division}
        mmr={player.rank_mmr}
        approximate={player.rank_is_fallback}
        approximateAsOf={player.rank_fallback_replay_date}
      />
      {hasStats ? (
        <span className="player-statline" title="Goals / Assists / Saves / Shots · Score">
          <span className="stat-cell">
            {player.goals ?? 0}
            <small>G</small>
          </span>
          <span className="stat-cell">
            {player.assists ?? 0}
            <small>A</small>
          </span>
          <span className="stat-cell">
            {player.saves ?? 0}
            <small>SV</small>
          </span>
          <span className="stat-cell">
            {player.shots ?? 0}
            <small>SH</small>
          </span>
          <span className="stat-cell stat-score">
            {player.score ?? 0}
            <small>Score</small>
          </span>
          {isMvp ? (
            <Chip
              tone="mvp"
              className="stat-mvp-pill"
              title="MVP: highest score on the winning team"
            >
              MVP
            </Chip>
          ) : null}
        </span>
      ) : null}
    </>
  );

  return (
    <PlayerIdentity player={player} suffix={suffix} className="player-line" showTeam={false} />
  );
}

const NEW_GROUP_OPTION = "__new__";

export function GroupSelectionBar({
  selectedIds,
  allMatchingSelected,
  pageReplayCount,
  matchingReplayCount,
  searchParams,
  groups,
  onSelectAll,
  onSelectAllMatching,
  onClear,
  onGroupsChanged,
}: {
  selectedIds: Set<string>;
  allMatchingSelected: boolean;
  pageReplayCount: number;
  matchingReplayCount: number;
  searchParams: URLSearchParams;
  groups: ReplayGroupResponse[];
  onSelectAll: () => void;
  onSelectAllMatching: () => void;
  onClear: () => void;
  onGroupsChanged: () => void;
}) {
  const currentUser = useCurrentUser();
  const [targetGroupId, setTargetGroupId] = useState("");
  const [newGroupName, setNewGroupName] = useState("");
  const [groupSearch, setGroupSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [showMembers, setShowMembers] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; message: string } | null>(null);

  const creating = targetGroupId === NEW_GROUP_OPTION;
  const targetGroup = groups.find((group) => group.id === targetGroupId) ?? null;
  const orderedGroups = useMemo(() => flattenGroupForest(buildGroupForest(groups)), [groups]);
  const selectedCount = allMatchingSelected ? matchingReplayCount : selectedIds.size;
  const allPageSelected = pageReplayCount > 0 && selectedIds.size >= pageReplayCount;
  const canSelectAllMatching =
    !allMatchingSelected && matchingReplayCount > Math.max(selectedIds.size, pageReplayCount);
  const visibleGroups = useMemo(
    () => filterReplayGroupEntries(orderedGroups, groupSearch),
    [orderedGroups, groupSearch],
  );
  const targetGroupEntry = targetGroup
    ? (orderedGroups.find(({ group }) => group.id === targetGroup.id) ?? {
        group: targetGroup,
        depth: 0,
      })
    : null;
  const selectableGroups =
    targetGroupEntry && !visibleGroups.some(({ group }) => group.id === targetGroupEntry.group.id)
      ? [targetGroupEntry, ...visibleGroups]
      : visibleGroups;

  async function withBusy(action: () => Promise<void>) {
    setBusy(true);
    setFeedback(null);
    try {
      await action();
    } catch (err) {
      setFeedback({
        kind: "error",
        message: err instanceof Error ? err.message : "Request failed",
      });
    } finally {
      setBusy(false);
    }
  }

  function handleCreateGroup() {
    const name = newGroupName.trim();
    if (!name) return;
    void withBusy(async () => {
      const group = await createReplayGroup({ name });
      onGroupsChanged();
      setTargetGroupId(group.id);
      setNewGroupName("");
      setFeedback({ kind: "ok", message: `Created group "${group.name}".` });
    });
  }

  function handleAdd() {
    if (!targetGroup) return;
    void withBusy(async () => {
      const result = allMatchingSelected
        ? await addMatchingReplaysToGroup(targetGroup.id, searchParams)
        : await addReplaysToGroup(targetGroup.id, [...selectedIds]);
      onGroupsChanged();
      setFeedback({
        kind: "ok",
        message: `Added ${result.changed_replays} ${pluralizeReplay(result.changed_replays)} to "${result.group.name}".`,
      });
    });
  }

  function handleRemove() {
    if (!targetGroup) return;
    void withBusy(async () => {
      const result = allMatchingSelected
        ? await removeMatchingReplaysFromGroup(targetGroup.id, searchParams)
        : await removeReplaysFromGroup(targetGroup.id, [...selectedIds]);
      onGroupsChanged();
      setFeedback({
        kind: "ok",
        message: `Removed ${result.changed_replays} ${pluralizeReplay(result.changed_replays)} from "${result.group.name}".`,
      });
    });
  }

  function handleDeleteGroup() {
    if (!targetGroup) return;
    const { id, name, replay_count } = targetGroup;
    const confirmed = window.confirm(
      `Delete group "${name}"? Its ${replay_count} ${pluralizeReplay(replay_count)} ${
        replay_count === 1 ? "membership is" : "memberships are"
      } removed, but the replays themselves are not deleted.`,
    );
    if (!confirmed) return;
    void withBusy(async () => {
      await deleteReplayGroup(id);
      onGroupsChanged();
      setTargetGroupId("");
      setFeedback({ kind: "ok", message: `Deleted group "${name}".` });
    });
  }

  return (
    <div className="replay-selection-bar">
      <div className="replay-selection-summary">
        <strong>
          {allMatchingSelected
            ? `All ${selectedCount.toLocaleString()} matching selected`
            : `${selectedCount.toLocaleString()} selected`}
        </strong>
        {!allMatchingSelected && !allPageSelected ? (
          <button type="button" className="link-button" onClick={onSelectAll} disabled={busy}>
            Select all {pageReplayCount.toLocaleString()} on page
          </button>
        ) : null}
        {canSelectAllMatching ? (
          <button
            type="button"
            className="link-button"
            onClick={onSelectAllMatching}
            disabled={busy}
          >
            Select all {matchingReplayCount.toLocaleString()} matching
          </button>
        ) : null}
        <button type="button" className="link-button" onClick={onClear} disabled={busy}>
          Clear
        </button>
      </div>
      <div className="replay-selection-actions">
        <label className="replay-selection-group">
          <FolderPlus size={16} />
          <input
            type="search"
            value={groupSearch}
            placeholder="Search groups"
            onChange={(event) => setGroupSearch(event.currentTarget.value)}
            disabled={busy}
          />
          <select
            value={targetGroupId}
            onChange={(event) => {
              setTargetGroupId(event.currentTarget.value);
              setShowMembers(false);
              setFeedback(null);
            }}
            disabled={busy}
          >
            <option value="">Choose a group…</option>
            {selectableGroups.map(({ group, depth }) => (
              <option key={group.id} value={group.id}>
                {`${"\u00a0\u00a0".repeat(depth)}${depth > 0 ? "└ " : ""}${group.name} (${group.replay_count})`}
              </option>
            ))}
            <option value={NEW_GROUP_OPTION}>+ New group…</option>
          </select>
        </label>
        {creating ? (
          <div className="replay-selection-create">
            <input
              type="text"
              value={newGroupName}
              placeholder="New group name"
              autoFocus
              onChange={(event) => setNewGroupName(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  handleCreateGroup();
                }
              }}
              disabled={busy}
            />
            <button
              type="button"
              onClick={handleCreateGroup}
              disabled={busy || newGroupName.trim() === ""}
            >
              <Plus size={16} />
              Create
            </button>
          </div>
        ) : (
          <>
            <button type="button" onClick={handleAdd} disabled={busy || !targetGroup}>
              <ListPlus size={16} />
              Add to group
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={handleRemove}
              disabled={busy || !targetGroup}
            >
              <FolderMinus size={16} />
              Remove from group
            </button>
            <button
              type="button"
              className={`secondary-button${showMembers ? " is-active" : ""}`}
              onClick={() => setShowMembers((value) => !value)}
              disabled={busy || !targetGroup}
              title="Manage who can administer this group"
              aria-pressed={showMembers}
            >
              <Users size={16} />
              Members
            </button>
            <button
              type="button"
              className="secondary-button is-danger"
              onClick={handleDeleteGroup}
              disabled={busy || !targetGroup}
              title="Delete this group"
            >
              <Trash2 size={16} />
              Delete group
            </button>
          </>
        )}
      </div>
      {showMembers && targetGroup ? (
        <GroupManagersPanel group={targetGroup} currentUserId={currentUser?.id ?? null} />
      ) : null}
      {showMembers && targetGroup && targetGroup.viewer_can_manage ? (
        <PrivacyPanel
          visibility={targetGroup.visibility}
          onVisibilityChange={async (next) => {
            await updateReplayGroup(targetGroup.id, { visibility: next });
            onGroupsChanged();
          }}
          listShares={() => listReplayGroupShares(targetGroup.id)}
          addShare={(target) => addReplayGroupShare(targetGroup.id, target)}
          removeShare={(target) => removeReplayGroupShare(targetGroup.id, target)}
          currentUserId={currentUser?.id ?? null}
        />
      ) : null}
      {feedback ? (
        <p
          className={`replay-selection-feedback ${feedback.kind === "error" ? "is-error" : "is-ok"}`}
        >
          {feedback.message}
        </p>
      ) : null}
    </div>
  );
}

export function pluralizeReplay(count: number): string {
  return count === 1 ? "replay" : "replays";
}

export function filterReplayGroupEntries(
  entries: GroupTreeNode[],
  search: string,
): GroupTreeNode[] {
  const term = search.trim().toLowerCase();
  if (!term) return entries;
  return entries.filter(({ group }) => replayGroupSearchText(group).includes(term));
}

function replayGroupSearchText(group: ReplayGroupResponse): string {
  return [group.name, group.description, group.id].filter(Boolean).join(" ").toLowerCase();
}

function managerLabel(manager: ReplayGroupManagerResponse): string {
  return manager.display_name?.trim() || manager.email || manager.user_id;
}

export function GroupManagersPanel({
  group,
  currentUserId,
}: {
  group: ReplayGroupResponse;
  currentUserId: string | null;
}) {
  const [managers, setManagers] = useState<ReplayGroupManagerResponse[] | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; message: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setManagers(null);
    setLoadError(null);
    listReplayGroupManagers(group.id)
      .then((response) => {
        if (!cancelled) setManagers(response.managers);
      })
      .catch((err) => {
        if (!cancelled) {
          setManagers([]);
          setLoadError(err instanceof Error ? err.message : "Could not load members.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [group.id]);

  async function withBusy(action: () => Promise<void>) {
    setBusy(true);
    setFeedback(null);
    try {
      await action();
    } catch (err) {
      setFeedback({
        kind: "error",
        message: err instanceof Error ? err.message : "Request failed",
      });
    } finally {
      setBusy(false);
    }
  }

  function handleInvite() {
    const email = inviteEmail.trim();
    if (!email) return;
    void withBusy(async () => {
      const response = await addReplayGroupManager(group.id, { email });
      setManagers(response.managers);
      setInviteEmail("");
      setFeedback({ kind: "ok", message: `${email} can now manage this group.` });
    });
  }

  function handleRemove(manager: ReplayGroupManagerResponse) {
    const label = managerLabel(manager);
    if (!window.confirm(`Remove ${label} as a manager of "${group.name}"?`)) return;
    void withBusy(async () => {
      const response = await removeReplayGroupManager(group.id, manager.user_id);
      setManagers(response.managers);
      setFeedback({ kind: "ok", message: `Removed ${label}.` });
    });
  }

  return (
    <div className="group-managers-panel">
      <p className="group-managers-title">
        <Users size={14} />
        Managers of <strong>{group.name}</strong>
      </p>
      {managers === null && !loadError ? (
        <p className="group-managers-empty">Loading members…</p>
      ) : null}
      {loadError ? <p className="replay-selection-feedback is-error">{loadError}</p> : null}
      {managers && managers.length > 0 ? (
        <ul className="group-managers-list">
          {managers.map((manager) => (
            <li key={manager.user_id} className="group-managers-item">
              <span className="group-managers-identity">
                <CircleUser size={16} />
                <span className="group-managers-name">
                  {managerLabel(manager)}
                  {manager.user_id === currentUserId ? " (you)" : ""}
                </span>
                {manager.email && manager.email !== managerLabel(manager) ? (
                  <span className="group-managers-email">{manager.email}</span>
                ) : null}
              </span>
              {manager.is_creator ? (
                <span className="group-managers-badge">Creator</span>
              ) : (
                <button
                  type="button"
                  className="link-button is-danger"
                  onClick={() => handleRemove(manager)}
                  disabled={busy}
                  title="Remove this manager"
                >
                  <X size={14} />
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="group-managers-invite">
        <input
          type="email"
          value={inviteEmail}
          placeholder="Invite by email"
          onChange={(event) => setInviteEmail(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              handleInvite();
            }
          }}
          disabled={busy || managers === null}
        />
        <button
          type="button"
          onClick={handleInvite}
          disabled={busy || managers === null || inviteEmail.trim() === ""}
        >
          <UserPlus size={16} />
          Invite
        </button>
      </div>
      <p className="group-managers-hint">
        The person must have signed in at least once. Any manager can invite or remove others; the
        creator can&rsquo;t be removed.
      </p>
      {feedback ? (
        <p
          className={`replay-selection-feedback ${feedback.kind === "error" ? "is-error" : "is-ok"}`}
        >
          {feedback.message}
        </p>
      ) : null}
    </div>
  );
}

export type RequeuePhase = "pending" | "done" | "skipped" | "error";

export interface RequeueResult {
  phase: RequeuePhase;
  message: string;
}

export function RequeueResultChip({ result }: { result: RequeueResult }) {
  const Icon =
    result.phase === "error" ? AlertTriangle : result.phase === "pending" ? RotateCcw : Check;
  return (
    <span className={`requeue-result requeue-result-${result.phase}`} role="status">
      <Icon size={14} className={result.phase === "pending" ? "spin" : undefined} />
      <span>{result.message}</span>
    </span>
  );
}

export const RATE_WINDOW_MINUTES = 5;

export function StatRows({ title, stats }: { title: string; stats: StatAggregateResponse[] }) {
  const rows = stats.slice(0, 12);
  const rateWindowMinutes =
    rows.length > 0 && rows.every(isBoostAggregateStat) ? 1 : RATE_WINDOW_MINUTES;
  const rateColumnLabel =
    rateWindowMinutes === 1 ? "Per active min" : `Per ${rateWindowMinutes} min`;

  return (
    <section className="stat-panel">
      <h3>{title}</h3>
      {rows.length > 0 ? (
        <div className="table-frame compact-table">
          <table>
            <thead>
              <tr>
                <th>Stat</th>
                <th>Count</th>
                <th>{rateColumnLabel}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((stat) => (
                <tr key={stat.key}>
                  <td>
                    <strong>{stat.display_name}</strong>
                    <div className="subtle">{stat.category}</div>
                  </td>
                  <td>{stat.event_count.toLocaleString()}</td>
                  <td>{formatNumber(ratePerWindow(stat.per_active_minute, rateWindowMinutes))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="stat-empty">No aggregate rows are available for this group yet.</div>
      )}
    </section>
  );
}

export function EventRows({ title, events }: { title: string; events: MechanicEventResponse[] }) {
  const rows = events.slice(0, 12);

  return (
    <section className="stat-panel">
      <h3>{title}</h3>
      {rows.length > 0 ? (
        <div className="table-frame compact-table">
          <table>
            <thead>
              <tr>
                <th>Event</th>
                <th>Player</th>
                <th>Time</th>
                <th>Confidence</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((event) => (
                <tr key={event.id}>
                  <td>
                    <strong>{event.event_type_label || event.event_type}</strong>
                    <div className="subtle">{event.event_category}</div>
                  </td>
                  <td>{event.player_name || "Unknown"}</td>
                  <td>{formatSeconds(event.event_time ?? event.start_time)}</td>
                  <td>{formatPercent(event.confidence)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="stat-empty">No indexed events are available for this group yet.</div>
      )}
    </section>
  );
}

export function PlayerTimingSection({
  groupId,
  players,
}: {
  groupId: string;
  players: ReplayPlayer[];
}) {
  if (groupId !== "positioning" && groupId !== "rotation") return null;

  return (
    <section className="stat-panel full-span">
      <h3>Player timing</h3>
      <div className="table-frame compact-table">
        <table>
          <thead>
            <tr>
              <th>Player</th>
              <th>Team</th>
              <th>Active</th>
              <th>Most back</th>
              <th>Most forward</th>
              <th>Non-demo active</th>
            </tr>
          </thead>
          <tbody>
            {players.map((player, index) => (
              <tr key={playerIdentityKey(player, index)}>
                <td>
                  <PlayerIdentity player={player} showRank />
                </td>
                <td>{replayLocalTeamLabel(player.team)}</td>
                <td>{formatSeconds(player.active_time_seconds)}</td>
                <td>{formatSeconds(player.time_most_back_seconds)}</td>
                <td>{formatSeconds(player.time_most_forward_seconds)}</td>
                <td>{formatSeconds(player.non_demo_active_time_seconds)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function ApiNotice({ label, message }: { label: string; message: string }) {
  return (
    <div className="api-notice">
      <strong>{label}</strong>
      <span>{friendlyApiMessage(message)}</span>
    </div>
  );
}

export function SupplementalLoadingNotice({ label }: { label: string }) {
  return (
    <div className="api-notice loading">
      <RefreshCw size={16} className="spin" />
      <strong>{label}</strong>
      <span>Loading</span>
    </div>
  );
}

export function friendlyApiMessage(message: string): string {
  if (message.includes("missing bearer token")) {
    return "This production endpoint needs a bearer token. Save one on the Account page to populate this section locally.";
  }
  return message;
}

// Floating error banner pinned under the top bar. Dismisses itself so a stale
// failure never outlives the upload the user has already moved on from.
export function ErrorToast({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  const [exiting, setExiting] = useState(false);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    setExiting(false);
    const timer = window.setTimeout(() => setExiting(true), 6000);
    return () => window.clearTimeout(timer);
  }, [message]);

  return (
    <div
      className={exiting ? "error-toast exiting" : "error-toast"}
      role="alert"
      // Both the timer and the close button only start the fade; the end of that
      // animation is what actually clears the message.
      onAnimationEnd={() => {
        if (exiting) dismissRef.current();
      }}
    >
      <AlertTriangle size={16} />
      <span>{message}</span>
      <button
        type="button"
        className="error-toast-close"
        title="Dismiss"
        onClick={() => setExiting(true)}
      >
        <X size={14} />
      </button>
    </div>
  );
}

export function StatusBadge({ status }: { status: string }) {
  return <span className={`status-badge status-${status}`}>{statusLabel(status)}</span>;
}

const STATUS_TONE: Record<string, ChipTone> = {
  processed: "green",
  processing: "blue",
  pending: "blue",
  failed: "red",
};

/**
 * Replay-list status chip. A stale-but-processed replay renders as a single
 * amber "Processed" chip with a folded-in warning that opens the staleness
 * detail modal; anything else is a plain tone-coded chip.
 */
export function ReplayStatusChip({
  replay,
  currentUser,
}: {
  replay: ReplayResponse;
  currentUser: CurrentUserResponse | null;
}) {
  const isStale = replay.status === "processed" && replay.staleness.is_stale;
  if (isStale) {
    const canReprocess = Boolean(
      currentUser && (currentUser.is_admin || replay.uploaded_by_user_id === currentUser.id),
    );
    return (
      <StalenessChip
        staleness={replay.staleness}
        processingVersion={replay.processing_version}
        replayId={replay.id}
        label={statusLabel(replay.status)}
        canReprocess={canReprocess}
      />
    );
  }
  return <Chip tone={STATUS_TONE[replay.status] ?? "neutral"}>{statusLabel(replay.status)}</Chip>;
}

export function ReplayAggregateExclusionIcon({
  replay,
  size = 14,
}: {
  replay: ReplayResponse;
  size?: number;
}) {
  if (!replay.exclude_from_aggregates) return null;
  const label = replayAggregateExclusionLabel(replay.aggregate_exclusion_reason);
  return (
    <span className="replay-aggregate-exclusion-icon" title={label} aria-label={label} role="img">
      <AlertTriangle size={size} />
    </span>
  );
}

export function replayAggregateExclusionLabel(reason: string | null): string {
  switch (reason) {
    case "player-left-or-inactive":
      return "Excluded from leaderboards, rank trends, and career stats because a player left or was inactive.";
    case "missing-player-active-time":
      return "Excluded from leaderboards, rank trends, and career stats because player activity time is incomplete.";
    default:
      return "Excluded from leaderboards, rank trends, and career stats.";
  }
}

export function statusLabel(status: string): string {
  switch (status) {
    case "processed":
      return "Processed";
    case "processing":
      return "Processing";
    case "pending":
      return "Pending";
    case "failed":
      return "Failed";
    default:
      return status;
  }
}

export function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="metric">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

export function filterStatsForGroup(
  stats: StatAggregateResponse[],
  group: Pick<StatGroup, "terms" | "excludeKeys">,
): StatAggregateResponse[] {
  const excludeKeys = new Set(group.excludeKeys ?? []);
  return stats.filter(
    (stat) =>
      !isContextStat(stat) &&
      !excludeKeys.has(stat.key) &&
      group.terms.some((term) => statSearchText(stat).includes(term)),
  );
}

function statSearchText(stat: StatAggregateResponse): string {
  return `${stat.key} ${stat.display_name} ${stat.category}`.toLowerCase();
}

export function filterEventsForGroup(
  events: MechanicEventResponse[],
  terms: readonly string[],
): MechanicEventResponse[] {
  return events.filter((event) => terms.some((term) => eventSearchText(event).includes(term)));
}

function eventSearchText(event: MechanicEventResponse): string {
  return `${event.event_type} ${event.event_type_label} ${event.event_category} ${event.mechanic} ${event.detector}`.toLowerCase();
}

export function formatScore(replay: ReplayResponse): string {
  const blue = replay.summary.team_scores.blue;
  const orange = replay.summary.team_scores.orange;
  return blue == null || orange == null ? "Unknown" : `${blue} - ${orange}`;
}

export function playlistLabel(
  metadata: ReplayPlaylistMetadata | null | undefined,
  fallback: string | null,
): string {
  if (metadata?.label) return metadata.label;
  if (!fallback) return "Unknown";
  return fallback
    .replace(/^online-/, "Online ")
    .replaceAll("-", " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

export function formatDuration(value: number | null): string {
  if (value == null) return "Duration unknown";
  const totalSeconds = Math.round(value);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

// Prefer the active (in-game, clock-running) duration, with the wall-clock
// length of the replay shown in parentheses. Falls back to wall-clock alone
// when active time is unavailable (e.g. replays processed before active time
// was tracked).
export function formatGameDuration(summary: {
  active_seconds: number | null;
  duration_seconds: number | null;
}): string {
  const { active_seconds, duration_seconds } = summary;
  if (active_seconds == null) return formatDuration(duration_seconds);
  if (duration_seconds == null) return formatDuration(active_seconds);
  return `${formatDuration(active_seconds)} (${formatDuration(duration_seconds)})`;
}

export function formatDate(value: string | null): string {
  if (!value) return "Unknown";
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

export function formatShortDate(value: string | null): string {
  if (!value) return "Unknown";
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(new Date(value));
}

export function formatSeconds(value: number | null): string {
  if (value == null) return "Unknown";
  return `${Math.round(value)}s`;
}

export function formatNumber(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "Unknown";
  const absoluteValue = Math.abs(value);
  if (absoluteValue >= 100) return value.toFixed(0);
  return value.toFixed(absoluteValue >= 10 ? 1 : 2);
}

export function ratePerWindow(perMinute: number | null, rateWindowMinutes: number): number | null {
  return perMinute == null ? null : perMinute * rateWindowMinutes;
}

export function isBoostAggregateStat(stat: StatAggregateResponse): boolean {
  return stat.category === "boost" || stat.key.startsWith("boost");
}

export function formatCounts(counts: Array<{ status: string; count: number }>): string {
  if (counts.length === 0) return "None";
  return counts
    .map((count) => `${statusLabel(count.status)} ${count.count.toLocaleString()}`)
    .join(", ");
}

export function formatPercent(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "Unknown";
  return `${Math.round(value * 100)}%`;
}

export function setTrimmedParam(params: URLSearchParams, key: string, value: string) {
  const trimmed = value.trim();
  if (trimmed) params.set(key, trimmed);
}

export function humanizeSlug(value: string): string {
  return value.replaceAll(/[_-]+/g, " ").replace(/\b\w/g, (character) => character.toUpperCase());
}

// Drill-down from a replay group into a player's group-scoped career view. The
// `group` filter restricts every stat fetch to the group's replays; team-size
// and game-type are pinned to all/any so the career view's usual 2v2/ranked
// defaults don't hide a group whose games are a different mode.
export function groupScopedPlayerStatsPath(
  platform: string,
  platformPlayerId: string,
  statGroup: string,
  groupId: string,
): string {
  const params = new URLSearchParams({
    group: groupId,
    "team-size": "all",
    "game-type": "any",
  });
  return `${playerStatProfileIdPath(platform, platformPlayerId, statGroup)}?${params.toString()}`;
}

export function isNumber(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
