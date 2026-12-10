import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  History,
  ListOrdered,
  RefreshCw,
  RotateCcw,
  Search,
  ServerCog,
  X,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  listPlayerReports,
  listRecentlyProcessedReplays,
  listReplayProcessingDiagnostics,
  listReplayProcessingQueue,
  reprocessFailedQueueJobs,
  reprocessReplay,
  reprocessReplaysBatch,
  reviewPlayerReport,
} from "../api";
import { playerProfileIdPath } from "../playerIdentity";
import type {
  PlayerIdentityReport,
  RecentlyProcessedReplaysResponse,
  ReplayProcessingDiagnostic,
  ReplayProcessingDiagnosticsResponse,
  ReplayProcessingQueueResponse,
} from "../types";
import {
  ApiNotice,
  FilterGrid,
  Metric,
  ReplayLink,
  RequeueResultChip,
  type RequeueResult,
  StatusBadge,
  StatusLine,
  formatCounts,
  formatDate,
  formatShortDate,
  humanizeSlug,
  positiveIntegerParam,
  replayStatusOptions,
  setTrimmedParam,
  useCurrentUser,
} from "./shared";

export function AdminPlayerReportsPage() {
  const currentUser = useCurrentUser();
  const [status, setStatus] = useState<"pending" | "accepted" | "dismissed" | "all">("pending");
  const [reports, setReports] = useState<PlayerIdentityReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [reviewingId, setReviewingId] = useState<string | null>(null);

  const loadReports = useCallback(() => {
    const params = new URLSearchParams();
    params.set("status", status);
    params.set("count", "100");
    setLoading(true);
    setError(null);
    listPlayerReports(params)
      .then((response) => setReports(response.reports))
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  }, [status]);

  useEffect(() => {
    if (!currentUser?.is_admin) {
      setLoading(false);
      return;
    }
    loadReports();
  }, [currentUser?.is_admin, loadReports]);

  async function review(report: PlayerIdentityReport, nextStatus: "accepted" | "dismissed") {
    setReviewingId(report.id);
    setActionMessage(null);
    try {
      const updated = await reviewPlayerReport(report.id, { status: nextStatus });
      setReports((current) => current.filter((item) => item.id !== updated.id));
      setActionMessage(
        nextStatus === "accepted"
          ? `${humanizeSlug(report.report_type)} report accepted.`
          : `${humanizeSlug(report.report_type)} report dismissed.`,
      );
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : "Failed to review report.");
    } finally {
      setReviewingId(null);
    }
  }

  if (currentUser && !currentUser.is_admin) {
    return (
      <section className="page admin-player-reports-page">
        <header className="page-header">
          <div>
            <p className="eyebrow">Admin</p>
            <h1>Player reports</h1>
          </div>
        </header>
        <ApiNotice label="Player reports" message="Admin access is required." />
      </section>
    );
  }

  return (
    <section className="page admin-player-reports-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Admin</p>
          <h1>Player reports</h1>
        </div>
        <div className="button-row">
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value as typeof status)}
          >
            <option value="pending">Pending</option>
            <option value="accepted">Accepted</option>
            <option value="dismissed">Dismissed</option>
            <option value="all">All</option>
          </select>
          <button type="button" onClick={loadReports} disabled={loading || !currentUser?.is_admin}>
            <RefreshCw size={16} />
            Refresh
          </button>
        </div>
      </header>
      <StatusLine loading={loading} error={error} />
      {actionMessage ? <p className="admin-action-message">{actionMessage}</p> : null}
      <div className="table-frame admin-player-reports-table">
        <table>
          <thead>
            <tr>
              <th>Player</th>
              <th>Type</th>
              <th>Note</th>
              <th>Status</th>
              <th>Created</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {reports.length === 0 ? (
              <tr>
                <td colSpan={6}>No reports match this filter.</td>
              </tr>
            ) : (
              reports.map((report) => (
                <tr key={report.id}>
                  <td>
                    <Link
                      className="primary-link"
                      to={playerProfileIdPath(report.platform, report.platform_player_id)}
                    >
                      {report.platform}:{report.platform_player_id}
                    </Link>
                  </td>
                  <td>{humanizeSlug(report.report_type)}</td>
                  <td>{report.note ?? "-"}</td>
                  <td>{humanizeSlug(report.status)}</td>
                  <td>{formatShortDate(report.created_at)}</td>
                  <td>
                    {report.status === "pending" ? (
                      <div className="button-row">
                        <button
                          type="button"
                          disabled={reviewingId === report.id}
                          onClick={() => void review(report, "accepted")}
                        >
                          <Check size={16} />
                          Accept
                        </button>
                        <button
                          className="secondary-button"
                          type="button"
                          disabled={reviewingId === report.id}
                          onClick={() => void review(report, "dismissed")}
                        >
                          <X size={16} />
                          Dismiss
                        </button>
                      </div>
                    ) : (
                      "-"
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function AdminProcessingPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const [response, setResponse] = useState<ReplayProcessingDiagnosticsResponse | null>(null);
  const [status, setStatus] = useState(searchParams.get("status") ?? "");
  const [includeHealthy, setIncludeHealthy] = useState(
    searchParams.get("include_healthy") === "true",
  );
  const [currentlyFailed, setCurrentlyFailed] = useState(
    searchParams.get("currently_failed") === "true",
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [requeueResults, setRequeueResults] = useState<Record<string, RequeueResult>>({});
  const [reprocessAllState, setReprocessAllState] = useState<RequeueResult | null>(null);

  async function reprocessAllReplays() {
    if (
      !window.confirm(
        "Force-reprocess EVERY replay? This re-parses all replays and is expensive. Only do this after a subtr-actor / processing change that needs a full rebuild.",
      )
    ) {
      return;
    }
    setReprocessAllState({ phase: "pending", message: "Enqueuing full reprocess…" });
    try {
      const result = await reprocessReplaysBatch({ force: true, concurrency: 4 });
      setReprocessAllState({
        phase: "done",
        message: `Enqueued ${result.enqueued_replays.toLocaleString()} of ${result.matched_replays.toLocaleString()} replays (force). They will work through the processing queue.`,
      });
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setReprocessAllState({
        phase: "error",
        message: `Full reprocess failed: ${(err as Error).message}`,
      });
    }
  }

  useEffect(() => {
    setStatus(searchParams.get("status") ?? "");
    setIncludeHealthy(searchParams.get("include_healthy") === "true");
    setCurrentlyFailed(searchParams.get("currently_failed") === "true");
  }, [searchParams]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    listReplayProcessingDiagnostics(searchParams)
      .then((nextResponse) => {
        if (!cancelled) setResponse(nextResponse);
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
  }, [searchParams, refreshKey]);

  function setRequeueResult(replayId: string, result: RequeueResult) {
    setRequeueResults((prev) => ({ ...prev, [replayId]: result }));
  }

  async function requeueReplay(replayId: string, force = false) {
    setRequeueResult(replayId, {
      phase: "pending",
      message: force ? "Force-requeuing…" : "Requeuing…",
    });
    try {
      const result = await reprocessReplay(replayId, { force });
      setRequeueResult(replayId, {
        phase: result.enqueued ? "done" : "skipped",
        message: result.enqueued
          ? result.forced
            ? "Force-requeued — a new job is in the processing queue"
            : "Requeued — a new job is in the processing queue"
          : "Already up to date — no new job needed",
      });
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setRequeueResult(replayId, {
        phase: "error",
        message: `Requeue failed: ${(err as Error).message}`,
      });
    }
  }

  function submitFilters(event: FormEvent) {
    event.preventDefault();
    const params = new URLSearchParams(searchParams);
    setTrimmedParam(params, "status", status);
    if (includeHealthy) {
      params.set("include_healthy", "true");
    } else {
      params.delete("include_healthy");
    }
    if (currentlyFailed) {
      params.set("currently_failed", "true");
    } else {
      params.delete("currently_failed");
    }
    params.delete("offset");
    navigate(`/admin/processing?${params.toString()}`);
  }

  function updatePageSize(value: string) {
    const params = new URLSearchParams(searchParams);
    params.set("count", value);
    params.delete("offset");
    navigate(`/admin/processing?${params.toString()}`);
  }

  function goToOffset(offset: number) {
    const params = new URLSearchParams(searchParams);
    if (offset > 0) {
      params.set("offset", String(offset));
    } else {
      params.delete("offset");
    }
    navigate(`/admin/processing?${params.toString()}`);
  }

  const diagnostics = response?.replays ?? [];
  const total = response?.total ?? null;
  const offset = positiveIntegerParam(searchParams, "offset", 0);
  const pageSize = positiveIntegerParam(searchParams, "count", 100);
  const canPageBackward = offset > 0;
  const canPageForward = response?.next_offset != null;
  const previousOffset = Math.max(0, offset - pageSize);
  const nextOffset = response?.next_offset ?? offset + pageSize;
  const visiblePageSizeOptions = [50, 100, 200, 500].includes(pageSize)
    ? [50, 100, 200, 500]
    : [50, 100, 200, 500, pageSize].sort((a, b) => a - b);

  return (
    <section className="page admin-processing-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Admin</p>
          <h1>Replay Processing</h1>
        </div>
        <div className="page-header-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={reprocessAllReplays}
            disabled={reprocessAllState?.phase === "pending"}
            title="Force-reprocess every replay (re-parses all replays)"
          >
            <RefreshCw size={16} />
            {reprocessAllState?.phase === "pending" ? "Reprocessing…" : "Reprocess all (force)"}
          </button>
          <Link className="secondary-button" to="/admin/queue">
            <ListOrdered size={16} />
            Live queue
          </Link>
          <Link className="secondary-button" to="/admin/recently-processed">
            <History size={16} />
            Recently processed
          </Link>
          <a className="secondary-button" href="/api/v1/admin/replays/processing-diagnostics">
            <ExternalLink size={16} />
            JSON
          </a>
        </div>
      </header>

      {reprocessAllState ? (
        <p className={`requeue-result requeue-${reprocessAllState.phase}`}>
          {reprocessAllState.message}
        </p>
      ) : null}

      {response ? (
        <div className="summary-grid admin-summary-grid">
          <Metric
            label="Problem replays"
            value={response.summary.problem_replays.toLocaleString()}
          />
          <Metric
            label="Currently failed"
            value={response.summary.currently_failed_replays.toLocaleString()}
          />
          <Metric label="Total replays" value={response.summary.total_replays.toLocaleString()} />
          <Metric label="Processing status" value={formatCounts(response.summary.status_counts)} />
          <Metric label="Queue counts" value={formatCounts(response.summary.queue_counts)} />
          <Metric
            label="Workers"
            value={
              response.summary.workers.length === 0
                ? "none registered"
                : `${response.summary.workers.filter((worker) => worker.alive).length} alive of ${response.summary.workers.length} recent`
            }
          />
        </div>
      ) : null}

      {response && response.summary.workers.length > 0 ? (
        <div className="table-frame admin-workers-table">
          <table>
            <thead>
              <tr>
                <th>Worker</th>
                <th>Status</th>
                <th>Last seen</th>
                <th>Active jobs</th>
              </tr>
            </thead>
            <tbody>
              {response.summary.workers.map((worker) => (
                <tr key={worker.id}>
                  <td>
                    <code>{worker.id}</code>
                  </td>
                  <td>
                    <span
                      className={
                        worker.alive
                          ? "status-badge status-processed"
                          : "status-badge status-failed"
                      }
                    >
                      {worker.alive ? "alive" : "dead"}
                    </span>
                  </td>
                  <td>{formatDate(worker.last_seen)}</td>
                  <td>{worker.active_jobs.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {response && response.summary.workers.filter((worker) => worker.alive).length === 0 ? (
        <p className="inline-status error">
          No live replay-processing workers — queued jobs will not be consumed until a worker
          reconnects.
        </p>
      ) : null}

      <form className="admin-filter-panel" onSubmit={submitFilters}>
        <FilterGrid
          fields={[
            {
              id: "admin-status",
              label: "Processing status",
              value: status,
              options: replayStatusOptions,
              onChange: setStatus,
            },
          ]}
          className="admin-filter-grid"
        />
        <label className="toggle-row">
          <input
            type="checkbox"
            checked={currentlyFailed}
            onChange={(event) => setCurrentlyFailed(event.currentTarget.checked)}
          />
          <span>Only currently failed (no successful run since last failure)</span>
        </label>
        <label className="toggle-row">
          <input
            type="checkbox"
            checked={includeHealthy}
            onChange={(event) => setIncludeHealthy(event.currentTarget.checked)}
          />
          <span>Show fully processed replays</span>
        </label>
        <button type="submit">
          <Search size={16} />
          Apply
        </button>
      </form>

      <div className="replay-list-controls">
        <div className="results-readout">
          <AlertTriangle size={16} />
          <span>
            {loading
              ? "Loading diagnostics"
              : total == null
                ? `${diagnostics.length.toLocaleString()} diagnostics`
                : `${diagnostics.length.toLocaleString()} of ${total.toLocaleString()} diagnostics`}
          </span>
        </div>
        <div className="pagination-controls">
          <label>
            Page size
            <select
              value={String(pageSize)}
              onChange={(event) => updatePageSize(event.currentTarget.value)}
            >
              {visiblePageSizeOptions.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="icon-button"
            title="Previous page"
            disabled={!canPageBackward || loading}
            onClick={() => goToOffset(previousOffset)}
          >
            <ChevronLeft size={17} />
          </button>
          <button
            type="button"
            className="icon-button"
            title="Next page"
            disabled={!canPageForward || loading}
            onClick={() => goToOffset(nextOffset)}
          >
            <ChevronRight size={17} />
          </button>
        </div>
      </div>

      <StatusLine loading={loading} error={error} />

      <div className="table-frame admin-diagnostics-table">
        <table>
          <thead>
            <tr>
              <th>Replay</th>
              <th>Reasons</th>
              <th>Runs</th>
              <th>Queue</th>
              <th>Updated</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {diagnostics.map((diagnostic) => {
              const requeueResult = requeueResults[diagnostic.replay_id];
              const requeuePending = requeueResult?.phase === "pending";
              return (
                <tr
                  key={diagnostic.replay_id}
                  className={
                    requeueResult
                      ? `admin-requeue-row admin-requeue-${requeueResult.phase}`
                      : undefined
                  }
                >
                  <td className="admin-replay-cell">
                    <ReplayLink className="primary-link" replayId={diagnostic.replay_id}>
                      {diagnostic.original_file_name || diagnostic.replay_id}
                    </ReplayLink>
                    <div className="subtle">{diagnostic.file_sha256.slice(0, 16)}</div>
                    <StatusBadge status={diagnostic.processing_status} />
                  </td>
                  <td>
                    <ul className="admin-reason-list">
                      {diagnostic.reasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                  </td>
                  <td className="admin-run-cell">
                    <RunSummary
                      label="Canonical"
                      run={diagnostic.canonical_analysis_run}
                      eventCount={diagnostic.canonical_event_count}
                    />
                    <RunSummary label="Latest" run={diagnostic.latest_analysis_run} />
                    {diagnostic.needs_reanalysis || diagnostic.needs_reindex ? (
                      <div className="admin-flag-row">
                        {diagnostic.needs_reanalysis ? <span>needs reanalysis</span> : null}
                        {diagnostic.needs_reindex ? <span>needs reindex</span> : null}
                      </div>
                    ) : null}
                  </td>
                  <td className="admin-queue-cell">
                    <div>Queued {diagnostic.queued_jobs.toLocaleString()}</div>
                    <div>Running {diagnostic.running_jobs.toLocaleString()}</div>
                    <div>Failed {diagnostic.failed_jobs.toLocaleString()}</div>
                    <div>Done {diagnostic.finished_jobs.toLocaleString()}</div>
                    {diagnostic.next_queue_run_at ? (
                      <small>Next {formatDate(diagnostic.next_queue_run_at)}</small>
                    ) : null}
                  </td>
                  <td className="admin-date-cell">
                    <div>{formatDate(diagnostic.updated_at)}</div>
                    <small>Created {formatDate(diagnostic.created_at)}</small>
                  </td>
                  <td className="admin-actions-cell">
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={requeuePending}
                      onClick={() => void requeueReplay(diagnostic.replay_id)}
                    >
                      <RotateCcw size={14} className={requeuePending ? "spin" : undefined} />
                      {requeuePending ? "Requeuing" : requeueResult ? "Requeue again" : "Requeue"}
                    </button>
                    {requeueResult ? <RequeueResultChip result={requeueResult} /> : null}
                    {requeueResult?.phase === "skipped" ? (
                      <button
                        type="button"
                        className="requeue-force-button"
                        disabled={requeuePending}
                        onClick={() => void requeueReplay(diagnostic.replay_id, true)}
                      >
                        Force requeue
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
            {!loading && diagnostics.length === 0 ? (
              <tr>
                <td colSpan={6} className="empty-cell">
                  No replay processing diagnostics matched.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function queueStatusClassName(status: string): string {
  switch (status.toLowerCase()) {
    case "running":
      return "status-badge status-processing";
    case "done":
      return "status-badge status-processed";
    case "failed":
    case "killed":
      return "status-badge status-failed";
    case "pending":
    case "queued":
    default:
      return "status-badge status-pending";
  }
}

const QUEUE_VIEWS = [
  { key: "outstanding", label: "Outstanding" },
  { key: "completed", label: "Completed" },
  { key: "all", label: "All" },
] as const;

type QueueViewKey = (typeof QUEUE_VIEWS)[number]["key"];

function queueViewParam(params: URLSearchParams): QueueViewKey {
  const raw = params.get("view");
  return QUEUE_VIEWS.some((view) => view.key === raw) ? (raw as QueueViewKey) : "outstanding";
}

export function AdminQueuePage() {
  const location = useLocation();
  const navigate = useNavigate();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const [response, setResponse] = useState<ReplayProcessingQueueResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [reprocessFailedState, setReprocessFailedState] = useState<RequeueResult | null>(null);

  async function reprocessFailed() {
    if (
      !window.confirm(
        "Force-reprocess every replay with a failed job in the queue? This re-enqueues them for the workers.",
      )
    ) {
      return;
    }
    setReprocessFailedState({ phase: "pending", message: "Re-enqueuing failed jobs…" });
    try {
      const result = await reprocessFailedQueueJobs();
      setReprocessFailedState({
        phase: "done",
        message:
          result.failed_replays === 0
            ? "No failed jobs to reprocess."
            : `Re-enqueued ${result.enqueued_replays.toLocaleString()} of ${result.failed_replays.toLocaleString()} failed ${result.failed_replays === 1 ? "replay" : "replays"}${
                result.skipped_replays > 0
                  ? ` (${result.skipped_replays.toLocaleString()} already queued)`
                  : ""
              }.`,
      });
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setReprocessFailedState({
        phase: "error",
        message: `Reprocess failed: ${(err as Error).message}`,
      });
    }
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    listReplayProcessingQueue(searchParams)
      .then((nextResponse) => {
        if (!cancelled) setResponse(nextResponse);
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
  }, [searchParams, refreshKey]);

  function goToOffset(offset: number) {
    const params = new URLSearchParams(searchParams);
    if (offset > 0) {
      params.set("offset", String(offset));
    } else {
      params.delete("offset");
    }
    navigate(`/admin/queue?${params.toString()}`);
  }

  function goToView(nextView: QueueViewKey) {
    const params = new URLSearchParams(searchParams);
    if (nextView === "outstanding") {
      params.delete("view");
    } else {
      params.set("view", nextView);
    }
    // Each view is a different result set, so start back at the first page.
    params.delete("offset");
    navigate(`/admin/queue?${params.toString()}`);
  }

  const view = queueViewParam(searchParams);
  const showFinished = view !== "outstanding";
  const columnCount = showFinished ? 7 : 6;
  const viewBlurb: Record<QueueViewKey, string> = {
    outstanding:
      "Outstanding jobs (pending, queued, running, and failed), ordered the way a worker pops them.",
    completed:
      "Finished history — succeeded (Done) and permanently failed (Killed) jobs, most recent first.",
    all: "Every replay-processing job, regardless of status, with the most recent activity first.",
  };

  const jobs = response?.jobs ?? [];
  const failedInView = jobs.filter((job) => job.status.toLowerCase() === "failed").length;
  const total = response?.total ?? null;
  const offset = positiveIntegerParam(searchParams, "offset", 0);
  const pageSize = positiveIntegerParam(searchParams, "count", 200);
  const canPageBackward = offset > 0;
  const canPageForward = response?.next_offset != null;
  const previousOffset = Math.max(0, offset - pageSize);
  const nextOffset = response?.next_offset ?? offset + pageSize;

  return (
    <section className="page admin-processing-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Admin</p>
          <h1>Processing Queue</h1>
        </div>
        <div className="page-header-actions">
          {view !== "completed" ? (
            <button
              type="button"
              className="secondary-button"
              onClick={() => void reprocessFailed()}
              disabled={reprocessFailedState?.phase === "pending"}
              title="Force-reprocess every replay with a failed job in the queue"
            >
              <RotateCcw
                size={16}
                className={reprocessFailedState?.phase === "pending" ? "spin" : undefined}
              />
              {reprocessFailedState?.phase === "pending"
                ? "Reprocessing…"
                : failedInView > 0
                  ? `Reprocess failed (${failedInView.toLocaleString()})`
                  : "Reprocess failed"}
            </button>
          ) : null}
          <button
            type="button"
            className="secondary-button"
            onClick={() => setRefreshKey((key) => key + 1)}
            disabled={loading}
          >
            <RefreshCw size={16} className={loading ? "spin" : undefined} />
            Refresh
          </button>
          <Link className="secondary-button" to="/admin/processing">
            <ServerCog size={16} />
            Diagnostics
          </Link>
          <Link className="secondary-button" to="/admin/recently-processed">
            <History size={16} />
            Recently processed
          </Link>
          <a
            className="secondary-button"
            href={`/api/v1/admin/replays/queue${
              searchParams.toString() ? `?${searchParams.toString()}` : ""
            }`}
          >
            <ExternalLink size={16} />
            JSON
          </a>
        </div>
      </header>

      <nav className="stat-group-nav admin-queue-views" aria-label="Queue view">
        {QUEUE_VIEWS.map((option) => (
          <button
            key={option.key}
            type="button"
            className={`stat-group-link ${view === option.key ? "active" : ""}`}
            aria-pressed={view === option.key}
            onClick={() => goToView(option.key)}
          >
            {option.label}
          </button>
        ))}
      </nav>

      <p className="subtle">
        The apalis <code>rocket-sense:replay-processing</code> queue. {viewBlurb[view]}
      </p>

      {reprocessFailedState ? (
        <p className={`requeue-result requeue-${reprocessFailedState.phase}`}>
          {reprocessFailedState.message}
        </p>
      ) : null}

      <div className="replay-list-controls">
        <div className="results-readout">
          <ListOrdered size={16} />
          <span>
            {loading
              ? "Loading queue"
              : total == null
                ? `${jobs.length.toLocaleString()} jobs`
                : `${jobs.length.toLocaleString()} of ${total.toLocaleString()} jobs`}
          </span>
        </div>
        <div className="pagination-controls">
          <button
            type="button"
            className="icon-button"
            title="Previous page"
            disabled={!canPageBackward || loading}
            onClick={() => goToOffset(previousOffset)}
          >
            <ChevronLeft size={17} />
          </button>
          <button
            type="button"
            className="icon-button"
            title="Next page"
            disabled={!canPageForward || loading}
            onClick={() => goToOffset(nextOffset)}
          >
            <ChevronRight size={17} />
          </button>
        </div>
      </div>

      <StatusLine loading={loading} error={error} />

      <div className="table-frame admin-diagnostics-table">
        <table>
          <thead>
            <tr>
              <th>Replay</th>
              <th>Status</th>
              <th>Attempts</th>
              <th>Run at</th>
              {showFinished ? <th>Finished</th> : null}
              <th>Worker</th>
              <th>Last result</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((job) => (
              <tr key={job.job_id}>
                <td className="admin-replay-cell">
                  <ReplayLink className="primary-link" replayId={job.replay_id}>
                    {job.original_file_name || job.replay_id}
                  </ReplayLink>
                  <div className="subtle">{job.replay_id.slice(0, 8)}</div>
                  {job.force ? <span className="status-badge status-pending">force</span> : null}
                </td>
                <td>
                  <span className={queueStatusClassName(job.status)}>{job.status}</span>
                  {job.terminal ? (
                    <div
                      className="subtle"
                      title="Retries exhausted — apalis will not rerun this on its own"
                    >
                      retries exhausted
                    </div>
                  ) : null}
                </td>
                <td>
                  {job.attempts.toLocaleString()} / {job.max_attempts.toLocaleString()}
                </td>
                <td className="admin-date-cell">
                  <div>{formatDate(job.run_at)}</div>
                  {job.lock_at ? <small>Locked {formatDate(job.lock_at)}</small> : null}
                </td>
                {showFinished ? (
                  <td className="admin-date-cell">
                    {job.done_at ? formatDate(job.done_at) : <span className="subtle">—</span>}
                  </td>
                ) : null}
                <td>
                  {job.lock_by ? <code>{job.lock_by}</code> : <span className="subtle">—</span>}
                </td>
                <td>
                  {job.last_result ? (
                    <code className="subtle">{job.last_result.slice(0, 120)}</code>
                  ) : (
                    <span className="subtle">—</span>
                  )}
                </td>
              </tr>
            ))}
            {!loading && jobs.length === 0 ? (
              <tr>
                <td colSpan={columnCount} className="empty-cell">
                  {view === "completed"
                    ? "No finished jobs yet."
                    : view === "all"
                      ? "No replay-processing jobs found."
                      : "Queue is empty — no outstanding replay-processing jobs."}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function AdminRecentlyProcessedPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const [response, setResponse] = useState<RecentlyProcessedReplaysResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    listRecentlyProcessedReplays(searchParams)
      .then((nextResponse) => {
        if (!cancelled) setResponse(nextResponse);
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
  }, [searchParams, refreshKey]);

  function goToOffset(offset: number) {
    const params = new URLSearchParams(searchParams);
    if (offset > 0) {
      params.set("offset", String(offset));
    } else {
      params.delete("offset");
    }
    navigate(`/admin/recently-processed?${params.toString()}`);
  }

  const replays = response?.replays ?? [];
  const offset = positiveIntegerParam(searchParams, "offset", 0);
  const pageSize = positiveIntegerParam(searchParams, "count", 100);
  const canPageBackward = offset > 0;
  const canPageForward = response?.next_offset != null;
  const previousOffset = Math.max(0, offset - pageSize);
  const nextOffset = response?.next_offset ?? offset + pageSize;

  return (
    <section className="page admin-processing-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Admin</p>
          <h1>Recently Processed</h1>
        </div>
        <div className="page-header-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={() => setRefreshKey((key) => key + 1)}
            disabled={loading}
          >
            <RefreshCw size={16} className={loading ? "spin" : undefined} />
            Refresh
          </button>
          <Link className="secondary-button" to="/admin/processing">
            <ServerCog size={16} />
            Diagnostics
          </Link>
          <a className="secondary-button" href="/api/v1/admin/replays/recently-processed">
            <ExternalLink size={16} />
            JSON
          </a>
        </div>
      </header>

      <p className="subtle">
        Replays whose canonical analysis run has finished, newest first — i.e. what the workers most
        recently turned into processed replays.
      </p>

      <div className="replay-list-controls">
        <div className="results-readout">
          <ListOrdered size={16} />
          <span>
            {loading
              ? "Loading replays"
              : `${replays.length.toLocaleString()} processed ${
                  replays.length === 1 ? "replay" : "replays"
                }`}
          </span>
        </div>
        <div className="pagination-controls">
          <button
            type="button"
            className="icon-button"
            title="Previous page"
            disabled={!canPageBackward || loading}
            onClick={() => goToOffset(previousOffset)}
          >
            <ChevronLeft size={17} />
          </button>
          <button
            type="button"
            className="icon-button"
            title="Next page"
            disabled={!canPageForward || loading}
            onClick={() => goToOffset(nextOffset)}
          >
            <ChevronRight size={17} />
          </button>
        </div>
      </div>

      <StatusLine loading={loading} error={error} />

      <div className="table-frame admin-diagnostics-table">
        <table>
          <thead>
            <tr>
              <th>Replay</th>
              <th>Processed</th>
              <th>Status</th>
              <th>Extractor</th>
              <th>Events</th>
            </tr>
          </thead>
          <tbody>
            {replays.map((replay) => (
              <tr key={replay.replay_id}>
                <td className="admin-replay-cell">
                  <ReplayLink className="primary-link" replayId={replay.replay_id}>
                    {replay.original_file_name || replay.replay_id}
                  </ReplayLink>
                  <div className="subtle">{replay.replay_id.slice(0, 8)}</div>
                </td>
                <td className="admin-date-cell">
                  {replay.processed_at ? (
                    <div>{formatDate(replay.processed_at)}</div>
                  ) : (
                    <span className="subtle">—</span>
                  )}
                </td>
                <td>
                  <span className={`status-badge status-${replay.processing_status}`}>
                    {replay.processing_status}
                  </span>
                </td>
                <td>
                  {replay.extractor_version ? (
                    <code className="subtle">
                      {replay.extractor_name ? `${replay.extractor_name} ` : ""}
                      {replay.extractor_version}
                    </code>
                  ) : (
                    <span className="subtle">—</span>
                  )}
                </td>
                <td>{replay.event_count.toLocaleString()}</td>
              </tr>
            ))}
            {!loading && replays.length === 0 ? (
              <tr>
                <td colSpan={5} className="empty-cell">
                  No processed replays found.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function RunSummary({
  label,
  run,
  eventCount,
}: {
  label: string;
  run: ReplayProcessingDiagnostic["canonical_analysis_run"];
  eventCount?: number;
}) {
  if (!run) {
    return (
      <div className="admin-run-summary">
        <strong>{label}</strong>
        <span>Missing</span>
      </div>
    );
  }

  return (
    <div className="admin-run-summary">
      <strong>{label}</strong>
      <span>
        {run.status}
        {eventCount != null ? `, ${eventCount.toLocaleString()} events` : ""}
      </span>
      <small>{run.event_stream_schema_version || "schema missing"}</small>
      <small>{formatDate(run.started_at)}</small>
    </div>
  );
}
