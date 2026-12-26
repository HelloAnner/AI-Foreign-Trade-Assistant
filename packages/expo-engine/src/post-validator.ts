import {
  ExpoCardExtractResultSchema,
  normalizeRootDomain,
  type DomainResolutionMethod,
  type ExpoCardExtractResult,
  type FieldConfidence,
} from "@fta/shared";
import type { RawMultimodalCardPayload } from "./types.js";

/**
 * Strict RFC 5322 practical email syntax validation.
 */
const RFC5322_EMAIL_RE =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

export function isValidRfc5322Email(email: string | undefined): boolean {
  if (!email) return false;
  const trimmed = email.trim();
  if (trimmed.length > 254 || trimmed.includes("..")) return false;
  const [local, domain] = trimmed.split("@");
  if (!local || !domain || local.length > 64) return false;
  if (local.startsWith(".") || local.endsWith(".")) return false;
  return RFC5322_EMAIL_RE.test(trimmed);
}

/**
 * International dialing code mapping for major global foreign trade markets.
 */
const COUNTRY_CALLING_CODES: Record<string, string> = {
  DE: "49",
  AT: "43",
  CH: "41",
  FR: "33",
  GB: "44",
  UK: "44",
  US: "1",
  CA: "1",
  IT: "39",
  ES: "34",
  NL: "31",
  BE: "32",
  PL: "48",
  SE: "46",
  NO: "47",
  DK: "45",
  FI: "358",
  CZ: "420",
  PT: "351",
  IE: "353",
  CN: "86",
  HK: "852",
  TW: "886",
  JP: "81",
  KR: "82",
  SG: "65",
  MY: "60",
  TH: "66",
  VN: "84",
  ID: "62",
  IN: "91",
  AE: "971",
  SA: "966",
  QA: "974",
  KW: "965",
  OM: "968",
  TR: "90",
  AU: "61",
  NZ: "64",
  MX: "52",
  BR: "55",
  CL: "56",
  CO: "57",
  AR: "54",
  ZA: "27",
  RU: "7",
};

const CALLING_CODE_TO_COUNTRY: Array<{ prefix: string; countryCode: string; language: string }> = [
  { prefix: "971", countryCode: "AE", language: "ar" },
  { prefix: "966", countryCode: "SA", language: "ar" },
  { prefix: "852", countryCode: "HK", language: "zh" },
  { prefix: "886", countryCode: "TW", language: "zh" },
  { prefix: "358", countryCode: "FI", language: "en" },
  { prefix: "420", countryCode: "CZ", language: "en" },
  { prefix: "49", countryCode: "DE", language: "de" },
  { prefix: "43", countryCode: "AT", language: "de" },
  { prefix: "41", countryCode: "CH", language: "de" },
  { prefix: "33", countryCode: "FR", language: "fr" },
  { prefix: "44", countryCode: "GB", language: "en" },
  { prefix: "39", countryCode: "IT", language: "it" },
  { prefix: "34", countryCode: "ES", language: "es" },
  { prefix: "31", countryCode: "NL", language: "nl" },
  { prefix: "32", countryCode: "BE", language: "fr" },
  { prefix: "48", countryCode: "PL", language: "pl" },
  { prefix: "86", countryCode: "CN", language: "zh" },
  { prefix: "81", countryCode: "JP", language: "ja" },
  { prefix: "82", countryCode: "KR", language: "ko" },
  { prefix: "65", countryCode: "SG", language: "en" },
  { prefix: "61", countryCode: "AU", language: "en" },
  { prefix: "52", countryCode: "MX", language: "es" },
  { prefix: "55", countryCode: "BR", language: "pt" },
  { prefix: "90", countryCode: "TR", language: "tr" },
  { prefix: "1", countryCode: "US", language: "en" },
];

