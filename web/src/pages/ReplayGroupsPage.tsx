import {
  BarChart3,
  ChevronDown,
  ChevronRight,
  FileVideo,
  FolderOpen,
  Plus,
  Search,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  createBallchasingMirror,
  getAccessToken,
  listReplayGroups,
  type ReplayGroupListScope,
} from "../api";
import type { ReplayGroupResponse } from "../types";
import {
  StatusLine,
  buildGroupForest,
  filterReplayGroupEntries,
  flattenGroupForest,
  formatDate,
  useCurrentUser,
} from "./shared";

function BallchasingMirrorForm() {
  const currentUser = useCurrentUser();
  const navigate = useNavigate();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; message: string } | null>(null);

  if (!currentUser) return null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const group = value.trim();
    if (!group) return;
    setBusy(true);
    setFeedback(null);
    try {
      const created = await createBallchasingMirror({ group });
      setValue("");
      navigate(`/replay-groups/${created.id}/stats`);
    } catch (err) {
      setFeedback({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to create mirror",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="ballchasing-mirror-form" onSubmit={submit}>
      <input
        type="text"
        value={value}
        placeholder="Ballchasing group id or URL to mirror…"
        onChange={(event) => setValue(event.currentTarget.value)}
        disabled={busy}
      />
      <button type="submit" disabled={busy || value.trim() === ""}>
        <Plus size={16} />
        Mirror ballchasing group
      </button>
      {feedback ? (
        <p
          className={`replay-selection-feedback ${
            feedback.kind === "error" ? "is-error" : "is-ok"
          }`}
        >
          {feedback.message}
        </p>
      ) : null}
    </form>
  );
}

export function ReplayGroupListPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const hasAccessToken = getAccessToken() != null;
  const groupScope = replayGroupScopeFromParam(searchParams.get("scope"), hasAccessToken);
  const activeSearch = searchParams.get("q") ?? "";
  const [groups, setGroups] = useState<ReplayGroupResponse[]>([]);
  const [groupSearch, setGroupSearch] = useState(activeSearch);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setGroupSearch(activeSearch);
  }, [activeSearch]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    listReplayGroups({ scope: groupScope, q: activeSearch })
      .then((response) => {
        if (!cancelled) setGroups(response.groups);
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
  }, [activeSearch, groupScope]);

  function updateGroupSearch(next: { q?: string; scope?: ReplayGroupListScope }) {
    const params = new URLSearchParams(searchParams);
    if (next.q !== undefined) {
      const q = next.q.trim();
      if (q) {
        params.set("q", q);
      } else {
        params.delete("q");
      }
    }
    if (next.scope !== undefined) {
      params.set("scope", next.scope);
    }
    navigate({ pathname: location.pathname, search: params.toString() ? `?${params}` : "" });
  }

  function handleGroupSearchSubmit(event: FormEvent) {
    event.preventDefault();
    updateGroupSearch({ q: groupSearch });
  }

  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const toggleExpanded = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const forest = useMemo(() => buildGroupForest(groups), [groups]);
  // A live search must surface matches at any depth, so it overrides collapse
  // and flattens the whole tree; otherwise we honor the per-group expand state.
  const searching = groupSearch.trim().length > 0;
  const orderedGroups = useMemo(
    () => flattenGroupForest(forest, searching ? undefined : expanded),
    [forest, searching, expanded],
  );
  const visibleGroups = useMemo(
    () => filterReplayGroupEntries(orderedGroups, groupSearch),
    [orderedGroups, groupSearch],
  );

  return (
    <section className="page replay-group-list-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Replay groups</p>
          <h1>Groups</h1>
        </div>
      </header>

      <BallchasingMirrorForm />

      <StatusLine loading={loading} error={error} />

      <form className="search-filter-panel replay-search-panel" onSubmit={handleGroupSearchSubmit}>
        <div className="replay-search-row">
          <label className="search-box">
            <Search size={17} />
            <input
              type="search"
              value={groupSearch}
              onChange={(event) => setGroupSearch(event.currentTarget.value)}
              placeholder="Search groups"
            />
          </label>
          <label className="segment-bar-select">
            <span className="segment-bar-select-label">Scope</span>
            <select
              value={groupScope}
              onChange={(event) =>
                updateGroupSearch({ scope: event.currentTarget.value as ReplayGroupListScope })
              }
            >
              <option value="mine" disabled={!hasAccessToken}>
                Mine
              </option>
              <option value="all">Everyone</option>
            </select>
          </label>
          <button type="submit" className="secondary-button">
            <Search size={16} />
            Search
          </button>
          {activeSearch ? (
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setGroupSearch("");
                updateGroupSearch({ q: "" });
              }}
            >
              <X size={16} />
              Clear
            </button>
          ) : null}
        </div>
      </form>

      <div className="replay-card-list group-card-list">
        {visibleGroups.map(({ group, depth }) => (
          <article
            className="replay-card group-card"
            key={group.id}
            style={depth > 0 ? { marginLeft: depth * 24 } : undefined}
          >
            <header className="replay-card-header">
              <div className="replay-card-title">
                {group.child_group_count > 0 ? (
                  <button
                    type="button"
                    className="group-card-expand"
                    aria-expanded={searching || expanded.has(group.id)}
                    aria-label={
                      searching || expanded.has(group.id)
                        ? "Collapse subgroups"
                        : "Expand subgroups"
                    }
                    onClick={() => toggleExpanded(group.id)}
                  >
                    {searching || expanded.has(group.id) ? (
                      <ChevronDown size={16} />
                    ) : (
                      <ChevronRight size={16} />
                    )}
                  </button>
                ) : null}
                <Link className="primary-link" to={`/replay-groups/${group.id}/stats`}>
                  {group.child_group_count > 0 ? (
                    <FolderOpen size={16} style={{ marginRight: 6, verticalAlign: "-2px" }} />
                  ) : null}
                  {group.name}
                </Link>
                <span className="subtle">{group.description || group.id}</span>
                {group.ballchasing_group_id ? (
                  <span
                    className={`mirror-status-pill is-${
                      group.ballchasing_sync_status ?? "pending"
                    }`}
                  >
                    Ballchasing: {group.ballchasing_sync_status ?? "pending"}
                  </span>
                ) : null}
              </div>
              <div className="replay-card-meta">
                <span>{group.replay_count.toLocaleString()} replays</span>
                {group.child_group_count > 0 ? (
                  <span className="subtle">
                    {group.total_replay_count.toLocaleString()} in subtree ·{" "}
                    {group.child_group_count.toLocaleString()}{" "}
                    {group.child_group_count === 1 ? "subgroup" : "subgroups"}
                  </span>
                ) : (
                  <span className="subtle">Updated {formatDate(group.updated_at)}</span>
                )}
              </div>
            </header>
            <div className="button-row">
              <Link className="secondary-button" to={`/replay-groups/${group.id}/stats`}>
                <BarChart3 size={16} />
                Stats
              </Link>
              <Link
                className="secondary-button"
                to={`/replays?group=${encodeURIComponent(group.id)}`}
              >
                <FileVideo size={16} />
                Replays
              </Link>
            </div>
          </article>
        ))}
        {!loading && groups.length === 0 ? (
          <div className="status-line">
            {activeSearch ? "No replay groups matched your search." : "No replay groups found."}
          </div>
        ) : null}
        {!loading && groups.length > 0 && visibleGroups.length === 0 ? (
          <div className="status-line">No replay groups match “{groupSearch}”.</div>
        ) : null}
      </div>
    </section>
  );
}

function replayGroupScopeFromParam(
  value: string | null,
  hasAccessToken: boolean,
): ReplayGroupListScope {
  if (value === "all") return "all";
  if (value === "mine" && hasAccessToken) return "mine";
  return hasAccessToken ? "mine" : "all";
}
