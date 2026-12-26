import crypto from "node:crypto";
import zlib from "node:zlib";
import {
  ExhibitorEntrySchema,
  ExhibitorScrapeResultSchema,
  normalizeRootDomain,
  type ExhibitorEntry,
  type ExhibitorScrapeMode,
  type ExhibitorScrapeResult,
} from "@fta/shared";
import type { ProviderService } from "@fta/core";
import { isNoiseDomain } from "@fta/hunter-engine";
import { ExpoDomainResolver, isPublicWebmailDomain } from "./domain-resolver.js";
import { inferCountryAndLanguage, normalizeWebsiteUrl } from "./post-validator.js";
import type { ExhibitorCloudAgentHook } from "./types.js";

const DEFAULT_MAX_EXHIBITORS = 100; // Hard cap per VDGS9D6Q §2.2
const DEFAULT_MAX_PAGES = 5;
const MAX_TINYAGENT_STEPS = 5; // Hard cap per VDGS9D6Q §2.2

const COUNTRY_NAME_TO_CODE: Record<string, string> = {
  germany: "DE", deutschland: "DE", 德国: "DE",
  austria: "AT", österreich: "AT", oesterreich: "AT", 奥地利: "AT",
  switzerland: "CH", schweiz: "CH", suisse: "CH", 瑞士: "CH",
  france: "FR", frankreich: "FR", 法国: "FR",
  "united kingdom": "GB", uk: "GB", britain: "GB", england: "GB", 英国: "GB",
  "united states": "US", usa: "US", america: "US", 美国: "US",
  canada: "CA", 加拿大: "CA",
  italy: "IT", italia: "IT", italien: "IT", 意大利: "IT",
  spain: "ES", españa: "ES", espana: "ES", spanien: "ES", 西班牙: "ES",
  netherlands: "NL", holland: "NL", niederlande: "NL", 荷兰: "NL",
  belgium: "BE", belgien: "BE", belgique: "BE", 比利时: "BE",
  poland: "PL", polen: "PL", polska: "PL", 波兰: "PL",
  sweden: "SE", schweden: "SE", 瑞典: "SE",
  denmark: "DK", dänemark: "DK", 丹麦: "DK",
  japan: "JP", 日本: "JP",
  korea: "KR", "south korea": "KR", 韩国: "KR",
  china: "CN", 中国: "CN",
  uae: "AE", "united arab emirates": "AE", dubai: "AE", 阿联酋: "AE",
  "saudi arabia": "SA", 沙特: "SA",
  turkey: "TR", türkiye: "TR", 土耳其: "TR",
  india: "IN", 印度: "IN",
  mexico: "MX", méxico: "MX", 墨西哥: "MX",
  brazil: "BR", brasil: "BR", 巴西: "BR",
  australia: "AU", 澳大利亚: "AU",
  singapore: "SG", 新加坡: "SG",
  czechia: "CZ", "czech republic": "CZ", 捷克: "CZ",
};

function mapCountryNameToCode(raw?: string, website?: string): string {
  if (raw) {
    const trimmed = raw.trim();
    if (/^[A-Za-z]{2}$/.test(trimmed)) {
      const up = trimmed.toUpperCase();
      return up === "UK" ? "GB" : up;
    }
    const low = trimmed.toLowerCase();
    for (const [k, v] of Object.entries(COUNTRY_NAME_TO_CODE)) {
      if (low === k || low.includes(k)) return v;
    }
  }
  return inferCountryAndLanguage({ website }).countryCode;
}

function decodeHtmlText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/\s+/g, " ")
    .trim();
}

function pickExternalWebsite(urls: string[], directoryRootDomain: string | null): string | undefined {
  for (const raw of urls) {
    const cleaned = normalizeWebsiteUrl(raw);
    if (!cleaned) continue;
    const root = normalizeRootDomain(cleaned);
    if (!root) continue;
    if (directoryRootDomain && root === directoryRootDomain) continue;
    if (isNoiseDomain(root) || isPublicWebmailDomain(root)) continue;
    return cleaned;
  }
  return undefined;
}

interface RawExhibitorCandidate {
  companyName: string;
  boothNo?: string;
  country?: string;
  category?: string;
  websiteUrl?: string;
  email?: string;
  contactName?: string;
  phone?: string;
  description?: string;
  sourceUrl?: string;
}

// ==================== Tier 1A: JSON-LD Extraction ====================