const TLD_TO_COUNTRY_LANG: Record<string, { countryCode: string; language: string }> = {
  de: { countryCode: "DE", language: "de" },
  at: { countryCode: "AT", language: "de" },
  ch: { countryCode: "CH", language: "de" },
  fr: { countryCode: "FR", language: "fr" },
  uk: { countryCode: "GB", language: "en" },
  it: { countryCode: "IT", language: "it" },
  es: { countryCode: "ES", language: "es" },
  nl: { countryCode: "NL", language: "nl" },
  be: { countryCode: "BE", language: "fr" },
  jp: { countryCode: "JP", language: "ja" },
  kr: { countryCode: "KR", language: "ko" },
  cn: { countryCode: "CN", language: "zh" },
  ae: { countryCode: "AE", language: "ar" },
  sa: { countryCode: "SA", language: "ar" },
  mx: { countryCode: "MX", language: "es" },
  br: { countryCode: "BR", language: "pt" },
  pl: { countryCode: "PL", language: "pl" },
  au: { countryCode: "AU", language: "en" },
  ca: { countryCode: "CA", language: "en" },
  se: { countryCode: "SE", language: "en" },
};

/**
 * Normalizes a raw phone/WhatsApp string into canonical E.164 format (e.g. "+491701234567").
 */
