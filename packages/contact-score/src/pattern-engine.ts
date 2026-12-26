import { normalizeRootDomain } from "@fta/shared";
import { classifyEmailRole } from "./email-verifier.js";

/**
 * L4 · Strictly Controlled Same-Domain Email Pattern Engine (PDF #2 Sec 4.2)
 *
 * ANTI-HALLUCINATION HARD RULE:
 * - NEVER guess or invent an email address when there is ZERO verified same-domain personal email sample.
 * - Only deterministic TypeScript template synthesis (`generatePatternCandidates`) is permitted —
 *   LLMs are forbidden from fabricating L4 addresses.
 * - Every generated candidate MUST carry `patternSampleEmail` & `patternSampleSourceUrl`,
 *   be tagged `L4_pattern_inferred`, and be limited to at most 3 candidates.
 */

export type EmailPatternTemplate =
  | "first.last"
  | "f.last"
  | "first_last"
  | "first-last"
  | "flast"
  | "first"
  | "last"
  | "last.first";

export interface SameDomainEmailSample {
  email: string;
  sourceUrl: string;
  ownerFullName?: string;
}

export interface DetectedDomainPattern {
  rootDomain: string;
  template: EmailPatternTemplate;
  confidence: "exact_from_owner" | "inferred_from_structure";
  sampleEmail: string;
  sampleSourceUrl: string;
}

export interface PatternCandidateOutput {
  email: string;
  template: EmailPatternTemplate;
  patternSampleEmail: string;
  patternSampleSourceUrl: string;
  discoveryLevel: "L4_pattern_inferred";
}

const HONORIFICS_RE =
  /^(?:(?:prof\.?|dr\.?|dipl\.-ing\.?|dipl\.-kfm\.?|dipl\.-wirtsch\.-ing\.?|ing\.?|mag\.?|herr|frau|mr\.?|ms\.?|mrs\.?)\s+)+/i;

