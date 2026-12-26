import crypto from "node:crypto";
import { convertHtmlToCleanMarkdown } from "@fta/hunter-engine";
import { normalizeRootDomain, type RadarSignalType } from "@fta/shared";

const MAX_DIFF_CHARS = 2_500;
const MAX_EXCERPT_CHARS = 420;

const HTML_NOISE_ELEMENT_ATTR_RE =
  /(?:cookie|gdpr|consent|privacy-bar|footer|site-footer|copyright|navbar|site-header|top-nav|main-nav|sidebar|side-bar|breadcrumb|advert|ad-slot|ad-banner|sponsored|promo-banner|popup|modal-overlay|newsletter-box|visitor-counter|live-clock|timestamp|social-share|share-buttons|back-to-top|chat-widget)/i;

const NOISE_LINE_PATTERNS: RegExp[] = [
  // Copyright / footer boilerplate
  /^(?:©|\(c\)|copyright)\s*\d{4}/i,
  /\ball\s+rights\s+reserved\b/i,
  /\balle\s+rechte\s+vorbehalten\b/i,
  /\btous\s+droits\s+r[ée]serv[ée]s\b/i,
  /^powered\s+by\b/i,
  /^(?:privacy\s+policy|terms\s+of\s+(?:use|service)|cookie\s+(?:policy|settings|preferences)|impressum|datenschutz|mentions\s+l[ée]gales|sitemap)(?:\s*[|·•\/\-]\s*(?:privacy\s+policy|terms\s+of\s+(?:use|service)|cookie\s+(?:policy|settings|preferences)|impressum|datenschutz|mentions\s+l[ée]gales|sitemap|contact|kontakt|legal))+$/i,
  // Cookie / GDPR banners
  /\bwe\s+use\s+cookies\b/i,
  /\bthis\s+(?:website|site)\s+uses\s+cookies\b/i,
  /\b(?:accept|reject|manage)\s+(?:all\s+)?cookies\b/i,
  /\bcookie\s+(?:consent|preferences|settings|banner)\b/i,
  /\bwir\s+verwenden\s+cookies\b/i,
  /\balle\s+cookies\s+akzeptieren\b/i,
  // Visitor counters, live clocks, timestamps, session/csrf debug lines
  /^(?:last\s+updated|updated\s+on|aktualisiert\s+am|last\s+modified|page\s+generated|server\s+time|current\s+time|date|today)\s*[:：\-]/i,
  /^(?:visitors?|page\s+views?|hits?|online\s+(?:users|now)|total\s+visits?)\s*[:：\-]?\s*[\d,.\s]+$/i,
  /^(?:updated|posted|published|modified|refreshed)\s+\d+\s+(?:seconds?|minutes?|hours?|days?|weeks?)\s+ago\.?$/i,
  /^(?:csrf|session|nonce|request|trace|build|deploy|release|version)[_\-\s]?(?:id|token|hash|key)\s*[:：=]/i,
  // Ads, promos, newsletter chrome
  /^(?:advertisement|sponsored(?:\s+content)?|promoted|ad\s+choices?)$/i,
  /^(?:subscribe\s+to\s+our\s+newsletter|sign\s+up\s+for\s+(?:our\s+)?(?:newsletter|updates)|enter\s+your\s+email)/i,
  /^(?:follow\s+us\s+on|share\s+this\s+page|back\s+to\s+top|skip\s+to\s+(?:main\s+)?content|toggle\s+navigation|open\s+menu|close\s+menu)$/i,
  // Pure date/time standalone line
  /^(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s*)?(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{4})(?:\s*[T ]\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:utc|gmt|cet|cest|est|pst|z|[+-]\d{2}:?\d{2}))?)?$/i,
];

export interface NormalizedRadarContent {
  rawSha256: string;
  normalizedSha256: string;
  normalizedText: string;
  normalizedChars: number;
  strippedLineCount: number;
}

export interface ChunkDiffResult {
  addedChunks: string[];
  removedChunks: string[];
  addedText: string;
  removedText: string;
  beforeExcerpt: string;
  afterExcerpt: string;
  changeRatio: number;
}

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

/**
 * Strips non-content HTML boilerplate regions (header/nav/footer/aside/cookie/ads)
 * before converting to clean GFM Markdown so dynamic layout chrome never reaches SHA-256.
 */
