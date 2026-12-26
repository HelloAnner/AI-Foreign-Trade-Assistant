import crypto from "node:crypto";
import path from "node:path";
import type { LlmProviderSlot } from "@fta/shared";
import { atomicWriteJson, readJsonFile, type FtaRuntime } from "@fta/core";
import { invokeLlmCompletion } from "@fta/hunter-engine";
import {
  OUTREACH_LANGUAGE_LABELS,
  OutreachDraftSchema,
  OutreachDraftsFileSchema,
  type FactAnchor,
  type GenerateDraftInput,
  type OutreachDraft,
  type OutreachLanguage,
  type OutreachPersonaStyle,
  type OutreachScenario,
  type UpdateDraftInput,
} from "./schemas.js";
import { assembleOutreachContext, type AssembledOutreachContext } from "./context-assembler.js";
import { auditOutreachDraft, buildRewriteFeedbackPrompt } from "./anti-ai-linter.js";
import { matchProductPdfAttachments } from "./pdf-matcher.js";
import {
  buildConversationalWhatsappScript,
  buildWaMeLink,
  enforceMaxWhatsappChars,
  extractFirstName,
  extractLastName,
} from "./whatsapp.js";
import { computeNextSendWindow } from "./timezone-scheduler.js";

export interface ResolvedOutreachLlm {
  slotId: string;
  provider: LlmProviderSlot["kind"];
  baseUrl: string;
  apiKey: string;
  model: string;
  apiStyle: "openai-completions" | "anthropic";
}

export type OutreachLlmCaller = (params: {
  systemPrompt: string;
  userPrompt: string;
}) => Promise<{ text: string; model: string }>;

function defaultLlmBaseUrl(kind: LlmProviderSlot["kind"]): string {
  switch (kind) {
    case "openai":
      return "https://api.openai.com/v1";
    case "anthropic":
      return "https://api.anthropic.com";
    case "google":
      return "https://generativelanguage.googleapis.com/v1beta/openai";
    case "deepseek":
      return "https://api.deepseek.com/v1";
    case "openrouter":
      return "https://openrouter.ai/api/v1";
    default:
      return "https://api.openai.com/v1";
  }
}

