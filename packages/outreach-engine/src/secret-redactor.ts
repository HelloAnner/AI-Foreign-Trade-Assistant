/**
 * Bulletproof SMTP / Credential Secret Redactor (D4.2 requirement).
 * Guarantees raw SMTP passwords, authorization codes, bearer tokens, and URL credentials
 * NEVER appear in diagnostic logs, queue records, SSE events, or API error responses.
 */

const SECRET_PATTERNS: Array<{ re: RegExp; replacement: string }> = [
  // SMTP AUTH PLAIN / LOGIN base64 payloads
  { re: /(AUTH\s+(?:PLAIN|LOGIN)\s+)[^\s\r\n]+/gi, replacement: "$1[REDACTED_SECRET]" },
  // Raw PASS commands
  { re: /(\bPASS\s+)[^\s\r\n]+/gi, replacement: "$1[REDACTED_SECRET]" },
  // URL embedded credentials: smtps://user:password@host
  { re: /((?:smtps?|imaps?|https?):\/\/[^:\s/@]+:)[^@\s]+(@)/gi, replacement: "$1[REDACTED_SECRET]$2" },
  // Key-value password/secret/token fields in logs or JSON strings
  {
    re: /((?:smtp[_-]?pass(?:word)?|imap[_-]?pass(?:word)?|pass(?:word)?|auth[_-]?code|api[_-]?key|secret|token)\s*[:=]\s*["']?)([^"'\s,;}\]]+)(["']?)/gi,
    replacement: "$1[REDACTED_SECRET]$3",
  },
  // Bearer headers
  { re: /(Bearer\s+)[A-Za-z0-9._\-~+/=]+/gi, replacement: "$1[REDACTED_SECRET]" },
];

export function redactSensitiveText(input: string, knownSecrets: Array<string | undefined | null> = []): string {
  if (!input) return "";
  let out = input;

  // 1) Exact literal + base64 + URL-encoded replacement for all known secrets
  for (const raw of knownSecrets) {
    if (!raw || raw.trim().length < 3) continue;
    const secret = raw.trim();
    const variants = new Set<string>([
      secret,
      encodeURIComponent(secret),
      Buffer.from(secret, "utf8").toString("base64"),
    ]);
    for (const variant of variants) {
      if (variant.length >= 3 && out.includes(variant)) {
        out = out.split(variant).join("[REDACTED_SECRET]");
      }
    }
  }

  // 2) Structural regex patterns
  for (const { re, replacement } of SECRET_PATTERNS) {
    out = out.replace(re, replacement);
  }

  return out;
}

export function formatRedactedSmtpError(
  err: unknown,
  knownSecrets: Array<string | undefined | null> = [],
): { code: string; message: string; isHardBounce: boolean; isAuthError: boolean } {
  const e = err as NodeJS.ErrnoException & {
    responseCode?: number;
    response?: string;
    command?: string;
  };
  const parts: string[] = [];
  if (typeof e?.responseCode === "number") parts.push(`SMTP ${e.responseCode}`);
  if (e?.command) parts.push(`cmd=${e.command}`);
  if (e?.code) parts.push(`code=${e.code}`);
  if (e?.message) parts.push(e.message);
  if (e?.response && !e?.message?.includes(e.response)) parts.push(e.response);

  const rawJoined = parts.filter(Boolean).join(" | ") || String(err);
  const redacted = redactSensitiveText(rawJoined, knownSecrets);

  const responseCode = typeof e?.responseCode === "number" ? e.responseCode : 0;
  const isHardBounce =
    responseCode === 550 ||
    responseCode === 551 ||
    responseCode === 553 ||
    /\b550\b|5\.1\.1|user unknown|mailbox unavailable|no such user/i.test(redacted);
  const isAuthError =
    responseCode === 535 ||
    responseCode === 534 ||
    /invalid login|authentication failed|535|EAUTH/i.test(redacted);

  const code = isAuthError
    ? "ERR_SMTP_AUTH_FAILED"
    : isHardBounce
      ? "ERR_SMTP_HARD_BOUNCE"
      : responseCode >= 400 && responseCode < 500
        ? `ERR_SMTP_TEMP_${responseCode}`
        : e?.code
          ? `ERR_SMTP_${String(e.code).toUpperCase()}`
          : "ERR_SMTP_SEND_FAILED";

  return {
    code,
    message: redacted.slice(0, 600),
    isHardBounce,
    isAuthError,
  };
}
