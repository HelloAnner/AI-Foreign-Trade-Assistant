"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";

/* ==========================================================================
   Global Demo Mask Context ("录屏隐私脱敏开关")
   Required by D1.3 / D5.2 DoD #4 & FJM9VELK Section 5.3:
   Any component displaying real test emails, phone/WhatsApp, API keys,
   Webhook URLs, Booth QR tokens, or sensitive credentials automatically masks
   values when Demo Mask is enabled.
   Shortcut: Cmd/Ctrl + Shift + M
   ========================================================================== */

export type MaskKind = "email" | "phone" | "secret" | "webhook" | "token" | "domain" | "name";

interface DemoMaskContextValue {
  masked: boolean;
  setMasked: (next: boolean) => void;
  toggleMasked: () => void;
  maskValue: (value: string, kind: MaskKind) => string;
  maskInlineText: (text: string) => string;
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
      const prefix = local.slice(0, Math.min(2, local.length));
      // Also obscure ethereal / personal test inbox domains for clean recordings
      const domParts = domain.split(".");
      const maskedDom =
        domParts.length >= 2 && /ethereal|gmail|qq|163|outlook|hotmail/i.test(domParts[0] ?? "")
          ? `${(domParts[0] ?? "").slice(0, 2)}***.${domParts.slice(1).join(".")}`
          : domain;
      return `${prefix}***@${maskedDom}`;
    }
    case "phone": {
      const cleaned = value.trim();
      if (cleaned.length <= 6) return "****";
      return `${cleaned.slice(0, 5)} **** ${cleaned.slice(-2)}`;
    }
    case "secret": {
      if (value.length <= 8) return "••••••••";
      return `${value.slice(0, 4)}••••••••${value.slice(-3)}`;
    }
    case "webhook": {
      try {
        const u = new URL(value);
        const segs = u.pathname.split("/").filter(Boolean);
        if (segs.length >= 2) {
          const last = segs[segs.length - 1] ?? "";
          segs[segs.length - 1] = last.length > 6 ? `${last.slice(0, 3)}••••••` : "••••••";
        }
        return `${u.origin}/${segs.join("/")}${u.search ? "?key=••••" : ""}`;
      } catch {
        return value.length <= 12 ? "••••••••" : `${value.slice(0, 12)}••••••`;
      }
    }
    case "token": {
      if (value.length <= 10) return "tok_••••••••";
      return `${value.slice(0, 6)}••••••${value.slice(-3)}`;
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

export function applyInlineMask(text: string): string {
  if (!text) return text;
  let out = text;
  // Mask emails
  out = out.replace(
    /([a-zA-Z0-9._%+-]+)@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g,
    (match) => applyMask(match, "email")
  );
  // Mask API keys / tokens (sk-, ghp_, whsec_, xoxb-, etc.)
  out = out.replace(
    /\b(sk-[a-zA-Z0-9_-]{8,}|ghp_[a-zA-Z0-9]{8,}|whsec_[a-zA-Z0-9_-]{8,}|tf_[a-zA-Z0-9_-]{8,})\b/g,
    (match) => applyMask(match, "secret")
  );
  // Mask webhook URLs
  out = out.replace(
    /https?:\/\/[^\s"'<>]+(?:hook|webhook)[^\s"'<>]*/gi,
    (match) => applyMask(match, "webhook")
  );
  return out;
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

  const maskInlineText = useCallback(
    (text: string) => (masked ? applyInlineMask(text) : text),
    [masked]
  );

  return (
    <DemoMaskContext.Provider
      value={{ masked, setMasked, toggleMasked, maskValue, maskInlineText }}
    >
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