function extractFromJsonLd(html: string, sourceUrl: string, dirRoot: string | null): RawExhibitorCandidate[] {
  const out: RawExhibitorCandidate[] = [];
  const scriptRe = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;

  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    const rawType = String(obj["@type"] ?? "").toLowerCase();

    if (rawType.includes("itemlist") && Array.isArray(obj.itemListElement)) {
      for (const el of obj.itemListElement) {
        if (el && typeof el === "object" && "item" in (el as Record<string, unknown>)) {
          visit((el as Record<string, unknown>).item);
        } else {
          visit(el);
        }
      }
      return;
    }

    if (rawType.includes("event")) {
      if (obj.performer) visit(obj.performer);
      if (obj.sponsor) visit(obj.sponsor);
      if (obj.organizer) visit(obj.organizer);
      if (obj.subEvent) visit(obj.subEvent);
      return;
    }

    if (
      rawType.includes("organization") ||
      rawType.includes("corporation") ||
      rawType.includes("localbusiness") ||
      (typeof obj.name === "string" && (typeof obj.url === "string" || typeof obj.sameAs === "string"))
    ) {
      const name = typeof obj.name === "string" ? obj.name.trim() : "";
      if (name.length >= 2) {
        const urls: string[] = [];
        if (typeof obj.url === "string") urls.push(obj.url);
        if (typeof obj.sameAs === "string") urls.push(obj.sameAs);
        if (Array.isArray(obj.sameAs)) {
          for (const u of obj.sameAs) if (typeof u === "string") urls.push(u);
        }
        const address = obj.address as Record<string, unknown> | undefined;
        const country =
          typeof address?.addressCountry === "string"
            ? address.addressCountry
            : typeof obj.country === "string"
              ? obj.country
              : undefined;
        const boothNo =
          typeof obj.identifier === "string"
            ? obj.identifier
            : typeof (obj.location as Record<string, unknown> | undefined)?.name === "string"
              ? String((obj.location as Record<string, unknown>).name)
              : undefined;
        out.push({
          companyName: name,
          boothNo,
          country,
          category: typeof obj.industry === "string" ? obj.industry : undefined,
          websiteUrl: pickExternalWebsite(urls, dirRoot),
          email: typeof obj.email === "string" ? obj.email.replace(/^mailto:/i, "") : undefined,
          description: typeof obj.description === "string" ? obj.description.slice(0, 240) : undefined,
          sourceUrl,
        });
      }
    }

    if (Array.isArray(obj["@graph"])) {
      visit(obj["@graph"]);
    }
  };

  while ((m = scriptRe.exec(html)) !== null) {
    try {
      const parsed = JSON.parse((m[1] ?? "").trim());
      visit(parsed);
    } catch {
      // ignore malformed JSON-LD blocks
    }
  }
  return out;
}

// ==================== Tier 1B: Embedded JSON / __NEXT_DATA__ Extraction ====================

function extractFromEmbeddedJson(html: string, sourceUrl: string, dirRoot: string | null): RawExhibitorCandidate[] {
  const out: RawExhibitorCandidate[] = [];
  const nextDataMatch = html.match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  const candidates: unknown[] = [];

  if (nextDataMatch?.[1]) {
    try {
      candidates.push(JSON.parse(nextDataMatch[1]));
    } catch {
      // ignore
    }
  }

  // Also check window.__EXHIBITORS__ or inline JSON arrays with exhibitor keys
  const inlineMatch = html.match(/(?:window\.__EXHIBITORS__|exhibitors\s*[:=])\s*(\[[\s\S]{30,120000}?\])\s*[;,]/i);
  if (inlineMatch?.[1]) {
    try {
      candidates.push(JSON.parse(inlineMatch[1]));
    } catch {
      // ignore
    }
  }

  const walk = (node: unknown, depth = 0) => {
    if (depth > 8 || !node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      // Check if array looks like exhibitor objects
      for (const el of node) {
        if (el && typeof el === "object" && !Array.isArray(el)) {
          const r = el as Record<string, unknown>;
          const name =
            (typeof r.companyName === "string" && r.companyName) ||
            (typeof r.exhibitorName === "string" && r.exhibitorName) ||
            (typeof r.company === "string" && r.company) ||
            (typeof r.name === "string" && (r.booth || r.boothNo || r.stand || r.hall || r.website || r.websiteUrl)
              ? r.name
              : "");
          if (name && name.trim().length >= 2) {
            const urlList = [r.websiteUrl, r.website, r.url, r.homepage].filter(
              (v): v is string => typeof v === "string",
            );
            const hall = typeof r.hall === "string" ? r.hall : "";
            const stand =
              (typeof r.boothNo === "string" && r.boothNo) ||
              (typeof r.booth === "string" && r.booth) ||
              (typeof r.stand === "string" && r.stand) ||
              "";
            const boothNo = [hall, stand].filter(Boolean).join(" ").trim() || undefined;
            out.push({
              companyName: name.trim(),
              boothNo,
              country: typeof r.country === "string" ? r.country : undefined,
              category:
                (typeof r.category === "string" && r.category) ||
                (typeof r.productCategory === "string" && r.productCategory) ||
                undefined,
              websiteUrl: pickExternalWebsite(urlList, dirRoot),
              email: typeof r.email === "string" ? r.email : undefined,
              description: typeof r.description === "string" ? r.description.slice(0, 240) : undefined,
              sourceUrl,
            });
            continue;
          }
        }
        walk(el, depth + 1);
      }
      return;
    }
    for (const val of Object.values(node as Record<string, unknown>)) {
      walk(val, depth + 1);
    }
  };

  for (const c of candidates) walk(c);
  return out;
}

