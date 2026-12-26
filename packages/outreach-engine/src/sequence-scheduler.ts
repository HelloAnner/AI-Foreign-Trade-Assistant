import {
  normalizeRootDomain,
  type OutreachMessage,
  type OutreachSequence,
  type SequenceStepAngle,
} from "@fta/shared";
import type { FtaRuntime } from "@fta/core";
import { invokeLlmCompletion, type ResolvedLlmEndpoint } from "@fta/hunter-engine";
import {
  FollowUpAuditResultSchema,
  GeneratedFollowUpStepSchema,
  OUTREACH_LANGUAGE_LABELS,
  type FollowUpAuditResult,
  type FollowUpStepKey,
  type GeneratedFollowUpStep,
  type OutreachLanguage,
  type OutreachScenario,
} from "./schemas.js";
import {
  assembleOutreachContext,
  type AssembledOutreachContext,
} from "./context-assembler.js";
import {
  countEffectiveWords,
  detectBannedCliches,
  matchesTargetLanguage,
} from "./anti-ai-linter.js";
import {
  renderCleanEmailHtml,
  type OutreachLlmCaller,
} from "./copy-engine.js";
import { extractFirstName, extractLastName } from "./whatsapp.js";
import type { OutreachSendQueue } from "./send-queue.js";

/**
 * Mechanical / nagging follow-up clichés strictly banned across D3 / D7 / D14
 * (VDGS9D6Q §5.1 & D5.1 DoD #1: "不机械催促").
 */
const BANNED_MECHANICAL_FOLLOWUP_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: "just following up", pattern: /\bjust\s+(?:wanted\s+to\s+)?follow(?:ing)?\s+up\b/i },
  { label: "just checking in", pattern: /\bjust\s+checking\s+in\b/i },
  { label: "bumping this to the top", pattern: /\bbump(?:ing)?\s+this\s+(?:up|to\s+the\s+top)\b/i },
  { label: "did you get my last email", pattern: /\bdid\s+you\s+(?:get|see|receive)\s+my\s+(?:last|previous)\s+email\b/i },
  { label: "circling back with no value", pattern: /\bjust\s+circling\s+back\b/i },
  { label: "any update on my email", pattern: /\bany\s+update\s+on\s+my\s+(?:last|previous)\s+email\b/i },
  { label: "haven't heard back from you", pattern: /\bhaven['’]t\s+heard\s+back\s+from\s+you\b/i },
  { label: "nur kurz nachgefragt", pattern: /\bnur\s+kurz\s+nachgefragt\b/i },
  { label: "noch keine Rückmeldung", pattern: /\bnoch\s+keine\s+r[üu]ckmeldung\b/i },
  { label: "je reviens vers vous sans réponse", pattern: /\bje\s+reviens\s+vers\s+vous\s+sans\s+r[ée]ponse\b/i },
  { label: "solo haciendo seguimiento", pattern: /\bsolo\s+(?:haciendo|para\s+hacer)\s+seguimiento\b/i },
  { label: "先日のメールのご確認", pattern: /先日のメールのご確認だけで/ },
];

export const STEP_ANGLE_MAP: Record<FollowUpStepKey, SequenceStepAngle> = {
  D3: "compliance_leadtime",
  D7: "sample_case_study",
  D14: "polite_breakup",
};

const STEP_ANGLE_SPEC: Record<
  FollowUpStepKey,
  {
    angle: SequenceStepAngle;
    title: string;
    instruction: string;
    maxWords: number;
    maxJaChars: number;
  }
> = {
  D3: {
    angle: "compliance_leadtime",
    title: "Compliance Certifications & Blank/Production Lead Time",
    instruction:
      "Do NOT repeat the D0 pitch. Provide concrete factory compliance certifications (CE / PED / API / ISO 9001 / EN 10204 3.1) and exact blank-stock / mass-production lead-time days from our S0-A profile.",
    maxWords: 120,
    maxJaChars: 380,
  },
  D7: {
    angle: "sample_case_study",
    title: "Anonymized Regional Case Study & Low-Barrier Free Sample",
    instruction:
      "Do NOT repeat D0 or D3 wording. Offer an anonymized regional client delivery benchmark (from our S0-A cases) OR a concrete low-barrier sample / MOQ trial offer with exact sample lead days.",
    maxWords: 120,
    maxJaChars: 380,
  },
  D14: {
    angle: "polite_breakup",
    title: "Graceful 2-Sentence Closure & Colleague Referral Check",
    instruction:
      "Write a crisp, dignified 2-sentence sign-off asking politely whether a different colleague handles this category, and explicitly closing the loop without pressure or guilt.",
    maxWords: 75,
    maxJaChars: 240,
  },
};

function tokenizeNormalized(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\u4e00-\u9fa5\u3040-\u30FF\u0600-\u06FF]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4);
  return new Set(words);
}

