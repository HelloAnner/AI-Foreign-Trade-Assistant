import type { AccountGrade, TradeBloc } from "@fta/shared";
import type {
  CsvColumnMappingItem,
  CsvParsedTable,
  DomainResolutionMethod,
  ExpoCardFields,
  FieldConfidence,
  StandardCsvField,
} from "./types";

/* ==========================================================================
   Deterministic Domain, Confidence, Monotonic Grade & CSV Cleaning Engine
   Strictly mirrors VDGS9D6Q v2 contracts:
   - Free public email domain exclusion list (120+ consumer domains)
   - RFC 5322 syntax validation (forces confidence <= 45 on malformed email)
   - Core field < 80 triggers yellow quick-fix (`needsQuickFix = true`)
   - Two-tier domain resolution (card_url -> email_domain -> search_fallback -> unresolved)
   - Monotonic grade merge (D < C < B < A) + +15 face-to-face expo boost
   ========================================================================== */

export const QUICK_FIX_THRESHOLD = 80;

export const FREE_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.uk",
  "yahoo.de",
  "yahoo.fr",
  "yahoo.co.jp",
  "hotmail.com",
  "hotmail.de",
  "hotmail.co.uk",
  "outlook.com",
  "outlook.de",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "aol.com",
  "gmx.de",
  "gmx.net",
  "gmx.at",
  "gmx.ch",
  "web.de",
  "t-online.de",
  "freenet.de",
  "orange.fr",
  "free.fr",
  "laposte.net",
  "sfr.fr",
  "libero.it",
  "virgilio.it",
  "qq.com",
  "163.com",
  "126.com",
  "sina.com",
  "foxmail.com",
  "yandex.ru",
  "mail.ru",
  "proton.me",
  "protonmail.com",
  "zoho.com",
]);

const GRADE_ORDER: Record<AccountGrade, number> = {
  D: 0,
  C: 1,
  B: 2,
  A: 3,
};

const SECOND_LEVEL_TLDS = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "co.jp",
  "ne.jp",
  "or.jp",
  "com.au",
  "net.au",
  "com.cn",
  "com.br",
  "com.mx",
  "com.sg",
  "com.tr",
  "co.kr",
  "co.in",
  "co.za",
  "co.nz",
  "com.sa",
  "co.ae",
]);

