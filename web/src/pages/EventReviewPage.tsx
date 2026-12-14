import { Activity, Copy, ExternalLink, RotateCcw, SlidersHorizontal } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { listEventTypes } from "../api";
import { groupEventTypesByCategory, isReviewSelectableEventType } from "../eventTypes";
import type { EventTypeResponse } from "../types";
import {
  type FilterFieldConfig,
  FilterGrid,
  type FilterOptionConfig,
  StatusLine,
  optionLabel,
  playlistFilterOptions,
  proFilterOptions,
  replayOptionChoices,
  useReplayFilterOptions,
} from "./shared";

export function EventsReviewPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const activeFilters = useMemo(() => eventReviewFiltersFromParams(searchParams), [searchParams]);
  const [filters, setFilters] = useState(activeFilters);
  const [eventTypes, setEventTypes] = useState<EventTypeResponse[]>([]);
  const [loadingEventTypes, setLoadingEventTypes] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const filterOptions = useReplayFilterOptions();

  useEffect(() => {
    setFilters(activeFilters);
  }, [activeFilters]);

  useEffect(() => {
    let cancelled = false;
    setLoadingEventTypes(true);
    listEventTypes()
      .then((response) => {
        if (cancelled) return;
        setEventTypes(response.event_types);
        setError(null);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoadingEventTypes(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function updateFilter<Key extends keyof EventReviewFilterForm>(
    key: Key,
    value: EventReviewFilterForm[Key],
  ) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  function toggleEventType(eventType: string) {
    setFilters((current) => {
      const selected = new Set(current.eventTypes);
      const removing = selected.has(eventType);
      if (removing) {
        selected.delete(eventType);
      } else {
        selected.add(eventType);
      }
      const next = { ...current, eventTypes: Array.from(selected) };
      return removing ? clearModifiersForEventTypes(next, [eventType]) : next;
    });
  }

  function toggleEventTypeGroup(eventTypeKeys: string[]) {
    setFilters((current) => {
      const selected = new Set(current.eventTypes);
      const allSelected = eventTypeKeys.every((eventType) => selected.has(eventType));
      for (const eventType of eventTypeKeys) {
        if (allSelected) {
          selected.delete(eventType);
        } else {
          selected.add(eventType);
        }
      }
      const next = { ...current, eventTypes: Array.from(selected) };
      return allSelected ? clearModifiersForEventTypes(next, eventTypeKeys) : next;
    });
  }

  function toggleModifierValue(field: EventModifierFieldKey, value: string) {
    setFilters((current) => {
      const selected = new Set(current[field]);
      if (selected.has(value)) {
        selected.delete(value);
      } else {
        selected.add(value);
      }
      return { ...current, [field]: Array.from(selected) };
    });
  }

  function clearModifierField(field: EventModifierFieldKey) {
    setFilters((current) => ({ ...current, [field]: [] }));
  }

  function clearModifiersForEventType(eventType: string) {
    setFilters((current) => clearModifiersForEventTypes(current, [eventType]));
  }

  function clearFilters() {
    setFilters(defaultEventReviewFilters());
    navigate("/events/review");
  }

  function handleStartReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = eventReviewFiltersToParams(filters).toString();
    window.location.assign(query ? `/events/review/open?${query}` : "/events/review/open");
  }

  const selectedEventTypes = new Set(filters.eventTypes);
  const eventTypeGroups = useMemo(
    () => groupEventTypesByCategory(eventTypes.filter(isReviewSelectableEventType)),
    [eventTypes],
  );
  const manifestUrl = `/api/v1/events/review-playlist?${eventReviewFiltersToParams(filters).toString()}`;
  const selectedCount = selectedEventTypes.size;
  const selectedGroupCount = eventTypeGroups.filter((group) =>
    group.eventTypes.some((eventType) => selectedEventTypes.has(eventType.key)),
  ).length;
  const eventMapOptions = replayOptionChoices(filters.map, filterOptions.maps);
  const eventFilterFields: FilterFieldConfig[] = [
    {
      id: "event-q",
      label: "Search",
      value: filters.q,
      name: "q",
      type: "search",
      placeholder: "filename, SHA, external ID",
      onChange: (value) => updateFilter("q", value),
    },
    {
      id: "event-player-name",
      label: "Player name",
      value: filters.playerName,
      name: "player-name",
      placeholder: "Zen",
      onChange: (value) => updateFilter("playerName", value),
    },
    {
      id: "event-player-id",
      label: "Primary player ID",
      value: filters.playerId,
      name: "player-id",
      placeholder: "platform:platform_id",
      onChange: (value) => updateFilter("playerId", value),
    },
    {
      id: "event-review-status",
      label: "Review status",
      value: filters.reviewStatus,
      name: "review-status",
      options: reviewStatusOptions,
      onChange: (value) => updateFilter("reviewStatus", value),
    },
    {
      id: "event-playlist",
      label: "Playlist",
      value: filters.playlist,
      name: "playlist",
      options: eventPlaylistOptions,
      onChange: (value) => updateFilter("playlist", value),
    },
    {
      id: "event-tag",
      label: "Custom tag",
      value: filters.tag,
      name: "tag",
      placeholder: "missing_flip_reset",
      onChange: (value) => updateFilter("tag", value),
    },
    {
      id: "event-map",
      label: "Map",
      value: filters.map,
      name: "map",
      options: [
        { value: "", label: "Any" },
        ...eventMapOptions.map((option) => ({ value: option.value, label: optionLabel(option) })),
      ],
      onChange: (value) => updateFilter("map", value),
    },
    {
      id: "event-pro",
      label: "Pro players",
      value: filters.pro,
      name: "pro",
      options: proFilterOptions,
      onChange: (value) => updateFilter("pro", value as EventReviewProFilter),
    },
    {
      id: "event-min-confidence",
      label: "Minimum confidence",
      value: filters.minConfidence,
      name: "min-confidence",
      type: "number",
      min: "0",
      max: "1",
      step: "0.01",
      placeholder: "0.50",
      onChange: (value) => updateFilter("minConfidence", value),
    },
    {
      id: "event-replay-id",
      label: "Replay ID",
      value: filters.replayId,
      name: "replay-id",
      placeholder: "UUID",
      onChange: (value) => updateFilter("replayId", value),
    },
    {
      id: "event-detector",
      label: "Detector",
      value: filters.detector,
      name: "detector",
      placeholder: "stats_timeline",
      onChange: (value) => updateFilter("detector", value),
    },
    {
      id: "event-uploaded-after",
      label: "Uploaded after",
      value: filters.createdAfter,
      name: "created-after",
      placeholder: "2026-06-01T00:00:00Z",
      onChange: (value) => updateFilter("createdAfter", value),
    },
    {
      id: "event-uploaded-before",
      label: "Uploaded before",
      value: filters.createdBefore,
      name: "created-before",
      placeholder: "2026-06-05T23:59:59Z",
      onChange: (value) => updateFilter("createdBefore", value),
    },
    {
      id: "event-played-after",
      label: "Played after",
      value: filters.replayDateAfter,
      name: "replay-date-after",
      placeholder: "2026-06-01T00:00:00Z",
      onChange: (value) => updateFilter("replayDateAfter", value),
    },
    {
      id: "event-played-before",
      label: "Played before",
      value: filters.replayDateBefore,
      name: "replay-date-before",
      placeholder: "2026-06-05T23:59:59Z",
      onChange: (value) => updateFilter("replayDateBefore", value),
    },
    {
      id: "event-indexed-after",
      label: "Event indexed after",
      value: filters.eventCreatedAfter,
      name: "event-created-after",
      placeholder: "2026-06-01T00:00:00Z",
      onChange: (value) => updateFilter("eventCreatedAfter", value),
    },
    {
      id: "event-indexed-before",
      label: "Event indexed before",
      value: filters.eventCreatedBefore,
      name: "event-created-before",
      placeholder: "2026-06-05T23:59:59Z",
      onChange: (value) => updateFilter("eventCreatedBefore", value),
    },
    {
      id: "event-uploader",
      label: "Uploader",
      value: filters.uploader,
      name: "uploader",
      placeholder: "user UUID",
      onChange: (value) => updateFilter("uploader", value),
    },
    {
      id: "event-group",
      label: "Group",
      value: filters.group,
      name: "group",
      placeholder: "replay group UUID",
      onChange: (value) => updateFilter("group", value),
    },
    {
      id: "event-project",
      label: "Project",
      value: filters.project,
      name: "project",
      placeholder: "project UUID",
      onChange: (value) => updateFilter("project", value),
    },
    {
      id: "event-count",
      label: "Count",
      value: filters.count,
      name: "count",
      type: "number",
      min: "1",
      max: "5000",
      onChange: (value) => updateFilter("count", value),
    },
  ];
  const selectedEventText = eventReviewSelectedEventText(selectedCount, selectedGroupCount);

  return (
    <section className="page event-review-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Mechanics review</p>
          <h1>Events review</h1>
        </div>
        <a className="secondary-button" href="/api/v1/events?review-status=unreviewed">
          <ExternalLink size={16} />
          API queue
        </a>
      </header>

      <form
        className="event-review-form"
        method="get"
        action="/events/review/open"
        autoComplete="off"
        onSubmit={handleStartReview}
      >
        <section className="event-filter-panel">
          <div className="panel-heading">
            <div>
              <h2>Event filters</h2>
              <p className="muted-text">
                Choose the review playlist that will open in the stat evaluation player.
              </p>
            </div>
            <div className="results-readout">
              <SlidersHorizontal size={16} />
              <span>{selectedCount > 0 ? selectedEventText : "All event types"}</span>
            </div>
          </div>

          <StatusLine loading={loadingEventTypes} error={error} />

          <div className="event-type-groups" aria-label="Event types">
            {eventTypeGroups.map((group) => {
              const eventTypeKeys = group.eventTypes.map((eventType) => eventType.key);
              const selectedInGroup = eventTypeKeys.filter((eventType) =>
                selectedEventTypes.has(eventType),
              ).length;
              const allSelected =
                selectedInGroup === eventTypeKeys.length && eventTypeKeys.length > 0;
              const visibleModifiers = eventTypeModifierConfigs.filter(
                (config) =>
                  eventTypeKeys.includes(config.eventType) &&
                  (selectedEventTypes.has(config.eventType) || hasActiveModifiers(filters, config)),
              );
              return (
                <section key={group.category} className="event-type-group">
                  <div className="event-type-group-heading">
                    <label className="event-type-group-toggle">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={() => toggleEventTypeGroup(eventTypeKeys)}
                      />
                      <span>
                        <strong>{group.label}</strong>
                        <small>
                          {selectedInGroup > 0 ? `${selectedInGroup} of ` : ""}
                          {eventTypeKeys.length} types
                        </small>
                      </span>
                    </label>
                  </div>
                  <div className="event-type-grid">
                    {group.eventTypes.map((eventType) => {
                      const modifierConfig = eventTypeModifierConfigByKey.get(eventType.key);
                      const activeModifierCount = modifierConfig
                        ? countActiveModifiers(filters, modifierConfig)
                        : 0;
                      return (
                        <label
                          key={eventType.key}
                          className={`check-tile ${selectedEventTypes.has(eventType.key) ? "selected" : ""}`}
                        >
                          <input
                            type="checkbox"
                            name="event-type"
                            value={eventType.key}
                            checked={selectedEventTypes.has(eventType.key)}
                            onChange={() => toggleEventType(eventType.key)}
                          />
                          <span>
                            <strong>{eventType.display_name || eventType.key}</strong>
                            <small>
                              {activeModifierCount > 0
                                ? `${eventType.key} · ${activeModifierCount} ${activeModifierCount === 1 ? "modifier" : "modifiers"}`
                                : eventType.key}
                            </small>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                  {visibleModifiers.map((config) => {
                    const anyActive = hasActiveModifiers(filters, config);
                    return (
                      <div
                        key={config.eventType}
                        className="event-type-modifiers"
                        aria-label={`${config.label} modifiers`}
                      >
                        <div className="event-type-modifiers-header">
                          <strong>{config.label} modifiers</strong>
                          {anyActive ? (
                            <button
                              type="button"
                              className="event-type-modifiers-clear"
                              onClick={() => clearModifiersForEventType(config.eventType)}
                            >
                              Clear
                            </button>
                          ) : null}
                        </div>
                        <div className="event-type-modifier-rows">
                          {config.dimensions.map((dimension) => {
                            const selectedValues = filters[dimension.field];
                            return (
                              <div key={dimension.id} className="event-type-modifier-row">
                                <span className="event-type-modifier-label">{dimension.label}</span>
                                <div className="event-type-modifier-chips">
                                  <button
                                    type="button"
                                    className={`event-modifier-chip ${selectedValues.length === 0 ? "active" : ""}`}
                                    aria-pressed={selectedValues.length === 0}
                                    onClick={() => clearModifierField(dimension.field)}
                                  >
                                    Any
                                  </button>
                                  {dimension.options.map((option) => {
                                    const active = selectedValues.includes(option.value);
                                    return (
                                      <button
                                        key={option.value}
                                        type="button"
                                        className={`event-modifier-chip ${active ? "active" : ""}`}
                                        aria-pressed={active}
                                        onClick={() =>
                                          toggleModifierValue(dimension.field, option.value)
                                        }
                                      >
                                        {option.label}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </section>
              );
            })}
          </div>

          <FilterGrid className="event-filter-grid" fields={eventFilterFields} />
        </section>

        <aside className="review-launch-panel">
          <div>
            <span className="status-badge status-processed">canonical runs</span>
            <h2>Launch review</h2>
            <p className="muted-text">
              The review player opens outside the SPA with this filtered playlist.
            </p>
          </div>
          <dl className="review-summary">
            <div>
              <dt>Status</dt>
              <dd>{reviewStatusLabel(filters.reviewStatus)}</dd>
            </div>
            <div>
              <dt>Playlist size</dt>
              <dd>{filters.count || "100"} events</dd>
            </div>
            <div>
              <dt>Event types</dt>
              <dd>{selectedCount > 0 ? selectedEventText : "All"}</dd>
            </div>
            <div>
              <dt>Modifiers</dt>
              <dd>{eventReviewModifierSummary(filters)}</dd>
            </div>
          </dl>
          <div className="review-actions">
            <button type="submit">
              <Activity size={16} />
              Start review
            </button>
            <a className="secondary-button" href={manifestUrl}>
              <ExternalLink size={16} />
              Open manifest
            </a>
            <button className="secondary-button" type="button" onClick={clearFilters}>
              <RotateCcw size={16} />
              Reset filters
            </button>
          </div>
          <div className="review-export-links">
            <h3>Machine-readable export</h3>
            <p className="muted-text">
              Hand these straight to subtr-actor — no login or DB write required.
            </p>
            <CopyableUrl label="Copy playlist JSON" url={manifestUrl} />
            {filters.tag.trim() ? (
              <CopyableUrl
                label="Copy tag case export"
                url={`/api/v1/events/tags/${encodeURIComponent(filters.tag.trim())}/export`}
              />
            ) : null}
            <EventExportLinkTool />
          </div>
        </aside>
      </form>
    </section>
  );
}

/** A copyable, absolute URL with a one-click copy button. */
function CopyableUrl({ label, url }: { label: string; url: string }) {
  const [copied, setCopied] = useState(false);
  const absolute = useMemo(() => {
    try {
      return new URL(url, window.location.origin).toString();
    } catch {
      return url;
    }
  }, [url]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(absolute);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable; the URL is still visible to select */
    }
  }
  return (
    <div className="copy-url-row">
      <button type="button" className="secondary-button" onClick={() => void copy()}>
        <Copy size={14} />
        {copied ? "Copied" : label}
      </button>
      <code className="copy-url-value">{absolute}</code>
    </div>
  );
}

/**
 * Paste any event UUID to get its self-contained "consider this" export link.
 * Purely a link builder — hitting the URL reads the event, it writes nothing.
 */
function EventExportLinkTool() {
  const [eventId, setEventId] = useState("");
  const trimmed = eventId.trim();
  const exportUrl = trimmed ? `/api/v1/events/${encodeURIComponent(trimmed)}/export` : "";
  return (
    <div className="event-export-tool">
      <label htmlFor="event-export-id">Event export link</label>
      <input
        id="event-export-id"
        type="text"
        placeholder="event UUID"
        value={eventId}
        onChange={(event) => setEventId(event.target.value)}
      />
      {exportUrl ? (
        <CopyableUrl label="Copy export link" url={exportUrl} />
      ) : (
        <p className="muted-text">
          Paste an event ID to get its machine-readable "consider this" export.
        </p>
      )}
    </div>
  );
}

type EventReviewProFilter = "" | "true" | "false";

interface EventReviewFilterForm {
  eventTypes: string[];
  q: string;
  playerName: string;
  playerId: string;
  reviewStatus: string;
  playlist: string;
  tag: string;
  map: string;
  pro: EventReviewProFilter;
  minConfidence: string;
  replayId: string;
  detector: string;
  createdAfter: string;
  createdBefore: string;
  replayDateAfter: string;
  replayDateBefore: string;
  eventCreatedAfter: string;
  eventCreatedBefore: string;
  payloadKinds: string[];
  payloadDirections: string[];
  payloadSetupRotationDirections: string[];
  uploader: string;
  group: string;
  project: string;
  count: string;
}
function eventReviewSelectedEventText(selectedCount: number, selectedGroupCount: number): string {
  if (selectedCount === 0) {
    return "All event types";
  }
  const typeText =
    selectedCount === 1 ? "1 event type" : `${selectedCount.toLocaleString()} event types`;
  if (selectedGroupCount === 0) {
    return typeText;
  }
  const groupText =
    selectedGroupCount === 1 ? "1 group" : `${selectedGroupCount.toLocaleString()} groups`;
  return `${typeText} across ${groupText}`;
}

const reviewStatusOptions = [
  { value: "unreviewed", label: "Unreviewed" },
  { value: "all", label: "All" },
  { value: "confirmed", label: "Confirmed" },
  { value: "rejected", label: "Rejected" },
  { value: "corrected", label: "Corrected" },
  { value: "uncertain", label: "Uncertain" },
  { value: "bad_candidate", label: "Bad candidate" },
  { value: "needs_second_review", label: "Needs second review" },
];

const eventPlaylistOptions = [
  { value: "", label: "Any playlist" },
  ...playlistFilterOptions.filter((option) => option.value !== ""),
  { value: "ranked-solo-standard", label: "Ranked Solo Standard" },
  { value: "unranked-duels", label: "Unranked Duels" },
  { value: "unranked-doubles", label: "Unranked Doubles" },
  { value: "unranked-standard", label: "Unranked Standard" },
  { value: "unranked-chaos", label: "Unranked Chaos" },
  { value: "ranked-hoops", label: "Ranked Hoops" },
  { value: "ranked-rumble", label: "Ranked Rumble" },
  { value: "ranked-dropshot", label: "Ranked Dropshot" },
  { value: "ranked-snowday", label: "Ranked SnowDay" },
  { value: "snowday", label: "SnowDay" },
  { value: "rocketlabs", label: "RocketLabs" },
  { value: "hoops", label: "Hoops" },
  { value: "rumble", label: "Rumble" },
  { value: "dropshot", label: "Dropshot" },
  { value: "dropshot-rumble", label: "Dropshot Rumble" },
  { value: "heatseeker", label: "Heatseeker" },
  { value: "season", label: "Season" },
  { value: "offline", label: "Offline" },
  { value: "local", label: "Local Lobby" },
];

type EventModifierFieldKey = "payloadKinds" | "payloadDirections";

interface EventModifierDimension {
  id: string;
  label: string;
  field: EventModifierFieldKey;
  options: FilterOptionConfig[];
}

interface EventTypeModifierConfig {
  eventType: string;
  label: string;
  dimensions: EventModifierDimension[];
}

const eventTypeModifierConfigs: EventTypeModifierConfig[] = [
  {
    eventType: "flick",
    label: "Flick",
    dimensions: [
      {
        id: "flick-kind",
        label: "Kind",
        field: "payloadKinds",
        options: [
          { value: "forward", label: "Forward" },
          { value: "side", label: "Side" },
          { value: "reverse", label: "Reverse" },
          { value: "musty", label: "Musty" },
          { value: "breezi", label: "Breezi" },
          { value: "other", label: "Other" },
        ],
      },
      {
        id: "flick-direction",
        label: "Direction",
        field: "payloadDirections",
        options: [
          { value: "left", label: "Left" },
          { value: "right", label: "Right" },
          { value: "center", label: "Center" },
        ],
      },
    ],
  },
];

const eventTypeModifierConfigByKey = new Map(
  eventTypeModifierConfigs.map((config) => [config.eventType, config]),
);

function clearModifiersForEventTypes(
  filters: EventReviewFilterForm,
  removedEventTypes: string[],
): EventReviewFilterForm {
  let next = filters;
  for (const eventType of removedEventTypes) {
    const config = eventTypeModifierConfigByKey.get(eventType);
    if (!config) continue;
    for (const dimension of config.dimensions) {
      if (next[dimension.field].length > 0) {
        next = { ...next, [dimension.field]: [] };
      }
    }
    if (eventType === "flick" && next.payloadSetupRotationDirections.length > 0) {
      next = { ...next, payloadSetupRotationDirections: [] };
    }
  }
  return next;
}

function countActiveModifiers(
  filters: EventReviewFilterForm,
  config: EventTypeModifierConfig,
): number {
  return config.dimensions.reduce((total, dimension) => total + filters[dimension.field].length, 0);
}

function hasActiveModifiers(
  filters: EventReviewFilterForm,
  config: EventTypeModifierConfig,
): boolean {
  return countActiveModifiers(filters, config) > 0;
}

function defaultEventReviewFilters(): EventReviewFilterForm {
  return {
    eventTypes: [],
    q: "",
    playerName: "",
    playerId: "",
    reviewStatus: "unreviewed",
    playlist: "",
    tag: "",
    map: "",
    pro: "",
    minConfidence: "",
    replayId: "",
    detector: "",
    createdAfter: "",
    createdBefore: "",
    replayDateAfter: "",
    replayDateBefore: "",
    eventCreatedAfter: "",
    eventCreatedBefore: "",
    payloadKinds: [],
    payloadDirections: [],
    payloadSetupRotationDirections: [],
    uploader: "",
    group: "",
    project: "",
    count: "100",
  };
}

function eventReviewFiltersFromParams(params: URLSearchParams): EventReviewFilterForm {
  const defaults = defaultEventReviewFilters();
  return {
    eventTypes: params.getAll("event-type"),
    q: params.get("q") ?? defaults.q,
    playerName: params.get("player-name") ?? defaults.playerName,
    playerId: params.get("player-id") ?? defaults.playerId,
    reviewStatus: params.get("review-status") ?? defaults.reviewStatus,
    playlist: params.get("playlist") ?? defaults.playlist,
    tag: params.get("tag") ?? defaults.tag,
    map: params.get("map") ?? defaults.map,
    pro: eventReviewProParam(params.get("pro")),
    minConfidence: params.get("min-confidence") ?? defaults.minConfidence,
    replayId: params.get("replay-id") ?? defaults.replayId,
    detector: params.get("detector") ?? defaults.detector,
    createdAfter: params.get("created-after") ?? defaults.createdAfter,
    createdBefore: params.get("created-before") ?? defaults.createdBefore,
    replayDateAfter: params.get("replay-date-after") ?? defaults.replayDateAfter,
    replayDateBefore: params.get("replay-date-before") ?? defaults.replayDateBefore,
    eventCreatedAfter: params.get("event-created-after") ?? defaults.eventCreatedAfter,
    eventCreatedBefore: params.get("event-created-before") ?? defaults.eventCreatedBefore,
    payloadKinds: multiParamValues(params, "payload-kind"),
    payloadDirections: multiParamValues(params, "payload-direction"),
    payloadSetupRotationDirections: multiParamValues(params, "payload-setup-rotation-direction"),
    uploader: params.get("uploader") ?? defaults.uploader,
    group: params.get("group") ?? defaults.group,
    project: params.get("project") ?? defaults.project,
    count: params.get("count") ?? defaults.count,
  };
}

function eventReviewFiltersToParams(filters: EventReviewFilterForm): URLSearchParams {
  const params = new URLSearchParams();
  for (const eventType of filters.eventTypes) {
    appendIfPresent(params, "event-type", eventType);
  }
  appendIfPresent(params, "q", filters.q);
  appendIfPresent(params, "player-name", filters.playerName);
  appendIfPresent(params, "player-id", filters.playerId);
  appendIfPresent(params, "review-status", filters.reviewStatus);
  appendIfPresent(params, "playlist", filters.playlist);
  appendIfPresent(params, "tag", filters.tag);
  appendIfPresent(params, "map", filters.map);
  appendIfPresent(params, "pro", filters.pro);
  appendIfPresent(params, "min-confidence", filters.minConfidence);
  appendIfPresent(params, "replay-id", filters.replayId);
  appendIfPresent(params, "detector", filters.detector);
  appendIfPresent(params, "created-after", filters.createdAfter);
  appendIfPresent(params, "created-before", filters.createdBefore);
  appendIfPresent(params, "replay-date-after", filters.replayDateAfter);
  appendIfPresent(params, "replay-date-before", filters.replayDateBefore);
  appendIfPresent(params, "event-created-after", filters.eventCreatedAfter);
  appendIfPresent(params, "event-created-before", filters.eventCreatedBefore);
  for (const kind of filters.payloadKinds) {
    appendIfPresent(params, "payload-kind", kind);
  }
  for (const direction of filters.payloadDirections) {
    appendIfPresent(params, "payload-direction", direction);
  }
  for (const direction of filters.payloadSetupRotationDirections) {
    appendIfPresent(params, "payload-setup-rotation-direction", direction);
  }
  appendIfPresent(params, "uploader", filters.uploader);
  appendIfPresent(params, "group", filters.group);
  appendIfPresent(params, "project", filters.project);
  appendIfPresent(params, "count", filters.count);
  return params;
}

function appendIfPresent(params: URLSearchParams, key: string, value: string) {
  const trimmed = value.trim();
  if (trimmed) {
    params.append(key, trimmed);
  }
}

function multiParamValues(params: URLSearchParams, key: string): string[] {
  const values: string[] = [];
  for (const raw of params.getAll(key)) {
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (trimmed && !values.includes(trimmed)) {
        values.push(trimmed);
      }
    }
  }
  return values;
}

function eventReviewProParam(value: string | null): EventReviewProFilter {
  return value === "true" || value === "false" ? value : "";
}

function eventReviewModifierSummary(filters: EventReviewFilterForm): string {
  const labels: string[] = [];
  for (const config of eventTypeModifierConfigs) {
    for (const dimension of config.dimensions) {
      for (const value of filters[dimension.field]) {
        const label = optionLabelForValue(dimension.options, value);
        if (label) labels.push(label);
      }
    }
  }
  for (const legacyDirection of filters.payloadSetupRotationDirections) {
    labels.push(legacyDirection);
  }
  return labels.length > 0 ? labels.join(" · ") : "None";
}

function optionLabelForValue(options: FilterOptionConfig[], value: string): string | null {
  if (!value) return null;
  return options.find((option) => option.value === value)?.label ?? value;
}

function reviewStatusLabel(value: string): string {
  return reviewStatusOptions.find((option) => option.value === value)?.label ?? value;
}