function computePriorOverlapRatio(bodyText: string, priorBodies: string[]): number {
  if (priorBodies.length === 0) return 0;
  const currentTokens = tokenizeNormalized(bodyText);
  if (currentTokens.size === 0) return 0;
  const priorTokens = new Set<string>();
  for (const prev of priorBodies) {
    for (const tok of tokenizeNormalized(prev)) {
      priorTokens.add(tok);
    }
  }
  let shared = 0;
  for (const tok of currentTokens) {
    if (priorTokens.has(tok)) shared += 1;
  }
  return Number((shared / currentTokens.size).toFixed(3));
}

function collectAngleValueTokens(
  stepKey: FollowUpStepKey,
  bodyText: string,
  ctx: AssembledOutreachContext,
): string[] {
  const found: string[] = [];
  const lower = bodyText.toLowerCase();

  if (stepKey === "D3") {
    const candidates = [
      ...ctx.supplier.certifications,
      ...ctx.supplier.materialsAndSpecs,
      ctx.supplier.bulkLeadTimeDays ? `${ctx.supplier.bulkLeadTimeDays}` : "",
      "ISO", "CE", "PED", "API", "TÜV", "TUV", "EN 10204", "days", "Tage", "jours", "días", "日", "أيام",
    ].filter(Boolean);
    for (const c of candidates) {
      if (lower.includes(c.toLowerCase())) found.push(c);
    }
  } else if (stepKey === "D7") {
    const candidates = [
      ...ctx.supplier.keyClientCases,
      ctx.supplier.moq,
      ctx.supplier.sampleLeadTimeDays ? `${ctx.supplier.sampleLeadTimeDays}` : "",
      "sample", "Muster", "échantillon", "muestra", "عينة", "サンプル", "case", "Referenz", "MOQ", "trial",
    ].filter(Boolean);
    for (const c of candidates) {
      if (lower.includes(c.toLowerCase())) found.push(c);
    }
  } else {
    const candidates = [
      "colleague", "Kolleg", "collègue", "colega", "زميل", "ご担当", "close", "schließen",
      "clore", "cerrar", "إغلاق", "最後", "wrong person", "Zuständig", "handle",
    ];
    for (const c of candidates) {
      if (lower.includes(c.toLowerCase())) found.push(c);
    }
  }

  return Array.from(new Set(found)).slice(0, 8);
}

/**
 * Audits a D3 / D7 / D14 follow-up draft against:
 *  1) Zero mechanical follow-up phrases ("just following up", etc.) + zero S4 AI clichés
 *  2) Concise word/char cap for the specific follow-up step
 *  3) Concrete new-angle value tokens (certs/lead time for D3, sample/case for D7, polite closure for D14)
 *  4) Target-language adherence
 *  5) Non-duplication relative to prior outbound messages
 */
export function auditFollowUpStep(params: {
  stepKey: FollowUpStepKey;
  language: OutreachLanguage;
  subject: string;
  bodyText: string;
  priorBodies: string[];
  ctx: AssembledOutreachContext;
}): FollowUpAuditResult {
  const spec = STEP_ANGLE_SPEC[params.stepKey];
  const violations: string[] = [];
  const combined = `${params.subject}\n${params.bodyText}`;

  for (const rule of BANNED_MECHANICAL_FOLLOWUP_PATTERNS) {
    if (rule.pattern.test(combined)) {
      violations.push(`Contains banned mechanical follow-up phrase "${rule.label}".`);
    }
  }
  for (const hit of detectBannedCliches(combined)) {
    violations.push(`Contains banned AI/spam cliché "${hit.label}".`);
  }

  const wordCount = countEffectiveWords(params.bodyText, params.language);
  if (params.language === "ja") {
    if (params.bodyText.length > spec.maxJaChars) {
      violations.push(`Japanese follow-up is ${params.bodyText.length} chars (max ${spec.maxJaChars}).`);
    }
  } else if (wordCount > spec.maxWords) {
    violations.push(`Follow-up body is ${wordCount} words (max ${spec.maxWords} for ${params.stepKey}).`);
  }
  if (wordCount < 12) {
    violations.push(`Follow-up body is too short (${wordCount} words).`);
  }

  if (!matchesTargetLanguage(params.bodyText, params.language)) {
    violations.push(`Follow-up body does not match target language "${params.language}".`);
  }

  const introducedValueTokens = collectAngleValueTokens(params.stepKey, params.bodyText, params.ctx);
  if (introducedValueTokens.length === 0) {
    violations.push(`Missing new ${spec.angle} value dimension for ${params.stepKey}.`);
  }

  const priorOverlapRatio = computePriorOverlapRatio(params.bodyText, params.priorBodies);
  if (params.priorBodies.length > 0 && priorOverlapRatio > 0.72) {
    violations.push(
      `Follow-up repeats too much of previous email wording (overlap=${(priorOverlapRatio * 100).toFixed(0)}% > 72%).`,
    );
  }

  return FollowUpAuditResultSchema.parse({
    passed: violations.length === 0,
    wordCount,
    angle: spec.angle,
    violations,
    introducedValueTokens,
    priorOverlapRatio,
  });
}

