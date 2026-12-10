import { RefreshCw, X } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { createAccountToken, createDevToken, getAuthOptions } from "../api";
import { ProviderLoginIcon, providerLabel } from "../providerIcons";
import type { AuthOptionsResponse } from "../types";

export function LoginModal({
  onClose,
  onAccessToken,
}: {
  onClose: () => void;
  onAccessToken: (accessToken: string, message: string) => void;
}) {
  const [options, setOptions] = useState<AuthOptionsResponse | null>(null);
  const [devEmail, setDevEmail] = useState("");
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [creatingDevToken, setCreatingDevToken] = useState(false);
  const [oauthProviderId, setOauthProviderId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const popupRef = useRef<Window | null>(null);
  const pollRef = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoadingOptions(true);
    getAuthOptions()
      .then((response) => {
        if (!cancelled) {
          setOptions(response);
          setError(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setOptions(legacyAuthOptions());
          setStatus("Using deployed login options.");
          setError(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingOptions(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    return () => {
      stopOauthPolling(false);
    };
  }, []);

  function stopOauthPolling(updateState = true) {
    if (pollRef.current != null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
    if (updateState) {
      setOauthProviderId(null);
    }
  }

  function startOauth(provider: AuthOptionsResponse["providers"][number]) {
    stopOauthPolling();
    setError(null);
    setStatus(`Waiting for ${provider.label} login.`);

    const popup = window.open(
      provider.start_url,
      `rocket-sense-${provider.id}-login`,
      "popup,width=520,height=720",
    );
    if (!popup) {
      setError("The login popup was blocked. Use the full login page instead.");
      setStatus(null);
      return;
    }

    popupRef.current = popup;
    setOauthProviderId(provider.id);

    let attempts = 0;
    pollRef.current = window.setInterval(() => {
      attempts += 1;
      if (popup.closed && attempts > 2) {
        stopOauthPolling();
        setStatus(null);
        return;
      }

      createAccountToken({ includeAccessToken: false })
        .then((response) => {
          popupRef.current?.close();
          popupRef.current = null;
          stopOauthPolling();
          onAccessToken(response.access_token, `Logged in with ${provider.label}.`);
        })
        .catch(() => {
          if (attempts >= 90) {
            stopOauthPolling();
            setError("Login did not finish. Try again or use the full login page.");
            setStatus(null);
          }
        });
    }, 1000);
  }

  async function requestDevToken(event: FormEvent) {
    event.preventDefault();
    setCreatingDevToken(true);
    setError(null);
    setStatus(null);
    try {
      const response = await createDevToken(devEmail);
      onAccessToken(response.access_token, "Created a development bearer token.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Development token request failed");
    } finally {
      setCreatingDevToken(false);
    }
  }

  const configuredProviders = options?.providers.filter((provider) => provider.configured) ?? [];

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="login-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="login-modal-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-header">
          <div>
            <p className="eyebrow">Account</p>
            <h2 id="login-modal-title">Login</h2>
          </div>
          <button className="icon-button" type="button" onClick={onClose} title="Close">
            <X size={17} />
          </button>
        </header>

        {loadingOptions ? (
          <div className="status-line">
            <RefreshCw size={16} className="spin" />
            Loading login options
          </div>
        ) : null}

        {options?.mode === "oauth" ? (
          <div className="login-section">
            <div className="provider-login-list">
              {configuredProviders.length > 0 ? (
                configuredProviders.map((provider) => (
                  <button
                    key={provider.id}
                    className={`provider-login provider-${provider.id}`}
                    type="button"
                    onClick={() => startOauth(provider)}
                    disabled={oauthProviderId != null}
                  >
                    <ProviderLoginIcon providerId={provider.id} />
                    <span>Continue with {provider.label}</span>
                  </button>
                ))
              ) : (
                <p className="muted-text">
                  No OAuth login providers are configured for this server.
                </p>
              )}
            </div>
          </div>
        ) : null}

        {options?.mode === "dev" ? (
          <form
            className="login-section inline-token-form"
            onSubmit={(event) => void requestDevToken(event)}
          >
            <label>
              Development email
              <input
                value={devEmail}
                type="email"
                autoFocus
                placeholder="you@example.com"
                onChange={(event) => setDevEmail(event.currentTarget.value)}
              />
            </label>
            <button type="submit" disabled={creatingDevToken || !devEmail.trim()}>
              {creatingDevToken ? "Creating" : "Create token"}
            </button>
          </form>
        ) : null}

        {status ? <p className="inline-status">{status}</p> : null}
        {error ? <p className="inline-status error">{error}</p> : null}
      </section>
    </div>
  );
}

export function legacyAuthOptions(): AuthOptionsResponse {
  const deployedOrigin = "https://rocket-sense.duckdns.org";
  return {
    mode: "oauth",
    login_url: `${deployedOrigin}/login`,
    providers: ["google", "github", "discord", "epic", "xbox", "steam"].map((id) => ({
      id,
      label: providerLabel(id),
      configured: true,
      start_url: `${deployedOrigin}/auth/${id}/start`,
    })),
  };
}
