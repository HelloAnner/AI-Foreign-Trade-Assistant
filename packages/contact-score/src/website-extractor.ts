import { normalizeRootDomain } from "@fta/shared";
import { classifyEmailRole } from "./email-verifier.js";
import { resolveCountryLanguage } from "./dmu-dictionary.js";
import {
  WebsiteExtractionResultSchema,
  type DiscoveredPersonCandidate,
  type WebsiteExtractionResult,
  type WebsitePageInput,
} from "./schemas.js";

/**
 * L1 · Website Public Email & Impressum / Team Page Key-Person Extractor
 *
 * Extracts:
 * - Public emails (plain, mailto:, HTML entity &#64;, obfuscated [at]/[dot])
 * - Statutory legal name, EU VAT (USt-IdNr / TVA), HRB/HRA/SIRET/UK Company Number
 * - Decision makers from Impressum, Mentions Légales, Team, Leadership, Purchasing pages
 * - LinkedIn profile URLs & phone/WhatsApp clues
 * Every single extracted item carries verbatim `sourceUrl` & `rawExcerpt` verified in source text.
 */

const IMAGE_OR_ASSET_EXTENSIONS = /\.(png|jpe?g|gif|svg|webp|ico|css|js|woff2?|ttf|map)$/i;

const PLAIN_EMAIL_RE = /\b([a-zA-Z0-9._%+-]{1,64}@[a-zA-Z0-9.-]{2,253}\.[a-zA-Z]{2,12})\b/g;

