import {
  BarChart3,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Upload,
  X,
} from "lucide-react";
import {
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { listReplays, uploadReplay } from "../api";
import { Chip } from "../chip";
import { FavoritesSidebar } from "../favorites";
import { mapDisplayName } from "../maps";
import { normalizePlatform, platformLabel } from "../platform";
import { formatSeasonLabel } from "../seasons";
import type { ReplayResponse } from "../types";
import {
  ErrorToast,
  FilterGrid,
  type FilterGridField,
  GameTypeBadges,
  GroupSelectionBar,
  ReplayAggregateExclusionIcon,
  ReplayLink,
  ReplayStatusChip,
  ReplayTeams,
  StatusLine,
  UploaderPill,
  formatDate,
  formatDuration,
  mapOptionChoices,
  mapOptionsFromReplays,
  optionLabel,
  playlistFilterOptions,
  playlistLabel,
  proFilterOptions,
  rankFilterOptions,
  replayStatusOptions,
  seasonOptionChoices,
  seasonOptionLabel,
  seasonOptionsFromReplays,
  useCurrentUser,
  useReplayFilterOptions,
  useReplayGroups,
} from "./shared";

export function ReplayListPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  // The list always pages by `replayPageSize`, so an old link's `offset` can be
  // off a page boundary (e.g. `count=25&offset=25`). Snap it down to the nearest
  // multiple of the page size: the request, the page number, and the range all
  // read from this one value, so they can't drift apart, and the rows the reader
  // was looking at stay on the now-larger page.
  const offset = useMemo(() => {
    const raw = positiveIntegerParam(searchParams, "offset", 0);
    return raw - (raw % replayPageSize);
  }, [searchParams]);
  // The list always pages by `replayPageSize`, so the request pins `count` to it
  // rather than trusting a stale one left in the URL by an older link.
  const listParams = useMemo(() => {
    const params = new URLSearchParams(searchParams);
    params.set("count", String(replayPageSize));
    if (offset > 0) {
      params.set("offset", String(offset));
    } else {
      params.delete("offset");
    }
    return params;
  }, [searchParams, offset]);
  const activeFilters = useMemo(() => replayFiltersFromParams(searchParams), [searchParams]);
  const [filters, setFilters] = useState(activeFilters);
  const [searchScope, setSearchScope] = useState<SearchScopeId>("all");
  const [searchDraft, setSearchDraft] = useState("");
  const [replays, setReplays] = useState<ReplayResponse[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number } | null>(
    null,
  );
  // Kept apart from `error`: reloading the list clears `error`, and a partial
  // upload failure has to outlive the refresh it triggers.
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const filterOptions = useReplayFilterOptions();
  const currentUser = useCurrentUser();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [allMatchingSelected, setAllMatchingSelected] = useState(false);
  const { groups, refresh: refreshGroups } = useReplayGroups(
    currentUser != null && (selectedIds.size > 0 || allMatchingSelected),
  );

  useEffect(() => {
    setFilters(activeFilters);
  }, [activeFilters]);

  // Selections reference rows on the current page; drop them when the query changes.
  useEffect(() => {
    setSelectedIds(new Set());
    setAllMatchingSelected(false);
  }, [searchParams]);

  function toggleSelected(replayId: string) {
    if (allMatchingSelected) {
      setAllMatchingSelected(false);
      setSelectedIds(
        new Set(replays.filter((replay) => replay.id !== replayId).map((replay) => replay.id)),
      );
      return;
    }
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(replayId)) {
        next.delete(replayId);
      } else {
        next.add(replayId);
      }
      return next;
    });
  }

  function selectAllOnPage() {
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const replay of replays) {
        next.add(replay.id);
      }
      return next;
    });
  }

  function clearSelection() {
    setSelectedIds(new Set());
    setAllMatchingSelected(false);
  }

  function selectAllMatching() {
    setAllMatchingSelected(true);
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    listReplays(listParams)
      .then((response) => {
        if (!cancelled) {
          setReplays(response.replays);
          setTotal(response.total);
        }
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
  }, [listParams, reloadNonce]);

  function applyFilters(next: ReplayFilterForm) {
    setFilters(next);
    navigateWithReplayParams(navigate, location.search, replayFiltersToParams(next));
  }

  /* Submitting commits whatever is in the box as a new term, so a term never
     sits pending in the chip row while the list shows something else. An empty
     box just re-runs the filters already set. */
  function submitSearch(event: FormEvent) {
    event.preventDefault();
    const term = searchTermForScope(searchScope, searchDraft.trim());
    setSearchDraft("");
    applyFilters({ ...filters, terms: addSearchTerm(filters.terms, term) });
  }

  function removeSearchTerm(term: SearchTerm) {
    applyFilters({
      ...filters,
      terms: filters.terms.filter((existing) => !sameSearchTerm(existing, term)),
    });
  }

  function clearFilters() {
    setFilters(defaultReplayFilters());
    setSearchDraft("");
    navigateWithReplayParams(navigate, location.search, new URLSearchParams());
  }

  function goToOffset(offset: number) {
    const params = new URLSearchParams(location.search);
    if (offset > 0) {
      params.set("offset", String(offset));
    } else {
      params.delete("offset");
    }
    navigate(`/replays?${params.toString()}`);
  }

  // Paging from the copy of the controls below the list would otherwise leave
  // the reader at the foot of a list that is now a different one. Jump rather
  // than smooth-scroll: the list is thousands of pixels tall, and animating the
  // whole way just makes the wait visible.
  function goToOffsetFromListFoot(offset: number) {
    goToOffset(offset);
    window.scrollTo({ top: 0 });
  }

  function updateReplayOrder(order: ReplayOrder) {
    const [sortBy, sortDir] = order.split(":");
    const params = new URLSearchParams(location.search);
    if (sortBy === "replay-date") {
      params.delete("sort-by");
    } else {
      params.set("sort-by", sortBy);
    }
    if (sortDir === "desc") {
      params.delete("sort-dir");
    } else {
      params.set("sort-dir", sortDir);
    }
    params.delete("offset");
    navigate(`/replays?${params.toString()}`);
  }

  async function onUpload(files: File[]) {
    if (files.length === 0) return;
    setUploadError(null);
    const uploaded: ReplayResponse[] = [];
    const failures: string[] = [];
    let authFailures = 0;
    let completed = 0;
    let nextIndex = 0;
    const UPLOAD_CONCURRENCY = 3;
    setUploadProgress({ current: 1, total: files.length });

    async function runUploadWorker() {
      while (nextIndex < files.length) {
        const index = nextIndex++;
        const file = files[index];
        try {
          uploaded.push(await uploadReplay(file));
        } catch (err) {
          const message = err instanceof Error ? err.message : "upload failed";
          if (message.includes("missing bearer token")) {
            authFailures += 1;
          }
          failures.push(`${file.name}: ${message}`);
        } finally {
          completed += 1;
          setUploadProgress({
            current: Math.min(completed + 1, files.length),
            total: files.length,
          });
        }
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(UPLOAD_CONCURRENCY, files.length) }, () => runUploadWorker()),
    );
    setUploadProgress(null);
    if (authFailures > 0 && authFailures === failures.length) {
      setUploadError("Log in to upload replays");
    } else if (failures.length === 1) {
      setUploadError(failures[0]);
    } else if (failures.length > 1) {
      const shown = failures.slice(0, 3).join("; ");
      setUploadError(
        `${failures.length} of ${files.length} uploads failed — ${shown}` +
          (failures.length > 3 ? "; …" : ""),
      );
    }
    if (files.length === 1 && uploaded.length === 1) {
      navigate(`/replays/${uploaded[0].id}`);
    } else if (uploaded.length > 0) {
      setReloadNonce((nonce) => nonce + 1);
    }
  }

  // The whole replay card is a click target for opening the replay, but any
  // nested interactive element (player-name links, the select checkbox, the
  // uploader pill, platform icons, status controls) keeps its own behaviour.
  function onCardClick(event: ReactMouseEvent<HTMLElement>, replayId: string) {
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
    if (
      (event.target as HTMLElement).closest(
        "a, button, input, label, select, textarea, [role='button'], [role='link']," +
          // Modals (e.g. the staleness detail dialog) render inside the card, so
          // clicks there must not fall through to opening the replay.
          " [role='dialog'], .modal-backdrop",
      )
    ) {
      return;
    }
    // A click that ended a text selection shouldn't navigate.
    if (window.getSelection()?.toString()) {
      return;
    }
    event.preventDefault();
    navigate(`/replays/${encodeURIComponent(replayId)}`);
  }

  const uploading = uploadProgress != null;
  const uploadLabel = !uploadProgress
    ? "Upload"
    : uploadProgress.total > 1
      ? `Uploading ${uploadProgress.current}/${uploadProgress.total}`
      : "Uploading";

  // Derive the range from the offset and page size, not the rows on screen:
  // while a page loads the previous page's rows are still in `replays`, and
  // counting them would flash a stale span (e.g. "1-50" when paging back from a
  // short last page to a full first page). Once the total is known the page end
  // is `offset + pageSize`, clamped to the total for the final, partial page.
  const start = total === 0 ? 0 : offset + 1;
  const end = total == null ? offset + replays.length : Math.min(offset + replayPageSize, total);
  const currentPage = Math.floor(offset / replayPageSize) + 1;
  const totalPages = total != null && total > 0 ? Math.ceil(total / replayPageSize) : 1;
  const previousOffset = Math.max(0, offset - replayPageSize);
  const nextOffset = offset + replayPageSize;
  const canPageBackward = offset > 0;
  const canPageForward = total == null ? replays.length === replayPageSize : nextOffset < total;
  // Paging keeps the prior page and total on screen until the next response
  // lands, so the readout and page count can stay put; only the very first load,
  // when there's nothing to show yet, falls back to the spinner.
  const showLoadingState = loading && replays.length === 0;
  // Shared by the copies of the controls above and below the list; the top one
  // adds the sort control on top of these.
  const listControlsProps = {
    readout: showLoadingState
      ? "Loading replays"
      : total == null
        ? `${replays.length.toLocaleString()} replays`
        : `${start.toLocaleString()}-${end.toLocaleString()} of ${total.toLocaleString()} replays`,
    showLoadingState,
    loading,
    currentPage,
    totalPages,
    canPageBackward,
    canPageForward,
    previousOffset,
    nextOffset,
    onGoToOffset: goToOffset,
  };
  const activeFilterChips = useMemo(() => replayFilterChips(searchParams), [searchParams]);
  const mapOptions = useMemo(
    () => mapOptionChoices(filters.map, [...filterOptions.maps, ...mapOptionsFromReplays(replays)]),
    [filterOptions.maps, filters.map, replays],
  );
  const seasonOptions = useMemo(
    () =>
      seasonOptionChoices(filters.season, [
        ...filterOptions.seasons,
        ...seasonOptionsFromReplays(replays),
      ]),
    [filterOptions.seasons, filters.season, replays],
  );
  const replayOrder = replayOrderFromParams(searchParams);
  const activeGroupId = searchParams.get("group");
  const activeScope = searchScopes.find((scope) => scope.id === searchScope) ?? searchScopes[0];
  const replayFilterFields: FilterGridField[] = [
    {
      id: "playlist",
      label: "Playlist",
      value: filters.playlist,
      options: playlistFilterOptions,
      onChange: (value) => setFilters({ ...filters, playlist: value }),
    },
    {
      id: "map",
      label: "Map",
      value: filters.map,
      options: [
        { value: "", label: "Any" },
        ...mapOptions.map((option) => ({ value: option.value, label: optionLabel(option) })),
      ],
      onChange: (value) => setFilters({ ...filters, map: value }),
    },
    {
      id: "season",
      label: "Season",
      value: filters.season,
      options: [
        { value: "", label: "Any" },
        ...seasonOptions.map((option) => ({
          value: option.value,
          label: seasonOptionLabel(option),
        })),
      ],
      onChange: (value) => setFilters({ ...filters, season: value }),
    },
    {
      id: "status",
      label: "Status",
      value: filters.status,
      options: replayStatusOptions,
      onChange: (value) => setFilters({ ...filters, status: value }),
    },
    {
      id: "pro",
      label: "Pro players",
      value: filters.pro,
      options: proFilterOptions,
      onChange: (value) => setFilters({ ...filters, pro: value as ReplayProFilter }),
    },
    {
      id: "rank",
      options: rankFilterOptions,
      from: {
        label: "Min rank",
        value: filters.minRank,
        onChange: (value) => setFilters({ ...filters, minRank: value }),
      },
      to: {
        label: "Max rank",
        value: filters.maxRank,
        onChange: (value) => setFilters({ ...filters, maxRank: value }),
      },
    },
    {
      id: "played",
      from: {
        label: "Played after",
        value: filters.replayDateAfter,
        onChange: (value) => setFilters({ ...filters, replayDateAfter: value }),
      },
      to: {
        label: "Played before",
        value: filters.replayDateBefore,
        onChange: (value) => setFilters({ ...filters, replayDateBefore: value }),
      },
    },
    {
      id: "uploaded",
      from: {
        label: "Uploaded after",
        value: filters.createdAfter,
        onChange: (value) => setFilters({ ...filters, createdAfter: value }),
      },
      to: {
        label: "Uploaded before",
        value: filters.createdBefore,
        onChange: (value) => setFilters({ ...filters, createdBefore: value }),
      },
    },
  ];

  return (
    <div className="page-with-favorites">
      <FavoritesSidebar enabled={currentUser != null} />
      <section className="page">
        <header className="page-header">
          <div>
            <p className="eyebrow">Replay library</p>
            <h1>Replays</h1>
          </div>
          <label className="upload-button">
            <Upload size={17} />
            <span>{uploadLabel}</span>
            <input
              type="file"
              accept=".replay"
              multiple
              disabled={uploading}
              onChange={(event) => {
                const input = event.currentTarget;
                const files = Array.from(input.files ?? []);
                // Let the same files be picked again after the run finishes.
                input.value = "";
                void onUpload(files);
              }}
            />
          </label>
          {activeGroupId ? (
            <Link
              className="secondary-button"
              to={`/replay-groups/${encodeURIComponent(activeGroupId)}/stats`}
            >
              <BarChart3 size={16} />
              Group stats
            </Link>
          ) : null}
        </header>

        <form className="search-filter-panel replay-search-panel" onSubmit={submitSearch}>
          {/* Search and its active terms share a shaded zone, so the filters
              below read as a separate step rather than more of the same form. */}
          <div className="search-zone">
            <div className="replay-search-row">
              <div className="scoped-search">
                <select
                  className="search-scope"
                  value={activeScope.id}
                  aria-label="Search by"
                  onChange={(event) => setSearchScope(event.currentTarget.value as SearchScopeId)}
                >
                  {searchScopes.map((scope) => (
                    <option key={scope.id} value={scope.id}>
                      {scope.label}
                    </option>
                  ))}
                </select>
                <label className="search-box">
                  <Search size={17} />
                  <input
                    value={searchDraft}
                    aria-label={`Search by ${activeScope.label.toLowerCase()}`}
                    onChange={(event) => setSearchDraft(event.currentTarget.value)}
                    placeholder={activeScope.placeholder}
                  />
                </label>
              </div>
              <button type="submit">
                <Search size={16} />
                Search
              </button>
              <button type="button" className="secondary-button" onClick={clearFilters}>
                <RotateCcw size={16} />
                Clear all
              </button>
            </div>

            {filters.terms.length > 0 ? (
              <div className="search-terms" aria-label="Active search terms">
                {filters.terms.map((term) => (
                  <span className="chip search-term" key={searchTermKey(term)}>
                    <span className="search-term-scope">{searchTermLabel(term)}</span>
                    <span className="search-term-value">{term.value}</span>
                    <button
                      type="button"
                      className="search-term-remove"
                      aria-label={`Remove ${searchTermLabel(term).toLowerCase()} ${term.value}`}
                      onClick={() => removeSearchTerm(term)}
                    >
                      <X size={13} />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          <FilterGrid fields={replayFilterFields} />
        </form>

        <ReplayListControls
          {...listControlsProps}
          order={replayOrder}
          onOrderChange={updateReplayOrder}
        />

        {activeFilterChips.length > 0 ? (
          <div className="filter-chips" aria-label="Active filters">
            {activeFilterChips.map((chip) => (
              <span key={chip}>{chip}</span>
            ))}
          </div>
        ) : null}

        {uploadError ? (
          <ErrorToast message={uploadError} onDismiss={() => setUploadError(null)} />
        ) : null}

        <StatusLine loading={false} error={error} />

        {currentUser && (selectedIds.size > 0 || allMatchingSelected) ? (
          <GroupSelectionBar
            selectedIds={selectedIds}
            allMatchingSelected={allMatchingSelected}
            pageReplayCount={replays.length}
            matchingReplayCount={total ?? replays.length}
            searchParams={searchParams}
            groups={groups}
            onSelectAll={selectAllOnPage}
            onSelectAllMatching={selectAllMatching}
            onClear={clearSelection}
            onGroupsChanged={refreshGroups}
          />
        ) : null}

        <div className="replay-card-list">
          {replays.map((replay) => (
            <article
              className={`replay-card replay-card-clickable${selectedIds.has(replay.id) ? " replay-card-selected" : ""}`}
              key={replay.id}
              onClick={(event) => onCardClick(event, replay.id)}
            >
              <header className="replay-card-header">
                <div className="replay-card-heading">
                  {currentUser ? (
                    <input
                      type="checkbox"
                      className="replay-select"
                      aria-label={`Select ${replay.original_file_name || replay.id}`}
                      checked={allMatchingSelected || selectedIds.has(replay.id)}
                      onChange={() => toggleSelected(replay.id)}
                    />
                  ) : null}
                  <div className="replay-card-title">
                    <ReplayLink className="primary-link" replayId={replay.id}>
                      {replay.original_file_name || replay.id}
                    </ReplayLink>
                    <ReplayAggregateExclusionIcon replay={replay} />
                    <UploaderPill uploader={replay.uploaded_by} />
                  </div>
                </div>
                <div className="replay-card-meta">
                  <GameTypeBadges metadata={replay.playlist_metadata} fallback={replay.playlist} />
                  {replay.summary.season ? (
                    <Chip tone="slate" title="Rocket League season">
                      {formatSeasonLabel(replay.summary.season)}
                    </Chip>
                  ) : null}
                  <Chip>{formatDate(replay.replay_date || replay.created_at)}</Chip>
                  <Chip tone="muted">{formatDuration(replay.summary.duration_seconds)}</Chip>
                  <ReplayStatusChip replay={replay} currentUser={currentUser} />
                </div>
              </header>
              <ReplayTeams replay={replay} />
            </article>
          ))}
          {loading && replays.length === 0 ? (
            <div className="replay-list-loading" role="status">
              <RefreshCw size={24} className="spin" />
              <span>Loading replays</span>
            </div>
          ) : null}
          {!loading && replays.length === 0 ? (
            <div className="status-line">No replays found.</div>
          ) : null}
        </div>

        {replays.length > 0 ? (
          <ReplayListControls {...listControlsProps} onGoToOffset={goToOffsetFromListFoot} />
        ) : null}
      </section>
    </div>
  );
}

// The readout and pager, repeated under the list so a reader who has scrolled
// to the bottom can page on without scrolling back up. Only the top copy takes
// a sort control: it belongs with the filters it sits among, and the list it
// reorders is below it.
function ReplayListControls({
  readout,
  showLoadingState,
  loading,
  currentPage,
  totalPages,
  canPageBackward,
  canPageForward,
  previousOffset,
  nextOffset,
  onGoToOffset,
  order,
  onOrderChange,
}: ReplayListControlsProps) {
  return (
    <div className="replay-list-controls">
      <div className="results-readout">
        {showLoadingState ? (
          <RefreshCw size={16} className="spin" role="status" aria-label={readout} />
        ) : (
          <>
            <SlidersHorizontal size={16} />
            <span>{readout}</span>
          </>
        )}
      </div>
      <div className="pagination-controls">
        {order && onOrderChange ? (
          <label>
            Sort by
            <select
              value={order}
              onChange={(event) => onOrderChange(event.currentTarget.value as ReplayOrder)}
            >
              {replayOrderOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <span className="pagination-label">Page</span>
        <button
          type="button"
          className="icon-button"
          title="Previous page"
          disabled={!canPageBackward || loading}
          onClick={() => onGoToOffset(previousOffset)}
        >
          <ChevronLeft size={17} />
        </button>
        {showLoadingState ? (
          <span
            className="page-count page-count-loading"
            role="status"
            aria-label="Loading replays"
          >
            <RefreshCw size={15} className="spin" />
          </span>
        ) : (
          <span className="page-count" aria-label={`Page ${currentPage} of ${totalPages}`}>
            {currentPage.toLocaleString()} / {totalPages.toLocaleString()}
          </span>
        )}
        <button
          type="button"
          className="icon-button"
          title="Next page"
          disabled={!canPageForward || loading}
          onClick={() => onGoToOffset(nextOffset)}
        >
          <ChevronRight size={17} />
        </button>
      </div>
    </div>
  );
}

interface ReplayListControlsProps {
  readout: string;
  showLoadingState: boolean;
  loading: boolean;
  currentPage: number;
  totalPages: number;
  canPageBackward: boolean;
  canPageForward: boolean;
  previousOffset: number;
  nextOffset: number;
  onGoToOffset: (offset: number) => void;
  order?: ReplayOrder;
  onOrderChange?: (order: ReplayOrder) => void;
}
type ReplayProFilter = "" | "true" | "false";
type ReplayOrder = "upload-date:desc" | "replay-date:desc" | "upload-date:asc" | "replay-date:asc";

/* One "search by X for Y" clause. Terms stack, and the API ANDs them: two
   player terms mean replays containing both players, not either. */
type SearchTerm =
  | { kind: "all"; value: string }
  | { kind: "player-name"; value: string }
  | { kind: "player-id"; platform: string; value: string };

/* The dropdown only offers free-text fields. Everything enumerable (map,
   playlist, season, rank, …) is a filter-grid select instead, where the choices
   and their counts can be shown rather than guessed at. */
type SearchScopeId = "all" | "player-name" | KnownIdPlatform;
type KnownIdPlatform = "steam" | "epic" | "playstation" | "xbox" | "switch";

const searchScopes: Array<{ id: SearchScopeId; label: string; placeholder: string }> = [
  { id: "all", label: "All fields", placeholder: "Filename, player, map, match GUID, SHA" },
  { id: "player-name", label: "Player name", placeholder: "Display name, e.g. Squishy" },
  { id: "steam", label: "Steam ID", placeholder: "SteamID64, e.g. 76561198…" },
  { id: "epic", label: "Epic Games ID", placeholder: "Epic account id" },
  { id: "playstation", label: "PlayStation ID", placeholder: "PSN online id" },
  { id: "xbox", label: "Xbox ID", placeholder: "Xbox user id" },
  { id: "switch", label: "Switch ID", placeholder: "Switch online id" },
];

function searchTermForScope(scope: SearchScopeId, value: string): SearchTerm {
  if (scope === "all") return { kind: "all", value };
  if (scope === "player-name") return { kind: "player-name", value };
  return { kind: "player-id", platform: scope, value };
}

/* A chip has to name the same scope the dropdown does, and a URL can spell a
   platform a way the dropdown doesn't (`psynet` for Epic, `ps4` for
   PlayStation), so normalize before matching. Platforms with no scope fall back
   to their own label. */
function searchTermLabel(term: SearchTerm): string {
  if (term.kind === "all") return "All fields";
  if (term.kind === "player-name") return "Player name";
  const scope = searchScopes.find((candidate) => candidate.id === normalizePlatform(term.platform));
  return scope ? scope.label : `${platformLabel(term.platform)} ID`;
}

function searchTermKey(term: SearchTerm): string {
  return term.kind === "player-id"
    ? `${term.kind}:${term.platform}:${term.value}`
    : `${term.kind}:${term.value}`;
}

function sameSearchTerm(left: SearchTerm, right: SearchTerm): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "player-id" && right.kind === "player-id") {
    return left.platform === right.platform && left.value === right.value;
  }
  return left.value === right.value;
}

/* `q` is single-valued server-side, so a new All-fields term replaces the old
   one rather than stacking into a clause that could never match. */
function addSearchTerm(terms: SearchTerm[], term: SearchTerm): SearchTerm[] {
  if (!term.value) return terms;
  if (terms.some((existing) => sameSearchTerm(existing, term))) return terms;
  const kept = term.kind === "all" ? terms.filter((existing) => existing.kind !== "all") : terms;
  return [...kept, term];
}

interface ReplayFilterForm {
  terms: SearchTerm[];
  playlist: string;
  map: string;
  season: string;
  status: string;
  pro: ReplayProFilter;
  minRank: string;
  maxRank: string;
  replayDateAfter: string;
  replayDateBefore: string;
  createdAfter: string;
  createdBefore: string;
}

const replayPageSize = 100;

const replayOrderOptions: Array<{ value: ReplayOrder; label: string }> = [
  { value: "replay-date:desc", label: "Newest played" },
  { value: "replay-date:asc", label: "Oldest played" },
  { value: "upload-date:desc", label: "Newest uploaded" },
  { value: "upload-date:asc", label: "Oldest uploaded" },
];
function defaultReplayFilters(): ReplayFilterForm {
  return {
    terms: [],
    playlist: "",
    map: "",
    season: "",
    status: "",
    pro: "",
    minRank: "",
    maxRank: "",
    replayDateAfter: "",
    replayDateBefore: "",
    createdAfter: "",
    createdBefore: "",
  };
}

function replayFiltersFromParams(params: URLSearchParams): ReplayFilterForm {
  return {
    terms: searchTermsFromParams(params),
    playlist: params.get("playlist") ?? "",
    map: params.get("map") ?? "",
    season: params.get("season") ?? "",
    status: params.get("status") ?? "",
    pro: replayProFilter(params.get("pro")),
    minRank: params.get("min-rank") ?? "",
    maxRank: params.get("max-rank") ?? "",
    replayDateAfter: dateInputFromParam(params.get("replay-date-after")),
    replayDateBefore: dateInputFromParam(params.get("replay-date-before")),
    createdAfter: dateInputFromParam(params.get("created-after")),
    createdBefore: dateInputFromParam(params.get("created-before")),
  };
}

function searchTermsFromParams(params: URLSearchParams): SearchTerm[] {
  const terms: SearchTerm[] = [];
  const q = params.get("q")?.trim();
  if (q) terms.push({ kind: "all", value: q });
  for (const name of params.getAll("player-name")) {
    const value = name.trim();
    if (value) terms.push({ kind: "player-name", value });
  }
  for (const raw of params.getAll("player-id")) {
    const term = playerIdSearchTerm(raw);
    if (term) terms.push(term);
  }
  return terms;
}

function playerIdSearchTerm(raw: string): SearchTerm | null {
  const separator = raw.indexOf(":");
  if (separator < 0) return null;
  const platform = raw.slice(0, separator).trim().toLowerCase();
  const value = raw.slice(separator + 1).trim();
  if (!platform || !value) return null;
  return { kind: "player-id", platform, value };
}

function searchTermToParam(params: URLSearchParams, term: SearchTerm) {
  if (term.kind === "all") params.set("q", term.value);
  else if (term.kind === "player-name") params.append("player-name", term.value);
  else params.append("player-id", `${term.platform}:${term.value}`);
}

function replayFiltersToParams(filters: ReplayFilterForm): URLSearchParams {
  const params = new URLSearchParams();
  for (const term of filters.terms) searchTermToParam(params, term);
  setTrimmedParam(params, "playlist", filters.playlist);
  setTrimmedParam(params, "map", filters.map);
  setTrimmedParam(params, "season", filters.season);
  setTrimmedParam(params, "status", filters.status);
  setTrimmedParam(params, "pro", filters.pro);
  setTrimmedParam(params, "min-rank", filters.minRank);
  setTrimmedParam(params, "max-rank", filters.maxRank);
  setDateParam(params, "replay-date-after", filters.replayDateAfter, "start");
  setDateParam(params, "replay-date-before", filters.replayDateBefore, "end");
  setDateParam(params, "created-after", filters.createdAfter, "start");
  setDateParam(params, "created-before", filters.createdBefore, "end");
  return params;
}

function navigateWithReplayParams(
  navigate: ReturnType<typeof useNavigate>,
  currentSearch: string,
  params: URLSearchParams,
) {
  const existing = new URLSearchParams(currentSearch);
  for (const key of ["group", "project", "uploader", "sort-by", "sort-dir"]) {
    const value = existing.get(key);
    if (value && !params.has(key)) params.set(key, value);
  }
  params.delete("offset");
  const query = params.toString();
  navigate(query ? `/replays?${query}` : "/replays");
}

function setTrimmedParam(params: URLSearchParams, key: string, value: string) {
  const trimmed = value.trim();
  if (trimmed) params.set(key, trimmed);
}

function setDateParam(params: URLSearchParams, key: string, value: string, edge: "start" | "end") {
  if (!value) return;
  const suffix = edge === "start" ? "T00:00:00" : "T23:59:59.999";
  params.set(key, new Date(`${value}${suffix}`).toISOString());
}

function replayProFilter(value: string | null): ReplayProFilter {
  return value === "true" || value === "false" ? value : "";
}

function dateInputFromParam(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().slice(0, 10);
}

function positiveIntegerParam(params: URLSearchParams, key: string, fallback: number): number {
  const parsed = Number.parseInt(params.get(key) ?? "", 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function replayOrderFromParams(params: URLSearchParams): ReplayOrder {
  const sortBy = params.get("sort-by") === "upload-date" ? "upload-date" : "replay-date";
  const sortDir = params.get("sort-dir") === "asc" ? "asc" : "desc";
  return `${sortBy}:${sortDir}` as ReplayOrder;
}
// Search terms are omitted: they get their own removable chips under the search
// box, so repeating them here would show every one of them twice.
const chipExcludedParams = new Set([
  "offset",
  "count",
  "sort-by",
  "sort-dir",
  "q",
  "player-name",
  "player-id",
]);

function replayFilterChips(params: URLSearchParams): string[] {
  const chips: string[] = [];
  for (const [key, value] of params.entries()) {
    if (!value || chipExcludedParams.has(key)) continue;
    chips.push(`${filterLabel(key)}: ${filterValueLabel(key, value)}`);
  }
  return chips;
}

function filterLabel(key: string): string {
  switch (key) {
    case "q":
      return "Search";
    case "player-name":
      return "Player";
    case "player-id":
      return "Player id";
    case "playlist":
      return "Playlist";
    case "map":
      return "Map";
    case "season":
      return "Season";
    case "status":
      return "Status";
    case "pro":
      return "Pro players";
    case "min-rank":
      return "Min rank";
    case "max-rank":
      return "Max rank";
    case "replay-date-after":
      return "Played after";
    case "replay-date-before":
      return "Played before";
    case "created-after":
      return "Uploaded after";
    case "created-before":
      return "Uploaded before";
    default:
      return key.replaceAll("-", " ");
  }
}

function filterValueLabel(key: string, value: string): string {
  if (key.endsWith("date-after") || key.endsWith("date-before") || key.startsWith("created-")) {
    return dateInputFromParam(value) || value;
  }
  if (key === "playlist") return playlistLabel(null, value);
  if (key === "map") return mapDisplayName(value);
  if (key === "season") return formatSeasonLabel(value);
  if (key === "pro") return value === "true" ? "Has pro" : "No pro";
  return value;
}
