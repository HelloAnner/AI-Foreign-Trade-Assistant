import type {
  AntiAiAuditResult,
  AntiAiViolation,
  FactAnchor,
  OutreachLanguage,
  OutreachScenario,
} from "./schemas.js";

/**
 * 24+ Multi-language Foreign Trade AI-Cliché & Mass-Spam Blacklist Patterns
 * Implements PDF #3 (VDGS9D6Q §4.1) hard Anti-AI Linter.
 */
export interface BannedClicheRule {
  id: string;
  label: string;
  pattern: RegExp;
}

export const BANNED_AI_CLICHE_RULES: BannedClicheRule[] = [
  // English foreign-trade spam & LLM clichés (18+ core rules)
  { id: "en_hope_finds_well", label: "hope this email finds you well", pattern: /\bhope\s+this\s+(?:email|message|note)\s+finds\s+you\s+well\b/i },
  { id: "en_leading_manufacturer", label: "we are a leading manufacturer", pattern: /\b(?:we\s+are|as)\s+a\s+(?:leading|professional|top|premier)\s+(?:manufacturer|supplier|factory)\b/i },
  { id: "en_delve_into", label: "delve into", pattern: /\bdelve\s+into\b/i },
  { id: "en_synergy", label: "synergy / synergies", pattern: /\bsynerg(?:y|ies|istic)\b/i },
  { id: "en_unlock_potential", label: "unlock your potential", pattern: /\bunlock\s+(?:your|the)\s+(?:full\s+)?potential\b/i },
  { id: "en_best_quality_lowest_price", label: "best quality and lowest price", pattern: /\b(?:best|high|superior)\s+quality\s+(?:and|with)\s+(?:the\s+)?(?:lowest|best|competitive)\s+price\b/i },
  { id: "en_competitive_price_high_quality", label: "competitive price and high quality", pattern: /\b(?:competitive|lowest|best)\s+price\s+(?:and|with)\s+(?:high|best|top)\s+quality\b/i },
  { id: "en_please_kindly", label: "please kindly", pattern: /\bplease\s+kindly\b/i },
  { id: "en_dear_sir_madam", label: "Dear Sir or Madam", pattern: /\bdear\s+sir\s*(?:\/|or|&)\s*madam\b/i },
  { id: "en_to_whom_it_may_concern", label: "To whom it may concern", pattern: /\bto\s+whom\s+it\s+may\s+concern\b/i },
  { id: "en_early_reply", label: "looking forward to your early reply", pattern: /\blooking\s+forward\s+to\s+your\s+(?:early|prompt|kind)\s+(?:reply|response)\b/i },
  { id: "en_win_win", label: "win-win cooperation", pattern: /\bwin[\s-]win\s+(?:cooperation|partnership|relationship)\b/i },
  { id: "en_game_changer", label: "game-changer / revolutionize", pattern: /\b(?:game[\s-]changer|revolutionize\s+your|cutting[\s-]edge\s+solutions)\b/i },
  { id: "en_tap_into", label: "leverage / seamlessly elevate", pattern: /\b(?:seamlessly\s+elevate|supercharge\s+your\s+supply\s+chain)\b/i },
  { id: "en_nice_day", label: "have a nice day + factory intro", pattern: /\bglad\s+to\s+hear\s+that\s+you\s+are\s+in\s+the\s+market\s+for\b/i },
  { id: "en_in_china_for_years", label: "specialized in ... for over X years in China", pattern: /\bspecializ(?:ed|ing)\s+in\s+[\w\s]{2,40}\s+for\s+(?:over|more\s+than)\s+\d+\s+years\s+in\s+china\b/i },

  // German clichés
  { id: "de_hoffe_geht_gut", label: "ich hoffe es geht Ihnen gut", pattern: /\bich\s+hoffe(?:,\s*|\s+)es\s+geht\s+ihnen\s+gut\b/i },
  { id: "de_fuehrender_hersteller", label: "wir sind ein führender Hersteller", pattern: /\bwir\s+sind\s+ein\s+f[üu]hrender\s+hersteller\b/i },
  { id: "de_hoechste_qualitaet_niedrigster_preis", label: "höchste Qualität zum niedrigsten Preis", pattern: /\bh[öo]chste\s+qualit[äa]t\s+(?:zum|und)\s+(?:niedrigsten|besten)\s+preis\b/i },

  // French clichés
  { id: "fr_espere_trouve_bien", label: "j'espère que cet e-mail vous trouve bien", pattern: /j['’]esp[èe]re\s+que\s+(?:cet\s+e-?mail|ce\s+message)\s+vous\s+trouve\s+bien/i },
  { id: "fr_fabricant_leader", label: "nous sommes un fabricant leader", pattern: /\bnous\s+sommes\s+un\s+fabricant\s+leader\b/i },

  // Spanish clichés
  { id: "es_espero_encuentre_bien", label: "espero que este correo le encuentre bien", pattern: /\bespero\s+que\s+este\s+(?:correo|mensaje)\s+(?:le|te)\s+encuentre\s+bien\b/i },
  { id: "es_fabricante_lider", label: "somos un fabricante líder", pattern: /\bsomos\s+un\s+fabricante\s+l[íi]der\b/i },

  // Arabic clichés
  { id: "ar_hope_finds_well", label: "أتمنى أن يصلك هذا البريد وأنت بخير", pattern: /أتمنى\s+أن\s+يصلك\s+هذا\s+البريد\s+وأنت\s+بخير/ },
  { id: "ar_leading_manufacturer", label: "نحن مصنع رائد في الصين", pattern: /نحن\s+(?:شركة|مصنع)\s+رائد(?:ة)?\s+في\s+الصين/ },

  // Japanese clichés
  { id: "ja_generic_mass_opener", label: "拝啓 時下ますますご清栄", pattern: /拝啓[\s\S]{0,12}時下ますますご清栄/ },
  { id: "ja_leading_maker", label: "中国の大手メーカーです", pattern: /中国の(?:大手|トップ)メーカー(?:です|でございます)/ },
];

export const SCENARIO_WORD_LIMITS: Record<
  OutreachScenario,
  { targetMin: number; targetMax: number; hardMax: number; jaCharMax: number }
> = {
  cold_outreach: { targetMin: 45, targetMax: 135, hardMax: 175, jaCharMax: 520 },
  expo_followup: { targetMin: 50, targetMax: 165, hardMax: 180, jaCharMax: 600 },
  radar_strike: { targetMin: 40, targetMax: 125, hardMax: 165, jaCharMax: 480 },
};

/**
 * Counts words for space-delimited scripts (EN/DE/FR/ES/AR) and estimates equivalent
 * word count for Japanese (JA) where spaces are omitted (~2.4 Japanese chars per word).
 */
export function countEffectiveWords(text: string, language: OutreachLanguage): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  if (language === "ja") {
    const latinWords = (trimmed.match(/[A-Za-z0-9][A-Za-z0-9._/-]*/g) ?? []).length;
    const cjkChars = (trimmed.match(/[\u3040-\u30FF\u3400-\u9FFF]/g) ?? []).length;
    return latinWords + Math.round(cjkChars / 2.6);
  }
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function countSentences(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  const segments = cleaned
    .split(/[.!?。！？؟]+(?:\s+|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  return segments.length;
}

export function detectBannedCliches(text: string): Array<{ id: string; label: string; match: string }> {
  const hits: Array<{ id: string; label: string; match: string }> = [];
  for (const rule of BANNED_AI_CLICHE_RULES) {
    const m = text.match(rule.pattern);
    if (m) {
      hits.push({ id: rule.id, label: rule.label, match: m[0] });
    }
  }
  return hits;
}

function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function bodyMatchesToken(normBody: string, rawToken: string): boolean {
  const token = normalizeForMatch(rawToken);
  if (token.length < 2) return false;
  // For pure ASCII/Latin tokens, enforce word boundaries so "lead" never false-matches "leading"
  if (/^[a-z0-9][a-z0-9._/-]*$/i.test(token)) {
    const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(token)}(?:$|[^a-z0-9])`, "i");
    return re.test(normBody);
  }
  return normBody.includes(token);
}

/**
 * Verifies which FactAnchors are genuinely cited inside `text` by checking their
 * verifiable tokens (models, specs, certifications, expo names, radar phrases, registry IDs).
 */
export function findCitedFactAnchors(
  text: string,
  factAnchors: FactAnchor[],
): { citedFactIds: string[]; citedTokens: string[] } {
  const normBody = normalizeForMatch(text);
  const citedFactIds = new Set<string>();
  const citedTokens = new Set<string>();

  for (const anchor of factAnchors) {
    for (const rawToken of anchor.verifiableTokens) {
      if (bodyMatchesToken(normBody, rawToken)) {
        citedFactIds.add(anchor.id);
        citedTokens.add(rawToken);
      }
    }
  }

  return {
    citedFactIds: Array.from(citedFactIds),
    citedTokens: Array.from(citedTokens),
  };
}

export function auditOutreachDraft(params: {
  scenario: OutreachScenario;
  language: OutreachLanguage;
  emailSubject: string;
  emailBodyText: string;
  linkedinIcebreaker?: string;
  whatsappMessage?: string;
  factAnchors: FactAnchor[];
  rewrittenCount?: number;
}): AntiAiAuditResult {
  const violations: AntiAiViolation[] = [];
  const fullEmail = `${params.emailSubject}\n${params.emailBodyText}`;
  const wordCount = countEffectiveWords(params.emailBodyText, params.language);
  const charCount = params.emailBodyText.length;
  const limits = SCENARIO_WORD_LIMITS[params.scenario];

  // 1) Banned cliché scan across email, LinkedIn, and WhatsApp
  for (const hit of detectBannedCliches(fullEmail)) {
    violations.push({
      code: "banned_cliche",
      channel: "email",
      phrase: hit.match,
      detail: `Email contains banned AI/spam cliché "${hit.label}" (matched: "${hit.match}").`,
    });
  }

  if (params.linkedinIcebreaker) {
    for (const hit of detectBannedCliches(params.linkedinIcebreaker)) {
      violations.push({
        code: "banned_cliche",
        channel: "linkedin",
        phrase: hit.match,
        detail: `LinkedIn icebreaker contains banned cliché "${hit.label}".`,
      });
    }
    if (params.linkedinIcebreaker.length > 300) {
      violations.push({
        code: "linkedin_too_long",
        channel: "linkedin",
        detail: `LinkedIn icebreaker is ${params.linkedinIcebreaker.length} chars (max 300).`,
      });
    }
  }

  if (params.whatsappMessage) {
    for (const hit of detectBannedCliches(params.whatsappMessage)) {
      violations.push({
        code: "banned_cliche",
        channel: "whatsapp",
        phrase: hit.match,
        detail: `WhatsApp message contains banned cliché "${hit.label}".`,
      });
    }
    if (params.whatsappMessage.length > 260) {
      violations.push({
        code: "whatsapp_too_long",
        channel: "whatsapp",
        detail: `WhatsApp message is ${params.whatsappMessage.length} chars (max 260).`,
      });
    }
    const waSentences = countSentences(params.whatsappMessage);
    if (waSentences < 1 || waSentences > 4) {
      violations.push({
        code: "whatsapp_sentence_count",
        channel: "whatsapp",
        detail: `WhatsApp message has ${waSentences} sentences (target 2-3 short sentences).`,
      });
    }
    // Reject verbatim full-email paste into WhatsApp
    if (
      params.emailBodyText.length > 140 &&
      normalizeForMatch(params.whatsappMessage) === normalizeForMatch(params.emailBodyText).slice(0, params.whatsappMessage.length)
    ) {
      violations.push({
        code: "whatsapp_not_conversational",
        channel: "whatsapp",
        detail: "WhatsApp message must be a conversational 2-3 sentence note, not a copy-paste of the email.",
      });
    }
  }

  // 2) Length constraint check (<= 180 words hard cap per PDF #3 §4.1)
  if (params.language === "ja") {
    if (charCount > limits.jaCharMax) {
      violations.push({
        code: "word_count_too_high",
        channel: "email",
        detail: `Japanese email body is ${charCount} chars (max ${limits.jaCharMax} chars).`,
      });
    }
  } else if (wordCount > limits.hardMax) {
    violations.push({
      code: "word_count_too_high",
      channel: "email",
      detail: `Email body is ${wordCount} words (hard max ${limits.hardMax} words; target ${limits.targetMin}-${limits.targetMax}).`,
    });
  }

  if (wordCount < 20) {
    violations.push({
      code: "word_count_too_low",
      channel: "email",
      detail: `Email body is too short (${wordCount} words); must present concrete fact + value + clear CTA.`,
    });
  }

  // 3) Mandatory >= 1 verifiable real fact citation check
  const { citedFactIds, citedTokens } = findCitedFactAnchors(fullEmail, params.factAnchors);
  if (params.factAnchors.length > 0 && citedFactIds.length === 0) {
    violations.push({
      code: "missing_verifiable_fact",
      channel: "email",
      detail: "Email must explicitly cite at least 1 verifiable fact from evidence.json, expo notes, or radar snapshots.",
    });
  }

  // 4) Target-language compliance check (prevents LLMs from drifting back to English when non-EN is requested)
  if (!matchesTargetLanguage(params.emailBodyText, params.language)) {
    violations.push({
      code: "language_mismatch",
      channel: "email",
      detail: `Email body does not match requested target language "${params.language}". Write the entire message natively in "${params.language}".`,
    });
  }

  return {
    passed: violations.length === 0,
    wordCount,
    charCount,
    violations,
    citedFactIds,
    citedTokens,
    rewrittenCount: params.rewrittenCount ?? 0,
  };
}

export function matchesTargetLanguage(text: string, language: OutreachLanguage): boolean {
  if (!text.trim()) return false;
  switch (language) {
    case "ja":
      return /[\u3040-\u30FF]/.test(text);
    case "ar":
      return /[\u0600-\u06FF]{4,}/.test(text);
    case "de":
      return /\b(?:Sie|Ihnen|Ihr|Sehr|Guten|Grüße|Grüsse|für|und|mit|wir|bei|über|Anhang)\b/i.test(text);
    case "fr":
      return /\b(?:Bonjour|vous|votre|nous|pour|avec|Cordialement|Suite|pièce|jointe|chez)\b/i.test(text);
    case "es":
      return /\b(?:Estimado|Estimada|Hola|usted|nosotros|para|con|saludo|adjunto|nuestra|nuestro|sobre)\b/i.test(text);
    case "en":
    default:
      return /[A-Za-z]{3,}/.test(text);
  }
}

export function buildRewriteFeedbackPrompt(audit: AntiAiAuditResult, factAnchors: FactAnchor[]): string {
  const issues = audit.violations.map((v, i) => `${i + 1}. [${v.channel}/${v.code}] ${v.detail}`).join("\n");
  const topFacts = factAnchors
    .slice(0, 4)
    .map((f) => `- (${f.source}) ${f.factText} [must include one of: ${f.verifiableTokens.slice(0, 4).join(", ")}]`)
    .join("\n");

  return [
    "Your previous draft failed the strict Anti-AI & Fact-Anchor Quality Gate. Rewrite it in-place fixing EVERY issue below:",
    issues,
    "",
    "Verified ground-truth facts you MUST anchor (cite at least 1 exact token verbatim):",
    topFacts,
    "",
    "Return ONLY valid JSON matching the exact schema. Keep it crisp, specific, peer-to-peer, and completely free of generic templates.",
  ].join("\n");
}
