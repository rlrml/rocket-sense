import { useEffect, useState } from "react";
import {
  authChangeEvent,
  getAccessToken,
  getCurrentUser,
  listLinkedIdentities,
  listReplayGroups,
} from "../api";
import type { CurrentUserResponse, LinkedIdentityResponse, ReplayGroupResponse } from "../types";

export function useCurrentUser(): CurrentUserResponse | null {
  const [user, setUser] = useState<CurrentUserResponse | null>(null);
  const [authRevision, setAuthRevision] = useState(0);

  useEffect(() => {
    function refreshAuth() {
      setAuthRevision((revision) => revision + 1);
    }

    window.addEventListener(authChangeEvent, refreshAuth);
    return () => window.removeEventListener(authChangeEvent, refreshAuth);
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!getAccessToken()) {
      setUser(null);
      return;
    }
    getCurrentUser()
      .then((response) => {
        if (!cancelled) setUser(response);
      })
      .catch(() => {
        if (!cancelled) setUser(null);
      });
    return () => {
      cancelled = true;
    };
  }, [authRevision]);

  return user;
}

export function useLinkedIdentities(enabled: boolean): {
  identities: LinkedIdentityResponse[];
  loading: boolean;
  error: string | null;
} {
  const [identities, setIdentities] = useState<LinkedIdentityResponse[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const [authRevision, setAuthRevision] = useState(0);

  useEffect(() => {
    function refreshAuth() {
      setAuthRevision((revision) => revision + 1);
    }

    window.addEventListener(authChangeEvent, refreshAuth);
    return () => window.removeEventListener(authChangeEvent, refreshAuth);
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!enabled) {
      setIdentities([]);
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);
    listLinkedIdentities()
      .then((response) => {
        if (!cancelled) setIdentities(response.identities);
      })
      .catch((err) => {
        if (cancelled) return;
        setIdentities([]);
        setError(err instanceof Error ? err.message : "Could not load linked identities.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, authRevision]);

  return { identities, loading, error };
}

export function useReplayGroups(enabled: boolean): {
  groups: ReplayGroupResponse[];
  refresh: () => void;
} {
  const [groups, setGroups] = useState<ReplayGroupResponse[]>([]);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!enabled) {
      setGroups([]);
      return;
    }
    let cancelled = false;
    listReplayGroups()
      .then((response) => {
        if (!cancelled) setGroups(response.groups);
      })
      .catch(() => {
        if (!cancelled) setGroups([]);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, nonce]);

  return { groups, refresh: () => setNonce((value) => value + 1) };
}
