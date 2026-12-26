/**
 * Secret masking (ALWAYS applied to API responses for API Keys / SMTP / IMAP / Webhooks)
 * and Demo Mask helpers (for privacy-safe screen recording toggle).
 */

export function maskSecretValue(raw: string | undefined | null): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "";
  if (trimmed.length <= 6) {
    return `${trimmed.slice(0, 1)}****${trimmed.slice(-1)}`;
  }
  if (trimmed.length <= 12) {
    return `${trimmed.slice(0, 2)}****${trimmed.slice(-2)}`;
  }
  const prefix = trimmed.startsWith("sk-") || trimmed.startsWith("pk-") ? trimmed.slice(0, 5) : trimmed.slice(0, 3);
  return `${prefix}****${trimmed.slice(-4)}`;
}

export function maskWebhookUrl(raw: string | undefined | null): string {
  if (!raw) return "";
  try {
    const u = new URL(raw);
    const segments = u.pathname.split("/").filter(Boolean);
    if (segments.length === 0) return `${u.origin}/****`;
    const last = segments[segments.length - 1] ?? "";
    const maskedLast = last.length > 6 ? `${last.slice(0, 3)}****${last.slice(-3)}` : "****";
    segments[segments.length - 1] = maskedLast;
    return `${u.origin}/${segments.join("/")}`;
  } catch {
    return maskSecretValue(raw);
  }
}

export function maskEmailForDemo(email: string | undefined | null): string {
  if (!email) return "";
  const parts = email.split("@");
  if (parts.length !== 2) return maskSecretValue(email);
  const [local, domain] = parts;
  if (!local || !domain) return maskSecretValue(email);
  const safeLocal = local.length <= 2 ? `${local[0] ?? "*"}*` : `${local.slice(0, 2)}***${local.slice(-1)}`;
  return `${safeLocal}@${domain}`;
}

export function maskPhoneForDemo(phone: string | undefined | null): string {
  if (!phone) return "";
  const digits = phone.replace(/\s+/g, "");
  if (digits.length <= 4) return "****";
  return `${digits.slice(0, Math.max(0, digits.length - 4))}****`;
}

/**
 * Recursively strips any raw secret fields from arbitrary objects before serialization.
 */
const SENSITIVE_KEY_RE = /(api[_-]?key|secret|password|token|authorization|webhook[_-]?url|auth[_-]?code|private[_-]?key)/i;

export function sanitizeForResponse<T>(input: T): T {
  if (input === null || input === undefined) return input;
  if (Array.isArray(input)) {
    return input.map((item) => sanitizeForResponse(item)) as unknown as T;
  }
  if (typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (typeof v === "string" && SENSITIVE_KEY_RE.test(k) && !k.toLowerCase().endsWith("ref") && !k.toLowerCase().startsWith("masked") && !k.toLowerCase().startsWith("has")) {
        out[k] = maskSecretValue(v);
      } else {
        out[k] = sanitizeForResponse(v);
      }
    }
    return out as T;
  }
  return input;
}