// ==================== Tier 1C: Structured HTML Table Extraction ====================

interface ColumnMap {
  company?: number;
  booth?: number;
  country?: number;
  category?: number;
  website?: number;
  email?: number;
  contact?: number;
  phone?: number;
  description?: number;
}

function mapHeadersToColumns(headers: string[]): ColumnMap {
  const map: ColumnMap = {};
  headers.forEach((raw, idx) => {
    const h = raw.toLowerCase().trim();
    if (!h) return;
    if (
      map.company === undefined &&
      /(company|exhibitor|aussteller|exposant|firm|enterprise|organization|buyer|consignee|公司|企业|展商|参展商|名称)/i.test(h)
    ) {
      map.company = idx;
    } else if (
      map.booth === undefined &&
      /(booth|stand|hall|halle|pavilion|展位|馆号|摊位)/i.test(h)
    ) {
      map.booth = idx;
    } else if (
      map.country === undefined &&
      /(country|land|nation|region|国家|地区)/i.test(h)
    ) {
      map.country = idx;
    } else if (
      map.category === undefined &&
      /(category|product|sector|industry|segment|branch|品类|产品|行业|主营)/i.test(h)
    ) {
      map.category = idx;
    } else if (
      map.website === undefined &&
      /(website|web|url|homepage|domain|site|官网|网址|域名)/i.test(h)
    ) {
      map.website = idx;
    } else if (
      map.email === undefined &&
      /(e-?mail|mail|邮箱)/i.test(h)
    ) {
      map.email = idx;
    } else if (
      map.contact === undefined &&
      /(contact|person|name|rep|联系人|姓名)/i.test(h)
    ) {
      map.contact = idx;
    } else if (
      map.phone === undefined &&
      /(phone|tel|mobile|whatsapp|电话|手机)/i.test(h)
    ) {
      map.phone = idx;
    } else if (
      map.description === undefined &&
      /(desc|profile|about|note|简介|备注)/i.test(h)
    ) {
      map.description = idx;
    }
  });
  return map;
}