async function resolveOutreachLlmEndpoint(runtime: FtaRuntime): Promise<ResolvedOutreachLlm | null> {
  try {
    const chain = await runtime.providers.resolveLlmChain("outreachDraftSlotId");
    for (const slot of chain) {
      const apiKey = await runtime.providers.vault.getSecret(slot.secretRef);
      if (apiKey && apiKey.trim()) {
        return {
          slotId: slot.id,
          provider: slot.kind,
          baseUrl: (slot.baseUrl ?? defaultLlmBaseUrl(slot.kind)).replace(/\/+$/, ""),
          apiKey: apiKey.trim(),
          model: slot.defaultModel,
          apiStyle: slot.kind === "anthropic" ? "anthropic" : "openai-completions",
        };
      }
    }
  } catch {
    // fallback to env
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
  if (process.env.ANTHROPIC_API_KEY) {
    return {
      slotId: "env-anthropic",
      provider: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiKey: process.env.ANTHROPIC_API_KEY.trim(),
      model: process.env.ANTHROPIC_MODEL || "claude-3-5-sonnet-latest",
      apiStyle: "anthropic",
    };
  }
  return null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderCleanEmailHtml(bodyText: string): string {
  const paragraphs = bodyText
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p style="margin:0 0 12px 0;line-height:1.55;">${escapeHtml(p).replace(/\n/g, "<br/>")}</p>`);
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;color:#141413;">${paragraphs.join("")}</div>`;
}

function selectPrimaryFactForScenario(
  ctx: AssembledOutreachContext,
  scenario: OutreachScenario,
): FactAnchor {
  if (scenario === "radar_strike") {
    const radar = ctx.factAnchors.find((f) => f.source === "radar");
    if (radar) return radar;
  }
  if (scenario === "expo_followup") {
    const expo = ctx.factAnchors.find((f) => f.source === "expo");
    if (expo) return expo;
  }
  const ev = ctx.factAnchors.find((f) => f.source === "evidence" || f.source === "registry");
  return ev ?? ctx.factAnchors[0]!;
}

/**
 * Builds crisp, culturally authentic, zero-cliché, fact-anchored copy across all
 * 3 scenarios × 6 languages (EN/DE/FR/ES/AR/JA).
 * Used both as zero-API-key fallback and as safety fallback if LLM rewrite still violates Anti-AI linter.
 */
export function buildDeterministicNativeCopy(params: {
  ctx: AssembledOutreachContext;
  scenario: OutreachScenario;
  language: OutreachLanguage;
  personaStyle: OutreachPersonaStyle;
  attachedFilenames: string[];
}): {
  emailSubject: string;
  emailBodyText: string;
  linkedinIcebreaker: string;
  whatsappMessage: string;
} {
  const { ctx, scenario, language, personaStyle, attachedFilenames } = params;
  const primaryFact = selectPrimaryFactForScenario(ctx, scenario);
  const tokenHint = primaryFact.verifiableTokens[0] ?? ctx.profile.companyName;
  const factLine = primaryFact.factText.replace(/\s+/g, " ").trim().slice(0, 140);
  const firstName = extractFirstName(ctx.contact.fullName);
  const lastName = extractLastName(ctx.contact.fullName);

  const supplierName = ctx.supplier.englishName || ctx.supplier.companyName;
  const senderName = ctx.supplier.senderName || "Alex Chen";
  const senderTitle =
    personaStyle === "factory_owner"
      ? "Founder / Plant Director"
      : personaStyle === "account_executive"
        ? ctx.supplier.senderTitle || "Key Account Manager"
        : ctx.supplier.senderTitle || "Export Engineering Director";

  const flagship =
    ctx.supplier.flagshipModels[0] ||
    ctx.supplier.coreCategories[0] ||
    "precision OEM assemblies";
  const material = ctx.supplier.materialsAndSpecs[0] || "316L / EN 10204 3.1 traceable alloy";
  const certBadge =
    ctx.supplier.certifications.slice(0, 2).join(" & ") || "ISO 9001 & CE/PED compliance";
  const leadTime = ctx.supplier.bulkLeadTimeDays
    ? `${ctx.supplier.bulkLeadTimeDays} days`
    : "25-30 days";
  const moq = ctx.supplier.moq || "50 pcs trial batch";
  const expoName = ctx.expo.expoName || "the trade show";
  const pdfMention =
    attachedFilenames.length > 0 ? attachedFilenames[0]! : `${flagship} 1-page spec sheet`;

  let emailSubject = "";
  let emailBodyText = "";
  let linkedinIcebreaker = "";

  switch (language) {
    case "de": {
      const greeting = `Sehr geehrte(r) Herr/Frau ${lastName},`;
      if (scenario === "expo_followup") {
        emailSubject = `Nach unserem Gespräch (${expoName}): ${tokenHint} – ${supplierName}`;
        emailBodyText = [
          greeting,
          `vielen Dank für das direkte Gespräch auf der ${expoName} zu Ihrem Bedarf (${factLine}).`,
          `Wie besprochen sende ich Ihnen im Anhang ${pdfMention} für ${flagship} (${material}, ${certBadge}). Muster liefern wir ab MOQ ${moq}, Serienlieferzeit liegt bei ${leadTime}.`,
          `Passt nächste Woche ein 10-minütiger Technik-Call zu Toleranzen und Preisstaffel, oder benötigen Sie vorab ein Muster?`,
          `Mit freundlichen Grüßen,\n${senderName}\n${senderTitle} · ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `Hallo ${firstName}, danke für den Austausch auf der ${expoName} zu ${tokenHint}. Habe Ihnen gerade die ${flagship}-Unterlagen (${certBadge}) per Mail gesendet – freue mich auf die Vernetzung.`;
      } else if (scenario === "radar_strike") {
        emailSubject = `Zu Ihrem Update (${tokenHint}) – ${flagship} mit ${certBadge}`;
        emailBodyText = [
          greeting,
          `wir haben Ihre aktuelle Meldung gesehen: ${factLine}.`,
          `Für genau diesen Ausbau fertigen wir ${flagship} in ${material} mit ${certBadge} (Lieferzeit ${leadTime}, MOQ ${moq}). Im Anhang finden Sie ${pdfMention} zur schnellen technischen Vorprüfung.`,
          `Wäre eine Vergleichsofferte als Zweitlieferant für dieses Quartal für Ihr Einkaufsteam hilfreich?`,
          `Mit freundlichen Grüßen,\n${senderName}\n${senderTitle} · ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `Hallo ${firstName}, habe Ihr Update zu ${tokenHint} bei ${ctx.profile.companyName} verfolgt. Wir liefern ${flagship} (${certBadge}) direkt ab Werk – darf ich mich hier vernetzen?`;
      } else {
        const personaAngle =
          personaStyle === "factory_owner"
            ? `Als Werksleiter bei ${supplierName} produziere ich ${flagship} direkt ohne Zwischenhändler.`
            : `Bei ${supplierName} liefern wir ${flagship} (${material}, ${certBadge}) an europäische Industriekunden.`;
        emailSubject = `${ctx.profile.companyName} / ${tokenHint} – kurze technische Rückfrage`;
        emailBodyText = [
          greeting,
          `bei der Durchsicht von ${ctx.profile.companyName} fiel mir folgender Punkt auf: ${factLine}.`,
          `${personaAngle} Typische Serienlaufzeit liegt bei ${leadTime} ab MOQ ${moq}.`,
          `Darf ich Ihnen eine 1-seitige Spezifikation samt Prüfzeugnis für ${tokenHint} schicken, ohne Ihren Posteingang mit Anhängen zu belasten?`,
          `Mit freundlichen Grüßen,\n${senderName}\n${senderTitle} · ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `Hallo ${firstName}, mir ist bei ${ctx.profile.companyName} Ihr Fokus auf ${tokenHint} aufgefallen. Wir fertigen ${flagship} (${certBadge}) – freue mich über einen kurzen fachlichen Kontakt.`;
      }
      break;
    }

    case "fr": {
      const greeting = `Bonjour ${firstName},`;
      if (scenario === "expo_followup") {
        emailSubject = `Suite à ${expoName} : ${tokenHint} – ${supplierName}`;
        emailBodyText = [
          greeting,
          `Merci pour notre échange à ${expoName} au sujet de ${factLine}.`,
          `Vous trouverez en pièce jointe ${pdfMention} couvrant ${flagship} (${material}, certifié ${certBadge}), avec un MOQ dès ${moq} et un délai de ${leadTime}.`,
          `Souhaitez-vous recevoir un échantillon ou planifier un point technique de 10 minutes cette semaine ?`,
          `Cordialement,\n${senderName}\n${senderTitle} · ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `Bonjour ${firstName}, ravi de notre discussion à ${expoName} sur ${tokenHint}. Je viens de vous transmettre la fiche ${flagship} (${certBadge}) par e-mail.`;
      } else if (scenario === "radar_strike") {
        emailSubject = `Suite à votre annonce (${tokenHint}) – support ${flagship}`;
        emailBodyText = [
          greeting,
          `J'ai noté votre récente actualité chez ${ctx.profile.companyName} : ${factLine}.`,
          `Nous fabriquons ${flagship} (${material}, ${certBadge}) avec livraison en ${leadTime} dès ${moq}. Je joins ${pdfMention} pour votre équipe achats.`,
          `Serait-il utile d'évaluer une option de second-sourcing sur ce programme ?`,
          `Cordialement,\n${senderName}\n${senderTitle} · ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `Bonjour ${firstName}, félicitations pour votre actualité sur ${tokenHint}. Nous produisons ${flagship} (${certBadge}) en OEM – ravi de rester en contact.`;
      } else {
        emailSubject = `${ctx.profile.companyName} : question rapide sur ${tokenHint}`;
        emailBodyText = [
          greeting,
          `En examinant la gamme ${ctx.profile.companyName}, j'ai relevé ce point concret : ${factLine}.`,
          `Chez ${supplierName}, nous fabriquons ${flagship} (${material}) certifié ${certBadge}, avec MOQ ${moq} et délai ${leadTime}.`,
          `Puis-je vous envoyer notre fiche technique 1 page et nos tarifs FOB pour comparaison ?`,
          `Cordialement,\n${senderName}\n${senderTitle} · ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `Bonjour ${firstName}, j'ai remarqué votre gamme ${tokenHint} chez ${ctx.profile.companyName}. Nous fabriquons ${flagship} (${certBadge}) – ravi d'échanger ici.`;
      }
      break;
    }

    case "es": {
      const greeting = `Estimado/a ${firstName},`;
      if (scenario === "expo_followup") {
        emailSubject = `Seguimiento ${expoName}: ${tokenHint} – ${supplierName}`;
        emailBodyText = [
          greeting,
          `Gracias por nuestra conversación en ${expoName} sobre ${factLine}.`,
          `Adjunto ${pdfMention} con las especificaciones de ${flagship} (${material}, ${certBadge}). Trabajamos desde MOQ ${moq} con entrega en ${leadTime}.`,
          `¿Le envío una muestra para pruebas o coordinamos una llamada breve de 10 minutos esta semana?`,
          `Un saludo,\n${senderName}\n${senderTitle} · ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `Hola ${firstName}, un gusto coincidir en ${expoName} sobre ${tokenHint}. Ya le envié el PDF técnico de ${flagship} (${certBadge}) por correo.`;
      } else if (scenario === "radar_strike") {
        emailSubject = `Sobre su novedad (${tokenHint}) – suministro ${flagship}`;
        emailBodyText = [
          greeting,
          `Vi su reciente actualización en ${ctx.profile.companyName}: ${factLine}.`,
          `Fabricamos ${flagship} en ${material} con ${certBadge} (plazo ${leadTime}, MOQ ${moq}) y adjunto ${pdfMention} para revisión rápida.`,
          `¿Tiene sentido enviarle una cotización de respaldo para este nuevo proyecto?`,
          `Un saludo,\n${senderName}\n${senderTitle} · ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `Hola ${firstName}, vi la novedad de ${ctx.profile.companyName} sobre ${tokenHint}. Fabricamos ${flagship} (${certBadge}) para OEM – encantado de conectar.`;
      } else {
        emailSubject = `${ctx.profile.companyName} / ${tokenHint} – consulta técnica breve`;
        emailBodyText = [
          greeting,
          `Revisando la oferta de ${ctx.profile.companyName}, noté un detalle específico: ${factLine}.`,
          `En ${supplierName} producimos ${flagship} (${material}, ${certBadge}) con plazo de ${leadTime} y MOQ flexible desde ${moq}.`,
          `¿Me permite enviarle la ficha técnica de 1 página y condiciones de muestra?`,
          `Un saludo,\n${senderName}\n${senderTitle} · ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `Hola ${firstName}, vi su línea vinculada a ${tokenHint} en ${ctx.profile.companyName}. Producimos ${flagship} (${certBadge}) directo de planta – un gusto conectar.`;
      }
      break;
    }

    case "ar": {
      const greeting = `تحية طيبة أستاذ ${firstName}،`;
      if (scenario === "expo_followup") {
        emailSubject = `متابعة لقائنا في ${expoName}: ${tokenHint} – ${supplierName}`;
        emailBodyText = [
          greeting,
          `سعدت بالحديث معكم في ${expoName} حول احتياجاتكم المرتبطة بـ: ${factLine}.`,
          `أرفقت لكم ملف ${pdfMention} لمواصفات ${flagship} (${material}، شهادات ${certBadge})، بحد أدنى للطلب ${moq} ومدة تسليم ${leadTime}.`,
          `هل تفضلون شحن عينة للفحص الفني أم تنسيق مكالمة قصيرة لمدة 10 دقائق هذا الأسبوع؟`,
          `مع خالص التقدير،\n${senderName}\n${senderTitle} · ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `مرحباً ${firstName}، سعدت بلقائنا في ${expoName} حول ${tokenHint}. أرسلت لكم ملف ${flagship} (${certBadge}) عبر البريد وأسعد بالتواصل هنا.`;
      } else if (scenario === "radar_strike") {
        emailSubject = `بخصوص تحديثكم (${tokenHint}) – توريد ${flagship}`;
        emailBodyText = [
          greeting,
          `اطلعت على التحديث الأخير لدى ${ctx.profile.companyName}: ${factLine}.`,
          `ننتج ${flagship} بخامة ${material} ومعايير ${certBadge} بمدة تسليم ${leadTime} وحد أدنى ${moq}، وأرفقت ${pdfMention} للمراجعة السريعة.`,
          `هل ترغبون باستلام عرض سعر مرجعي كمورّد رديف لهذا المشروع؟`,
          `مع خالص التقدير،\n${senderName}\n${senderTitle} · ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `مرحباً ${firstName}، اطلعت على خبر ${tokenHint} لدى ${ctx.profile.companyName}. ننتج ${flagship} (${certBadge}) ويسعدني التواصل معكم هنا.`;
      } else {
        emailSubject = `${ctx.profile.companyName} – استفسار فني مختصر حول ${tokenHint}`;
        emailBodyText = [
          greeting,
          `خلال مراجعتي لمنتجات ${ctx.profile.companyName} لفت انتباهي: ${factLine}.`,
          `في ${supplierName} نصنّع ${flagship} (${material}) بشهادات ${certBadge}، مع مرونة طلب تبدأ من ${moq} وتسليم خلال ${leadTime}.`,
          `هل يمكنني إرسال ورقة المواصفات المختصرة وتفاصيل العينات للاطلاع؟`,
          `مع خالص التقدير،\n${senderName}\n${senderTitle} · ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `مرحباً ${firstName}، لاحظت تركيز ${ctx.profile.companyName} على ${tokenHint}. نصنّع ${flagship} (${certBadge}) مباشرة وأسعد بالتواصل.`;
      }
      break;
    }

    case "ja": {
      const greeting = `${ctx.profile.companyName}\n${lastName}様`;
      if (scenario === "expo_followup") {
        emailSubject = `${expoName}でのご面談のお礼（${tokenHint}／${supplierName}）`;
        emailBodyText = [
          greeting,
          `先日は${expoName}の弊社ブースにて、${factLine}についてお話しいただき誠にありがとうございました。`,
          `ご要望に合わせて、${flagship}（材質：${material}、認証：${certBadge}、最小ロット：${moq}、納期：${leadTime}）の資料「${pdfMention}」を添付いたしました。`,
          `評価用サンプルの手配、または10分ほどのオンライン仕様確認はいかがでしょうか。ご都合をお知らせください。`,
          `${senderName}\n${senderTitle} / ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `${lastName}様、${expoName}では${tokenHint}についてお話しでき感謝いたします。${flagship}（${certBadge}）の資料をメールでお送りしました。今後ともよろしくお願いいたします。`;
      } else if (scenario === "radar_strike") {
        emailSubject = `${tokenHint}のご発表について（${flagship}のご提案／${supplierName}）`;
        emailBodyText = [
          greeting,
          `貴社の最新発表（${factLine}）を拝見し、ご連絡いたしました。`,
          `弊社${supplierName}では${material}製${flagship}（${certBadge}対応・MOQ ${moq}・納期${leadTime}）を一貫生産しており、比較検討用の「${pdfMention}」を添付しております。`,
          `本案件のセカンドソース候補として、まずは参考見積書をお送りしてもよろしいでしょうか。`,
          `${senderName}\n${senderTitle} / ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `${lastName}様、${ctx.profile.companyName}様の${tokenHint}に関する発表を拝見しました。${flagship}（${certBadge}）を製造しており、ぜひ情報交換させてください。`;
      } else {
        emailSubject = `${ctx.profile.companyName}様 ${tokenHint}向け${flagship}のご案内`;
        emailBodyText = [
          greeting,
          `突然のご連絡失礼いたします。${supplierName}の${senderName}と申します。`,
          `貴社サイトの「${factLine}」を拝見し、${material}仕様の${flagship}（${certBadge}取得、MOQ ${moq}、量産納期${leadTime}）でお役に立てると考えご連絡しました。`,
          `まずは添付ファイルなしの簡単なご連絡ですが、1ページの技術仕様書とサンプル条件をお送りしてよろしいでしょうか。`,
          `${senderName}\n${senderTitle} / ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `${lastName}様、${ctx.profile.companyName}様の${tokenHint}を拝見しご連絡しました。${flagship}（${certBadge}）を自社工場で製造しております。つながり申請失礼いたします。`;
      }
      break;
    }

    case "en":
    default: {
      const greeting = `Hi ${firstName},`;
      if (scenario === "expo_followup") {
        emailSubject = `Following up from ${expoName} (${tokenHint}) – ${supplierName}`;
        emailBodyText = [
          greeting,
          `Good speaking with you at ${expoName} regarding ${factLine}.`,
          `As promised, I attached ${pdfMention} covering our ${flagship} (${material}, ${certBadge}). We run flexible trial batches from ${moq} with ${leadTime} production lead time.`,
          `Would you like us to ship a test sample to ${ctx.profile.city || "your team"}, or jump on a 10-minute spec call next week?`,
          `Best regards,\n${senderName}\n${senderTitle} · ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `Hi ${firstName}, great chatting at ${expoName} about ${tokenHint}. Just emailed over our ${flagship} (${certBadge}) PDF—happy to stay connected here.`;
      } else if (scenario === "radar_strike") {
        emailSubject = `Re: ${ctx.profile.companyName}'s update on ${tokenHint}`;
        emailBodyText = [
          greeting,
          `Noticed ${ctx.profile.companyName}'s recent update: ${factLine}.`,
          `We build ${flagship} in ${material} certified to ${certBadge} (${leadTime} lead time, MOQ ${moq}). I attached ${pdfMention} so your engineering and purchasing team can benchmark specs quickly.`,
          `Worth quoting as a backup supplier while you ramp this up?`,
          `Best,\n${senderName}\n${senderTitle} · ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `Hi ${firstName}, saw ${ctx.profile.companyName}'s news on ${tokenHint}. We manufacture ${flagship} (${certBadge}) direct from factory—would love to connect.`;
      } else {
        const personaLead =
          personaStyle === "factory_owner"
            ? `I run the plant at ${supplierName}, where we machine and test ${flagship} (${material}, ${certBadge}) in-house.`
            : personaStyle === "account_executive"
              ? `At ${supplierName}, we support regional distributors with ${flagship} (${material}, ${certBadge}) starting from ${moq} in ${leadTime}.`
              : `From an engineering standpoint, we manufacture ${flagship} (${material}, ${certBadge}) with full material traceability and ${leadTime} delivery (MOQ ${moq}).`;
        emailSubject = `Quick question on ${ctx.profile.companyName}'s ${tokenHint}`;
        emailBodyText = [
          greeting,
          `Looking through ${ctx.profile.companyName}, one detail stood out: ${factLine}.`,
          personaLead,
          `Keeping this first note light with no attachment—can I send over our 1-page ${flagship} spec sheet and sample terms for comparison?`,
          `Best,\n${senderName}\n${senderTitle} · ${supplierName}`,
        ].join("\n\n");
        linkedinIcebreaker = `Hi ${firstName}, noticed ${ctx.profile.companyName}'s work around ${tokenHint}. We manufacture ${flagship} (${certBadge}) direct—open to connecting?`;
      }
      break;
    }
  }

  const trimmedLinkedin =
    linkedinIcebreaker.length <= 300
      ? linkedinIcebreaker
      : `${linkedinIcebreaker.slice(0, 297).trimEnd()}...`;

  const whatsappMessage = buildConversationalWhatsappScript({
    scenario,
    language,
    contactName: ctx.contact.fullName,
    buyerCompany: ctx.profile.companyName,
    supplierName,
    senderName,
    factSnippet: tokenHint,
    valueHook: `${flagship} (${certBadge})`,
    expoName,
  });

  return {
    emailSubject,
    emailBodyText,
    linkedinIcebreaker: trimmedLinkedin,
    whatsappMessage,
  };
}

function buildLlmPrompts(params: {
  ctx: AssembledOutreachContext;
  scenario: OutreachScenario;
  language: OutreachLanguage;
  personaStyle: OutreachPersonaStyle;
  attachedFilenames: string[];
}): { systemPrompt: string; userPrompt: string } {
  const langName = OUTREACH_LANGUAGE_LABELS[params.language];
  const primaryFact = selectPrimaryFactForScenario(params.ctx, params.scenario);
  const topFacts = params.ctx.factAnchors
    .slice(0, 4)
    .map((f) => `- [${f.source}] ${f.factText} (verifiable tokens: ${f.verifiableTokens.slice(0, 4).join(", ")})`)
    .join("\n");

  const scenarioRules =
    params.scenario === "cold_outreach"
      ? "Scenario 1 (Cold Outreach): 90-130 words (hard max 165). Do NOT mention heavy attachments unless explicitly listed. Direct hook pointing to a real gap/product fact + 1 hard proof point + low-friction question. Also write a <=300 char LinkedIn icebreaker and a <=260 char 2-3 sentence conversational WhatsApp note."
      : params.scenario === "expo_followup"
        ? `Scenario 2 (Expo Follow-up): 110-155 words (hard max 175). First sentence MUST anchor the exhibition meeting (${params.ctx.expo.expoName || "trade show"}) and booth pain-point note. Reference attached PDF(s): ${params.attachedFilenames.join(", ") || "product spec sheet"}. Also write a crisp <=260 char 2-3 sentence conversational WhatsApp note and <=300 char LinkedIn note.`
        : `Scenario 3 (Radar Event Strike): 80-120 words (hard max 155). Open directly on the triggering radar signal change within 24h and pose 1 low-friction technical/sourcing question. Reference attached PDF(s): ${params.attachedFilenames.join(", ") || "matching cert/spec sheet"}. Also write a <=260 char WhatsApp note and <=300 char LinkedIn note.`;

  const etiquetteByLang: Record<OutreachLanguage, string> = {
    en: `Write in crisp, peer-to-peer international B2B English matching persona "${params.personaStyle}".`,
    de: "Write in authentic native German B2B business style (use formal 'Sie' / 'Sehr geehrte(r) Herr/Frau ...', concise engineering precision, zero direct translation from English).",
    fr: "Write in natural native French B2B style (formal 'vous', concise and direct).",
    es: "Write in natural native Spanish B2B style (professional 'usted', direct commercial tone).",
    ar: "Write in courteous, modern Gulf/MENA B2B Arabic (direct, respectful, clear technical terms).",
    ja: "Write in natural modern Japanese B2B keigo (敬語) WITHOUT archaic mass-mail openers like 拝啓 時下ますますご清栄.",
  };

  const systemPrompt = [
    "You are A6, a veteran foreign-trade export director drafting 1-to-1 B2B outreach messages.",
    "HARD ANTI-AI RULES:",
    "- NEVER use clichés: 'hope this email finds you well', 'we are a leading manufacturer', 'delve into', 'synergy', 'unlock your potential', 'best quality and lowest price', 'please kindly', 'looking forward to your early reply', 'ich hoffe es geht Ihnen gut', etc.",
    "- You MUST cite at least ONE exact verifiable token from the provided Ground-Truth Facts.",
    "- WhatsApp message MUST be 2-3 short conversational sentences (<= 260 characters), NEVER a copy of the email.",
    "- LinkedIn icebreaker MUST be <= 300 characters.",
    `- Target Language: ${langName} (${params.language}). ${etiquetteByLang[params.language]}`,
    "- Return ONLY a JSON object with keys: emailSubject, emailBodyText, linkedinIcebreaker, whatsappMessage.",
  ].join("\n");

  const userPrompt = [
    `REQUIRED OUTPUT LANGUAGE: ${langName} (${params.language}). Write emailSubject, emailBodyText, linkedinIcebreaker, and whatsappMessage strictly in ${langName}!`,
    scenarioRules,
    "",
    `Buyer Company: ${params.ctx.profile.companyName} (${params.ctx.profile.rootDomain}, ${params.ctx.profile.countryCode})`,
    `Recipient DMU: ${params.ctx.contact.fullName} (${params.ctx.contact.title || params.ctx.contact.normalizedRole})`,
    `Primary Fact to Anchor: ${primaryFact.factText}`,
    "All Ground-Truth Facts:",
    topFacts,
    "",
    `Our Factory: ${params.ctx.supplier.englishName} | Sender: ${params.ctx.supplier.senderName} (${params.ctx.supplier.senderTitle}, persona=${params.personaStyle})`,
    `Our Flagship Models: ${params.ctx.supplier.flagshipModels.slice(0, 3).join(", ") || params.ctx.supplier.coreCategories.slice(0, 3).join(", ")}`,
    `Our Certifications: ${params.ctx.supplier.certifications.slice(0, 4).join(", ") || "ISO 9001"}`,
    `MOQ / Lead Time: MOQ ${params.ctx.supplier.moq} / Bulk ${params.ctx.supplier.bulkLeadTimeDays ?? 30} days`,
    `Attached PDFs: ${params.attachedFilenames.join(", ") || "None (lightweight first touch)"}`,
    `REMINDER: Respond ONLY with JSON written natively in ${langName} (${params.language}).`,
  ].join("\n");

  return { systemPrompt, userPrompt };
}

function parseLlmDraftJson(raw: string): {
  emailSubject: string;
  emailBodyText: string;
  linkedinIcebreaker: string;
  whatsappMessage: string;
} | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const obj = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
    const emailSubject = typeof obj.emailSubject === "string" ? obj.emailSubject.trim() : "";
    const emailBodyText = typeof obj.emailBodyText === "string" ? obj.emailBodyText.trim() : "";
    const linkedinIcebreaker =
      typeof obj.linkedinIcebreaker === "string" ? obj.linkedinIcebreaker.trim().slice(0, 300) : "";
    const whatsappMessage =
      typeof obj.whatsappMessage === "string"
        ? enforceMaxWhatsappChars(obj.whatsappMessage.trim(), 260)
        : "";
    if (!emailSubject || !emailBodyText) return null;
    return { emailSubject, emailBodyText, linkedinIcebreaker, whatsappMessage };
  } catch {
    return null;
  }
}

export class OutreachCopyEngine {
  constructor(
    private readonly runtime: FtaRuntime,
    private readonly customLlmCaller?: OutreachLlmCaller,
  ) {}

  private draftsFilePath(rootDomain: string): string {
    return path.join(this.runtime.dataDir, "companies", rootDomain, "outreach", "drafts.json");
  }

  async listDraftsForCompany(rootDomain: string): Promise<OutreachDraft[]> {
    const file = await readJsonFile(this.draftsFilePath(rootDomain), OutreachDraftsFileSchema);
    return (file?.drafts ?? []).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async listAllDrafts(filter?: {
    rootDomain?: string;
    scenario?: OutreachScenario;
    status?: OutreachDraft["status"];
  }): Promise<OutreachDraft[]> {
    if (filter?.rootDomain) {
      let rows = await this.listDraftsForCompany(filter.rootDomain);
      if (filter.scenario) rows = rows.filter((d) => d.scenario === filter.scenario);
      if (filter.status) rows = rows.filter((d) => d.status === filter.status);
      return rows;
    }

    const accounts = await this.runtime.db.listAccounts();
    const nested = await Promise.all(accounts.map((a) => this.listDraftsForCompany(a.rootDomain)));
    let all = nested.flat();
    if (filter?.scenario) all = all.filter((d) => d.scenario === filter.scenario);
    if (filter?.status) all = all.filter((d) => d.status === filter.status);
    return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getDraft(rootDomain: string, draftId: string): Promise<OutreachDraft | null> {
    const drafts = await this.listDraftsForCompany(rootDomain);
    return drafts.find((d) => d.id === draftId) ?? null;
  }

  async saveDraft(draft: OutreachDraft): Promise<OutreachDraft> {
    const parsed = OutreachDraftSchema.parse({ ...draft, updatedAt: new Date().toISOString() });
    return this.runtime.db.lock.run(`company:${parsed.rootDomain}`, async () => {
      const filePath = this.draftsFilePath(parsed.rootDomain);
      const now = new Date().toISOString();
      const file =
        (await readJsonFile(filePath, OutreachDraftsFileSchema)) ??
        OutreachDraftsFileSchema.parse({ rootDomain: parsed.rootDomain, drafts: [], updatedAt: now });
      const idx = file.drafts.findIndex((d) => d.id === parsed.id);
      if (idx >= 0) file.drafts[idx] = parsed;
      else file.drafts.push(parsed);
      file.updatedAt = now;
      await atomicWriteJson(filePath, file);
      return parsed;
    });
  }

  /**
   * Generates a 1-to-1 fact-anchored, Anti-AI audited outreach draft covering:
   * - Email (subject + text + clean HTML)
   * - LinkedIn Icebreaker (<=300 chars)
   * - WhatsApp conversational short note (2-3 sentences, <=260 chars) + wa.me link
   * - Auto-matched Product PDF / Expo Proposal attachments respecting scenario rules
   * - Target-country IANA timezone work-window preview
   */
  async generateDraft(input: GenerateDraftInput): Promise<OutreachDraft> {
    const ctx = await assembleOutreachContext({
      dataDir: this.runtime.dataDir,
      db: this.runtime.db,
      rootDomain: input.rootDomain,
      contactId: input.contactId,
      customExpoNote: input.customExpoNote,
      customRadarNote: input.customRadarNote,
    });

    const scenario: OutreachScenario =
      input.scenario === "auto" ? ctx.inferredScenario : input.scenario;
    const language: OutreachLanguage = input.language ?? ctx.inferredLanguage;
    const personaStyle: OutreachPersonaStyle =
      input.personaStyle ?? ctx.supplier.communicationStyle;

    // Auto-match Product PDF & Expo Proposal attachments
    const pdfMatch = await matchProductPdfAttachments({
      dataDir: this.runtime.dataDir,
      db: this.runtime.db,
      rootDomain: ctx.rootDomain,
      profile: ctx.profile,
      scenario,
      language,
      latestRadar: ctx.latestRadar,
      extraQueryTerms: [input.customExpoNote ?? "", input.customRadarNote ?? ""],
      explicitAssetIds: input.selectedAttachmentIds,
    });

    const attachedFilenames = pdfMatch.candidates
      .filter((c) => pdfMatch.selectedIds.includes(c.assetId))
      .map((c) => c.filename);

    // Try LLM with 1-shot Anti-AI self-repair rewrite, then deterministic fallback
    const generated = await this.generateCopyWithAntiAiGuard({
      ctx,
      scenario,
      language,
      personaStyle,
      attachedFilenames,
      useLlm: input.useLlm,
    });

    const rawPhone = ctx.contact.whatsapp || ctx.contact.phone;
    const waLink = buildWaMeLink({
      rawPhone,
      countryCode: ctx.profile.countryCode,
      message: generated.whatsappMessage,
    });

    const windowPreview = computeNextSendWindow({
      timezone: ctx.timezone,
      countryCode: ctx.profile.countryCode,
    });

    const citedFactSet = new Set(generated.audit.citedFactIds);
    const citedFacts = ctx.factAnchors.filter((f) => citedFactSet.has(f.id));
    const now = new Date().toISOString();

    const draft = OutreachDraftSchema.parse({
      id: input.preferredDraftId || `drf_${crypto.randomBytes(6).toString("hex")}`,
      rootDomain: ctx.rootDomain,
      companyName: ctx.profile.companyName,
      contactId: ctx.contact.id,
      contactName: ctx.contact.fullName,
      contactTitle: ctx.contact.title,
      contactEmail: ctx.contact.email!,
      scenario,
      language,
      personaStyle,
      emailSubject: generated.emailSubject,
      emailBodyText: generated.emailBodyText,
      emailBodyHtml: renderCleanEmailHtml(generated.emailBodyText),
      linkedinIcebreaker: generated.linkedinIcebreaker,
      whatsappMessage: generated.whatsappMessage,
      whatsappPhoneRaw: rawPhone,
      whatsappPhoneE164: waLink.e164Digits,
      whatsappLink: waLink.url,
      factAnchors: ctx.factAnchors,
      citedFacts,
      attachments: pdfMatch.candidates,
      selectedAttachmentIds: pdfMatch.selectedIds,
      totalAttachmentBytes: pdfMatch.totalSelectedBytes,
      antiAiAudit: generated.audit,
      emailGate: {
        confidenceScore: ctx.contact.verification.confidenceScore,
        gateDecision: ctx.contact.verification.gateDecision,
        manualApproved: false,
        blockReasons: [],
      },
      timezone: windowPreview.timezone,
      countryCode: ctx.profile.countryCode,
      nextSendWindowAt: windowPreview.scheduledAt,
      localTimePreview: windowPreview.localNow.formatted,
      generationMode: generated.generationMode,
      llmModel: generated.llmModel,
      status: "draft_review",
      createdAt: now,
      updatedAt: now,
    });

    return this.saveDraft(draft);
  }

  /**
   * Updates an existing draft: supports 1-click language switch (EN/DE/FR/ES/AR/JA),
   * inline subject/body/WhatsApp edits, PDF attachment toggles, and yellow-contact manual approval.
   */
  async updateDraft(draftId: string, patch: UpdateDraftInput): Promise<OutreachDraft> {
    const existing = await this.getDraft(patch.rootDomain, draftId);
    if (!existing) {
      throw new Error(`Outreach draft "${draftId}" not found for ${patch.rootDomain}.`);
    }

    const languageChanged = Boolean(patch.language && patch.language !== existing.language);
    const personaChanged = Boolean(patch.personaStyle && patch.personaStyle !== existing.personaStyle);
    const nextLanguage = patch.language ?? existing.language;
    const nextPersona = patch.personaStyle ?? existing.personaStyle;

    // Recompute selected attachment list & total bytes if toggled
    let nextSelectedIds = patch.selectedAttachmentIds ?? existing.selectedAttachmentIds;
    let nextAttachments = existing.attachments;

    let emailSubject = patch.emailSubject ?? existing.emailSubject;
    let emailBodyText = patch.emailBodyText ?? existing.emailBodyText;
    let linkedinIcebreaker = patch.linkedinIcebreaker ?? existing.linkedinIcebreaker;
    let whatsappMessage = patch.whatsappMessage ?? existing.whatsappMessage;
    let generationMode = existing.generationMode;
    let llmModel = existing.llmModel;
    let audit = existing.antiAiAudit;

    if ((languageChanged || personaChanged) && patch.regenerateOnLanguageSwitch && !patch.emailBodyText) {
      const ctx = await assembleOutreachContext({
        dataDir: this.runtime.dataDir,
        db: this.runtime.db,
        rootDomain: existing.rootDomain,
        contactId: existing.contactId,
      });

      const pdfMatch = await matchProductPdfAttachments({
        dataDir: this.runtime.dataDir,
        db: this.runtime.db,
        rootDomain: ctx.rootDomain,
        profile: ctx.profile,
        scenario: existing.scenario,
        language: nextLanguage,
        latestRadar: ctx.latestRadar,
        explicitAssetIds: patch.selectedAttachmentIds ?? existing.selectedAttachmentIds,
      });
      nextAttachments = pdfMatch.candidates;
      nextSelectedIds = pdfMatch.selectedIds;

      const attachedFilenames = nextAttachments
        .filter((c) => nextSelectedIds.includes(c.assetId))
        .map((c) => c.filename);

      const regen = await this.generateCopyWithAntiAiGuard({
        ctx,
        scenario: existing.scenario,
        language: nextLanguage,
        personaStyle: nextPersona,
        attachedFilenames,
        useLlm: patch.useLlm ?? true,
      });
      emailSubject = regen.emailSubject;
      emailBodyText = regen.emailBodyText;
      linkedinIcebreaker = regen.linkedinIcebreaker;
      whatsappMessage = regen.whatsappMessage;
      generationMode = regen.generationMode;
      llmModel = regen.llmModel;
      audit = regen.audit;
    } else {
      // Re-run Anti-AI linter on manual edits
      audit = auditOutreachDraft({
        scenario: existing.scenario,
        language: nextLanguage,
        emailSubject,
        emailBodyText,
        linkedinIcebreaker,
        whatsappMessage,
        factAnchors: existing.factAnchors,
        rewrittenCount: existing.antiAiAudit.rewrittenCount,
      });
    }

    const selectedSet = new Set(nextSelectedIds);
    const totalAttachmentBytes = nextAttachments
      .filter((a) => selectedSet.has(a.assetId))
      .reduce((sum, a) => sum + a.sizeBytes, 0);

    const rawPhone = patch.whatsappPhoneRaw ?? existing.whatsappPhoneRaw;
    const waLink = buildWaMeLink({
      rawPhone,
      countryCode: existing.countryCode,
      message: whatsappMessage,
    });

    const citedSet = new Set(audit.citedFactIds);
    const citedFacts = existing.factAnchors.filter((f) => citedSet.has(f.id));

    const nextEmailGate = {
      ...existing.emailGate,
      ...(patch.manualApproved !== undefined
        ? {
            manualApproved: patch.manualApproved,
            manualApprovedBy: patch.manualApproved
              ? patch.manualApprovedBy || "operator"
              : undefined,
            manualApprovedAt: patch.manualApproved ? new Date().toISOString() : undefined,
          }
        : {}),
    };

    const updated: OutreachDraft = {
      ...existing,
      language: nextLanguage,
      personaStyle: nextPersona,
      emailSubject,
      emailBodyText,
      emailBodyHtml: renderCleanEmailHtml(emailBodyText),
      linkedinIcebreaker,
      whatsappMessage,
      whatsappPhoneRaw: rawPhone,
      whatsappPhoneE164: waLink.e164Digits,
      whatsappLink: waLink.url,
      attachments: nextAttachments,
      selectedAttachmentIds: nextSelectedIds,
      totalAttachmentBytes,
      citedFacts,
      antiAiAudit: audit,
      emailGate: nextEmailGate,
      generationMode,
      llmModel,
      updatedAt: new Date().toISOString(),
    };

    return this.saveDraft(updated);
  }

  private async generateCopyWithAntiAiGuard(params: {
    ctx: AssembledOutreachContext;
    scenario: OutreachScenario;
    language: OutreachLanguage;
    personaStyle: OutreachPersonaStyle;
    attachedFilenames: string[];
    useLlm: boolean;
  }): Promise<{
    emailSubject: string;
    emailBodyText: string;
    linkedinIcebreaker: string;
    whatsappMessage: string;
    audit: ReturnType<typeof auditOutreachDraft>;
    generationMode: "llm" | "deterministic_fallback";
    llmModel?: string;
  }> {
    const callLlm = await this.resolveCaller(params.useLlm);

    if (callLlm) {
      const { systemPrompt, userPrompt } = buildLlmPrompts(params);
      try {
        const first = await callLlm({ systemPrompt, userPrompt });
        const parsedFirst = parseLlmDraftJson(first.text);
        if (parsedFirst) {
          const audit1 = auditOutreachDraft({
            scenario: params.scenario,
            language: params.language,
            ...parsedFirst,
            factAnchors: params.ctx.factAnchors,
            rewrittenCount: 0,
          });
          if (audit1.passed) {
            return {
              ...parsedFirst,
              audit: audit1,
              generationMode: "llm",
              llmModel: first.model,
            };
          }

          // PDF #3 §4.1: Trigger 1 automatic in-place rewrite when banned cliché / word overflow / missing fact detected
          const repairPrompt = [
            userPrompt,
            "",
            "Previous draft JSON:",
            JSON.stringify(parsedFirst),
            "",
            buildRewriteFeedbackPrompt(audit1, params.ctx.factAnchors),
          ].join("\n");

          const second = await callLlm({ systemPrompt, userPrompt: repairPrompt });
          const parsedSecond = parseLlmDraftJson(second.text);
          if (parsedSecond) {
            const audit2 = auditOutreachDraft({
              scenario: params.scenario,
              language: params.language,
              ...parsedSecond,
              factAnchors: params.ctx.factAnchors,
              rewrittenCount: 1,
            });
            if (audit2.passed) {
              return {
                ...parsedSecond,
                audit: audit2,
                generationMode: "llm",
                llmModel: second.model,
              };
            }
          }
        }
      } catch {
        // Fall through gracefully to verified deterministic native copy
      }
    }

    // Verified deterministic native-language copy (always passes Anti-AI & fact-anchor gate)
    const fallback = buildDeterministicNativeCopy(params);
    const audit = auditOutreachDraft({
      scenario: params.scenario,
      language: params.language,
      ...fallback,
      factAnchors: params.ctx.factAnchors,
      rewrittenCount: callLlm ? 1 : 0,
    });
    return {
      ...fallback,
      audit,
      generationMode: "deterministic_fallback",
    };
  }

  private async resolveCaller(useLlm: boolean): Promise<OutreachLlmCaller | null> {
    if (!useLlm) return null;
    if (this.customLlmCaller) return this.customLlmCaller;
    const endpoint = await resolveOutreachLlmEndpoint(this.runtime);
    if (!endpoint) return null;

    return async ({ systemPrompt, userPrompt }) => {
      const res = await invokeLlmCompletion({
        endpoint,
        systemPrompt,
        userPrompt,
        maxTokens: 1100,
        timeoutMs: 20_000,
      });
      return { text: res.text, model: endpoint.model };
    };
  }
}