export function transliterateForEmail(raw: string): string {
  return raw
    .replace(/ä/g, "ae")
    .replace(/Ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/Ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/Ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export function splitPersonName(fullName: string): { first: string; last: string } | null {
  const cleaned = fullName.trim().replace(HONORIFICS_RE, "").trim();
  const tokens = cleaned
    .split(/\s+/)
    .map((t) => t.replace(/[.,]/g, ""))
    .filter((t) => t.length > 0);
  if (tokens.length < 2) return null;

  const first = transliterateForEmail(tokens[0]!);
  // Drop middle particles like "von", "van", "de" for standard email local-parts
  const lastToken = tokens[tokens.length - 1]!;
  const last = transliterateForEmail(lastToken);
  if (!first || !last) return null;
  return { first, last };
}

function renderTemplate(template: EmailPatternTemplate, first: string, last: string, domain: string): string {
  const f = first[0] ?? "";
  switch (template) {
    case "first.last":
      return `${first}.${last}@${domain}`;
    case "f.last":
      return `${f}.${last}@${domain}`;
    case "first_last":
      return `${first}_${last}@${domain}`;
    case "first-last":
      return `${first}-${last}@${domain}`;
    case "flast":
      return `${f}${last}@${domain}`;
    case "first":
      return `${first}@${domain}`;
    case "last":
      return `${last}@${domain}`;
    case "last.first":
      return `${last}.${first}@${domain}`;
  }
}

/**
 * Detects the domain's personal email naming convention from verified same-domain samples.
 * Returns null if NO valid same-domain personal email sample exists.
 */
export function detectDomainEmailPattern(
  rootDomainInput: string,
  samples: SameDomainEmailSample[],
): DetectedDomainPattern | null {
  const rootDomain = normalizeRootDomain(rootDomainInput) ?? rootDomainInput.toLowerCase();

  // Filter strictly to verified personal emails belonging to the exact same rootDomain
  const personalSamples = samples.filter((s) => {
    const emailNorm = s.email.trim().toLowerCase();
    const d = normalizeRootDomain(emailNorm) ?? emailNorm.split("@")[1] ?? "";
    if (d !== rootDomain) return false;
    return classifyEmailRole(emailNorm) === "personal";
  });

  if (personalSamples.length === 0) return null;

  // Priority 1: Sample with known owner full name (exact template match)
  for (const sample of personalSamples) {
    if (!sample.ownerFullName) continue;
    const split = splitPersonName(sample.ownerFullName);
    if (!split) continue;
    const emailNorm = sample.email.trim().toLowerCase();
    const templates: EmailPatternTemplate[] = [
      "first.last",
      "f.last",
      "first_last",
      "first-last",
      "flast",
      "last.first",
      "first",
      "last",
    ];
    for (const tpl of templates) {
      if (renderTemplate(tpl, split.first, split.last, rootDomain) === emailNorm) {
        return {
          rootDomain,
          template: tpl,
          confidence: "exact_from_owner",
          sampleEmail: emailNorm,
          sampleSourceUrl: sample.sourceUrl,
        };
      }
    }
  }

  // Priority 2: Infer template from local-part structure of real same-domain personal sample
  const primary = personalSamples[0]!;
  const emailNorm = primary.email.trim().toLowerCase();
  const local = emailNorm.split("@")[0] ?? "";

  let template: EmailPatternTemplate = "first.last";
  if (/^[a-z]\.[a-z]{2,}$/.test(local)) {
    template = "f.last";
  } else if (/^[a-z]{2,}\.[a-z]{2,}$/.test(local)) {
    template = "first.last";
  } else if (/^[a-z]{2,}_[a-z]{2,}$/.test(local)) {
    template = "first_last";
  } else if (/^[a-z]{2,}-[a-z]{2,}$/.test(local)) {
    template = "first-last";
  } else if (/^[a-z]{4,}$/.test(local)) {
    template = "flast";
  }

  return {
    rootDomain,
    template,
    confidence: "inferred_from_structure",
    sampleEmail: emailNorm,
    sampleSourceUrl: primary.sourceUrl,
  };
}

/**
 * Deterministic L4 Candidate Generator (`gen_pattern_emails` tool for A3 Agent).
 *
 * Hard rule:
 * - If no same-domain personal sample exists -> returns empty array with `blockedReason`.
 * - Produces at most 3 deterministic candidates, prioritizing the detected template first.
 */
export function generatePatternCandidates(params: {
  rootDomain: string;
  fullName: string;
  sameDomainSamples: SameDomainEmailSample[];
  maxCandidates?: number;
}): {
  pattern: DetectedDomainPattern | null;
  candidates: PatternCandidateOutput[];
  blockedReason?: string;
} {
  const rootDomain = normalizeRootDomain(params.rootDomain) ?? params.rootDomain.toLowerCase();
  const maxCandidates = Math.min(3, Math.max(1, params.maxCandidates ?? 3));

  const pattern = detectDomainEmailPattern(rootDomain, params.sameDomainSamples);
  if (!pattern) {
    return {
      pattern: null,
      candidates: [],
      blockedReason:
        "NO_SAME_DOMAIN_PERSONAL_SAMPLE: Anti-hallucination guard forbids generating L4 pattern emails without at least 1 verified same-domain personal email sample.",
    };
  }

  const split = splitPersonName(params.fullName);
  if (!split) {
    return {
      pattern,
      candidates: [],
      blockedReason: `INVALID_PERSON_NAME: Unable to extract first & last name from "${params.fullName}".`,
    };
  }

  // Order templates: detected primary template first, followed by closest European B2B variants
  const orderedTemplates: EmailPatternTemplate[] =
    pattern.confidence === "exact_from_owner"
      ? [pattern.template]
      : Array.from(
          new Set<EmailPatternTemplate>([
            pattern.template,
            "first.last",
            "f.last",
            "flast",
          ]),
        );

  const seenEmails = new Set<string>();
  const candidates: PatternCandidateOutput[] = [];

  for (const tpl of orderedTemplates) {
    const email = renderTemplate(tpl, split.first, split.last, rootDomain);
    if (seenEmails.has(email)) continue;
    seenEmails.add(email);
    candidates.push({
      email,
      template: tpl,
      patternSampleEmail: pattern.sampleEmail,
      patternSampleSourceUrl: pattern.sampleSourceUrl,
      discoveryLevel: "L4_pattern_inferred",
    });
    if (candidates.length >= maxCandidates) break;
  }

  return { pattern, candidates };
}