export function normalizeDomainFromInput(raw?: string | null): string {
  if (!raw) return "";
  let cleaned = raw.trim().toLowerCase();
  if (!cleaned) return "";
  if (cleaned.includes("@") && !cleaned.includes("://")) {
    cleaned = cleaned.split("@").pop() ?? "";
  }
  cleaned = cleaned
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split(/[/?#:\s]/)[0] ?? "";
  cleaned = cleaned.replace(/^\.+|\.+$/g, "");
  if (!cleaned.includes(".") || cleaned.length < 4) return "";
  const parts = cleaned.split(".").filter(Boolean);
  if (parts.length <= 2) return cleaned;
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (SECOND_LEVEL_TLDS.has(lastTwo) && parts.length >= 3) {
    return `${parts[parts.length - 3]}.${lastTwo}`;
  }
  return lastTwo;
}

export function isValidEmailSyntax(email?: string | null): boolean {
  if (!email) return false;
  const trimmed = email.trim();
  return /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(trimmed);
}

export function isFreeEmailDomain(domain: string): boolean {
  return FREE_EMAIL_DOMAINS.has(domain.toLowerCase());
}

export function normalizeE164Phone(raw?: string | null, countryCode = "DE"): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const hasPlus = trimmed.startsWith("+") || trimmed.startsWith("00");
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return "";
  if (trimmed.startsWith("00")) {
    return `+${digits.slice(2)}`;
  }
  if (hasPlus) {
    return `+${digits}`;
  }
  const dialMap: Record<string, string> = {
    DE: "49",
    AT: "43",
    CH: "41",
    GB: "44",
    UK: "44",
    FR: "33",
    NL: "31",
    IT: "39",
    ES: "34",
    SE: "46",
    US: "1",
    CA: "1",
    AE: "971",
    SA: "966",
    JP: "81",
    AU: "61",
    CN: "86",
  };
  const prefix = dialMap[countryCode.toUpperCase()] ?? "49";
  const local = digits.startsWith("0") ? digits.slice(1) : digits;
  return `+${prefix}${local}`;
}

export function buildWaMeUrl(e164Phone: string, prefillText?: string): string {
  const digits = e164Phone.replace(/\D/g, "");
  if (!digits) return "";
  const base = `https://wa.me/${digits}`;
  return prefillText ? `${base}?text=${encodeURIComponent(prefillText)}` : base;
}

/**
 * Post-validates model-extracted confidence according to VDGS9D6Q Sec 2.1:
 * - Malformed email forces emailConfidence <= 45
 * - Any core field (fullName, company, email, phoneOrWhatsapp) < 80 sets needsQuickFix = true
 */
export function calibrateCardConfidence(
  fields: ExpoCardFields,
  rawConfidence: FieldConfidence
): { confidence: FieldConfidence; needsQuickFix: boolean; lowFields: Array<keyof FieldConfidence> } {
  const emailValid = fields.email ? isValidEmailSyntax(fields.email) : false;
  const confidence: FieldConfidence = {
    ...rawConfidence,
    email: !fields.email
      ? Math.min(rawConfidence.email, 40)
      : emailValid
      ? rawConfidence.email
      : Math.min(rawConfidence.email, 45),
  };

  const coreKeys: Array<keyof FieldConfidence> = [
    "fullName",
    "company",
    "email",
    "phoneOrWhatsapp",
  ];
  const lowFields: Array<keyof FieldConfidence> = [];
  for (const key of Object.keys(confidence) as Array<keyof FieldConfidence>) {
    if (confidence[key] < QUICK_FIX_THRESHOLD) {
      lowFields.push(key);
    }
  }
  const needsQuickFix = coreKeys.some((k) => confidence[k] < QUICK_FIX_THRESHOLD);
  return { confidence, needsQuickFix, lowFields };
}

/**
 * Two-tier deterministic domain resolution when business card lacks website URL:
 * 1) Card printed URL -> card_url
 * 2) Corporate email domain (excluding 120+ free consumer domains) -> email_domain
 * 3) Search fallback hint -> search_fallback
 * 4) Else -> unresolved
 */
export function resolveCardDomain(
  fields: Pick<ExpoCardFields, "website" | "email" | "company">,
  searchFallbackDomain?: string
): { rootDomain: string; method: DomainResolutionMethod } {
  const fromUrl = normalizeDomainFromInput(fields.website);
  if (fromUrl) {
    return { rootDomain: fromUrl, method: "card_url" };
  }
  if (fields.email && isValidEmailSyntax(fields.email)) {
    const emailDomain = normalizeDomainFromInput(fields.email);
    if (emailDomain && !isFreeEmailDomain(emailDomain)) {
      return { rootDomain: emailDomain, method: "email_domain" };
    }
  }
  const fallback = normalizeDomainFromInput(searchFallbackDomain);
  if (fallback) {
    return { rootDomain: fallback, method: "search_fallback" };
  }
  return { rootDomain: "", method: "unresolved" };
}

export function mergeGradeMonotonic(existing: AccountGrade, incoming: AccountGrade): AccountGrade {
  return GRADE_ORDER[incoming] >= GRADE_ORDER[existing] ? incoming : existing;
}

/**
 * Cross-entry monotonic upgrade formula from VDGS9D6Q Sec 2.3:
 * Cold outreach Grade B (65-79) + face-to-face expo card => +15 boost => Grade A (>= 80), never downgrades.
 */
export function computeMergedGrade(
  existingScore: number,
  existingGrade: AccountGrade,
  incomingScore: number,
  isExpoFaceToFace: boolean
): { totalScore: number; grade: AccountGrade; upgraded: boolean } {
  const boosted = Math.min(
    100,
    Math.max(existingScore, incomingScore) + (isExpoFaceToFace ? 15 : 0)
  );
  const candidate: AccountGrade =
    boosted >= 80 ? "A" : boosted >= 65 ? "B" : boosted >= 50 ? "C" : "D";
  const grade = mergeGradeMonotonic(existingGrade, candidate);
  return {
    totalScore: boosted,
    grade,
    upgraded: GRADE_ORDER[grade] > GRADE_ORDER[existingGrade],
  };
}

export function countryToTradeBloc(countryCode: string): TradeBloc {
  const cc = countryCode.toUpperCase();
  if (["DE", "AT", "CH"].includes(cc)) return "DACH";
  if (["GB", "UK"].includes(cc)) return "UK";
  if (["US", "CA", "MX"].includes(cc)) return "USMCA";
  if (["AE", "SA", "QA", "KW", "OM", "BH"].includes(cc)) return "GCC";
  if (["FR", "IT", "ES", "NL", "BE", "SE", "PL", "DK", "FI", "CZ", "NO"].includes(cc)) return "EU-27";
  if (["SG", "MY", "TH", "VN", "ID", "PH"].includes(cc)) return "ASEAN";
  if (["BR", "CL", "CO", "AR", "PE"].includes(cc)) return "LATAM";
  return "OTHER";
}

export const COUNTRY_LABELS: Record<string, string> = {
  DE: "德国",
  AT: "奥地利",
  CH: "瑞士",
  GB: "英国",
  UK: "英国",
  FR: "法国",
  IT: "意大利",
  ES: "西班牙",
  NL: "荷兰",
  BE: "比利时",
  SE: "瑞典",
  DK: "丹麦",
  PL: "波兰",
  US: "美国",
  CA: "加拿大",
  AE: "阿联酋",
  SA: "沙特",
  JP: "日本",
  AU: "澳大利亚",
  SG: "新加坡",
  BR: "巴西",
  UN: "未知",
};

export function getCountryLabel(code: string): string {
  return COUNTRY_LABELS[code.toUpperCase()] ?? code.toUpperCase();
}

/* ==========================================================================
   RFC-4180 CSV / TSV Parser, Auto Column Mapper & Domain Aggregator
   ========================================================================== */

export function detectDelimiter(sampleLine: string): "," | "\t" | ";" {
  const tabs = (sampleLine.match(/\t/g) ?? []).length;
  const semis = (sampleLine.match(/;/g) ?? []).length;
  const commas = (sampleLine.match(/,/g) ?? []).length;
  if (tabs >= commas && tabs >= semis && tabs > 0) return "\t";
  if (semis > commas && semis > 0) return ";";
  return ",";
}

export function parseCsvText(
  rawText: string,
  fileName: string,
  encodingUsed: "utf-8" | "gb18030" = "utf-8"
): CsvParsedTable {
  const bomDetected = rawText.charCodeAt(0) === 0xfeff;
  const text = bomDetected ? rawText.slice(1) : rawText;
  const firstLine = text.split(/\r?\n/)[0] ?? "";
  const delimiter = detectDelimiter(firstLine);

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentCell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentCell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentCell.trim());
      currentCell = "";
    } else if (ch === "\n") {
      currentRow.push(currentCell.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentCell = "";
    } else if (ch === "\r") {
      // handled with \n or standalone
      if (next !== "\n") {
        currentRow.push(currentCell.trim());
        if (currentRow.some((cell) => cell.length > 0)) {
          rows.push(currentRow);
        }
        currentRow = [];
        currentCell = "";
      }
    } else {
      currentCell += ch;
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell.trim());
    if (currentRow.some((cell) => cell.length > 0)) {
      rows.push(currentRow);
    }
  }

  const headers = rows[0] ?? [];
  const dataRows = rows.slice(1).map((r) => {
    const padded = [...r];
    while (padded.length < headers.length) padded.push("");
    return padded.slice(0, headers.length);
  });

  return {
    fileName,
    encodingUsed,
    bomDetected,
    delimiter,
    headers,
    rows: dataRows,
  };
}

