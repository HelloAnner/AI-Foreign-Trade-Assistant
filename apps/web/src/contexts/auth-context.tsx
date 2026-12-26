"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { loginAdmin, logoutAdmin, setLiveBackendEnabled } from "@/lib/ui/api-client";

interface AuthContextValue {
  authenticated: boolean;
  authRequired: boolean;
  operatorName: string;
  loading: boolean;
  signIn: (password: string) => Promise<{ ok: boolean; error?: string }>;
  signOut: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const TOKEN_KEY = "tradepilot.auth.token.v1";

export function AuthProvider({
  children,
  backendMounted = false,
  authRequired = false,
}: {
  children: React.ReactNode;
  backendMounted?: boolean;
  authRequired?: boolean;
}) {
  setLiveBackendEnabled(backendMounted);
  const [authenticated, setAuthenticated] = useState(!authRequired);
  const [loading, setLoading] = useState(authRequired);

  useEffect(() => {
    if (authRequired) {
      if (typeof window !== "undefined" && window.location.pathname === "/login") {
        setAuthenticated(false);
        setLoading(false);
        return undefined;
      }
      let active = true;
      fetch("/api/auth/me", { credentials: "same-origin" })
        .then(async (res) => {
          if (!active) return;
          if (res.ok) {
            const data = (await res.json()) as { ok?: boolean };
            setAuthenticated(Boolean(data.ok));
          } else {
            setAuthenticated(false);
          }
        })
        .catch(() => {
          if (active) setAuthenticated(false);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
      return () => {
        active = false;
      };
    }

    try {
      const existing = window.localStorage.getItem(TOKEN_KEY);
      // Keep direct access seamless on first load in local workspace; explicit logout sets "logged_out"
      if (existing === "logged_out") {
        setAuthenticated(false);
      } else {
        setAuthenticated(true);
      }
    } catch {
      setAuthenticated(true);
    }
    return undefined;
  }, [authRequired]);

  const signIn = useCallback(async (password: string) => {
    setLoading(true);
    try {
      const res = await loginAdmin(password);
      if (res.ok) {
        setAuthenticated(true);
        return { ok: true };
      }
      return { ok: false, error: res.error || "口令错误" };
    } finally {
      setLoading(false);
    }
  }, []);

  const signOut = useCallback(() => {
    try {
      window.localStorage.setItem(TOKEN_KEY, "logged_out");
    } catch {
      // ignore
    }
    void logoutAdmin();
    setAuthenticated(false);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        authenticated,
        authRequired,
        operatorName: "Anner · 作战总控",
        loading,
        signIn,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