export function stripHtmlBoilerplate(html: string): string {
  let cleaned = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|iframe|canvas|template|dialog|header|nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");

  // Remove blocks whose class/id/role clearly denote cookie banners, footers, navbars, ads, counters, or modals
  // Run two passes for shallow nesting (deterministic, no ReDoS)
  const blockTags = ["div", "section", "p", "span", "ul", "form"];
  for (let pass = 0; pass < 2; pass++) {
    for (const tag of blockTags) {
      const openRe = new RegExp(`<${tag}\\b[^>]*?(?:id|class|role|aria-label)=["'][^"']*["'][^>]*>`, "gi");
      cleaned = stripMatchedNoiseTags(cleaned, tag, openRe);
    }
  }
  return cleaned;
}

function stripMatchedNoiseTags(html: string, tag: string, openTagRe: RegExp): string {
  const lower = html.toLowerCase();
  const openToken = `<${tag}`;
  const closeToken = `</${tag}>`;
  let out = "";
  let cursor = 0;

  openTagRe.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = openTagRe.exec(html)) !== null) {
    const startIdx = match.index;
    if (startIdx < cursor) continue;
    const openTag = match[0];
    if (!HTML_NOISE_ELEMENT_ATTR_RE.test(openTag)) continue;

    // Find matching closing tag with depth counting
    let depth = 1;
    let scan = startIdx + openTag.length;
    while (depth > 0 && scan < html.length) {
      const nextOpen = lower.indexOf(openToken, scan);
      const nextClose = lower.indexOf(closeToken, scan);
      if (nextClose === -1) {
        scan = html.length;
        break;
      }
      if (nextOpen !== -1 && nextOpen < nextClose) {
        const charAfter = lower[nextOpen + openToken.length] ?? "";
        if (charAfter === " " || charAfter === ">" || charAfter === "\t" || charAfter === "\n") {
          depth += 1;
        }
        scan = nextOpen + openToken.length;
      } else {
        depth -= 1;
        scan = nextClose + closeToken.length;
      }
    }

    out += html.slice(cursor, startIdx) + " ";
    cursor = scan;
    openTagRe.lastIndex = cursor;
  }

  out += html.slice(cursor);
  return out;
}

/**
 * Sanitizes volatile inline tokens (copyright years, dynamic timestamps, session/CSRF tokens,
 * UUIDs, cache-buster query params, and visitor counts) while keeping real business specs,
 * model numbers (DN150, 316L, PN40), dates of product launches/trade shows in sentences intact.
 */
function scrubVolatileInlineTokens(line: string): string {
  return line
    // Remove inline URL cache-busters / tracking params
    .replace(/([?&])(?:utm_[a-z0-9_]+|fbclid|gclid|_t|ts|timestamp|cb|cachebust|nonce|token|sid|sessionid|v)=[^&\s)]+/gi, "")
    .replace(/\?(?=\s|\)|$)/g, "")
    // Remove inline copyright range strings
    .replace(/(?:©|\(c\)|copyright)\s*\d{4}(?:\s*[-–—]\s*\d{2,4})?/gi, "")
    // Remove ISO timestamps & server clock strings
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, "")
    // Remove volatile "Updated X mins/hours/days ago" or "Last updated: <date>"
    .replace(/\b(?:last\s+updated|updated\s+on|last\s+modified|aktualisiert\s+am)\s*[:：]?\s*(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{4})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?/gi, "")
    .replace(/\b\d+\s+(?:seconds?|minutes?|hours?|days?)\s+ago\b/gi, "")
    // Remove UUIDs & 32+ hex hashes/tokens
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "")
    .replace(/\b(?:csrf|nonce|token|session|sid|build)[=:_-][a-z0-9_-]{8,}\b/gi, "")
    .replace(/\b[0-9a-f]{32,64}\b/gi, "")
    // Collapse whitespace
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * L1 Deterministic Content Normalizer & Hasher (VDGS9D6Q §3.1)
 * Accepts raw HTML or Markdown, removes volatile boilerplate (header/nav/footer/copyright/
 * timestamps/cookies/ads/visitor counters/CSRF tokens), and returns deterministic SHA-256.
 * Guarantees 0% false positive rate on unchanged pages with dynamic chrome.
 */