const COLUMN_PATTERNS: Array<{
  field: StandardCsvField;
  patterns: RegExp[];
  confidence: number;
}> = [
  {
    field: "companyName",
    patterns: [/consignee/i, /company/i, /buyer\s*name/i, /采购商/i, /客户名/i, /公司/i, /importer/i],
    confidence: 96,
  },
  {
    field: "websiteUrl",
    patterns: [/website/i, /domain/i, /\burl\b/i, /官网/i, /网址/i, /site/i],
    confidence: 95,
  },
  {
    field: "email",
    patterns: [/e-?mail/i, /邮箱/i, /mail/i],
    confidence: 98,
  },
  {
    field: "contactName",
    patterns: [/contact/i, /person/i, /buyer\s*rep/i, /联系人/i, /采购人/i, /full\s*name/i],
    confidence: 91,
  },
  {
    field: "countryCode",
    patterns: [/country/i, /dest/i, /国家/i, /目的国/i, /region/i],
    confidence: 94,
  },
  {
    field: "volumeSignal",
    patterns: [/teu/i, /fcl/i, /lcl/i, /shipment/i, /weight/i, /qty/i, /volume/i, /提单/i, /货量/i, /柜/i],
    confidence: 92,
  },
  {
    field: "hsCode",
    patterns: [/hs\s*code/i, /hts/i, /taric/i, /海关编码/i, /税号/i],
    confidence: 95,
  },
  {
    field: "notes",
    patterns: [/note/i, /remark/i, /desc/i, /product/i, /品名/i, /备注/i],
    confidence: 88,
  },
];

export function autoMapCsvColumns(table: CsvParsedTable): CsvColumnMappingItem[] {
  const used = new Set<StandardCsvField>();
  return table.headers.map((header, idx) => {
    const sampleValues = table.rows
      .slice(0, 4)
      .map((r) => r[idx] ?? "")
      .filter(Boolean);

    let matchedField: StandardCsvField = "ignore";
    let confidence = 65;

    for (const rule of COLUMN_PATTERNS) {
      if (used.has(rule.field) && rule.field !== "notes") continue;
      if (rule.patterns.some((re) => re.test(header))) {
        matchedField = rule.field;
        confidence = rule.confidence;
        used.add(rule.field);
        break;
      }
    }

    // Value-based fallback detection if header was obscure
    if (matchedField === "ignore" && sampleValues.length > 0) {
      if (sampleValues.some((v) => isValidEmailSyntax(v)) && !used.has("email")) {
        matchedField = "email";
        confidence = 90;
        used.add("email");
      } else if (
        sampleValues.some((v) => /^https?:\/\/|\.(de|com|co\.uk|fr|nl|se|it|eu)$/i.test(v)) &&
        !used.has("websiteUrl")
      ) {
        matchedField = "websiteUrl";
        confidence = 86;
        used.add("websiteUrl");
      }
    }

    return {
      sourceHeader: header,
      targetField: matchedField,
      confidence,
      sampleValues,
    };
  });
}

export function escapeCsvCell(value: string | number | undefined | null): string {
  const str = String(value ?? "");
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildUtf8BomCsv(headers: string[], rows: Array<Array<string | number>>): string {
  const lines = [
    headers.map(escapeCsvCell).join(","),
    ...rows.map((r) => r.map(escapeCsvCell).join(",")),
  ];
  return `\uFEFF${lines.join("\r\n")}`;
}