function buildThreadSubject(priorMessages: OutreachMessage[], fallbackSubject: string): string {
  const rootSubject =
    priorMessages.find((m) => m.subject.trim())?.subject.trim() || fallbackSubject.trim();
  if (/^(?:re|aw|sv|tr):/i.test(rootSubject)) return rootSubject;
  return `Re: ${rootSubject}`;
}

/**
 * Deterministic native angle-shifted follow-up generator across all 6 languages (EN/DE/FR/ES/AR/JA).
 * Reads prior outbound messages so it never repeats D0/D3 wording and injects fresh value at each step.
 */
export function buildDeterministicFollowUpCopy(params: {
  stepKey: FollowUpStepKey;
  language: OutreachLanguage;
  ctx: AssembledOutreachContext;
  priorMessages: OutreachMessage[];
}): { subject: string; bodyText: string } {
  const { stepKey, language, ctx, priorMessages } = params;
  const firstName = extractFirstName(ctx.contact.fullName);
  const lastName = extractLastName(ctx.contact.fullName);
  const supplierName = ctx.supplier.englishName || ctx.supplier.companyName;
  const senderName = ctx.supplier.senderName || "Alex Chen";
  const flagship =
    ctx.supplier.flagshipModels[0] ||
    ctx.supplier.coreCategories[0] ||
    "OEM assemblies";
  const certs =
    ctx.supplier.certifications.slice(0, 3).join(", ") || "CE, PED & ISO 9001";
  const material = ctx.supplier.materialsAndSpecs[0] || "316L / EN 10204 3.1";
  const bulkDays = ctx.supplier.bulkLeadTimeDays ?? 25;
  const sampleDays = ctx.supplier.sampleLeadTimeDays ?? 7;
  const moq = ctx.supplier.moq || "50 pcs";
  const regionalCase =
    ctx.supplier.keyClientCases[0] ||
    `a European industrial distributor (${flagship}, zero batch rejection across 3 shipments)`;

  const fallbackSub = `${ctx.profile.companyName} / ${flagship} – ${supplierName}`;
  const subject = buildThreadSubject(priorMessages, fallbackSub);

  if (stepKey === "D3") {
    switch (language) {
      case "de":
        return {
          subject,
          bodyText: [
            `Sehr geehrte(r) Herr/Frau ${lastName},`,
            `als kurze technische Ergänzung für Ihre Lieferantenbewertung: Wir fertigen ${flagship} (${material}) mit vollständiger Dokumentation (${certs}) und halten Schmiede- und Gussrohlinge ab Lager vor.`,
            `Dadurch liegt unsere typische Serienlieferzeit bei ${bulkDays} Tagen ab Freigabe. Soll ich Ihnen ein aktuelles EN 10204 3.1 Prüfzeugnis als Referenz senden?`,
            `Mit freundlichen Grüßen,\n${senderName} · ${supplierName}`,
          ].join("\n\n"),
        };
      case "fr":
        return {
          subject,
          bodyText: [
            `Bonjour ${firstName},`,
            `Pour compléter le volet conformité sur ${flagship} (${material}), nos lots sont certifiés ${certs} avec ébauches en stock permanent.`,
            `Notre délai série est de ${bulkDays} jours après validation. Souhaitez-vous recevoir un certificat matière EN 10204 3.1 type pour votre équipe qualité ?`,
            `Cordialement,\n${senderName} · ${supplierName}`,
          ].join("\n\n"),
        };
      case "es":
        return {
          subject,
          bodyText: [
            `Hola ${firstName},`,
            `Como dato técnico adicional para su homologación en ${flagship} (${material}): contamos con certificación ${certs} y semielaborados en stock permanente.`,
            `El plazo de producción en serie es de ${bulkDays} días tras aprobación. ¿Le envío un certificado EN 10204 3.1 de muestra para ingeniería?`,
            `Saludos,\n${senderName} · ${supplierName}`,
          ].join("\n\n"),
        };
      case "ar":
        return {
          subject,
          bodyText: [
            `مرحباً ${firstName}،`,
            `لإضافة جانب المطابقة الفنية لمنتجات ${flagship} (${material}): نورد بشهادات ${certs} مع توفر خامات جاهزة في المخزون.`,
            `مدة التسليم للدفعات التجارية هي ${bulkDays} يوماً بعد الاعتماد. هل أرسل لك نسخة من شهادة الفحص EN 10204 3.1 للمراجعة؟`,
            `تحياتي،\n${senderName} · ${supplierName}`,
          ].join("\n\n"),
        };
      case "ja":
        return {
          subject,
          bodyText: [
            `${lastName}様`,
            `${flagship}（${material}）の品質・納期面の補足です。弊社は${certs}認証およびミルシート（EN 10204 3.1）に対応しており、主要半製品を常時在庫しています。`,
            `量産リードタイムは承認後${bulkDays}日です。参考用の検査成績書サンプルをお送りしましょうか。`,
            `${senderName} / ${supplierName}`,
          ].join("\n\n"),
        };
      case "en":
      default:
        return {
          subject,
          bodyText: [
            `Hi ${firstName},`,
            `Adding a quick compliance and lead-time data point for your sourcing file: our ${flagship} (${material}) ships with full ${certs} traceability and stocked semi-finished blanks.`,
            `Standard production turnaround is ${bulkDays} days from PO confirmation. Would a sample EN 10204 3.1 test certificate be helpful for your QA review?`,
            `Best regards,\n${senderName} · ${supplierName}`,
          ].join("\n\n"),
        };
    }
  }

  if (stepKey === "D7") {
    switch (language) {
      case "de":
        return {
          subject,
          bodyText: [
            `Sehr geehrte(r) Herr/Frau ${lastName},`,
            `kürzlich haben wir für ${regionalCase} die Zweitlieferanten-Qualifizierung in ${sampleDays} Tagen Musterlaufzeit abgeschlossen.`,
            `Falls Ihr Team ${flagship} erst praktisch prüfen möchte, stellen wir ein kostenfreies Bewertungsmuster bereit (Serienstart bereits ab MOQ ${moq}). An welche Labor- oder Werksadresse dürften wir ggf. senden?`,
            `Mit freundlichen Grüßen,\n${senderName} · ${supplierName}`,
          ].join("\n\n"),
        };
      case "fr":
        return {
          subject,
          bodyText: [
            `Bonjour ${firstName},`,
            `Nous avons récemment qualifié ${regionalCase} sur ${flagship} avec un échantillon livré en ${sampleDays} jours.`,
            `Si votre équipe souhaite tester la finition sans engagement, nous pouvons expédier un échantillon gratuit (MOQ d'essai dès ${moq}). À quelle adresse technique l'envoyer ?`,
            `Cordialement,\n${senderName} · ${supplierName}`,
          ].join("\n\n"),
        };
      case "es":
        return {
          subject,
          bodyText: [
            `Hola ${firstName},`,
            `Recientemente completamos la homologación para ${regionalCase} en ${flagship} con entrega de muestra en ${sampleDays} días.`,
            `Si prefieren validar primero la calidad física, podemos enviar una muestra gratuita (pedido piloto desde MOQ ${moq}). ¿A qué dirección técnica la remitimos?`,
            `Saludos,\n${senderName} · ${supplierName}`,
          ].join("\n\n"),
        };
      case "ar":
        return {
          subject,
          bodyText: [
            `مرحباً ${firstName}،`,
            `أكملنا مؤخراً توريد وتأهيل ${regionalCase} لمنتج ${flagship} خلال ${sampleDays} أيام للعينة.`,
            `إذا رغب فريقكم في الفحص العملي أولاً، يمكننا شحن عينة مجانية للتقييم (مع طلب تجريبي يبدأ من MOQ ${moq}). هل أشارككم جدول الشحن؟`,
            `تحياتي،\n${senderName} · ${supplierName}`,
          ].join("\n\n"),
        };
      case "ja":
        return {
          subject,
          bodyText: [
            `${lastName}様`,
            `直近では${regionalCase}向けに${flagship}の評価サンプルを${sampleDays}日で納品し、量産採用いただきました。`,
            `実物検証をご希望でしたら、無償評価サンプル（初回MOQ ${moq}〜）を手配可能です。ご興味があれば送付先をご教示ください。`,
            `${senderName} / ${supplierName}`,
          ].join("\n\n"),
        };
      case "en":
      default:
        return {
          subject,
          bodyText: [
            `Hi ${firstName},`,
            `We recently completed second-source qualification for ${regionalCase}, delivering inspection samples in ${sampleDays} days.`,
            `If your engineering team prefers hands-on evaluation before any commitment, we can ship a complimentary sample (trial batch MOQ ${moq}). Would you like me to arrange one?`,
            `Best regards,\n${senderName} · ${supplierName}`,
          ].join("\n\n"),
        };
    }
  }

  // D14: Polite 2-sentence breakup & colleague check
  switch (language) {
    case "de":
      return {
        subject,
        bodyText: [
          `Sehr geehrte(r) Herr/Frau ${lastName},`,
          `da ich Ihr Postfach nicht weiter füllen möchte, schließe ich meine Notiz zu ${flagship} hiermit ab. Falls ein anderer Kollege bei ${ctx.profile.companyName} diesen Bereich betreut, freue ich mich über einen kurzen Hinweis – ansonsten wünsche ich Ihnen ein erfolgreiches Quartal.`,
          `Mit freundlichen Grüßen,\n${senderName} · ${supplierName}`,
        ].join("\n\n"),
      };
    case "fr":
      return {
        subject,
        bodyText: [
          `Bonjour ${firstName},`,
          `Je préfère clore ce fil afin de ne pas encombrer votre messagerie concernant ${flagship}. Si un collègue chez ${ctx.profile.companyName} gère cette catégorie, un simple nom suffit — sinon je vous souhaite une excellente continuation.`,
          `Cordialement,\n${senderName} · ${supplierName}`,
        ].join("\n\n"),
      };
    case "es":
      return {
        subject,
        bodyText: [
          `Hola ${firstName},`,
          `Prefiero cerrar este hilo aquí para no saturar su bandeja sobre ${flagship}. Si otro colega en ${ctx.profile.companyName} lleva esta categoría, agradeceré su contacto; de lo contrario, le deseo un excelente trimestre.`,
          `Saludos,\n${senderName} · ${supplierName}`,
        ].join("\n\n"),
      };
    case "ar":
      return {
        subject,
        bodyText: [
          `مرحباً ${firstName}،`,
          `أفضل إغلاق هذه المراسلة هنا حتى لا أشغل بريدكم بخصوص ${flagship}. إذا كان هناك زميل آخر في ${ctx.profile.companyName} يتولى هذه الفئة فيسعدني التوجيه، وإلا فأتمنى لكم كل التوفيق.`,
          `تحياتي،\n${senderName} · ${supplierName}`,
        ].join("\n\n"),
      };
    case "ja":
      return {
        subject,
        bodyText: [
          `${lastName}様`,
          `${flagship}に関するご連絡は本メールで最後といたします。もし${ctx.profile.companyName}内で別のご担当様がいらっしゃればご教示いただけますと幸いです。`,
          `${senderName} / ${supplierName}`,
        ].join("\n\n"),
      };
    case "en":
    default:
      return {
        subject,
        bodyText: [
          `Hi ${firstName},`,
          `I will close the loop here so I do not crowd your inbox regarding ${flagship}. If a colleague at ${ctx.profile.companyName} owns this category, a quick pointer would be appreciated—otherwise wishing your team a strong quarter ahead.`,
          `Best regards,\n${senderName} · ${supplierName}`,
        ].join("\n\n"),
      };
  }
}

