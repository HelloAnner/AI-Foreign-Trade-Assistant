import crypto from "node:crypto";

export interface ParsedInboundMail {
  uid?: number;
  accountId?: string;
  rfcMessageId: string;
  inReplyTo?: string;
  references: string[];
  fromEmail: string;
  fromName: string;
  toEmail: string;
  subject: string;
  bodyText: string;
  cleanReplyText: string;
  receivedAt: string;
  headers: Record<string, string>;
  autoSubmitted?: string;
  contentType?: string;
}

export interface HardBounceDetectionResult {
  isHardBounce: boolean;
  bouncedEmail?: string;
  bounceCode?: string;
  diagnostic?: string;
  originalMessageId?: string;
}

export interface OooDetectionResult {
  isAutoOoo: boolean;
  reason?: string;
  returnDateIso?: string;
  usedDefaultOffset: boolean;
}

/**
 * Decodes RFC-2047 encoded words (=?UTF-8?B?...?= and =?UTF-8?Q?...?=).
 */
export function decodeRfc2047(input: string): string {
  if (!input) return "";
  // Collapse whitespace between adjacent encoded-words per RFC 2047 §6.2
  const collapsed = input.replace(/\?=\s+=\?/g, "?==?");
  return collapsed.replace(
    /=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g,
    (_m, _charset: string, encoding: string, payload: string) => {
      try {
        if (encoding.toUpperCase() === "B") {
          return Buffer.from(payload, "base64").toString("utf8");
        }
        const bytes: number[] = [];
        for (let i = 0; i < payload.length; i++) {
          const ch = payload[i]!;
          if (ch === "_") {
            bytes.push(0x20);
          } else if (ch === "=" && i + 2 < payload.length) {
            const hex = payload.slice(i + 1, i + 3);
            const code = parseInt(hex, 16);
            if (!Number.isNaN(code)) {
              bytes.push(code);
              i += 2;
              continue;
            }
            bytes.push(ch.charCodeAt(0));
          } else {
            bytes.push(ch.charCodeAt(0));
          }
        }
        return Buffer.from(bytes).toString("utf8");
      } catch {
        return payload;
      }
    },
  );
}

/**
 * Decodes MIME quoted-printable content cleanly to UTF-8.
 */
export function decodeQuotedPrintable(input: string): string {
  const unfolded = input.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < unfolded.length; i++) {
    const ch = unfolded[i]!;
    if (ch === "=" && i + 2 < unfolded.length) {
      const hex = unfolded.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    const buf = Buffer.from(ch, "utf8");
    for (const b of buf) bytes.push(b);
  }
  return Buffer.from(bytes).toString("utf8");
}

function stripHtmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractAddressParts(rawHeader: string): { email: string; name: string } {
  const decoded = decodeRfc2047(rawHeader || "").trim();
  const angle = decoded.match(/^(.*?)<([^<>\s]+@[^<>\s]+)>/);
  if (angle) {
    const name = angle[1]!.replace(/^["'\s]+|["'\s]+$/g, "").trim();
    const email = angle[2]!.trim().toLowerCase();
    return { email, name: name || email.split("@")[0] || "" };
  }
  const plain = decoded.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  if (plain) {
    const email = plain[1]!.trim().toLowerCase();
    return { email, name: email.split("@")[0] || "" };
  }
  return { email: "", name: decoded };
}

export function extractMessageIds(rawHeader: string | string[] | undefined): string[] {
  if (!rawHeader) return [];
  const text = Array.isArray(rawHeader) ? rawHeader.join(" ") : rawHeader;
  const matches = text.match(/<[^<>\s]+>/g);
  if (matches && matches.length > 0) {
    return Array.from(new Set(matches.map((m) => m.trim())));
  }
  const trimmed = text.trim();
  return trimmed ? [trimmed] : [];
}

function parseHeadersBlock(headerSection: string): Record<string, string> {
  const headers: Record<string, string> = {};
  const lines = headerSection.split(/\r?\n/);
  let currentKey = "";
  for (const line of lines) {
    if (/^[ \t]+/.test(line) && currentKey) {
      headers[currentKey] = `${headers[currentKey]} ${line.trim()}`.trim();
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (headers[key]) {
      headers[key] = `${headers[key]}, ${val}`;
    } else {
      headers[key] = val;
    }
    currentKey = key;
  }
  return headers;
}

function decodeBodyPart(body: string, contentType: string, transferEncoding: string): string {
  const enc = transferEncoding.trim().toLowerCase();
  let decoded = body;
  if (enc === "base64") {
    try {
      decoded = Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
    } catch {
      decoded = body;
    }
  } else if (enc === "quoted-printable") {
    decoded = decodeQuotedPrintable(body);
  }
  if (/text\/html/i.test(contentType)) {
    return stripHtmlToText(decoded);
  }
  return decoded;
}

function extractTextFromMimeEntity(
  headers: Record<string, string>,
  rawBody: string,
  depth = 0,
): string {
  if (depth > 5) return rawBody.trim();
  const contentType = headers["content-type"] ?? "text/plain; charset=utf-8";
  const boundaryMatch = contentType.match(/boundary=["']?([^"';\s]+)["']?/i);

  if (boundaryMatch && /multipart\//i.test(contentType)) {
    const boundary = boundaryMatch[1]!;
    const rawParts = rawBody.split(new RegExp(`--${boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:--)?`));
    const plainParts: string[] = [];
    const dsnParts: string[] = [];
    const htmlParts: string[] = [];

    for (const part of rawParts.slice(1)) {
      const trimmed = part.replace(/^\r?\n/, "");
      if (!trimmed.trim() || trimmed.startsWith("--")) continue;
      const splitIdx = trimmed.search(/\r?\n\r?\n/);
      if (splitIdx === -1) continue;
      const partHeaders = parseHeadersBlock(trimmed.slice(0, splitIdx));
      const partBody = trimmed.slice(splitIdx).replace(/^\r?\n\r?\n/, "").replace(/\r?\n$/, "");
      const partCt = (partHeaders["content-type"] ?? "text/plain").toLowerCase();
      const partEnc = partHeaders["content-transfer-encoding"] ?? "";

      if (partCt.startsWith("multipart/")) {
        const nested = extractTextFromMimeEntity(partHeaders, partBody, depth + 1);
        if (nested) plainParts.push(nested);
      } else if (partCt.includes("message/delivery-status") || partCt.includes("text/rfc822-headers")) {
        dsnParts.push(decodeBodyPart(partBody, "text/plain", partEnc));
      } else if (partCt.includes("text/plain")) {
        plainParts.push(decodeBodyPart(partBody, partCt, partEnc));
      } else if (partCt.includes("text/html")) {
        htmlParts.push(decodeBodyPart(partBody, partCt, partEnc));
      }
    }

    const pieces = [...plainParts, ...dsnParts];
    if (pieces.length > 0) return pieces.join("\n\n").trim();
    if (htmlParts.length > 0) return htmlParts.join("\n\n").trim();
  }

  return decodeBodyPart(rawBody, contentType, headers["content-transfer-encoding"] ?? "").trim();
}

/**
 * Strips quoted history ("On ... wrote:", "-----Original Message-----", "> quoted")
 * so AI intent classification operates cleanly on what the buyer actually wrote.
 */
export function stripQuotedReplyHistory(bodyText: string): string {
  const lines = bodyText.replace(/\r\n/g, "\n").split("\n");
  const kept: string[] = [];

  for (const line of lines) {
    const t = line.trim();
    if (/^On\s+.{6,140}\s+wrote:\s*$/i.test(t)) break;
    if (/^Am\s+.{6,140}\s+schrieb\s+.+:\s*$/i.test(t)) break;
    if (/^Le\s+.{6,140}\s+a\s+[ée]crit\s*:\s*$/i.test(t)) break;
    if (/^El\s+.{6,140}\s+escribi[óo]\s*:\s*$/i.test(t)) break;
    if (/^-{3,}\s*(?:Original Message|Forwarded message|Ursprüngliche Nachricht)/i.test(t)) break;
    if (/^From:\s+.+@.+$/i.test(t) && kept.length > 0) break;
    if (t.startsWith(">")) continue;
    kept.push(line);
  }

  const cleaned = kept.join("\n").trim();
  return cleaned || bodyText.trim();
}

/**
 * Parses a raw RFC-5322 email source (Buffer or string, e.g. from ImapFlow `message.source`)
 * into a structured ParsedInboundMail.
 */
export function parseRawRfc822Message(
  source: Buffer | string,
  meta?: { uid?: number; accountId?: string },
): ParsedInboundMail {
  const raw = typeof source === "string" ? source : source.toString("utf8");
  const splitIdx = raw.search(/\r?\n\r?\n/);
  const headerPart = splitIdx >= 0 ? raw.slice(0, splitIdx) : raw;
  const bodyPart = splitIdx >= 0 ? raw.slice(splitIdx).replace(/^\r?\n\r?\n/, "") : "";

  const headers = parseHeadersBlock(headerPart);
  const from = extractAddressParts(headers["from"] ?? "");
  const to = extractAddressParts(headers["to"] ?? "");
  const subject = decodeRfc2047(headers["subject"] ?? "").trim();

  const msgIds = extractMessageIds(headers["message-id"]);
  const rfcMessageId =
    msgIds[0] ||
    `<imap.${meta?.accountId ?? "acct"}.${meta?.uid ?? crypto.randomBytes(4).toString("hex")}@local>`;

  const inReplyToIds = extractMessageIds(headers["in-reply-to"]);
  const inReplyTo = inReplyToIds[0];
  const references = Array.from(
    new Set([...extractMessageIds(headers["references"]), ...inReplyToIds]),
  );

  const bodyText = extractTextFromMimeEntity(headers, bodyPart);
  const cleanReplyText = stripQuotedReplyHistory(bodyText);

  let receivedAt = new Date().toISOString();
  if (headers["date"]) {
    const parsedMs = Date.parse(headers["date"]);
    if (Number.isFinite(parsedMs)) {
      receivedAt = new Date(parsedMs).toISOString();
    }
  }

  return {
    uid: meta?.uid,
    accountId: meta?.accountId,
    rfcMessageId,
    inReplyTo,
    references,
    fromEmail: from.email,
    fromName: from.name,
    toEmail: to.email,
    subject,
    bodyText,
    cleanReplyText,
    receivedAt,
    headers,
    autoSubmitted: headers["auto-submitted"],
    contentType: headers["content-type"],
  };
}

/**
 * Normalizes a pre-structured inbound mail object (e.g. from HTTP /api/outreach/imap/ingest or tests).
 */
export function normalizeStructuredInboundMail(input: {
  uid?: number;
  accountId?: string;
  rfcMessageId?: string;
  inReplyTo?: string;
  references?: string[];
  fromEmail: string;
  fromName?: string;
  toEmail?: string;
  subject?: string;
  bodyText: string;
  receivedAt?: string;
  headers?: Record<string, string>;
  autoSubmitted?: string;
  contentType?: string;
}): ParsedInboundMail {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers ?? {})) {
    headers[k.toLowerCase()] = v;
  }
  const autoSubmitted = input.autoSubmitted ?? headers["auto-submitted"];
  if (autoSubmitted) headers["auto-submitted"] = autoSubmitted;

  const from = extractAddressParts(input.fromEmail);
  const fromEmail = from.email || input.fromEmail.trim().toLowerCase();
  const fromName = input.fromName?.trim() || from.name || fromEmail.split("@")[0] || "";
  const to = extractAddressParts(input.toEmail ?? "");

  const inReplyTo = input.inReplyTo ? extractMessageIds(input.inReplyTo)[0] : undefined;
  const references = Array.from(
    new Set([
      ...(input.references ?? []).flatMap((r) => extractMessageIds(r)),
      ...(inReplyTo ? [inReplyTo] : []),
    ]),
  );

  return {
    uid: input.uid,
    accountId: input.accountId,
    rfcMessageId:
      input.rfcMessageId?.trim() ||
      `<inbound.${crypto.randomBytes(6).toString("hex")}@local>`,
    inReplyTo,
    references,
    fromEmail,
    fromName,
    toEmail: to.email || (input.toEmail ?? "").trim().toLowerCase(),
    subject: (input.subject ?? "").trim(),
    bodyText: input.bodyText,
    cleanReplyText: stripQuotedReplyHistory(input.bodyText),
    receivedAt: input.receivedAt ?? new Date().toISOString(),
    headers,
    autoSubmitted,
    contentType: input.contentType ?? headers["content-type"],
  };
}

// ============================================================================
// Hard Bounce (DSN / 550) Detector (VDGS9D6Q §5.1 & D5.1 DoD #3)
// ============================================================================

const BOUNCE_SENDER_PATTERN =
  /^(?:mailer-daemon|postmaster|mail-delivery-subsystem|daemon|bounce|bounces|noreply-dsn)@/i;

const BOUNCE_SUBJECT_PATTERN =
  /\b(?:delivery\s+status\s+notification|undeliverable|returned\s+mail|mail\s+delivery\s+failed|failure\s+notice|unzustellbar|non\s+remis)\b/i;

const HARD_BOUNCE_CODE_PATTERN =
  /\b(?:550[\s-]5\.1\.\d|550\s+5\.1\.1|550\s+5\.4\.1|551\s+5\.\d\.\d|552\s+5\.\d\.\d|553\s+5\.\d\.\d|554\s+5\.\d\.\d|550\b[^\n]{0,80}(?:user\s+unknown|no\s+such\s+user|mailbox\s+unavailable|recipient\s+address\s+rejected|does\s+not\s+exist|account\s+disabled|unknown\s+recipient|invalid\s+recipient)|Status:\s*5\.[1-7]\.\d)\b/i;

const HARD_BOUNCE_PHRASE_PATTERN =
  /\b(?:user\s+unknown|no\s+such\s+user|mailbox\s+unavailable|mailbox\s+not\s+found|address\s+rejected|recipient\s+rejected|address\s+couldn['’]?t\s+be\s+found|does\s+not\s+exist|550\s+5\.1\.1|5\.1\.1\s+bad\s+destination)\b/i;

const SOFT_BOUNCE_ONLY_PATTERN =
  /\b(?:450\s+4\.\d\.\d|451\s+4\.\d\.\d|452\s+4\.\d\.\d|Status:\s*4\.\d\.\d|temporarily\s+deferred|try\s+again\s+later)\b/i;

/**
 * Detects permanent SMTP hard bounces (DSN / 550 / Status: 5.1.x) and extracts
 * the exact bounced recipient email address + SMTP diagnostic code.
 */
export function detectHardBounceDsn(
  msg: ParsedInboundMail,
  ownSenderEmails: string[] = [],
): HardBounceDetectionResult {
  const ownSet = new Set(ownSenderEmails.map((e) => e.trim().toLowerCase()));
  const ct = (msg.contentType ?? msg.headers["content-type"] ?? "").toLowerCase();
  const isDsnReport =
    ct.includes("multipart/report") && ct.includes("delivery-status");
  const isBounceSender = BOUNCE_SENDER_PATTERN.test(msg.fromEmail) || msg.fromEmail === "";
  const isBounceSubject = BOUNCE_SUBJECT_PATTERN.test(msg.subject);

  const combined = `${msg.subject}\n${msg.bodyText}`;
  const codeMatch = combined.match(HARD_BOUNCE_CODE_PATTERN);
  const phraseMatch = combined.match(HARD_BOUNCE_PHRASE_PATTERN);
  const isSoftOnly = !codeMatch && !phraseMatch && SOFT_BOUNCE_ONLY_PATTERN.test(combined);

  if (isSoftOnly) {
    return { isHardBounce: false };
  }

  const looksLikeBounce =
    (isDsnReport && (Boolean(codeMatch) || Boolean(phraseMatch))) ||
    ((isBounceSender || isBounceSubject) && (Boolean(codeMatch) || Boolean(phraseMatch)));

  if (!looksLikeBounce) {
    return { isHardBounce: false };
  }

  // Extract bounced recipient email (priority: Final-Recipient -> Original-Recipient -> X-Failed-Recipients -> body email)
  let bouncedEmail: string | undefined;
  const recipientPatterns = [
    /Final-Recipient:\s*(?:rfc822\s*;\s*)?([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i,
    /Original-Recipient:\s*(?:rfc822\s*;\s*)?([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i,
    /X-Failed-Recipients:\s*([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i,
    /(?:failed\s+permanently|could\s+not\s+be\s+delivered\s+to|undeliverable\s+to|recipient)[:\s<]+([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i,
  ];
  const headerAndBody = `${msg.headers["x-failed-recipients"] ? `X-Failed-Recipients: ${msg.headers["x-failed-recipients"]}\n` : ""}${msg.bodyText}`;
  for (const re of recipientPatterns) {
    const m = headerAndBody.match(re);
    if (m?.[1]) {
      bouncedEmail = m[1].trim().toLowerCase();
      break;
    }
  }

  if (!bouncedEmail) {
    const allEmails = msg.bodyText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? [];
    for (const raw of allEmails) {
      const lower = raw.toLowerCase();
      if (ownSet.has(lower)) continue;
      if (BOUNCE_SENDER_PATTERN.test(lower)) continue;
      if (lower === msg.toEmail.toLowerCase()) continue;
      bouncedEmail = lower;
      break;
    }
  }

  const diagMatch = msg.bodyText.match(/Diagnostic-Code:\s*(?:smtp\s*;\s*)?([^\n]+)/i);
  const statusMatch = msg.bodyText.match(/Status:\s*(5\.\d\.\d)/i);
  const smtpCodeMatch = combined.match(/\b(55[0-4](?:[\s-]5\.\d\.\d)?)\b/);
  const origMsgIdMatch = msg.bodyText.match(/Message-ID:\s*(<[^<>\s]+>)/i);

  return {
    isHardBounce: true,
    bouncedEmail,
    bounceCode: smtpCodeMatch?.[1] ?? statusMatch?.[1] ?? "550 5.1.1",
    diagnostic: (diagMatch?.[1] ?? codeMatch?.[0] ?? phraseMatch?.[0] ?? "Permanent hard bounce (550)").trim().slice(0, 220),
    originalMessageId: origMsgIdMatch?.[1],
  };
}

// ============================================================================
// Auto-Submitted / Out-of-Office (OOO) Detector & Return-Date Extractor
// (VDGS9D6Q §5.2: runs BEFORE AI intent & circuit break to prevent false alerts)
// ============================================================================

const OOO_SUBJECT_OR_BODY_PATTERNS: RegExp[] = [
  /\b(?:out\s+of\s+(?:the\s+)?office|automatic\s+reply|auto[\s-]?reply|autoresponse|vacation\s+reply|on\s+annual\s+leave|currently\s+away\s+from\s+(?:the\s+)?office|limited\s+access\s+to\s+email)\b/i,
  /\b(?:abwesenheitsnotiz|automatische\s+antwort|ich\s+bin\s+(?:derzeit\s+|aktuell\s+)?(?:nicht\s+im\s+b[üu]ro|abwesend|im\s+urlaub))\b/i,
  /\b(?:r[ée]ponse\s+automatique|absence\s+du\s+bureau|hors\s+du\s+bureau|actuellement\s+en\s+cong[ée])\b/i,
  /\b(?:respuesta\s+autom[áa]tica|fuera\s+de\s+la\s+oficina|de\s+vacaciones)\b/i,
  /(?:不在通知|自動応答|自動返信|休暇をいただいており|オフィスを不在にして)/,
];

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 0, january: 0, januar: 0, janvier: 0, enero: 0,
  feb: 1, february: 1, februar: 1, "février": 1, fevrier: 1, febrero: 1,
  mar: 2, march: 2, "märz": 2, marz: 2, mars: 2, marzo: 2,
  apr: 3, april: 3, avril: 3, abril: 3,
  may: 4, mai: 4, mayo: 4,
  jun: 5, june: 5, juni: 5, juin: 5, junio: 5,
  jul: 6, july: 6, juli: 6, juillet: 6, julio: 6,
  aug: 7, august: 7, "août": 7, aout: 7, agosto: 7,
  sep: 8, sept: 8, september: 8, septembre: 8, septiembre: 8,
  oct: 9, october: 9, oktober: 9, octobre: 9, octubre: 9,
  nov: 10, november: 10, novembre: 10, noviembre: 10,
  dec: 11, december: 11, dezember: 11, "décembre": 11, decembre: 11, diciembre: 11,
};

function clampReturnDate(candidate: Date, reference: Date): Date | null {
  if (Number.isNaN(candidate.getTime())) return null;
  const diffDays = (candidate.getTime() - reference.getTime()) / 86_400_000;
  if (diffDays >= 0.5 && diffDays <= 60) {
    return candidate;
  }
  return null;
}

/**
 * Extracts a future return date from multilingual OOO email text (ISO, DD.MM.YYYY, Month DD, etc.).
 * Returns null if no reliable future date is found (caller defaults to +7 days).
 */
export function extractOooReturnDate(text: string, referenceTime = new Date()): Date | null {
  const clean = text.replace(/\s+/g, " ");

  // 1) ISO YYYY-MM-DD (e.g. 2027-01-12)
  const isoMatches = clean.matchAll(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/g);
  for (const m of isoMatches) {
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 9, 0, 0));
    const ok = clampReturnDate(d, referenceTime);
    if (ok) return ok;
  }

  // 2) European DD.MM.YYYY or DD/MM/YYYY (e.g. 12.01.2027)
  const euMatches = clean.matchAll(/\b(\d{1,2})[./](\d{1,2})[./](20\d{2})\b/g);
  for (const m of euMatches) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    const year = Number(m[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const d = new Date(Date.UTC(year, month - 1, day, 9, 0, 0));
      const ok = clampReturnDate(d, referenceTime);
      if (ok) return ok;
    }
  }

  // 3) Named month: "January 12, 2027" / "12 January 2027" / "Jan 15" / "12. Januar"
  const monthPat = Object.keys(MONTH_NAME_MAP).join("|");
  const mdy = clean.matchAll(new RegExp(`\\b(${monthPat})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(20\\d{2}))?\\b`, "gi"));
  for (const m of mdy) {
    const mon = MONTH_NAME_MAP[m[1]!.toLowerCase()];
    const day = Number(m[2]);
    let year = m[3] ? Number(m[3]) : referenceTime.getUTCFullYear();
    if (mon === undefined || day < 1 || day > 31) continue;
    let d = new Date(Date.UTC(year, mon, day, 9, 0, 0));
    if (!m[3] && d.getTime() < referenceTime.getTime()) {
      year += 1;
      d = new Date(Date.UTC(year, mon, day, 9, 0, 0));
    }
    const ok = clampReturnDate(d, referenceTime);
    if (ok) return ok;
  }

  const dmy = clean.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th|\\.)?\\s+(${monthPat})\\.?(?:\\s+(20\\d{2}))?\\b`, "gi"));
  for (const m of dmy) {
    const day = Number(m[1]);
    const mon = MONTH_NAME_MAP[m[2]!.toLowerCase()];
    let year = m[3] ? Number(m[3]) : referenceTime.getUTCFullYear();
    if (mon === undefined || day < 1 || day > 31) continue;
    let d = new Date(Date.UTC(year, mon, day, 9, 0, 0));
    if (!m[3] && d.getTime() < referenceTime.getTime()) {
      year += 1;
      d = new Date(Date.UTC(year, mon, day, 9, 0, 0));
    }
    const ok = clampReturnDate(d, referenceTime);
    if (ok) return ok;
  }

  // 4) Japanese YYYY年M月D日 or M月D日
  const jpMatch = clean.match(/(?:(20\d{2})年)?(\d{1,2})月(\d{1,2})日/);
  if (jpMatch) {
    let year = jpMatch[1] ? Number(jpMatch[1]) : referenceTime.getUTCFullYear();
    const mon = Number(jpMatch[2]) - 1;
    const day = Number(jpMatch[3]);
    let d = new Date(Date.UTC(year, mon, day, 9, 0, 0));
    if (!jpMatch[1] && d.getTime() < referenceTime.getTime()) {
      d = new Date(Date.UTC(year + 1, mon, day, 9, 0, 0));
    }
    const ok = clampReturnDate(d, referenceTime);
    if (ok) return ok;
  }

  return null;
}

/**
 * Detects RFC Auto-Submitted / X-Autoreply / multilingual Out-of-Office messages
 * and resolves the return date (default +7 days when omitted).
 */
export function detectAutoOoo(
  msg: ParsedInboundMail,
  referenceTime?: Date,
): OooDetectionResult {
  const ref = referenceTime ?? new Date(msg.receivedAt);
  const autoSub = (msg.autoSubmitted ?? msg.headers["auto-submitted"] ?? "").trim().toLowerCase();
  const xAutoReply = (msg.headers["x-autoreply"] ?? msg.headers["x-autorespond"] ?? "").trim().toLowerCase();
  const xSuppress = (msg.headers["x-auto-response-suppress"] ?? "").trim().toLowerCase();
  const precedence = (msg.headers["precedence"] ?? "").trim().toLowerCase();

  let reason = "";
  if (autoSub && autoSub !== "no" && (autoSub.includes("auto-replied") || autoSub.includes("auto-generated") || autoSub.includes("auto-notified"))) {
    reason = `RFC Auto-Submitted: ${autoSub}`;
  } else if (xAutoReply === "yes" || xAutoReply === "true") {
    reason = `Header X-Autoreply: ${xAutoReply}`;
  } else if (precedence === "auto_reply" || precedence === "autoreply") {
    reason = `Header Precedence: ${precedence}`;
  } else if (xSuppress.includes("oof") || xSuppress.includes("autoreply")) {
    reason = `Header X-Auto-Response-Suppress: ${xSuppress}`;
  }

  if (!reason) {
    const combined = `${msg.subject}\n${msg.cleanReplyText}`;
    for (const pat of OOO_SUBJECT_OR_BODY_PATTERNS) {
      const m = combined.match(pat);
      if (m) {
        reason = `Multilingual OOO pattern matched: "${m[0]}"`;
        break;
      }
    }
  }

  if (!reason) {
    return { isAutoOoo: false, usedDefaultOffset: false };
  }

  const extracted = extractOooReturnDate(`${msg.subject}\n${msg.cleanReplyText}`, ref);
  const returnDate = extracted ?? new Date(ref.getTime() + 7 * 86_400_000);

  return {
    isAutoOoo: true,
    reason,
    returnDateIso: returnDate.toISOString(),
    usedDefaultOffset: !extracted,
  };
}