function extractFromHtmlTables(html: string, sourceUrl: string, dirRoot: string | null): RawExhibitorCandidate[] {
  const out: RawExhibitorCandidate[] = [];
  const tableRe = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let tm: RegExpExecArray | null;

  while ((tm = tableRe.exec(html)) !== null) {
    const tableHtml = tm[1] ?? "";
    const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    const rows: Array<{ cells: string[]; rawCells: string[] }> = [];
    let rm: RegExpExecArray | null;
    while ((rm = rowRe.exec(tableHtml)) !== null) {
      const cellRe = /<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi;
      const cells: string[] = [];
      const rawCells: string[] = [];
      let cm: RegExpExecArray | null;
      while ((cm = cellRe.exec(rm[1] ?? "")) !== null) {
        rawCells.push(cm[1] ?? "");
        cells.push(decodeHtmlText(cm[1] ?? ""));
      }
      if (cells.length > 0) rows.push({ cells, rawCells });
    }
    if (rows.length < 2) continue;

    const headerRow = rows[0];
    if (!headerRow) continue;
    const colMap = mapHeadersToColumns(headerRow.cells);
    if (colMap.company === undefined) continue;

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!row) continue;
      const companyName = (row.cells[colMap.company] ?? "").trim();
      if (companyName.length < 2) continue;

      // Check both text and <a href="..."> in website & company cells
      const hrefs: string[] = [];
      for (const rawCell of row.rawCells) {
        const hrefMatches = rawCell.matchAll(/href=["']([^"']+)["']/gi);
        for (const hm of hrefMatches) {
          if (hm[1] && /^https?:\/\//i.test(hm[1])) hrefs.push(hm[1]);
        }
      }
      const webCell = colMap.website !== undefined ? row.cells[colMap.website] : undefined;
      if (webCell) {
        hrefs.unshift(webCell);
      }

      const emailCell = colMap.email !== undefined ? row.cells[colMap.email] : undefined;
      const mailtoMatch = row.rawCells.join(" ").match(/mailto:([^\s"'?<>]+)/i);

      out.push({
        companyName,
        boothNo: colMap.booth !== undefined ? row.cells[colMap.booth] || undefined : undefined,
        country: colMap.country !== undefined ? row.cells[colMap.country] || undefined : undefined,
        category: colMap.category !== undefined ? row.cells[colMap.category] || undefined : undefined,
        websiteUrl: pickExternalWebsite(hrefs, dirRoot),
        email: emailCell || mailtoMatch?.[1],
        contactName: colMap.contact !== undefined ? row.cells[colMap.contact] || undefined : undefined,
        phone: colMap.phone !== undefined ? row.cells[colMap.phone] || undefined : undefined,
        description: colMap.description !== undefined ? row.cells[colMap.description] || undefined : undefined,
        sourceUrl,
      });
    }
  }
  return out;
}

// ==================== Tier 1D: Repeated HTML Exhibitor Cards ====================

function extractFromHtmlCards(html: string, sourceUrl: string, dirRoot: string | null): RawExhibitorCandidate[] {
  const out: RawExhibitorCandidate[] = [];
  const blockRe =
    /<(article|li|div)\b[^>]*class=["'][^"']*(?:exhibitor|aussteller|company|vendor|card|listing|directory-item|result-item)[^"']*["'][^>]*>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;

  while ((m = blockRe.exec(html)) !== null) {
    const chunk = m[2] ?? "";
    if (chunk.length > 8000 || chunk.length < 25) continue;

    // Extract heading/company name
    const headingMatch =
      chunk.match(/<h[1-5][^>]*>([\s\S]*?)<\/h[1-5]>/i) ||
      chunk.match(/<(?:strong|span|a)[^>]*class=["'][^"']*(?:name|title|company)[^"']*["'][^>]*>([\s\S]*?)<\/(?:strong|span|a)>/i);
    const companyName = headingMatch?.[1] ? decodeHtmlText(headingMatch[1]) : "";
    if (companyName.length < 2 || companyName.length > 140) continue;
    if (
      /^(?:exhibitor(?:s)?\s+(?:catalog(?:ue)?|list|directory)|katalog\s+wystawc|filter|search|sponsors?)(?:\s+\d{4})?$/i.test(
        companyName,
      )
    ) {
      continue;
    }

    const plainText = decodeHtmlText(chunk);
    const shortParaBooth = chunk.match(/<p[^>]*>\s*([A-Z]\d[\w.\s-]{1,10}|[A-Z]\s+[a-z0-9]{2,6})\s*<\/p>/i);
    const boothMatch =
      plainText.match(
        /(?:Hall|Halle|Pavilion|Booth|Stand|展位)\s*[:#-]?\s*[A-Z0-9][A-Z0-9./\s-]{0,18}/i,
      ) || shortParaBooth;
    const countryMatch = chunk.match(
      /<[^>]*class=["'][^"']*(?:country|nation|land|location)[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i,
    );
    const categoryMatch = chunk.match(
      /<[^>]*class=["'][^"']*(?:category|sector|product|tag|industry)[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i,
    );

    const hrefs: string[] = [];
    for (const hm of chunk.matchAll(/href=["']([^"']+)["']/gi)) {
      if (hm[1] && /^https?:\/\//i.test(hm[1])) hrefs.push(hm[1]);
    }
    const emailMatch = chunk.match(/mailto:([^\s"'?<>]+)/i) || plainText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);

    out.push({
      companyName,
      boothNo: boothMatch ? decodeHtmlText(boothMatch[1] ?? boothMatch[0]).trim() : undefined,
      country: countryMatch?.[1] ? decodeHtmlText(countryMatch[1]) : undefined,
      category: categoryMatch?.[1] ? decodeHtmlText(categoryMatch[1]) : undefined,
      websiteUrl: pickExternalWebsite(hrefs, dirRoot),
      email: emailMatch ? (emailMatch[1] ?? emailMatch[0]) : undefined,
      sourceUrl,
    });
  }
  return out;
}

function sniffNextPageUrl(html: string, currentUrl: string): string | null {
  const relNext =
    html.match(/<link[^>]+rel=["']next["'][^>]+href=["']([^"']+)["']/i) ||
    html.match(/<a[^>]+rel=["']next["'][^>]+href=["']([^"']+)["']/i) ||
    html.match(/<a[^>]+href=["']([^"']+)["'][^>]*>\s*(?:Next|Weiter|Suivant|下一页|»|›)\s*<\/a>/i);
  if (!relNext?.[1]) return null;
  try {
    return new URL(relNext[1].replace(/&amp;/g, "&"), currentUrl).toString();
  } catch {
    return null;
  }
}

function looksLikeSpaShell(html: string): boolean {
  const stripped = decodeHtmlText(
    html.replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, " "),
  );
  if (stripped.length < 350 && /__next|id=["'](?:root|app)["']|ng-version|enable javascript/i.test(html)) {
    return true;
  }
  return false;
}

// ==================== Tier 3: Pure-TS CSV & OOXML (.xlsx) Parser ====================

function decodeTextBuffer(buf: Buffer): string {
  // UTF-8 BOM check
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString("utf8");
  }
  const utf8 = buf.toString("utf8");
  // If replacement character ratio is high, decode as GB18030 (Chinese Windows Excel CSV export)
  const replacementCount = (utf8.match(/\uFFFD/g) ?? []).length;
  if (replacementCount > 2) {
    try {
      return new TextDecoder("gb18030").decode(buf);
    } catch {
      return utf8;
    }
  }
  return utf8;
}

export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  // Detect delimiter from first line (comma vs semicolon vs tab)
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const delim =
    (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0)
      ? ";"
      : (firstLine.match(/\t/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0)
        ? "\t"
        : ",";

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows;
}

/**
 * Pure-TS ZIP entry reader (supports stored method=0 & deflate method=8) for OOXML .xlsx workbooks.
 * Zero external vulnerable xlsx package dependencies.
 */
function readZipEntries(buf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid .xlsx ZIP archive: EOCD signature not found.");
  }

  const cdCount = buf.readUInt16LE(eocdOffset + 10);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);

  for (let i = 0; i < cdCount; i++) {
    if (cdOffset + 46 > buf.length || buf.readUInt32LE(cdOffset) !== 0x02014b50) break;
    const method = buf.readUInt16LE(cdOffset + 10);
    const compSize = buf.readUInt32LE(cdOffset + 20);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buf.readUInt32LE(cdOffset + 42);
    const fileName = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString("utf8");
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      continue;
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressed = buf.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      entries.set(fileName, compressed);
    } else if (method === 8) {
      entries.set(fileName, zlib.inflateRawSync(compressed));
    }
  }

  return entries;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/\d+/g, "").toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, col - 1);
}

export function parseXlsxRows(buf: Buffer): string[][] {
  const files = readZipEntries(buf);

  // Parse sharedStrings.xml if present
  const sharedStrings: string[] = [];
  const ssBuf = files.get("xl/sharedStrings.xml");
  if (ssBuf) {
    const ssXml = ssBuf.toString("utf8");
    for (const si of ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      const siBody = si[1] ?? "";
      const parts: string[] = [];
      for (const t of siBody.matchAll(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g)) {
        parts.push(decodeXmlEntities(t[1] ?? ""));
      }
      sharedStrings.push(parts.join(""));
    }
  }

  // Pick first worksheet
  const sheetKey =
    files.has("xl/worksheets/sheet1.xml")
      ? "xl/worksheets/sheet1.xml"
      : Array.from(files.keys())
          .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
          .sort()[0];
  if (!sheetKey) {
    throw new Error("No worksheet found inside .xlsx archive.");
  }

  const sheetXml = files.get(sheetKey)!.toString("utf8");
  const rows: string[][] = [];

  for (const rm of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const rowCells: string[] = [];
    const rowBody = rm[1] ?? "";
    for (const cm of rowBody.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = cm[1] ?? "";
      const body = cm[2] ?? "";
      const refMatch = attrs.match(/\br=["']([A-Z]+\d+)["']/i);
      const typeMatch = attrs.match(/\bt=["']([^"']+)["']/i);
      const colIdx = refMatch?.[1] ? colRefToIndex(refMatch[1]) : rowCells.length;
      const cellType = typeMatch?.[1] ?? "";

      let val = "";
      if (cellType === "s") {
        const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
        const idx = vMatch?.[1] ? Number(vMatch[1].trim()) : -1;
        val = idx >= 0 && idx < sharedStrings.length ? (sharedStrings[idx] ?? "") : "";
      } else if (cellType === "inlineStr") {
        const parts: string[] = [];
        for (const t of body.matchAll(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g)) {
          parts.push(decodeXmlEntities(t[1] ?? ""));
        }
        val = parts.join("");
      } else {
        const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
        val = vMatch?.[1] ? decodeXmlEntities(vMatch[1].trim()) : "";
      }

      while (rowCells.length < colIdx) rowCells.push("");
      rowCells[colIdx] = val.trim();
    }
    if (rowCells.some((c) => c.length > 0)) {
      rows.push(rowCells);
    }
  }

  return rows;
}

// ==================== Universal Exhibitor Directory Scraper ====================

export interface ExhibitorScraperOptions {
  providers?: ProviderService;
  domainResolver: ExpoDomainResolver;
  fetchFn?: typeof fetch;
  cloudAgentHook?: ExhibitorCloudAgentHook;
}

/**
 * Universal Trade Show Exhibitor Directory Scraper (PDF #3 VDGS9D6Q §2.2):
 * - Tier 1: Lightweight Direct Layer (JSON-LD -> Embedded JSON/API -> HTML Table -> Repeated HTML Cards + pagination)
 * - Tier 2: On-Demand TinyFish TinyAgent Cloud Escalation (hard cap: 5 steps, <=100 exhibitors)
 * - Tier 3: Committee Excel (.xlsx) / CSV upload parser (UTF-8 BOM + GB18030 auto-detection)
 * - Automatic 2-level website domain completion for exhibitors missing printed URLs
 */
export class ExhibitorDirectoryScraper {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: ExhibitorScraperOptions) {
    this.fetchImpl = options.fetchFn ?? fetch;
  }

  async scrapeFromUrl(params: {
    url: string;
    expoName: string;
    maxExhibitors?: number;
    maxPages?: number;
    signal?: AbortSignal;
  }): Promise<ExhibitorScrapeResult> {
    const startedAt = Date.now();
    const maxExhibitors = Math.min(DEFAULT_MAX_EXHIBITORS, Math.max(1, params.maxExhibitors ?? DEFAULT_MAX_EXHIBITORS));
    const maxPages = Math.min(8, Math.max(1, params.maxPages ?? DEFAULT_MAX_PAGES));
    const dirRoot = normalizeRootDomain(params.url);
    const warnings: string[] = [];

    let scrapeMode: ExhibitorScrapeMode = "direct_html_cards";
    let escalatedToCloudAgent = false;
    let pagesScanned = 0;
    const rawCollected: RawExhibitorCandidate[] = [];
    const visitedUrls = new Set<string>();
    let currentUrl: string | null = params.url;
    let spaDetected = false;

    while (currentUrl && pagesScanned < maxPages && rawCollected.length < maxExhibitors) {
      if (params.signal?.aborted) break;
      if (visitedUrls.has(currentUrl)) break;
      visitedUrls.add(currentUrl);
      pagesScanned += 1;

      const fetched = await this.fetchUrlText(currentUrl, params.signal);
      if (!fetched.ok) {
        warnings.push(`直取页面失败 (${currentUrl}): ${fetched.error}`);
        break;
      }

      // Direct JSON API URL response
      if (fetched.contentType.includes("application/json")) {
        scrapeMode = "direct_json_api";
        try {
          const json = JSON.parse(fetched.text);
          const wrapped = `<script id="__NEXT_DATA__">${JSON.stringify(json)}</script>`;
          rawCollected.push(...extractFromEmbeddedJson(wrapped, currentUrl, dirRoot));
        } catch {
          warnings.push(`JSON 响应解析失败 (${currentUrl})`);
        }
        break;
      }

      const html = fetched.text;
      if (looksLikeSpaShell(html)) {
        spaDetected = true;
      }

      const jsonLd = extractFromJsonLd(html, currentUrl, dirRoot);
      const embedded = extractFromEmbeddedJson(html, currentUrl, dirRoot);
      const tables = extractFromHtmlTables(html, currentUrl, dirRoot);
      const cards = extractFromHtmlCards(html, currentUrl, dirRoot);

      // Select highest-yield structured layer on page 1
      const rankedLayers: Array<{ mode: ExhibitorScrapeMode; items: RawExhibitorCandidate[] }> = [
        { mode: "direct_jsonld" as const, items: jsonLd },
        { mode: "direct_json_api" as const, items: embedded },
        { mode: "direct_html_table" as const, items: tables },
        { mode: "direct_html_cards" as const, items: cards },
      ];
      rankedLayers.sort((a, b) => b.items.length - a.items.length);

      const topLayer = rankedLayers[0];
      if (topLayer && topLayer.items.length > 0) {
        if (pagesScanned === 1) scrapeMode = topLayer.mode;
        rawCollected.push(...topLayer.items);
      }

      // Sniff next pagination link
      currentUrl = sniffNextPageUrl(html, currentUrl);
    }

    // Tier 2: Escalate to TinyFish TinyAgent if SPA shell detected or direct yield < 3
    if ((spaDetected || rawCollected.length < 3) && !params.signal?.aborted) {
      const cloudItems = await this.escalateToCloudAgent({
        url: params.url,
        expoName: params.expoName,
        maxExhibitors,
        signal: params.signal,
      });
      if (cloudItems.length > rawCollected.length) {
        rawCollected.length = 0;
        rawCollected.push(...cloudItems);
        scrapeMode = "cloud_tinyagent";
        escalatedToCloudAgent = true;
      } else if (rawCollected.length === 0) {
        warnings.push("轻量直取与云端代理均未提取到展商条目（可导出组委会 Excel/CSV 上传）");
      }
    }

    const exhibitors = await this.finalizeExhibitors(rawCollected, maxExhibitors, params.signal);
    const resolvedDomainCount = exhibitors.filter((e) => Boolean(e.matchedRootDomain)).length;

    return ExhibitorScrapeResultSchema.parse({
      expoName: params.expoName,
      sourceUrl: params.url,
      scrapeMode,
      escalatedToCloudAgent,
      pagesScanned,
      totalExtracted: exhibitors.length,
      resolvedDomainCount,
      exhibitors,
      warnings,
      elapsedMs: Date.now() - startedAt,
    });
  }

  async parseFromFile(params: {
    fileName: string;
    buffer: Buffer;
    expoName: string;
    maxExhibitors?: number;
    signal?: AbortSignal;
  }): Promise<ExhibitorScrapeResult> {
    const startedAt = Date.now();
    const maxExhibitors = Math.min(DEFAULT_MAX_EXHIBITORS, Math.max(1, params.maxExhibitors ?? DEFAULT_MAX_EXHIBITORS));
    const isXlsx =
      params.fileName.toLowerCase().endsWith(".xlsx") ||
      (params.buffer.length >= 4 && params.buffer[0] === 0x50 && params.buffer[1] === 0x4b);

    const rows = isXlsx
      ? parseXlsxRows(params.buffer)
      : parseCsvRows(decodeTextBuffer(params.buffer));

    const warnings: string[] = [];
    if (rows.length < 2) {
      warnings.push("上传文件缺少有效数据行（至少需要 1 行表头 + 1 行展商记录）");
      return ExhibitorScrapeResultSchema.parse({
        expoName: params.expoName,
        sourceFileName: params.fileName,
        scrapeMode: isXlsx ? "excel_upload" : "csv_upload",
        escalatedToCloudAgent: false,
        pagesScanned: 1,
        totalExtracted: 0,
        resolvedDomainCount: 0,
        exhibitors: [],
        warnings,
        elapsedMs: Date.now() - startedAt,
      });
    }

    let colMap = mapHeadersToColumns(rows[0] ?? []);
    // Fallback if first column wasn't labeled clearly
    if (colMap.company === undefined) {
      colMap = { ...colMap, company: 0 };
      warnings.push("未匹配到标准公司名列头，默认使用第 1 列作为公司名称");
    }

    const rawCollected: RawExhibitorCandidate[] = [];
    for (let i = 1; i < rows.length && rawCollected.length < maxExhibitors; i++) {
      const r = rows[i];
      if (!r) continue;
      const companyName = (r[colMap.company!] ?? "").trim();
      if (companyName.length < 2) continue;

      const rawWeb = colMap.website !== undefined ? r[colMap.website] : undefined;
      rawCollected.push({
        companyName,
        boothNo: colMap.booth !== undefined ? r[colMap.booth] || undefined : undefined,
        country: colMap.country !== undefined ? r[colMap.country] || undefined : undefined,
        category: colMap.category !== undefined ? r[colMap.category] || undefined : undefined,
        websiteUrl: normalizeWebsiteUrl(rawWeb),
        email: colMap.email !== undefined ? r[colMap.email] || undefined : undefined,
        contactName: colMap.contact !== undefined ? r[colMap.contact] || undefined : undefined,
        phone: colMap.phone !== undefined ? r[colMap.phone] || undefined : undefined,
        description: colMap.description !== undefined ? r[colMap.description] || undefined : undefined,
      });
    }

    const exhibitors = await this.finalizeExhibitors(rawCollected, maxExhibitors, params.signal);
    const resolvedDomainCount = exhibitors.filter((e) => Boolean(e.matchedRootDomain)).length;

    return ExhibitorScrapeResultSchema.parse({
      expoName: params.expoName,
      sourceFileName: params.fileName,
      scrapeMode: isXlsx ? "excel_upload" : "csv_upload",
      escalatedToCloudAgent: false,
      pagesScanned: 1,
      totalExtracted: exhibitors.length,
      resolvedDomainCount,
      exhibitors,
      warnings,
      elapsedMs: Date.now() - startedAt,
    });
  }

  private async finalizeExhibitors(
    rawList: RawExhibitorCandidate[],
    maxExhibitors: number,
    signal?: AbortSignal,
  ): Promise<ExhibitorEntry[]> {
    const dedup = new Map<string, RawExhibitorCandidate>();
    for (const item of rawList) {
      const key = item.companyName.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, "");
      if (!key) continue;
      const prev = dedup.get(key);
      if (!prev) {
        dedup.set(key, item);
      } else {
        dedup.set(key, {
          ...prev,
          boothNo: prev.boothNo || item.boothNo,
          country: prev.country || item.country,
          category: prev.category || item.category,
          websiteUrl: prev.websiteUrl || item.websiteUrl,
          email: prev.email || item.email,
          contactName: prev.contactName || item.contactName,
          phone: prev.phone || item.phone,
          description: prev.description || item.description,
        });
      }
      if (dedup.size >= maxExhibitors) break;
    }

    const entries: ExhibitorEntry[] = [];
    for (const item of dedup.values()) {
      if (signal?.aborted) break;
      const countryCode = mapCountryNameToCode(item.country, item.websiteUrl);
      const resolved = await this.options.domainResolver.resolve({
        website: item.websiteUrl,
        email: item.email,
        companyName: item.companyName,
        countryCode,
        signal,
      });

      entries.push(
        ExhibitorEntrySchema.parse({
          id: `exh_${crypto.randomBytes(5).toString("hex")}`,
          companyName: item.companyName,
          boothNo: item.boothNo,
          country: item.country,
          countryCode,
          category: item.category,
          websiteUrl: resolved.websiteUrl ?? item.websiteUrl,
          email: item.email,
          contactName: item.contactName,
          phone: item.phone,
          description: item.description,
          sourceUrl: item.sourceUrl,
          matchedRootDomain: resolved.rootDomain ?? undefined,
          domainResolution: resolved.method,
        }),
      );
    }
    return entries;
  }

  private async fetchUrlText(
    url: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; text: string; contentType: string } | { ok: false; error: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const res = await this.fetchImpl(url, {
        headers: {
          "user-agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
        },
        redirect: "follow",
        signal: controller.signal,
      });
      if (!res.ok) {
        return { ok: false, error: `HTTP ${res.status}` };
      }
      const text = await res.text();
      return { ok: true, text, contentType: res.headers.get("content-type") ?? "text/html" };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  private async escalateToCloudAgent(params: {
    url: string;
    expoName: string;
    maxExhibitors: number;
    signal?: AbortSignal;
  }): Promise<RawExhibitorCandidate[]> {
    if (this.options.cloudAgentHook) {
      try {
        const items = await this.options.cloudAgentHook({
          url: params.url,
          expoName: params.expoName,
          maxSteps: MAX_TINYAGENT_STEPS,
          maxExhibitors: params.maxExhibitors,
          signal: params.signal,
        });
        return items.slice(0, params.maxExhibitors).map((it) => ({
          ...it,
          sourceUrl: params.url,
        }));
      } catch {
        return [];
      }
    }

    if (!this.options.providers) return [];
    const config = await this.options.providers.getRawConfig();
    const apiKey =
      (await this.options.providers.vault.getSecret(config.cloudAgent.secretRef)) ||
      process.env.TINYFISH_API_KEY;
    if (!config.cloudAgent.enabled || !apiKey) return [];

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    const onAbort = () => controller.abort();
    params.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const endpoint = `${config.cloudAgent.baseUrl.replace(/\/+$/, "")}/v1/agent/run`;
      const res = await this.fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          url: params.url,
          goal: `Extract up to ${params.maxExhibitors} exhibitors from this trade show directory (${params.expoName}). Paginate or click Load More if needed (max ${MAX_TINYAGENT_STEPS} steps).`,
          max_steps: Math.min(MAX_TINYAGENT_STEPS, config.cloudAgent.maxStepsPerSite || MAX_TINYAGENT_STEPS),
          output_schema: {
            exhibitors: [
              {
                companyName: "string",
                boothNo: "string",
                country: "string",
                category: "string",
                websiteUrl: "string",
              },
            ],
          },
        }),
        signal: controller.signal,
      });
      if (!res.ok) return [];
      const data = (await res.json()) as {
        result?: { exhibitors?: RawExhibitorCandidate[] };
        exhibitors?: RawExhibitorCandidate[];
      };
      const list = data.result?.exhibitors ?? data.exhibitors ?? [];
      return list
        .filter((e) => typeof e.companyName === "string" && e.companyName.trim().length >= 2)
        .slice(0, params.maxExhibitors)
        .map((e) => ({ ...e, sourceUrl: params.url }));
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
      params.signal?.removeEventListener("abort", onAbort);
    }
  }
}
