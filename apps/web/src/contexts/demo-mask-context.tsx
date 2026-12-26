"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";

/* ==========================================================================
   Global Demo Mask Context ("录屏隐私脱敏开关")
   Required by D1.3 plan note & FJM9VELK Section 5.3:
   Any component displaying email, phone/WhatsApp, API key, or sensitive
   credentials automatically masks values when Demo Mask is enabled.
   Shortcut: Cmd/Ctrl + Shift + M
   ========================================================================== */

export type MaskKind = "email" | "phone" | "secret" | "domain" | "name";

interface DemoMaskContextValue {
  masked: boolean;
  setMasked: (next: boolean) => void;
  toggleMasked: () => void;
  maskValue: (value: string, kind: MaskKind) => string;
}

const DemoMaskContext = createContext<DemoMaskContextValue | null>(null);

const STORAGE_KEY = "tradepilot.demoMask.v1";

export function applyMask(value: string, kind: MaskKind): string {
  if (!value) return value;
  switch (kind) {
    case "email": {
      const atIdx = value.indexOf("@");
      if (atIdx <= 1) return "****@***.com";
      const local = value.slice(0, atIdx);
      const domain = value.slice(atIdx + 1);
      const prefix = local.slice(0, Math.min(3, local.length));
      return `${prefix}***@${domain}`;
    }
    case "phone": {
      const cleaned = value.trim();
      if (cleaned.length <= 6) return "****";
      return `${cleaned.slice(0, 6)} **** ${cleaned.slice(-2)}`;
    }
    case "secret": {
      if (value.length <= 8) return "••••••••";
      return `${value.slice(0, 6)}••••••••${value.slice(-4)}`;
    }
    case "domain": {
      const parts = value.split(".");
      if (parts.length < 2) return "***";
      const root = parts[0] ?? "";
      return `${root.slice(0, 3)}***.${parts.slice(1).join(".")}`;
    }
    case "name": {
      if (value.length <= 2) return `${value[0]}*`;
      return `${value.slice(0, 2)}***`;
    }
    default:
      return value;
  }
}

export function DemoMaskProvider({ children }: { children: React.ReactNode }) {
  const [masked, setMaskedState] = useState(false);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === "true") setMaskedState(true);
    } catch {
      // ignore
    }
  }, []);

  const setMasked = useCallback((next: boolean) => {
    setMaskedState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, String(next));
    } catch {
      // ignore
    }
  }, []);

  const toggleMasked = useCallback(() => {
    setMaskedState((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(STORAGE_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        toggleMasked();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleMasked]);

  const maskValue = useCallback(
    (value: string, kind: MaskKind) => (masked ? applyMask(value, kind) : value),
    [masked]
  );

  return (
    <DemoMaskContext.Provider value={{ masked, setMasked, toggleMasked, maskValue }}>
      {children}
    </DemoMaskContext.Provider>
  );
}

export function useDemoMask(): DemoMaskContextValue {
  const ctx = useContext(DemoMaskContext);
  if (!ctx) {
    throw new Error("useDemoMask must be used inside DemoMaskProvider");
  }
  return ctx;
}