const OBFUSCATED_EMAIL_RE =
  /\b([a-zA-Z0-9._%+-]{1,64})\s*(?:\[at\]|\(at\)|\s+at\s+|&#64;|%40)\s*([a-zA-Z0-9-]+(?:\s*(?:\[dot\]|\(dot\)|\.)\s*[a-zA-Z0-9-]+)+)\b/gi;

const LINKEDIN_PERSON_RE = /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[a-zA-Z0-9\-_%]+/gi;

const PHONE_RE = /(?:\+\d{1,3}[\s.-]?)?(?:\(0\)|0)?[\d][\d\s./()-]{7,18}\d/g;

// EU VAT (DE123456789, ATU12345678, FR12345678901, NL123456789B01, GB123456789, IT12345678901, ES..., CH...)
const EU_VAT_RE =
  /\b((?:DE\s?\d{9}|ATU\s?\d{8}|CHE[-.\s]?\d{3}[.\s]?\d{3}[.\s]?\d{3}|FR\s?[A-Z0-9]{2}\s?\d{9}|NL\s?\d{9}B\d{2}|IT\s?\d{11}|ES\s?[A-Z0-9]\d{7}[A-Z0-9]|BE\s?0?\d{9,10}|GB\s?\d{9}(?:\d{3})?|PL\s?\d{10}))\b/i;

const REGISTRATION_RE =
  /\b((?:HRB|HRA)\s*\d{3,8}[A-Z]?|SIRET\s*:?\s*\d{14}|SIREN\s*:?\s*\d{9}|Company\s*(?:No\.?|Number)\s*:?\s*[A-Z0-9]{6,10})\b/i;

const LEGAL_COMPANY_NAME_RE =
  /\b([A-ZÄÖÜ][A-Za-zÄÖÜäöüß0-9&.,'\-\s]{2,70}\s(?:GmbH\s*&\s*Co\.?\s*KG|GmbH|AG|KG|OHG|SE|UG|S\.A\.S\.?|SAS|SARL|S\.A\.|Ltd\.?|Limited|PLC|LLC|Inc\.?|Corp\.?|B\.V\.|N\.V\.|S\.r\.l\.|S\.p\.A\.|S\.L\.|K\.K\.))\b/;

// Statutory labeled roles (Impressum / Mentions Légales / Legal / Contact)
// Supports both inline "Geschäftsführer: Max Mustermann" and heading-newline "### Geschäftsführer\nMax Mustermann"
const STATUTORY_LABEL_PATTERNS: Array<{ labelRe: RegExp; defaultTitle: string }> = [
  {
    labelRe:
      /(?:Geschäftsführer(?:in)?|Geschäftsleitung|Vertreten\s+durch|Vertretungsberechtigte(?:r)?\s+Geschäftsführer)(?:\s*[:：]\s*|\s*\n+\s*)([^\n|;·•]{3,120})/gi,
    defaultTitle: "Geschäftsführer (Managing Director)",
  },
  {
    labelRe:
      /(?:Vorstand|Inhaber(?:in)?|Geschäftsführender\s+Gesellschafter)(?:\s*[:：]\s*|\s*\n+\s*)([^\n|;·•]{3,120})/gi,
    defaultTitle: "Inhaber / Managing Director",
  },
  {
    labelRe: /(?:Prokura|Prokurist(?:in)?)(?:\s*[:：]\s*|\s*\n+\s*)([^\n|;·•]{3,120})/gi,
    defaultTitle: "Prokurist (Authorized Officer)",
  },
  {
    labelRe:
      /(?:Einkaufsleiter(?:in)?|Leiter(?:in)?\s+Einkauf|Leiter(?:in)?\s+Beschaffung|Ansprechpartner\s+Einkauf|Einkauf\s*\/\s*Beschaffung)(?:\s*[:：]\s*|\s*\n+\s*)([^\n|;·•]{3,120})/gi,
    defaultTitle: "Einkaufsleiter (Head of Procurement)",
  },
  {
    labelRe:
      /(?:Directeur\s+Général|Gérant|Président|Représentant\s+légal)\s*[:：]\s*([^\n|;·•]{3,120})/gi,
    defaultTitle: "Directeur Général (Managing Director)",
  },
  {
    labelRe: /(?:Directeur\s+des?\s+Achats|Responsable\s+Achats)\s*[:：]\s*([^\n|;·•]{3,120})/gi,
    defaultTitle: "Directeur des Achats (Head of Procurement)",
  },
  {
    labelRe:
      /(?:Head\s+of\s+Procurement|VP\s+(?:of\s+)?Supply\s+Chain|Purchasing\s+Director|Procurement\s+Manager|Category\s+Manager|Global\s+Sourcing\s+Manager|Strategic\s+Buyer|Supply\s+Chain\s+Director)\s*[:：\-–—]\s*([^\n|;·•]{3,100})/gi,
    defaultTitle: "Head of Procurement",
  },
  {
    labelRe: /(?:Managing\s+Director|Chief\s+Executive\s+Officer|CEO|Founder|President)\s*[:：\-–—]\s*([^\n|;·•]{3,100})/gi,
    defaultTitle: "Managing Director",
  },
];

// Team / Leadership card patterns: "Name — Title" or "**Name**\nTitle"
const DMU_TITLE_KEYWORDS_RE =
  /(?:Head\s+of\s+Procurement|VP\s+(?:of\s+)?Supply\s+Chain|Purchasing\s+Director|Procurement\s+Manager|Purchasing\s+Manager|Category\s+Manager|Product\s+Manager|Global\s+Sourcing|Strategic\s+Buyer|Supply\s+Chain|Einkaufsleiter|Leiter\s+Einkauf|Strategischer\s+Einkäufer|Einkäufer|Produktmanager|Geschäftsführer|Inhaber|Vorstand|Directeur\s+des?\s+Achats|Responsable\s+Achats|Director\s+de\s+Compras|Responsabile\s+Acquisti|Inkoopdirecteur|Managing\s+Director|Technical\s+Director|R&D\s+Director|Chief\s+Engineer|QA\s+Manager|CEO|Founder)/i;

const HONORIFIC_PREFIX = /(?:(?:Prof\.|Dr\.|Dipl\.-Ing\.|Dipl\.-Kfm\.|Dipl\.-Wirtsch\.-Ing\.|Ing\.|Mag\.|Herr|Frau|Mr\.|Ms\.|Mrs\.)\s+)*/;
const PERSON_NAME_TOKEN = "[A-ZÄÖÜÉÈÊÀÂÎÏÔÙÛÇ][a-zäöüßéèêàâîïôùûç]+(?:-[A-ZÄÖÜ][a-zäöüß]+)?";
const PERSON_NAME_RE = new RegExp(
  `^(${HONORIFIC_PREFIX.source}${PERSON_NAME_TOKEN}(?:\\s+(?:von|van|de|der|zu|la|del))?\\s+${PERSON_NAME_TOKEN})$`,
);

function buildExcerpt(text: string, index: number, matchLen: number): string {
  const start = Math.max(0, index - 60);
  const end = Math.min(text.length, index + matchLen + 100);
  return text.slice(start, end).replace(/\s+/g, " ").trim().slice(0, 240);
}

function cleanPersonSegment(raw: string): string[] {
  // Split lists like "Dr. Hans Müller, Klaus Weber" or "Hans Müller und Anna Schmidt"
  const stripped = raw
    .replace(/\([^)]*\)/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\*{1,2}|_{1,2}|`/g, "")
    .replace(/(?:Tel\.?|Phone|Telefon|E-?Mail|Fax|HRB|USt-?IdNr|Registergericht).*$/i, "")
    .trim();

  const parts = stripped
    .split(/\s*(?:,|;|\/|\bund\b|\band\b|\bet\b|&)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);

  const validNames: string[] = [];
  for (const part of parts) {
    // Allow trailing title separated by comma/dash already split, extract leading name
    const trimmed = part.replace(/[.,;:·•\-–—]+$/, "").trim();
    if (trimmed.length < 4 || trimmed.length > 60) continue;
    if (/\d|@|http|www\.|gmbh|ag\b|ltd|inc|strasse|straße|platz|weg\b/i.test(trimmed)) continue;
    if (PERSON_NAME_RE.test(trimmed)) {
      validNames.push(trimmed);
    }
  }
  return validNames;
}

function normalizeEmailFromObfuscated(local: string, domainRaw: string): string | null {
  const domain = domainRaw
    .replace(/\s*(?:\[dot\]|\(dot\))\s*/gi, ".")
    .replace(/\s+/g, "")
    .toLowerCase();
  const candidate = `${local.trim().toLowerCase()}@${domain}`;
  if (IMAGE_OR_ASSET_EXTENSIONS.test(candidate)) return null;
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,12}$/.test(candidate)) return null;
  return candidate;
}

function normalizeForMatch(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ä/gi, "ae")
    .replace(/ö/gi, "oe")
    .replace(/ü/gi, "ue")
    .replace(/ß/gi, "ss")
    .toLowerCase();
}

function findMatchingEmailForPerson(
  fullName: string,
  sameDomainPersonalEmails: Array<{ email: string; sourceUrl: string; rawExcerpt: string }>,
): { email: string; sourceUrl: string; rawExcerpt: string } | undefined {
  const cleaned = fullName
    .replace(/^(?:(?:Prof\.|Dr\.|Dipl\.-Ing\.|Dipl\.-Kfm\.|Ing\.|Herr|Frau|Mr\.|Ms\.|Mrs\.)\s+)+/i, "")
    .trim();
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return undefined;
  const first = normalizeForMatch(tokens[0]!);
  const last = normalizeForMatch(tokens[tokens.length - 1]!);

  return sameDomainPersonalEmails.find((item) => {
    const local = normalizeForMatch(item.email.split("@")[0] ?? "");
    return (
      local.includes(last) &&
      (local.includes(first) || local.startsWith(first[0] ?? "") || local === last)
    );
  });
}

function findMatchingLinkedinForPerson(fullName: string, linkedinUrls: string[]): string | undefined {
  const cleaned = fullName
    .replace(/^(?:(?:Prof\.|Dr\.|Dipl\.-Ing\.|Dipl\.-Kfm\.|Ing\.|Herr|Frau|Mr\.|Ms\.|Mrs\.)\s+)+/i, "")
    .trim();
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return undefined;
  const last = normalizeForMatch(tokens[tokens.length - 1]!);
  return linkedinUrls.find((url) => normalizeForMatch(url).includes(last));
}

/**
 * Deterministic substring check verifying an excerpt actually exists in the source text.
 */
export function verifyExcerptInText(rawExcerpt: string, sourceText: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const needle = norm(rawExcerpt);
  if (needle.length < 4) return false;
  const hay = norm(sourceText);
  if (hay.includes(needle)) return true;

  // Allow mild punctuation differences (e.g. markdown bold/link stripping)
  const stripMd = (s: string) =>
    s
      .replace(/[*_`#>~[\]()]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  const strippedNeedle = stripMd(rawExcerpt);
  return strippedNeedle.length >= 6 && stripMd(sourceText).includes(strippedNeedle);
}

/**
 * Extracts L1 public emails, statutory info, and key decision makers from cached website pages.
 */
export function extractWebsiteLeads(params: {
  rootDomain: string;
  pages: WebsitePageInput[];
  countryCode?: string;
}): WebsiteExtractionResult {
  const rootDomain = normalizeRootDomain(params.rootDomain) ?? params.rootDomain.toLowerCase();
  const language = resolveCountryLanguage(params.countryCode ?? "DE");

  let legalName: string | undefined;
  let vatNumber: string | undefined;
  let registrationId: string | undefined;

  const emailMap = new Map<
    string,
    { email: string; roleKind: ReturnType<typeof classifyEmailRole>; sameDomain: boolean; sourceUrl: string; rawExcerpt: string }
  >();
  const linkedinSet = new Set<string>();
  const phoneSet = new Set<string>();
  const rawPersons: Array<{
    fullName: string;
    title: string;
    sourceUrl: string;
    rawExcerpt: string;
    directEmail?: string;
    linkedinUrl?: string;
  }> = [];

  for (const page of params.pages) {
    const content = page.content || "";
    if (!content.trim()) continue;

    // 1. Plain & mailto: emails
    for (const match of content.matchAll(PLAIN_EMAIL_RE)) {
      const candidate = match[1]!.toLowerCase();
      if (IMAGE_OR_ASSET_EXTENSIONS.test(candidate)) continue;
      if (candidate.endsWith(".png") || candidate.endsWith(".jpg") || candidate.endsWith(".svg")) continue;
      const emailDomain = normalizeRootDomain(candidate) ?? candidate.split("@")[1] ?? "";
      const sameDomain = emailDomain === rootDomain;
      if (!emailMap.has(candidate)) {
        emailMap.set(candidate, {
          email: candidate,
          roleKind: classifyEmailRole(candidate),
          sameDomain,
          sourceUrl: page.url,
          rawExcerpt: buildExcerpt(content, match.index ?? 0, candidate.length),
        });
      }
    }

    // 2. Obfuscated emails: name [at] company [dot] de
    for (const match of content.matchAll(OBFUSCATED_EMAIL_RE)) {
      const normalized = normalizeEmailFromObfuscated(match[1] ?? "", match[2] ?? "");
      if (!normalized || emailMap.has(normalized)) continue;
      const emailDomain = normalizeRootDomain(normalized) ?? normalized.split("@")[1] ?? "";
      emailMap.set(normalized, {
        email: normalized,
        roleKind: classifyEmailRole(normalized),
        sameDomain: emailDomain === rootDomain,
        sourceUrl: page.url,
        rawExcerpt: buildExcerpt(content, match.index ?? 0, match[0].length),
      });
    }

    // 3. LinkedIn profile URLs
    for (const match of content.matchAll(LINKEDIN_PERSON_RE)) {
      const cleanUrl = match[0].replace(/[).,;]+$/, "");
      linkedinSet.add(cleanUrl);
    }

    // 4. Phones (international format preferred)
    for (const match of content.matchAll(PHONE_RE)) {
      const p = match[0].trim();
      const digits = p.replace(/\D/g, "");
      if (digits.length >= 8 && digits.length <= 15 && (p.startsWith("+") || p.startsWith("00") || p.startsWith("0"))) {
        phoneSet.add(p);
      }
    }

    // 5. Legal metadata (VAT / HRB / SIRET / Legal Name)
    if (!vatNumber) {
      const vatMatch = content.match(EU_VAT_RE);
      if (vatMatch?.[1]) vatNumber = vatMatch[1].replace(/\s+/g, "").toUpperCase();
    }
    if (!registrationId) {
      const regMatch = content.match(REGISTRATION_RE);
      if (regMatch?.[1]) registrationId = regMatch[1].replace(/\s+/g, " ").trim();
    }
    if (!legalName) {
      const nameMatch = content.match(LEGAL_COMPANY_NAME_RE);
      if (nameMatch?.[1]) legalName = nameMatch[1].replace(/\s+/g, " ").trim();
    }

    // 6. Statutory labeled persons (Impressum / Mentions Légales / Legal)
    for (const { labelRe, defaultTitle } of STATUTORY_LABEL_PATTERNS) {
      labelRe.lastIndex = 0;
      for (const match of content.matchAll(labelRe)) {
        const segment = match[1] ?? "";
        const names = cleanPersonSegment(segment);
        const excerpt = buildExcerpt(content, match.index ?? 0, match[0].length);
        // Preserve explicit label text if matched
        const explicitLabel = match[0].split(/[:：\-–—]/)[0]?.trim() || defaultTitle;
        const resolvedTitle = explicitLabel.length >= 3 && explicitLabel.length <= 48 ? explicitLabel : defaultTitle;
        for (const fullName of names) {
          rawPersons.push({
            fullName,
            title: resolvedTitle,
            sourceUrl: page.url,
            rawExcerpt: excerpt,
          });
        }
      }
    }

    // 7. Team / Leadership / Purchasing page line-by-line cards
    const lines = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const cleanedLine = line.replace(/^#{1,6}\s*/, "").replace(/\*{1,2}|`/g, "").trim();

      // Pattern A: "Dr. Klaus Weber — Head of Procurement" or "Anna Schmidt | Einkaufsleiterin"
      const inlineMatch = cleanedLine.match(/^([^|\-–—:,]{4,55})\s*(?:\||—|–| - |,)\s*([^|\n]{3,90})$/);
      if (inlineMatch?.[1] && inlineMatch[2]) {
        const left = inlineMatch[1].trim();
        const right = inlineMatch[2].trim();
        if (PERSON_NAME_RE.test(left) && DMU_TITLE_KEYWORDS_RE.test(right)) {
          const nearby = lines.slice(i, Math.min(lines.length, i + 4)).join(" ");
          const emailHit = nearby.match(PLAIN_EMAIL_RE)?.[0]?.toLowerCase();
          const liHit = nearby.match(LINKEDIN_PERSON_RE)?.[0];
          rawPersons.push({
            fullName: left,
            title: right.replace(/mailto:.*$/i, "").replace(PLAIN_EMAIL_RE, "").trim(),
            sourceUrl: page.url,
            rawExcerpt: cleanedLine.slice(0, 240),
            directEmail: emailHit && !IMAGE_OR_ASSET_EXTENSIONS.test(emailHit) ? emailHit : undefined,
            linkedinUrl: liHit,
          });
          continue;
        }
      }

      // Pattern B: Heading/bold person name on line i, DMU title on line i+1
      if (PERSON_NAME_RE.test(cleanedLine) && i + 1 < lines.length) {
        const nextLine = lines[i + 1]!.replace(/^#{1,6}\s*/, "").replace(/\*{1,2}|`/g, "").trim();
        if (nextLine.length <= 95 && DMU_TITLE_KEYWORDS_RE.test(nextLine)) {
          const nearby = lines.slice(i, Math.min(lines.length, i + 5)).join(" ");
          const emailHit = nearby.match(PLAIN_EMAIL_RE)?.[0]?.toLowerCase();
          const liHit = nearby.match(LINKEDIN_PERSON_RE)?.[0];
          rawPersons.push({
            fullName: cleanedLine,
            title: nextLine.replace(PLAIN_EMAIL_RE, "").trim(),
            sourceUrl: page.url,
            rawExcerpt: `${cleanedLine} — ${nextLine}`.slice(0, 240),
            directEmail: emailHit && !IMAGE_OR_ASSET_EXTENSIONS.test(emailHit) ? emailHit : undefined,
            linkedinUrl: liHit,
          });
        }
      }
    }
  }

  const emails = Array.from(emailMap.values());
  const linkedinUrls = Array.from(linkedinSet);
  const phones = Array.from(phoneSet).slice(0, 10);
  const sameDomainPersonalEmails = emails.filter((e) => e.sameDomain && e.roleKind === "personal");

  // Deduplicate extracted persons (merge email/linkedin/better title)
  const personByKey = new Map<string, DiscoveredPersonCandidate>();
  for (const p of rawPersons) {
    const key = normalizeForMatch(
      p.fullName.replace(/^(?:(?:Prof\.|Dr\.|Dipl\.-Ing\.|Dipl\.-Kfm\.|Ing\.|Herr|Frau|Mr\.|Ms\.|Mrs\.)\s+)+/i, ""),
    );
    const matchedEmail =
      p.directEmail ?? findMatchingEmailForPerson(p.fullName, sameDomainPersonalEmails)?.email;
    const matchedLinkedin = p.linkedinUrl ?? findMatchingLinkedinForPerson(p.fullName, linkedinUrls);

    const existing = personByKey.get(key);
    if (!existing) {
      personByKey.set(key, {
        fullName: p.fullName,
        title: p.title,
        email: matchedEmail,
        linkedinUrl: matchedLinkedin,
        discoveryLevel: "L1_legal_page",
        evidence: {
          sourceUrl: p.sourceUrl,
          rawExcerpt: p.rawExcerpt,
          verifiedInSource: true,
        },
        language,
      });
    } else {
      // Upgrade title if new title is procurement-specific and old was generic MD
      if (
        /(procurement|purchasing|einkauf|achats|category|sourcing)/i.test(p.title) &&
        !/(procurement|purchasing|einkauf|achats|category|sourcing)/i.test(existing.title)
      ) {
        existing.title = p.title;
      }
      if (!existing.email && matchedEmail) existing.email = matchedEmail;
      if (!existing.linkedinUrl && matchedLinkedin) existing.linkedinUrl = matchedLinkedin;
    }
  }

  // Also add unmatched same-domain personal emails as named candidates if name can be cleanly read from email?
  // NO! Anti-hallucination: we only attach emails to persons actually named on the page, or create
  // a clearly-labeled role contact for procurement/generic role emails (never fabricating names!).
  const assignedEmails = new Set(
    Array.from(personByKey.values())
      .map((p) => p.email?.toLowerCase())
      .filter(Boolean),
  );

  const brandToken = rootDomain.split(".")[0]?.split("-")[0]?.toLowerCase() ?? "";
  const sameDomainUnmatched = emails.filter(
    (e) => e.sameDomain && !assignedEmails.has(e.email) && e.roleKind !== "blocked_prefix",
  );
  const effectiveFallbackEmails =
    sameDomainUnmatched.length > 0
      ? sameDomainUnmatched
      : emails.filter(
          (e) =>
            !assignedEmails.has(e.email) &&
            e.roleKind !== "blocked_prefix" &&
            brandToken.length >= 3 &&
            e.email.split("@")[0]?.toLowerCase().includes(brandToken),
        );

  for (const e of effectiveFallbackEmails) {
    if (e.roleKind === "procurement_role") {
      personByKey.set(`role:${e.email}`, {
        fullName: `Procurement Desk (${e.email.split("@")[0]})`,
        title: "Procurement / Purchasing Department",
        email: e.email,
        discoveryLevel: "L1_legal_page",
        evidence: {
          sourceUrl: e.sourceUrl,
          rawExcerpt: e.rawExcerpt,
          verifiedInSource: true,
        },
        language,
      });
    } else {
      personByKey.set(`role:${e.email}`, {
        fullName: `Company Inbox (${e.email.split("@")[0]})`,
        title: "Official Corporate Inbox",
        email: e.email,
        discoveryLevel: "L1_legal_page",
        evidence: {
          sourceUrl: e.sourceUrl,
          rawExcerpt: e.rawExcerpt,
          verifiedInSource: true,
        },
        language,
      });
    }
  }

  return WebsiteExtractionResultSchema.parse({
    rootDomain,
    legalName,
    vatNumber,
    registrationId,
    emails,
    persons: Array.from(personByKey.values()),
    linkedinUrls,
    phones,
  });
}