export function normalizePhoneToE164(
  rawPhone: string | undefined,
  countryCode?: string,
): string | undefined {
  if (!rawPhone) return undefined;
  let cleaned = rawPhone
    .trim()
    .replace(/(?:ext\.?|x|#)\s*\d+$/i, "") // drop extension suffix
    .replace(/\(0\)/g, "") // German/European trunk zero "(0)" inside international format "+49 (0) 170 ..."
    .trim();

  if (!cleaned) return undefined;

  let hasPlus = cleaned.startsWith("+");
  if (!hasPlus && cleaned.startsWith("00")) {
    cleaned = cleaned.slice(2);
    hasPlus = true;
  }

  let digits = cleaned.replace(/\D/g, "");
  if (digits.length < 7) return undefined;

  if (hasPlus) {
    // Strip accidental trunk leading 0 immediately after country code (e.g., +49 0170 -> +49 170)
    for (const entry of CALLING_CODE_TO_COUNTRY) {
      if (digits.startsWith(`${entry.prefix}0`) && entry.prefix !== "39") {
        digits = `${entry.prefix}${digits.slice(entry.prefix.length + 1)}`;
        break;
      }
    }
    if (digits.length < 8 || digits.length > 15) return undefined;
    return `+${digits}`;
  }

  // Local number without "+": prepend country calling code if known
  const cc = (countryCode ?? "").toUpperCase();
  const callingCode = COUNTRY_CALLING_CODES[cc];
  if (callingCode) {
    if (digits.startsWith(callingCode) && digits.length >= callingCode.length + 7) {
      return digits.length <= 15 ? `+${digits}` : undefined;
    }
    const national = digits.replace(/^0+/, "");
    const combined = `${callingCode}${national}`;
    if (combined.length >= 8 && combined.length <= 15) {
      return `+${combined}`;
    }
  }

  // Fallback: if 10-15 digits and looks like it already begins with a calling code
  if (digits.length >= 10 && digits.length <= 15 && !digits.startsWith("0")) {
    return `+${digits}`;
  }
  return undefined;
}

export function buildWhatsappLink(e164: string | undefined, text?: string): string | undefined {
  if (!e164) return undefined;
  const digits = e164.replace(/\D/g, "");
  if (digits.length < 8) return undefined;
  const base = `https://wa.me/${digits}`;
  return text && text.trim() ? `${base}?text=${encodeURIComponent(text.trim())}` : base;
}

export function normalizeWebsiteUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().replace(/^["'<]+|["'>.,;]+$/g, "");
  if (!trimmed) return undefined;
  const root = normalizeRootDomain(trimmed);
  if (!root) return undefined;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      return `${u.protocol}//${u.hostname.toLowerCase()}${u.pathname === "/" ? "" : u.pathname}`;
    } catch {
      return `https://${root}`;
    }
  }
  return `https://${trimmed.replace(/^\/+/, "").toLowerCase()}`;
}

export function inferCountryAndLanguage(params: {
  rawCountryCode?: string;
  rawLanguage?: string;
  website?: string;
  email?: string;
  e164?: string;
}): { countryCode: string; language: string } {
  let countryCode = (params.rawCountryCode ?? "").trim().toUpperCase();
  if (countryCode === "UK") countryCode = "GB";
  if (!/^[A-Z]{2}$/.test(countryCode) || countryCode === "UN") {
    countryCode = "";
  }
  let language = (params.rawLanguage ?? "").trim().toLowerCase().slice(0, 5);

  // Infer from website/email TLD
  const hostCandidate = params.website || params.email?.split("@")[1];
  if (hostCandidate) {
    const root = normalizeRootDomain(hostCandidate);
    const tld = root?.split(".").pop();
    if (tld && TLD_TO_COUNTRY_LANG[tld]) {
      if (!countryCode) countryCode = TLD_TO_COUNTRY_LANG[tld].countryCode;
      if (!language) language = TLD_TO_COUNTRY_LANG[tld].language;
    }
  }

  // Infer from E.164 prefix
  if (params.e164) {
    const digits = params.e164.replace(/\D/g, "");
    for (const item of CALLING_CODE_TO_COUNTRY) {
      if (digits.startsWith(item.prefix)) {
        if (!countryCode) countryCode = item.countryCode;
        if (!language) language = item.language;
        break;
      }
    }
  }

  return {
    countryCode: countryCode || "UN",
    language: language || "en",
  };
}

function clampConfidence(val: number | undefined, fallback: number): number {
  if (typeof val !== "number" || Number.isNaN(val)) return fallback;
  return Math.max(0, Math.min(100, Math.round(val)));
}

/**
 * Deterministic post-validation & <80 yellow-box quick-fix calibration (PDF #3 VDGS9D6Q §2.1 & §2.3):
 * - Invalid RFC 5322 email forces confidence.email <= 45
 * - Phone/WhatsApp normalized to E.164 (unparseable clamps <= 55)
 * - Core field (<80) sets needsQuickFix = true and lists exact lowConfidenceFields
 */
export function calibrateCardExtraction(params: {
  cardId: string;
  imageSha256: string;
  visionSlotId: string;
  raw: RawMultimodalCardPayload;
  domainResolution?: DomainResolutionMethod;
  boothNotesOverride?: string;
}): ExpoCardExtractResult {
  const warnings: string[] = [...(params.raw.warnings ?? [])];

  const fullName = (params.raw.fullName ?? "").trim();
  const title = (params.raw.title ?? "").trim();
  const company = (params.raw.company ?? "").trim();
  const rawEmail = (params.raw.email ?? "").trim().replace(/\s+/g, "");
  const rawPhone = (params.raw.whatsapp || params.raw.phone || "").trim();
  const rawWebsite = (params.raw.website ?? "").trim();

  // First pass country inference (before phone E.164 so local numbers get the right calling code)
  const preGeo = inferCountryAndLanguage({
    rawCountryCode: params.raw.countryCode,
    rawLanguage: params.raw.language,
    website: rawWebsite,
    email: rawEmail,
  });

  const whatsappE164 = normalizePhoneToE164(rawPhone, preGeo.countryCode);
  const geo = inferCountryAndLanguage({
    rawCountryCode: preGeo.countryCode !== "UN" ? preGeo.countryCode : params.raw.countryCode,
    rawLanguage: params.raw.language,
    website: rawWebsite,
    email: rawEmail,
    e164: whatsappE164,
  });

  const normalizedWebsite = normalizeWebsiteUrl(rawWebsite);

  // Calibrate per-field confidences deterministically
  const rawConf = params.raw.confidence ?? {};
  const confidence: FieldConfidence = {
    fullName: clampConfidence(rawConf.fullName, fullName ? 85 : 20),
    title: clampConfidence(rawConf.title, title ? 82 : 60),
    company: clampConfidence(rawConf.company, company ? 85 : 20),
    email: clampConfidence(rawConf.email, rawEmail ? 85 : 40),
    phoneOrWhatsapp: clampConfidence(rawConf.phoneOrWhatsapp, rawPhone ? 84 : 50),
    website: clampConfidence(rawConf.website, normalizedWebsite ? 85 : 0),
  };

  if (!fullName) {
    confidence.fullName = Math.min(confidence.fullName, 30);
    warnings.push("未能识别名片姓名，请黄框补录");
  }
  if (!company) {
    confidence.company = Math.min(confidence.company, 30);
    warnings.push("未能识别公司全称，请黄框补录");
  }

  let validatedEmail: string | undefined;
  if (rawEmail) {
    if (isValidRfc5322Email(rawEmail)) {
      validatedEmail = rawEmail.toLowerCase();
    } else {
      validatedEmail = rawEmail;
      confidence.email = Math.min(confidence.email, 45);
      warnings.push(`邮箱格式未通过 RFC 5322 校验（${rawEmail}），置信度已压至 ${confidence.email}`);
    }
  } else {
    confidence.email = Math.min(confidence.email, 45);
    warnings.push("名片未识别到有效邮箱");
  }

  if (rawPhone && !whatsappE164) {
    confidence.phoneOrWhatsapp = Math.min(confidence.phoneOrWhatsapp, 55);
    warnings.push(`电话号码（${rawPhone}）未能规范化为 E.164 国际格式`);
  } else if (!rawPhone) {
    confidence.phoneOrWhatsapp = Math.min(confidence.phoneOrWhatsapp, 65);
  }

  if (rawWebsite && !normalizedWebsite) {
    confidence.website = Math.min(confidence.website, 45);
    warnings.push(`印刷网址（${rawWebsite}）格式异常，将尝试二级补全`);
  }

  // Yellow-box quick-fix check: core fields < 80 trigger needsQuickFix = true (VDGS9D6Q §2.1)
  const lowConfidenceFields: string[] = [];
  if (confidence.fullName < 80) lowConfidenceFields.push("fullName");
  if (confidence.company < 80) lowConfidenceFields.push("company");
  if (confidence.email < 80) lowConfidenceFields.push("email");
  if (rawPhone && confidence.phoneOrWhatsapp < 80) lowConfidenceFields.push("phoneOrWhatsapp");
  if (!rawPhone && confidence.phoneOrWhatsapp < 80) lowConfidenceFields.push("phoneOrWhatsapp");
  if (rawWebsite && confidence.website < 80) lowConfidenceFields.push("website");

  const domainResolution = params.domainResolution ?? (normalizedWebsite ? "card_url" : "unresolved");
  const needsQuickFix = lowConfidenceFields.length > 0 || domainResolution === "unresolved";

  const boothNotes = [params.raw.boothNotes, params.boothNotesOverride]
    .map((s) => (s ?? "").trim())
    .filter(Boolean)
    .join("\n");

  return ExpoCardExtractResultSchema.parse({
    cardId: params.cardId,
    imageSha256: params.imageSha256,
    visionSlotId: params.visionSlotId,
    fields: {
      fullName,
      title,
      company,
      email: validatedEmail,
      phone: rawPhone || undefined,
      whatsappE164,
      website: normalizedWebsite,
      countryCode: geo.countryCode,
      language: geo.language,
      address: params.raw.address?.trim() || undefined,
      boothNo: params.raw.boothNo?.trim() || undefined,
    },
    confidence,
    needsQuickFix,
    lowConfidenceFields,
    domainResolution,
    boothNotes,
    warnings,
  });
}
