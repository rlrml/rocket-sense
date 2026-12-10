import { Check, Copy, LogIn, LogOut, RefreshCw, Trash2, Zap } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  clearAccessToken,
  createAccountToken,
  createDevToken,
  getAccessToken,
  logout,
  setAccessToken,
  updateUserSettings,
} from "../api";
import { LoginModal } from "../components/LoginModal";
import { DefaultVisibilitySettings } from "../PrivacyControls";
import { ProviderLoginIcon, providerLabel } from "../providerIcons";
import type { Visibility } from "../types";
import { formatDate, useCurrentUser, useLinkedIdentities } from "./shared";

export function AccountPage({ initialLoginOpen = false }: { initialLoginOpen?: boolean }) {
  const navigate = useNavigate();
  const [token, setToken] = useState(() => getAccessToken() ?? "");
  const [devEmail, setDevEmail] = useState("");
  const [tokenStatus, setTokenStatus] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [loginOpen, setLoginOpen] = useState(() => initialLoginOpen || getAccessToken() == null);
  const [creatingSessionToken, setCreatingSessionToken] = useState(false);
  const [creatingDevToken, setCreatingDevToken] = useState(false);
  const [copied, setCopied] = useState(false);
  const attemptedSessionHydration = useRef(false);
  const claims = useMemo(() => parseAccessTokenClaims(token), [token]);
  const currentUser = useCurrentUser();
  const linkedIdentities = useLinkedIdentities(claims != null);
  const [defaultVisibility, setDefaultVisibility] = useState<{
    replay: Visibility;
    group: Visibility;
  } | null>(null);
  useEffect(() => {
    if (currentUser) {
      setDefaultVisibility({
        replay: currentUser.default_replay_visibility,
        group: currentUser.default_group_visibility,
      });
    }
  }, [currentUser]);

  useEffect(() => {
    if (token.trim()) return;
    if (attemptedSessionHydration.current) return;
    attemptedSessionHydration.current = true;

    let cancelled = false;
    createAccountToken()
      .then((response) => {
        if (cancelled) return;
        saveAccessToken(response.access_token);
        setTokenStatus("Loaded a token from the current browser session.");
      })
      .catch(() => {
        // Anonymous/dev-mode browsers may not have a session cookie yet.
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    if (!claims) {
      setLoginOpen(true);
    }
  }, [claims]);

  function saveToken(event: FormEvent) {
    event.preventDefault();
    const trimmed = token.trim();
    if (trimmed) {
      saveAccessToken(trimmed);
      setTokenStatus("Token saved for API requests.");
    } else {
      clearStoredToken();
    }
  }

  function saveAccessToken(accessToken: string) {
    setAccessToken(accessToken);
    setToken(accessToken);
    setTokenError(null);
  }

  function acceptLoginToken(accessToken: string, message: string) {
    saveAccessToken(accessToken);
    setTokenStatus(message);
    setLoginOpen(false);
  }

  function clearStoredToken() {
    clearAccessToken();
    setToken("");
    setCopied(false);
    setTokenStatus("Token cleared.");
    setTokenError(null);
  }

  async function logoutAccount() {
    setTokenError(null);
    setTokenStatus(null);
    await logout();
    setToken("");
    setCopied(false);
    setLoginOpen(false);
    setTokenStatus("Logged out.");
    navigate("/replays");
  }

  async function requestSessionToken() {
    setCreatingSessionToken(true);
    setTokenError(null);
    setTokenStatus(null);
    try {
      const response = await createAccountToken();
      saveAccessToken(response.access_token);
      setTokenStatus("Created a bearer token from the current browser session.");
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : "Session token request failed");
    } finally {
      setCreatingSessionToken(false);
    }
  }

  async function requestDevToken(event: FormEvent) {
    event.preventDefault();
    setCreatingDevToken(true);
    setTokenError(null);
    setTokenStatus(null);
    try {
      const response = await createDevToken(devEmail);
      saveAccessToken(response.access_token);
      setTokenStatus("Created a development bearer token.");
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : "Development token request failed");
    } finally {
      setCreatingDevToken(false);
    }
  }

  async function copyToken() {
    if (!token.trim()) return;
    await navigator.clipboard.writeText(token.trim());
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  }

  function closeLoginModal() {
    if (claims) {
      setLoginOpen(false);
    } else {
      navigate("/replays");
    }
  }

  if (!claims) {
    return (
      <section className="page account-page">
        {loginOpen ? (
          <LoginModal
            onClose={closeLoginModal}
            onAccessToken={(accessToken, message) => acceptLoginToken(accessToken, message)}
          />
        ) : null}
      </section>
    );
  }

  return (
    <section className="page account-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Account</p>
          <h1>Account</h1>
        </div>
        <div className="page-header-actions">
          <button className="secondary-button" type="button" onClick={() => setLoginOpen(true)}>
            <LogIn size={16} />
            {claims ? "Switch account" : "Login"}
          </button>
          {claims ? (
            <button
              className="secondary-button is-danger"
              type="button"
              onClick={() => void logoutAccount()}
            >
              <LogOut size={16} />
              Log out
            </button>
          ) : null}
        </div>
      </header>

      {loginOpen ? (
        <LoginModal
          onClose={closeLoginModal}
          onAccessToken={(accessToken, message) => acceptLoginToken(accessToken, message)}
        />
      ) : null}

      <div className="account-grid">
        <section className="account-panel">
          <div>
            <h2>Account</h2>
            <p className="muted-text">{accountSummary(claims)}</p>
          </div>
          <dl className="account-details">
            <div>
              <dt>Email</dt>
              <dd>{claims?.email || "-"}</dd>
            </div>
            <div>
              <dt>User id</dt>
              <dd>{claims?.sub || "-"}</dd>
            </div>
            <div>
              <dt>Provider</dt>
              <dd>{claims?.provider_name ? providerLabel(claims.provider_name) : "-"}</dd>
            </div>
            <div>
              <dt>Role</dt>
              <dd>{currentUser ? (currentUser.is_admin ? "Admin" : "User") : "-"}</dd>
            </div>
            <div>
              <dt>Token expiration</dt>
              <dd>
                {claims?.exp
                  ? formatDate(new Date(claims.exp * 1000).toISOString())
                  : claims
                    ? "Never"
                    : "-"}
              </dd>
            </div>
          </dl>
        </section>

        {currentUser && defaultVisibility ? (
          <section className="account-panel">
            <div>
              <h2>Privacy defaults</h2>
              <p className="muted-text">
                The visibility applied to replays you upload and groups you create. You can change
                any item&rsquo;s visibility individually later.
              </p>
            </div>
            <DefaultVisibilitySettings
              replayVisibility={defaultVisibility.replay}
              groupVisibility={defaultVisibility.group}
              onChange={async (settings) => {
                const updated = await updateUserSettings(settings);
                setDefaultVisibility({
                  replay: updated.default_replay_visibility,
                  group: updated.default_group_visibility,
                });
              }}
            />
          </section>
        ) : null}

        <section className="account-panel">
          <div>
            <h2>Create token</h2>
            <p className="muted-text">
              Use your login session, or create a local development token when the server allows it.
            </p>
          </div>
          <div className="button-row">
            <button
              type="button"
              onClick={() => void requestSessionToken()}
              disabled={creatingSessionToken}
            >
              <Zap size={16} />
              {creatingSessionToken ? "Creating" : "Session token"}
            </button>
          </div>
          <form className="inline-token-form" onSubmit={(event) => void requestDevToken(event)}>
            <label>
              Development email
              <input
                value={devEmail}
                type="email"
                placeholder="you@example.com"
                onChange={(event) => setDevEmail(event.currentTarget.value)}
              />
            </label>
            <button type="submit" disabled={creatingDevToken || !devEmail.trim()}>
              {creatingDevToken ? "Creating" : "Create dev token"}
            </button>
          </form>
        </section>

        <section className="account-panel linked-identities-panel">
          <div>
            <h2>Verified identities</h2>
            <p className="muted-text">Provider accounts Rocket Sense has verified for this user.</p>
          </div>
          {linkedIdentities.loading ? (
            <div className="status-line">
              <RefreshCw size={16} className="spin" />
              Loading identities
            </div>
          ) : linkedIdentities.error ? (
            <p className="inline-status error">{linkedIdentities.error}</p>
          ) : linkedIdentities.identities.length > 0 ? (
            <ul className="linked-identity-list">
              {linkedIdentities.identities.map((identity) => (
                <li
                  key={`${identity.provider_name}:${identity.provider_subject}`}
                  className={`linked-identity provider-${identity.provider_name}`}
                >
                  <ProviderLoginIcon providerId={identity.provider_name} />
                  <span className="linked-identity-main">
                    <strong>{providerLabel(identity.provider_name)}</strong>
                    <span>{identity.email ?? identity.provider_subject}</span>
                  </span>
                  <span className="linked-identity-meta">
                    <span>{identity.provider_subject}</span>
                    <time dateTime={identity.created_at}>{formatDate(identity.created_at)}</time>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted-text">No verified provider identities are stored for this user.</p>
          )}
        </section>
      </div>

      <form className="token-form" onSubmit={saveToken}>
        <div className="token-form-header">
          <label htmlFor="account-token">Bearer token</label>
          <div className="button-row">
            <button
              className="icon-button"
              type="button"
              onClick={() => void copyToken()}
              disabled={!token.trim()}
              title="Copy token"
            >
              {copied ? <Check size={16} /> : <Copy size={16} />}
            </button>
            <button
              className="icon-button"
              type="button"
              onClick={clearStoredToken}
              disabled={!token.trim()}
              title="Clear token"
            >
              <Trash2 size={16} />
            </button>
          </div>
        </div>
        <textarea
          id="account-token"
          value={token}
          spellCheck={false}
          onChange={(event) => setToken(event.currentTarget.value)}
          placeholder="Create or paste a bearer token"
        />
        <div className="button-row">
          <button type="submit">Save token</button>
          {tokenStatus ? <span className="inline-status">{tokenStatus}</span> : null}
          {tokenError ? <span className="inline-status error">{tokenError}</span> : null}
        </div>
      </form>
    </section>
  );
}

interface AccessTokenClaims {
  iss?: string;
  sub?: string;
  email?: string;
  display_name?: string;
  provider_name?: string;
  provider_subject?: string;
  iat?: number;
  exp?: number;
}

function parseAccessTokenClaims(token: string): AccessTokenClaims | null {
  const trimmed = token.trim();
  if (!trimmed) return null;

  try {
    const parts = trimmed.split(".");
    if (parts.length < 2) return null;
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = payload.padEnd(Math.ceil(payload.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes)) as AccessTokenClaims;
  } catch {
    return null;
  }
}

function accountSummary(claims: AccessTokenClaims | null): string {
  if (!claims) return "No readable Rocket Sense token is active.";
  if (claims.provider_name && claims.provider_subject) {
    return `Connected through ${providerLabel(claims.provider_name)}.`;
  }
  return "This account is tied to the current Rocket Sense token.";
}