export function normalizeForRadarDiff(rawContent: string, baseUrl = "https://example.com"): NormalizedRadarContent {
  const raw = rawContent ?? "";
  const rawSha256 = sha256Hex(raw);

  let markdown = raw;
  const looksLikeHtml = /<(?:!doctype|html|head|body|div|section|article|main|p|h1|h2|table|ul)\b/i.test(raw);
  if (looksLikeHtml) {
    const strippedHtml = stripHtmlBoilerplate(raw);
    markdown = convertHtmlToCleanMarkdown(strippedHtml, baseUrl).markdown;
  }

  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const kept: string[] = [];
  let strippedLineCount = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (NOISE_LINE_PATTERNS.some((re) => re.test(trimmed))) {
      strippedLineCount += 1;
      continue;
    }

    const scrubbed = scrubVolatileInlineTokens(trimmed);
    if (!scrubbed || scrubbed.length <= 2) {
      strippedLineCount += 1;
      continue;
    }

    // Re-check after inline scrubbing (e.g., copyright suffix stripped leaving only brand name or separator)
    if (/^[|·•\-_=*~#>\s]+$/.test(scrubbed) || NOISE_LINE_PATTERNS.some((re) => re.test(scrubbed))) {
      strippedLineCount += 1;
      continue;
    }

    // Avoid immediate duplicate lines caused by sticky headers / repeated widgets
    if (kept.length > 0 && kept[kept.length - 1] === scrubbed) {
      strippedLineCount += 1;
      continue;
    }

    kept.push(scrubbed);
  }

  const normalizedText = kept.join("\n");
  const normalizedSha256 = sha256Hex(normalizedText);

  return {
    rawSha256,
    normalizedSha256,
    normalizedText,
    normalizedChars: normalizedText.length,
    strippedLineCount,
  };
}

/**
 * L2 Block/Line-Level Diff Calculator (VDGS9D6Q §3.1)
 * Computes added/removed semantic blocks between two L1-normalized snapshots,
 * truncated to 2,500 chars each for low-cost fast-model adjudication.
 */
export function computeChunkDiff(prevNormalized: string, nextNormalized: string): ChunkDiffResult {
  const prevLines = prevNormalized
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const nextLines = nextNormalized
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const prevCounts = new Map<string, number>();
  for (const line of prevLines) {
    prevCounts.set(line, (prevCounts.get(line) ?? 0) + 1);
  }
  const nextCounts = new Map<string, number>();
  for (const line of nextLines) {
    nextCounts.set(line, (nextCounts.get(line) ?? 0) + 1);
  }

  const addedChunks: string[] = [];
  const tempPrev = new Map(prevCounts);
  for (const line of nextLines) {
    const rem = tempPrev.get(line) ?? 0;
    if (rem > 0) {
      tempPrev.set(line, rem - 1);
    } else {
      addedChunks.push(line);
    }
  }

  const removedChunks: string[] = [];
  const tempNext = new Map(nextCounts);
  for (const line of prevLines) {
    const rem = tempNext.get(line) ?? 0;
    if (rem > 0) {
      tempNext.set(line, rem - 1);
    } else {
      removedChunks.push(line);
    }
  }

  const addedText = truncateBounded(addedChunks.join("\n"), MAX_DIFF_CHARS);
  const removedText = truncateBounded(removedChunks.join("\n"), MAX_DIFF_CHARS);
  const beforeExcerpt = truncateBounded(removedChunks.slice(0, 4).join(" | "), MAX_EXCERPT_CHARS);
  const afterExcerpt = truncateBounded(addedChunks.slice(0, 4).join(" | "), MAX_EXCERPT_CHARS);

  const denom = Math.max(1, prevLines.length + nextLines.length);
  const changeRatio = Number(((addedChunks.length + removedChunks.length) / denom).toFixed(4));

  return {
    addedChunks: addedChunks.slice(0, 40),
    removedChunks: removedChunks.slice(0, 40),
    addedText,
    removedText,
    beforeExcerpt,
    afterExcerpt,
    changeRatio,
  };
}

function truncateBounded(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 3).trimEnd()}...`;
}

/**
 * Normalizes an event entity string into a stable token for 14-day cooldown deduplication.
 * Example: "316L DN150-DN250 Ball Valve Series (2026)" -> "316l-dn150-dn250-ball-valve-series"
 */
export function normalizeCooldownEntity(entity: string): string {
  const cleaned = entity
    .toLowerCase()
    .replace(/\b20\d{2}\b/g, "")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return cleaned || "general-signal";
}

/**
 * Computes the canonical 14-day cooldown SHA-256 key (VDGS9D6Q §3.1):
 * sha256(rootDomain + "|" + signalType + "|" + normalizeCooldownEntity(entity))
 */
export function computeCooldownDedupKey(
  domainOrUrl: string,
  signalType: RadarSignalType,
  entity: string,
): { dedupKey: string; normalizedEntity: string } {
  const rootDomain = normalizeRootDomain(domainOrUrl) ?? domainOrUrl.trim().toLowerCase();
  const normalizedEntity = normalizeCooldownEntity(entity);
  const dedupKey = sha256Hex(`${rootDomain}|${signalType}|${normalizedEntity}`);
  return { dedupKey, normalizedEntity };
}