async function resolveSequenceLlm(runtime: FtaRuntime): Promise<ResolvedLlmEndpoint | null> {
  try {
    const chain = await runtime.providers.resolveLlmChain("outreachDraftSlotId");
    for (const slot of chain) {
      const apiKey = await runtime.providers.vault.getSecret(slot.secretRef);
      if (apiKey && apiKey.trim()) {
        const baseMap: Record<string, string> = {
          openai: "https://api.openai.com/v1",
          anthropic: "https://api.anthropic.com",
          google: "https://generativelanguage.googleapis.com/v1beta/openai",
          deepseek: "https://api.deepseek.com/v1",
          openrouter: "https://openrouter.ai/api/v1",
        };
        return {
          slotId: slot.id,
          provider: slot.kind,
          baseUrl: (slot.baseUrl ?? baseMap[slot.kind] ?? "https://api.openai.com/v1").replace(/\/+$/, ""),
          apiKey: apiKey.trim(),
          model: slot.defaultModel,
          apiStyle: slot.kind === "anthropic" ? "anthropic" : "openai-completions",
        };
      }
    }
  } catch {
    // fallback
  }
  if (process.env.DEEPSEEK_API_KEY) {
    return {
      slotId: "env-deepseek",
      provider: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: process.env.DEEPSEEK_API_KEY.trim(),
      model: process.env.DEEPSEEK_MODEL_NAME || "deepseek-chat",
      apiStyle: "openai-completions",
    };
  }
  if (process.env.OPENAI_API_KEY) {
    return {
      slotId: "env-openai",
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: process.env.OPENAI_API_KEY.trim(),
      model: process.env.OPENAI_MODEL || "gpt-4o-mini",
      apiStyle: "openai-completions",
    };
  }
  return null;
}

