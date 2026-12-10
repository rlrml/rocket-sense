import {
  Activity,
  AlertTriangle,
  Check,
  CircleUser,
  FileVideo,
  FolderOpen,
  Info,
  ListOrdered,
  LogIn,
  LogOut,
  Menu,
  Play,
  RefreshCw,
  ServerCog,
  TrendingUp,
  Trophy,
  Users,
  X,
  Zap,
} from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import { Link, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { logout, setAccessToken } from "./api";
import rocketSenseLogoUrl from "./assets/brand/logo.svg";
import { lazyWithChunkLoadRecovery } from "./chunkLoadRecovery";
import { StatusLine } from "./components/StatusLine";
import { LogoFavoritesMenu } from "./favorites";
import { useCurrentUser } from "./hooks/useCurrentUser";
import { providerLabel } from "./providerIcons";
import {
  getPreviewPlayerWarmupStatus,
  schedulePreviewPlayerWarmup,
  subscribePreviewPlayerWarmupStatus,
  type PreviewPlayerWarmupStatus,
} from "./stats/playerWarmup";

const LoginModal = lazyWithChunkLoadRecovery(() =>
  import("./components/LoginModal").then((module) => ({ default: module.LoginModal })),
);
const ReplayListPage = lazyWithChunkLoadRecovery(() =>
  import("./pages/ReplaysPage").then((module) => ({ default: module.ReplayListPage })),
);
const ReplayGroupListPage = lazyWithChunkLoadRecovery(() =>
  import("./pages/ReplayGroupsPage").then((module) => ({ default: module.ReplayGroupListPage })),
);
const ReplayStatsPage = lazyWithChunkLoadRecovery(() =>
  import("./pages/ReplayDetailPage").then((module) => ({ default: module.ReplayStatsPage })),
);
const ReplayGroupStatsPage = lazyWithChunkLoadRecovery(() =>
  import("./pages/ReplayGroupPage").then((module) => ({ default: module.ReplayGroupStatsPage })),
);
const PlayerStatsPage = lazyWithChunkLoadRecovery(() =>
  import("./pages/PlayerProfilePage").then((module) => ({ default: module.PlayerStatsPage })),
);
const EventsReviewPage = lazyWithChunkLoadRecovery(() =>
  import("./pages/EventReviewPage").then((module) => ({ default: module.EventsReviewPage })),
);
const AccountPage = lazyWithChunkLoadRecovery(() =>
  import("./pages/AccountPage").then((module) => ({ default: module.AccountPage })),
);
const AdminProcessingPage = lazyWithChunkLoadRecovery(() =>
  import("./pages/AdminProcessingPage").then((module) => ({
    default: module.AdminProcessingPage,
  })),
);
const AdminPlayerReportsPage = lazyWithChunkLoadRecovery(() =>
  import("./pages/AdminProcessingPage").then((module) => ({
    default: module.AdminPlayerReportsPage,
  })),
);
const AdminRecentlyProcessedPage = lazyWithChunkLoadRecovery(() =>
  import("./pages/AdminProcessingPage").then((module) => ({
    default: module.AdminRecentlyProcessedPage,
  })),
);
const AdminQueuePage = lazyWithChunkLoadRecovery(() =>
  import("./pages/AdminProcessingPage").then((module) => ({ default: module.AdminQueuePage })),
);
const AboutPage = lazyWithChunkLoadRecovery(() =>
  import("./pages/AboutPage").then((module) => ({ default: module.AboutPage })),
);
const NotFoundPage = lazyWithChunkLoadRecovery(() =>
  import("./pages/AboutPage").then((module) => ({ default: module.NotFoundPage })),
);
const RankTrendsPage = lazyWithChunkLoadRecovery(() =>
  import("./rankTrends").then((module) => ({ default: module.RankTrendsPage })),
);
const ReplayGoalPlaylistPage = lazyWithChunkLoadRecovery(() =>
  import("./stats/goalPlaylist").then((module) => ({ default: module.ReplayGoalPlaylistPage })),
);
const PlayerGoalPlaylistPage = lazyWithChunkLoadRecovery(() =>
  import("./stats/goalPlaylist").then((module) => ({ default: module.PlayerGoalPlaylistPage })),
);
const ReplayAerialPlaylistPage = lazyWithChunkLoadRecovery(() =>
  import("./stats/aerialPlaylist").then((module) => ({ default: module.ReplayAerialPlaylistPage })),
);
const ReplayFilmRoomPage = lazyWithChunkLoadRecovery(() =>
  import("./stats/filmRoom").then((module) => ({ default: module.ReplayFilmRoomPage })),
);
const PlayerAerialPlaylistPage = lazyWithChunkLoadRecovery(() =>
  import("./stats/aerialPlaylist").then((module) => ({ default: module.PlayerAerialPlaylistPage })),
);
const LeaderboardsPage = lazyWithChunkLoadRecovery(() =>
  import("./stats/leaderboards").then((module) => ({ default: module.LeaderboardsPage })),
);
const UserProfilePage = lazyWithChunkLoadRecovery(() =>
  import("./UserProfilePage").then((module) => ({ default: module.UserProfilePage })),
);
const CampaignsPage = lazyWithChunkLoadRecovery(() =>
  import("./CampaignsPage").then((module) => ({ default: module.CampaignsPage })),
);
const AdminUsersPage = lazyWithChunkLoadRecovery(() => import("./AdminUsersPage"));

const navItems = [
  { to: "/replays", label: "Replays", icon: FileVideo, end: true },
  { to: "/replay-groups", label: "Groups", icon: FolderOpen, end: true },
  { to: "/leaderboards", label: "Leaderboards", icon: Trophy, end: true },
  { to: "/rank-trends", label: "Rank Trends", icon: TrendingUp },
  { to: "/events/review", label: "Events", icon: Activity },
  { to: "/campaigns", label: "Campaigns", icon: ListOrdered },
  { to: "/admin/processing", label: "Admin", icon: ServerCog, adminOnly: true },
  { to: "/admin/users", label: "Users", icon: Users, adminOnly: true },
  { to: "/admin/player-reports", label: "Reports", icon: AlertTriangle, adminOnly: true },
  { to: "/about", label: "About", icon: Info },
];

export function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const currentUser = useCurrentUser();
  const previewReplayId = replayContextRouteId(location.pathname);
  const [primaryNavOpen, setPrimaryNavOpen] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [previewWarmupStatus, setPreviewWarmupStatus] = useState<PreviewPlayerWarmupStatus>(
    getPreviewPlayerWarmupStatus,
  );
  const visibleNavItems = navItems.filter((item) => !item.adminOnly || currentUser?.is_admin);

  useEffect(() => schedulePreviewPlayerWarmup(previewReplayId), [previewReplayId]);
  useEffect(() => subscribePreviewPlayerWarmupStatus(setPreviewWarmupStatus), []);
  useEffect(() => setPrimaryNavOpen(false), [location.pathname]);

  async function handleLogout() {
    await logout();
    navigate("/replays");
  }

  function acceptLoginToken(accessToken: string) {
    setAccessToken(accessToken);
    setLoginOpen(false);
  }

  return (
    <div className={`app-shell${primaryNavOpen ? " primary-nav-open" : ""}`}>
      <header className="top-bar">
        <button
          className="nav-menu-button icon-button"
          type="button"
          aria-label={primaryNavOpen ? "Close navigation menu" : "Open navigation menu"}
          aria-controls="primary-navigation-menu"
          aria-expanded={primaryNavOpen}
          onClick={() => setPrimaryNavOpen((open) => !open)}
        >
          {primaryNavOpen ? <X size={20} /> : <Menu size={20} />}
        </button>
        <div className="brand-dropdown-host">
          <Link className="brand" to="/replays" aria-label="Rocket Sense home">
            <img className="brand-logo" src={rocketSenseLogoUrl} alt="" aria-hidden="true" />
          </Link>
          <LogoFavoritesMenu enabled={currentUser != null} />
        </div>
        <nav id="primary-navigation" className="nav-list" aria-label="Primary navigation">
          {visibleNavItems.map((item) => (
            <NavLink key={item.to} className="nav-item" to={item.to} end={item.end}>
              <item.icon size={18} />
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>
        <nav
          id="primary-navigation-menu"
          className="nav-menu-list"
          aria-label="Primary navigation menu"
        >
          {visibleNavItems.map((item) => (
            <NavLink key={item.to} className="nav-item" to={item.to} end={item.end}>
              <item.icon size={18} />
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="top-bar-actions">
          <PreviewPlayerWarmupIndicator status={previewWarmupStatus} />
          {currentUser ? (
            <div className="top-bar-user">
              <Link className="top-bar-user-link" to="/account">
                <CircleUser size={20} />
                <div className="top-bar-user-text">
                  <span>{currentUser.display_name}</span>
                  <small>{currentUser.email ?? providerLabel(currentUser.provider_name)}</small>
                </div>
              </Link>
              <button
                className="top-bar-logout icon-button"
                type="button"
                aria-label="Log out"
                title="Log out"
                onClick={() => void handleLogout()}
              >
                <LogOut size={18} />
              </button>
            </div>
          ) : (
            <button className="top-bar-login" type="button" onClick={() => setLoginOpen(true)}>
              <LogIn size={18} />
              <span>Login</span>
            </button>
          )}
        </div>
      </header>
      {loginOpen ? (
        <Suspense fallback={null}>
          <LoginModal
            onClose={() => setLoginOpen(false)}
            onAccessToken={(accessToken) => acceptLoginToken(accessToken)}
          />
        </Suspense>
      ) : null}
      <main className="main-panel">
        <Suspense fallback={<StatusLine loading error={null} />}>
          <Routes>
            <Route path="/" element={<ReplayListPage />} />
            <Route path="/replays" element={<ReplayListPage />} />
            <Route path="/replay-groups" element={<ReplayGroupListPage />} />
            <Route path="/leaderboards" element={<LeaderboardsPage />} />
            <Route path="/users/:userId" element={<UserProfilePage />} />
            <Route path="/replays/:replayId" element={<ReplayStatsPage />} />
            <Route path="/replays/:replayId/stats" element={<ReplayStatsPage />} />
            <Route path="/replays/:replayId/stats/:statGroup" element={<ReplayStatsPage />} />
            <Route path="/replay-groups/:groupId" element={<ReplayGroupStatsPage />} />
            <Route path="/replay-groups/:groupId/stats" element={<ReplayGroupStatsPage />} />
            <Route
              path="/replay-groups/:groupId/stats/:statGroup"
              element={<ReplayGroupStatsPage />}
            />
            <Route path="/replays/:replayId/film" element={<ReplayFilmRoomPage />} />
            <Route path="/replays/:replayId/goals" element={<ReplayGoalPlaylistPage />} />
            <Route path="/replays/:replayId/goals/:goalType" element={<ReplayGoalPlaylistPage />} />
            <Route
              path="/replays/:replayId/aerials/:aerialKind"
              element={<ReplayAerialPlaylistPage />}
            />
            <Route path="/players/:platform/id/:platformPlayerId" element={<PlayerStatsPage />} />
            <Route
              path="/players/:platform/id/:platformPlayerId/stats"
              element={<PlayerStatsPage />}
            />
            <Route
              path="/players/:platform/id/:platformPlayerId/stats/:statGroup"
              element={<PlayerStatsPage />}
            />
            <Route
              path="/players/:platform/id/:platformPlayerId/timeline"
              element={<PlayerStatsPage view="timeline" />}
            />
            <Route
              path="/players/:platform/id/:platformPlayerId/goals"
              element={<PlayerGoalPlaylistPage />}
            />
            <Route
              path="/players/:platform/id/:platformPlayerId/goals/:goalType"
              element={<PlayerGoalPlaylistPage />}
            />
            <Route
              path="/players/:platform/id/:platformPlayerId/aerials/:aerialKind"
              element={<PlayerAerialPlaylistPage />}
            />
            <Route path="/players/:platform/:playerName" element={<PlayerStatsPage />} />
            <Route path="/players/:platform/:playerName/stats" element={<PlayerStatsPage />} />
            <Route
              path="/players/:platform/:playerName/stats/:statGroup"
              element={<PlayerStatsPage />}
            />
            <Route
              path="/players/:platform/:playerName/timeline"
              element={<PlayerStatsPage view="timeline" />}
            />
            <Route
              path="/players/:platform/:playerName/goals"
              element={<PlayerGoalPlaylistPage />}
            />
            <Route
              path="/players/:platform/:playerName/goals/:goalType"
              element={<PlayerGoalPlaylistPage />}
            />
            <Route
              path="/players/:platform/:playerName/aerials/:aerialKind"
              element={<PlayerAerialPlaylistPage />}
            />
            <Route path="/rank-trends" element={<RankTrendsPage />} />
            <Route path="/rank-trends/:metricKey" element={<RankTrendsPage />} />
            <Route path="/events/review" element={<EventsReviewPage />} />
            <Route path="/mechanics/review" element={<EventsReviewPage />} />
            <Route path="/campaigns" element={<CampaignsPage />} />
            <Route path="/admin/processing" element={<AdminProcessingPage />} />
            <Route path="/admin/users" element={<AdminUsersPage />} />
            <Route path="/admin/player-reports" element={<AdminPlayerReportsPage />} />
            <Route path="/admin/recently-processed" element={<AdminRecentlyProcessedPage />} />
            <Route path="/admin/queue" element={<AdminQueuePage />} />
            <Route path="/account" element={<AccountPage />} />
            <Route path="/login" element={<AccountPage initialLoginOpen />} />
            <Route path="/about" element={<AboutPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  );
}

function PreviewPlayerWarmupIndicator({ status }: { status: PreviewPlayerWarmupStatus }) {
  const StateIcon =
    status === "ready"
      ? Check
      : status === "warming-runtime" || status === "warming-player" || status === "scheduled"
        ? RefreshCw
        : status === "error"
          ? AlertTriangle
          : Zap;
  const label =
    status === "ready"
      ? "Player ready"
      : status === "runtime-ready"
        ? "Runtime ready"
        : status === "warming-player"
          ? "Player warming"
          : status === "warming-runtime"
            ? "Runtime warming"
            : status === "scheduled"
              ? "Player queued"
              : status === "error"
                ? "Player warmup failed"
                : "Player idle";
  const title =
    status === "ready"
      ? "A hidden preview player was created from the current replay and its Three.js assets are warmed."
      : status === "runtime-ready"
        ? "Preview player runtime, bindings, and core assets are preloaded; open a replay route to warm an actual player."
        : status === "warming-player"
          ? "A hidden preview player is being created from the current replay."
          : status === "warming-runtime"
            ? "Preview player runtime is loading in the background."
            : status === "scheduled"
              ? "Preview player warmup is waiting for browser idle time."
              : status === "error"
                ? "Preview player warmup failed; opening a preview will retry the normal load path."
                : "Preview player warmup has not started yet.";

  const spinning = status === "warming-runtime" || status === "warming-player";

  return (
    <div
      className={`preview-player-warmup preview-player-warmup-${status}`}
      title={title}
      role="status"
      aria-label={label}
      aria-live="polite"
    >
      <span className="preview-player-warmup-glyph" aria-hidden="true">
        <Play size={16} className="preview-player-warmup-kind" />
        <span className="preview-player-warmup-state">
          <StateIcon size={9} className={spinning ? "spin" : undefined} />
        </span>
      </span>
      <span className="preview-player-warmup-label">{label}</span>
    </div>
  );
}

function replayContextRouteId(pathname: string): string | null {
  return /^\/replays\/([^/]+)(?:\/stats(?:\/[^/]+)?)?\/?$/.exec(pathname)?.[1] ?? null;
}