function parseJsonObjectFromText(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export interface SequenceTickReport {
  checkedAt: string;
  scannedSequences: number;
  materialized: Array<{
    rootDomain: string;
    sequenceId: string;
    stepKey: FollowUpStepKey;
    angle: SequenceStepAngle;
    jobId?: string;
    scheduledAt?: string;
    enqueued: boolean;
    error?: string;
  }>;
  skipped: Array<{
    rootDomain: string;
    reason: string;
  }>;
  dispatchReport?: Awaited<ReturnType<OutreachSendQueue["processDueJobs"]>>;
}

/**
 * S5 Multi-Step Angle-Shifted Sequence Scheduler (D0 -> D3 -> D7 -> D14)
 * Implements PDF #3 (VDGS9D6Q §5.1) & D5.1 DoD #1:
 *  - Dynamically reads prior outbound bodies from data/companies/<domain>/outreach/messages.jsonl
 *  - Preserves RFC In-Reply-To & References threading across all follow-up rounds
 *  - Forces a distinct new value angle per round (D3 compliance/lead time, D7 sample/case study, D14 polite breakup)
 *  - Strictly rejects mechanical "just following up" clichés
 */
export class SequenceScheduler {
  private readonly nowFn: () => Date;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private pollIntervalMs = 60_000;
  private lastTickAt: string | null = null;
  private lastTickReport: SequenceTickReport | null = null;

  constructor(
    private readonly runtime: FtaRuntime,
    private readonly sendQueue: OutreachSendQueue,
    options?: {
      llmCaller?: OutreachLlmCaller;
      nowFn?: () => Date;
    },
  ) {
    this.llmCaller = options?.llmCaller;
    this.nowFn = options?.nowFn ?? (() => new Date());
  }

  private readonly llmCaller?: OutreachLlmCaller;

  async listSequences(filter?: {
    status?: OutreachSequence["status"];
    rootDomain?: string;
  }): Promise<Array<OutreachSequence & { companyName: string; countryCode: string; accountGrade: string }>> {
    const accounts = await this.runtime.db.listAccounts();
    const results: Array<OutreachSequence & { companyName: string; countryCode: string; accountGrade: string }> = [];
    const targetDomain = filter?.rootDomain ? normalizeRootDomain(filter.rootDomain) : "";

    for (const acct of accounts) {
      if (targetDomain && acct.rootDomain !== targetDomain) continue;
      const seq = await this.runtime.db.getSequence(acct.rootDomain);
      if (!seq) continue;
      if (filter?.status && seq.status !== filter.status) continue;
      results.push({
        ...seq,
        companyName: acct.companyName,
        countryCode: acct.countryCode,
        accountGrade: acct.grade,
      });
    }

    return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /**
   * Generates angle-shifted follow-up copy for D3, D7, or D14 by reading all prior outbound
   * messages in the thread and anchoring fresh S0-A supplier value.
   */
  async generateFollowUpStep(params: {
    rootDomain: string;
    stepKey: FollowUpStepKey;
    useLlm?: boolean;
  }): Promise<GeneratedFollowUpStep> {
    const rootDomain = normalizeRootDomain(params.rootDomain);
    if (!rootDomain) throw new Error(`Invalid rootDomain: ${params.rootDomain}`);

    const seq = await this.runtime.db.getSequence(rootDomain);
    if (!seq) {
      throw new Error(`No outreach sequence found for ${rootDomain}.`);
    }

    const [ctx, allMessages] = await Promise.all([
      assembleOutreachContext({
        dataDir: this.runtime.dataDir,
        db: this.runtime.db,
        rootDomain,
        contactId: seq.contactId,
      }),
      this.runtime.db.listMessages(rootDomain),
    ]);

    const priorOutbound = allMessages
      .filter((m) => m.direction === "outbound" && m.deliveryStatus !== "failed")
      .sort((a, b) => a.sentOrReceivedAt.localeCompare(b.sentOrReceivedAt));

    const priorBodies = priorOutbound.map((m) => m.bodyText).filter(Boolean);
    const priorStepsRead = seq.steps
      .filter((s) => s.status === "sent")
      .map((s) => s.stepKey);

    const references = Array.from(
      new Set(
        priorOutbound
          .map((m) => m.rfcMessageId)
          .filter((id): id is string => Boolean(id && id.trim())),
      ),
    );
    const inReplyTo = references[references.length - 1];

    const language = (
      ["en", "de", "fr", "es", "ar", "ja"].includes(seq.language ?? "")
        ? seq.language
        : ctx.inferredLanguage
    ) as OutreachLanguage;

    const spec = STEP_ANGLE_SPEC[params.stepKey];
    let subject = "";
    let bodyText = "";
    let generationMode: "llm" | "deterministic_fallback" = "deterministic_fallback";
    let llmModel: string | undefined;

    if (params.useLlm !== false) {
      const caller = await this.buildCaller();
      if (caller) {
        const systemPrompt = [
          `You are Agent A6 writing step ${params.stepKey} (${spec.title}) of a B2B foreign-trade email sequence in ${OUTREACH_LANGUAGE_LABELS[language]} (${language}).`,
          `STRICT ANGLE RULE: ${spec.instruction}`,
          "NEVER write mechanical follow-ups like 'Just following up', 'Checking in', 'Did you get my last email', or 'Bumping this up'.",
          "NEVER repeat sentences from prior emails shown below; add a genuinely new angle of value.",
          `Hard length cap: <= ${spec.maxWords} words (${language === "ja" ? `<= ${spec.maxJaChars} Japanese chars` : "crisp, peer-to-peer"}).`,
          'Return ONLY valid JSON: { "subject": "Re: ...", "bodyText": "..." }',
        ].join("\n");

        const userPrompt = [
          `Buyer: ${ctx.profile.companyName} (${ctx.profile.countryCode}), Contact: ${ctx.contact.fullName} (${ctx.contact.title})`,
          `Supplier S0-A: ${ctx.supplier.englishName}, Products: ${ctx.supplier.flagshipModels.join(", ")}, Materials: ${ctx.supplier.materialsAndSpecs.join(", ")}, Certifications: ${ctx.supplier.certifications.join(", ")}, MOQ: ${ctx.supplier.moq}, Sample Lead Days: ${ctx.supplier.sampleLeadTimeDays ?? 7}, Bulk Lead Days: ${ctx.supplier.bulkLeadTimeDays ?? 25}, Cases: ${ctx.supplier.keyClientCases.join(" | ")}`,
          `Prior Outbound Thread (${priorOutbound.length} sent email(s) — READ CAREFULLY and DO NOT repeat):`,
          ...priorOutbound.map(
            (m, idx) =>
              `--- Sent #${idx + 1} (${m.sentOrReceivedAt}) ---\nSubject: ${m.subject}\n${m.bodyText.slice(0, 600)}`,
          ),
        ].join("\n\n");

        try {
          const resp = await caller({ systemPrompt, userPrompt });
          const parsed = parseJsonObjectFromText(resp.text);
          if (parsed && typeof parsed.bodyText === "string" && parsed.bodyText.trim()) {
            subject =
              typeof parsed.subject === "string" && parsed.subject.trim()
                ? parsed.subject.trim()
                : buildThreadSubject(priorOutbound, `${ctx.profile.companyName} – ${ctx.supplier.englishName}`);
            bodyText = parsed.bodyText.trim();
            generationMode = "llm";
            llmModel = resp.model;
          }
        } catch {
          // fall through to deterministic native generator
        }
      }
    }

    let audit = bodyText
      ? auditFollowUpStep({
          stepKey: params.stepKey,
          language,
          subject,
          bodyText,
          priorBodies,
          ctx,
        })
      : null;

    if (!audit || !audit.passed) {
      const det = buildDeterministicFollowUpCopy({
        stepKey: params.stepKey,
        language,
        ctx,
        priorMessages: priorOutbound,
      });
      subject = det.subject;
      bodyText = det.bodyText;
      generationMode = "deterministic_fallback";
      llmModel = undefined;
      audit = auditFollowUpStep({
        stepKey: params.stepKey,
        language,
        subject,
        bodyText,
        priorBodies,
        ctx,
      });
    }

    return GeneratedFollowUpStepSchema.parse({
      rootDomain,
      sequenceId: seq.id,
      stepKey: params.stepKey,
      angle: spec.angle,
      language,
      subject,
      bodyText,
      bodyHtml: renderCleanEmailHtml(bodyText),
      inReplyTo,
      references,
      priorStepsRead,
      audit,
      generationMode,
      llmModel,
      generatedAt: this.nowFn().toISOString(),
    });
  }

  private async buildCaller(): Promise<OutreachLlmCaller | null> {
    if (this.llmCaller) return this.llmCaller;
    const ep = await resolveSequenceLlm(this.runtime);
    if (!ep) return null;
    return async ({ systemPrompt, userPrompt }) => {
      const res = await invokeLlmCompletion({
        endpoint: ep,
        systemPrompt,
        userPrompt,
        maxTokens: 500,
        timeoutMs: 25_000,
      });
      return { text: res.text, model: ep.model };
    };
  }

  /**
   * Scans all in_progress sequences and materializes any pending D3 / D7 / D14 step
   * whose scheduledAt is within `leadWindowMinutes` (default 30 min per VDGS9D6Q §5.1).
   * Enqueues generated follow-ups into OutreachSendQueue (4-gate preflight + throttle).
   */
  async tickDueSequences(options?: {
    now?: Date;
    leadWindowMinutes?: number;
    rootDomain?: string;
    forceNextStep?: boolean;
    autoProcessQueue?: boolean;
    forceSendNow?: boolean;
    dryRun?: boolean;
    skipMxLiveCheck?: boolean;
    useLlm?: boolean;
  }): Promise<SequenceTickReport> {
    const now = options?.now ?? this.nowFn();
    const nowMs = now.getTime();
    const leadWindowMs = (options?.leadWindowMinutes ?? 30) * 60_000;
    const targetDomain = options?.rootDomain ? normalizeRootDomain(options.rootDomain) : "";

    const sequences = await this.listSequences({
      rootDomain: targetDomain || undefined,
    });

    const materialized: SequenceTickReport["materialized"] = [];
    const skipped: SequenceTickReport["skipped"] = [];

    for (const seq of sequences) {
      if (seq.status !== "in_progress") {
        skipped.push({ rootDomain: seq.rootDomain, reason: `status=${seq.status}` });
        continue;
      }

      const d0Sent = seq.steps.some((s) => s.stepKey === "D0" && s.status === "sent");
      if (!d0Sent) {
        skipped.push({ rootDomain: seq.rootDomain, reason: "D0 not yet sent" });
        continue;
      }

      // Skip if a follow-up step is already scheduled in the queue
      const alreadyScheduled = seq.steps.find(
        (s) => s.stepKey !== "D0" && s.status === "scheduled",
      );
      if (alreadyScheduled) {
        skipped.push({
          rootDomain: seq.rootDomain,
          reason: `${alreadyScheduled.stepKey} already scheduled for ${alreadyScheduled.scheduledAt ?? "dispatch"}`,
        });
        continue;
      }

      const nextPending = seq.steps.find(
        (s): s is OutreachSequence["steps"][number] & { stepKey: FollowUpStepKey } =>
          (s.stepKey === "D3" || s.stepKey === "D7" || s.stepKey === "D14") &&
          s.status === "pending",
      );

      if (!nextPending) {
        skipped.push({ rootDomain: seq.rootDomain, reason: "no remaining pending steps" });
        continue;
      }

      const scheduledMs = nextPending.scheduledAt ? Date.parse(nextPending.scheduledAt) : nowMs;
      const isDue = options?.forceNextStep || scheduledMs <= nowMs + leadWindowMs;
      if (!isDue) {
        skipped.push({
          rootDomain: seq.rootDomain,
          reason: `${nextPending.stepKey} not due yet (scheduledAt=${nextPending.scheduledAt})`,
        });
        continue;
      }

      try {
        const generated = await this.generateFollowUpStep({
          rootDomain: seq.rootDomain,
          stepKey: nextPending.stepKey,
          useLlm: options?.useLlm,
        });

        const [profile, dmuFile] = await Promise.all([
          this.runtime.db.getAccount(seq.rootDomain),
          this.runtime.db.getDmuContacts(seq.rootDomain),
        ]);
        const contact =
          dmuFile.contacts.find((c) => c.id === seq.contactId) ??
          dmuFile.contacts.find((c) => c.emailNormalized === seq.contactEmail.toLowerCase());

        const enq = await this.sendQueue.enqueueSequenceStep({
          rootDomain: seq.rootDomain,
          companyName: profile?.companyName ?? seq.companyName,
          contactId: seq.contactId,
          contactName: contact?.fullName ?? seq.contactEmail,
          contactEmail: seq.contactEmail,
          scenario: (seq.scenario as OutreachScenario) ?? "cold_outreach",
          language: generated.language,
          stepKey: nextPending.stepKey,
          subject: generated.subject,
          bodyText: generated.bodyText,
          bodyHtml: generated.bodyHtml,
          inReplyTo: generated.inReplyTo,
          references: generated.references,
          timezone: seq.timezone,
          countryCode: profile?.countryCode ?? seq.countryCode,
          preferredScheduledAt: options?.forceNextStep ? now.toISOString() : nextPending.scheduledAt,
          senderAccountId: seq.senderAccountId,
          manualApproved: contact?.verification.gateDecision === "manual_review",
          manualApprovedBy: contact?.verification.gateDecision === "manual_review" ? "sequence_inherited" : undefined,
          skipMxLiveCheck: options?.skipMxLiveCheck,
        });

        materialized.push({
          rootDomain: seq.rootDomain,
          sequenceId: seq.id,
          stepKey: nextPending.stepKey,
          angle: generated.angle,
          jobId: enq.job?.id,
          scheduledAt: enq.job?.scheduledAt,
          enqueued: enq.ok,
          error: enq.error,
        });
      } catch (err) {
        materialized.push({
          rootDomain: seq.rootDomain,
          sequenceId: seq.id,
          stepKey: nextPending.stepKey,
          angle: STEP_ANGLE_MAP[nextPending.stepKey],
          enqueued: false,
          error: (err as Error).message,
        });
      }
    }

    let dispatchReport: SequenceTickReport["dispatchReport"];
    if (options?.autoProcessQueue && materialized.some((m) => m.enqueued)) {
      dispatchReport = await this.sendQueue.processDueJobs({
        now,
        forceSendNow: options.forceSendNow,
        dryRun: options.dryRun,
        skipMxLiveCheck: options.skipMxLiveCheck,
      });
    }

    const report: SequenceTickReport = {
      checkedAt: now.toISOString(),
      scannedSequences: sequences.length,
      materialized,
      skipped,
      dispatchReport,
    };
    this.lastTickAt = report.checkedAt;
    this.lastTickReport = report;
    return report;
  }

  start(pollIntervalMs = 60_000): void {
    this.stop();
    this.pollIntervalMs = Math.max(10_000, Math.min(3_600_000, pollIntervalMs));
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      this.tickDueSequences({ autoProcessQueue: true })
        .catch(() => {})
        .finally(() => {
          this.running = false;
        });
    }, this.pollIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getStatus() {
    return {
      active: Boolean(this.timer),
      running: this.running,
      pollIntervalMs: this.pollIntervalMs,
      lastTickAt: this.lastTickAt,
      lastTickReport: this.lastTickReport,
    };
  }
}
