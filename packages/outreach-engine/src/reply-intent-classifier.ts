import type { ReferredContact, ReplyIntent } from "@fta/shared";
import type { FtaRuntime } from "@fta/core";
import { invokeLlmCompletion, type ResolvedLlmEndpoint } from "@fta/hunter-engine";
import {
  loadSupplierContext,
  type SupplierContextSummary,
} from "./context-assembler.js";
import type { OutreachLanguage } from "./schemas.js";
import type { OutreachLlmCaller } from "./copy-engine.js";
import type { ParsedInboundMail } from "./imap-parser.js";

export interface ReplyIntentClassification {
  label: Exclude<ReplyIntent, "auto_ooo">;
  confidence: number;
  summaryZh: string;
  suggestedAction: string;
  suggestedReplySubject: string;
  suggestedReplyDraft: string;
  referredContact?: ReferredContact;
  mode: "llm" | "deterministic";
  llmModel?: string;
}

const UNSUBSCRIBE_PATTERNS: RegExp[] = [
  /\b(?:unsubscribe|opt[\s-]?out|remove\s+me(?:\s+from)?|take\s+me\s+off|stop\s+(?:emailing|sending|contacting)|do\s+not\s+(?:email|contact)\s+me|never\s+contact|gdpr\s+(?:delete|erasure|removal))\b/i,
  /\b(?:abmelden|nicht\s+mehr\s+(?:kontaktieren|anschreiben)|aus\s+(?:dem\s+)?verteiler\s+(?:entfernen|streichen)|keine\s+(?:weiteren\s+)?e-?mails)\b/i,
  /\b(?:d[ée]sinscrire|ne\s+plus\s+me\s+contacter|retirer\s+mon\s+adresse)\b/i,
  /\b(?:darse\s+de\s+baja|no\s+me\s+env[íi]e\s+m[áa]s|eliminar\s+mi\s+correo)\b/i,
  /(?:配信停止|メール不要|連絡不要|今後ご連絡不要)/,
];

const REFERRAL_PATTERNS: RegExp[] = [
  /\b(?:forwarded\s+(?:this|your\s+email)\s+to|cc['’]?d|loop(?:ing|ed)\s+in|please\s+(?:contact|reach\s+out\s+to)|my\s+colleague|handles\s+this\s+category|responsible\s+for\s+(?:this|purchasing|sourcing)|right\s+person\s+(?:is|would\s+be))\b/i,
  /\b(?:weitergeleitet\s+an|mein(?:e)?\s+kolleg(?:e|in)|bitte\s+wenden\s+sie\s+sich\s+an|zust[äa]ndig\s+ist|in\s+kopie\s+gesetzt)\b/i,
  /\b(?:transf[ée]r[ée]\s+[àa]|mon\s+coll[èe]gue|veuillez\s+contacter|en\s+copie)\b/i,
  /\b(?:reenviado\s+a|mi\s+colega|por\s+favor\s+contacte\s+a)\b/i,
  /(?:担当の|転送いたしました|ご連絡ください)/,
];

const POSITIVE_RFQ_PATTERNS: RegExp[] = [
  /\b(?:rfq|quote|quotation|price\s+list|pricing|unit\s+price|send\s+(?:us\s+)?(?:a\s+)?sample|free\s+sample|moq|lead\s+time|cad\s+drawing|step\s+file|datasheet|spec\s+sheet|schedule\s+a\s+(?:call|meeting)|zoom|teams\s+call|interested\s+in|send\s+catalog|trial\s+order|proforma|cif|fob|ddp)\b/i,
  /\b(?:angebot|preisliste|muster|zeichnung|lieferzeit|termin|telefonat|interesse|katalog|probeauftrag|st[üu]ckzahl)\b/i,
  /\b(?:devis|tarif|[ée]chantillon|d[ée]lai|appel|r[ée]union|int[ée]ress[ée])\b/i,
  /\b(?:cotizaci[óo]n|presupuesto|muestra|lista\s+de\s+precios|reuni[óo]n|interesados)\b/i,
  /(?:見積|サンプル|図面|価格表|打合せ|オンライン会議|興味)/,
];

const NOT_NOW_PATTERNS: RegExp[] = [
  /\b(?:not\s+(?:right\s+)?now|no\s+(?:current\s+)?(?:need|budget|requirement)|currently\s+(?:covered|happy\s+with\s+our\s+supplier)|next\s+(?:quarter|year)|q[1-4]\s+20\d{2}|check\s+back\s+(?:in|later|after)|circle\s+back|touch\s+base\s+later|after\s+the\s+(?:fair|expo|show)|maybe\s+later|on\s+hold)\b/i,
  /\b(?:aktuell\s+kein\s+bedarf|derzeit\s+kein\s+bedarf|n[äa]chstes\s+(?:quartal|jahr)|sp[äa]ter\s+im\s+jahr|momentan\s+gut\s+aufgestellt|nach\s+der\s+messe)\b/i,
  /\b(?:pas\s+de\s+besoin\s+actuellement|trimestre\s+prochain|plus\s+tard|d[ée]j[àa]\s+fournis)\b/i,
  /\b(?:por\s+ahora\s+no|sin\s+necesidad\s+actual|pr[óo]ximo\s+trimestre|m[áa]s\s+adelante)\b/i,
  /(?:現在は予定がない|来期|また改めて|今のところ不要)/,
];

const QUESTION_PATTERNS: RegExp[] = [
  /\?/,
  /\b(?:do\s+you\s+(?:have|support|offer|certify)|can\s+you\s+(?:provide|supply|confirm)|what\s+(?:is|are)\s+your|which\s+standard|payment\s+terms|material\s+grade|certificate|iso\s*9001|ped|ce|api\s*6d|warranty|incoterms)\b/i,
  /\b(?:haben\s+sie|k[öo]nnen\s+sie|welche\s+zertifikate|zahlungsbedingungen|werkstoff)\b/i,
  /\b(?:avez-vous|pouvez-vous|quelles\s+certifications|conditions\s+de\s+paiement)\b/i,
];

function detectReplyLanguage(text: string, fallback: OutreachLanguage = "en"): OutreachLanguage {
  if (/[\u3040-\u30FF]/.test(text)) return "ja";
  if (/[\u0600-\u06FF]{4,}/.test(text)) return "ar";
  if (/\b(?:sehr\s+geehrte|vielen\s+dank|angebot|muster|kollege|weitergeleitet|abmelden|bedarf|gr[üu][ßs]e|bitte)\b/i.test(text)) {
    return "de";
  }
  if (/\b(?:bonjour|merci|devis|coll[èe]gue|[ée]chantillon|cordialement|d[ée]sinscrire)\b/i.test(text)) {
    return "fr";
  }
  if (/\b(?:hola|gracias|cotizaci[óo]n|colega|muestra|saludos|baja)\b/i.test(text)) {
    return "es";
  }
  return fallback;
}

/**
 * Extracts a referred colleague's name, email, and optional title from a referral reply.
 */
export function extractReferredContactFromText(
  text: string,
  senderEmail: string,
  ownEmails: string[] = [],
): ReferredContact | undefined {
  const skip = new Set([
    senderEmail.trim().toLowerCase(),
    ...ownEmails.map((e) => e.trim().toLowerCase()),
  ]);

  const emailMatches = text.matchAll(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g);
  for (const m of emailMatches) {
    const email = m[1]!.trim().toLowerCase();
    if (skip.has(email)) continue;

    // Look in the ~80 chars preceding the email for a human name & optional title
    const startIdx = Math.max(0, (m.index ?? 0) - 90);
    const contextBefore = text.slice(startIdx, m.index ?? 0);
    const contextAfter = text.slice((m.index ?? 0) + email.length, (m.index ?? 0) + email.length + 70);

    let fullName = "";
    const nameBefore = contextBefore.match(
      /(?:to|contact|colleague|kollegen?|coll[èe]gue|colega|cc[:\s]+|named|is)\s+([A-ZÄÖÜ][a-zäöüßéèêáíóúñ]+(?:\s+[A-ZÄÖÜ][a-zäöüßéèêáíóúñ-]+){1,2})\s*(?:\(|<|,|-|:)?\s*$/i,
    );
    if (nameBefore?.[1]) {
      fullName = nameBefore[1].trim();
    } else {
      const genericPair = contextBefore.match(
        /([A-ZÄÖÜ][a-zäöüßéèêáíóúñ]+(?:\s+[A-ZÄÖÜ][a-zäöüßéèêáíóúñ-]+))\s*(?:\(|<|,|-)?\s*$/,
      );
      if (genericPair?.[1]) {
        fullName = genericPair[1].trim();
      }
    }

    if (!fullName) {
      const local = email.split("@")[0] ?? "Colleague";
      fullName = local
        .split(/[._-]+/)
        .filter(Boolean)
        .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
        .join(" ");
    }

    let title: string | undefined;
    const titleMatch =
      contextAfter.match(/(?:\)|,|-)?\s*(?:our\s+|who\s+is\s+)?((?:Head|VP|Director|Manager|Lead|Senior|Category|Procurement|Purchasing|Sourcing|Technical|Engineering|Einkaufsleiter|Abteilungsleiter)[\w\s/&.-]{2,40})/i) ??
      contextBefore.match(/((?:Category\s+Buyer|Purchasing\s+Manager|Procurement\s+Lead|Technical\s+Buyer|Head\s+of\s+Purchasing|Einkaufsleiter|Sourcing\s+Manager))/i);
    if (titleMatch?.[1]) {
      title = titleMatch[1].replace(/[.,;:]+$/, "").trim();
    }

    return { fullName, email, title };
  }

  return undefined;
}

function buildSuggestedReplyDraft(params: {
  intent: Exclude<ReplyIntent, "auto_ooo">;
  language: OutreachLanguage;
  buyerName: string;
  companyName: string;
  originalSubject: string;
  supplier: SupplierContextSummary;
  referredContact?: ReferredContact;
}): { subject: string; draft: string } {
  const { intent, language, buyerName, originalSubject, supplier, referredContact } = params;
  const nameTokens = buyerName.trim().split(/\s+/).filter(Boolean);
  const firstName =
    nameTokens.length >= 2 && /^(dr\.?|prof\.?|herr|frau|mr\.?|ms\.?|mrs\.?)$/i.test(nameTokens[0]!)
      ? `${nameTokens[0]} ${nameTokens[nameTokens.length - 1]}`
      : nameTokens[0] || "there";
  const supplierName = supplier.englishName || supplier.companyName;
  const senderName = supplier.senderName || "Alex Chen";
  const certs = supplier.certifications.slice(0, 4).join(", ") || "CE, PED & ISO 9001";
  const flagship = supplier.flagshipModels[0] || supplier.coreCategories[0] || "industrial OEM assemblies";
  const moq = supplier.moq || "50 pcs";
  const sampleDays = supplier.sampleLeadTimeDays ?? 7;
  const bulkDays = supplier.bulkLeadTimeDays ?? 25;
  const incoterms = supplier.incoterms.slice(0, 3).join(" / ") || "FOB / CIF / DDP";
  const subject = /^(?:re|aw):/i.test(originalSubject)
    ? originalSubject
    : `Re: ${originalSubject || `${flagship} – ${supplierName}`}`;

  if (intent === "unsubscribe") {
    return {
      subject,
      draft:
        language === "de"
          ? `Guten Tag ${firstName}, vielen Dank für den Hinweis. Ihre Adresse wurde sofort aus unserem Verteiler entfernt – Sie erhalten keine weiteren Nachrichten von uns.`
          : `Hi ${firstName}, confirmed—I have immediately removed your address from our list and you will not receive any further emails from us.`,
    };
  }

  if (intent === "not_now") {
    return {
      subject,
      draft:
        language === "de"
          ? `Guten Tag ${firstName}, vielen Dank für die offene Rückmeldung. Ich halte diesen Vorgang zurück und melde mich frühestens in einem Quartal wieder – falls vorher Bedarf entsteht, stehen wir jederzeit bereit.\n\nMit freundlichen Grüßen,\n${senderName} · ${supplierName}`
          : `Hi ${firstName}, thank you for letting me know—no problem at all. I have paused our follow-ups and will keep our specs on file should a second-source need come up next quarter.\n\nBest regards,\n${senderName} · ${supplierName}`,
    };
  }

  if (intent === "referral") {
    const refName = referredContact?.fullName || "your colleague";
    const refEmail = referredContact?.email ? ` (${referredContact.email})` : "";
    return {
      subject: referredContact?.email
        ? `Intro via ${buyerName}: ${flagship} (${certs}) – ${supplierName}`
        : subject,
      draft:
        language === "de"
          ? `Guten Tag ${refName},\n\nvielen Dank an ${buyerName} für die Weiterleitung${refEmail}. Kurz zu uns: ${supplierName} fertigt ${flagship} mit ${certs} (MOQ ${moq}, Muster in ${sampleDays} Tagen, Serie ${bulkDays} Tage).\n\nSoll ich Ihnen unsere 1-seitige Spezifikation samt EN 10204 3.1 Prüfzeugnis für eine erste Einschätzung senden?\n\nMit freundlichen Grüßen,\n${senderName} · ${supplierName}`
          : `Hi ${refName},\n\nThanks to ${buyerName} for connecting us${refEmail}. We manufacture ${flagship} at ${supplierName} with ${certs} compliance (trial MOQ ${moq}, sample in ${sampleDays} days, bulk lead time ${bulkDays} days).\n\nWould you like me to share our spec sheet and reference pricing for your current sourcing list?\n\nBest regards,\n${senderName} · ${supplierName}`,
    };
  }

  if (intent === "question") {
    return {
      subject,
      draft:
        language === "de"
          ? `Guten Tag ${firstName},\n\nvielen Dank für Ihre Rückfrage. Hier die Eckdaten direkt aus unserem Werk (${supplierName}):\n- Zertifizierungen: ${certs} (inkl. EN 10204 3.1 Werkstoffprüfzeugnis)\n- Lieferbedingungen & MOQ: ${incoterms}, Pilotserie ab ${moq}\n- Lieferzeiten: Muster ${sampleDays} Tage, Serie ${bulkDays} Tage\n\nGern sende ich die passenden Zertifikatskopien oder beantworte weitere Detailfragen zu Werkstoff und Toleranzen.\n\nMit freundlichen Grüßen,\n${senderName} · ${supplierName}`
          : `Hi ${firstName},\n\nThanks for your question. Here are the direct factory details from ${supplierName}:\n- Certifications & Traceability: ${certs} (EN 10204 3.1 mill certificates available per heat lot)\n- Commercial Terms & MOQ: ${incoterms}, trial batch starting at ${moq}\n- Turnaround: ${sampleDays} days for evaluation samples, ${bulkDays} days for production\n\nHappy to send over the certificate copies or confirm any specific drawing/tolerance requirement.\n\nBest regards,\n${senderName} · ${supplierName}`,
    };
  }

  // positive_rfq (default high-intent)
  return {
    subject,
    draft:
      language === "de"
        ? `Guten Tag ${firstName},\n\nvielen Dank für Ihr Interesse! Für ${flagship} liefern wir mit vollständiger ${certs}-Dokumentation (MOQ ab ${moq}, Muster in ${sampleDays} Tagen, Serienlieferzeit ${bulkDays} Tage, ${incoterms}).\n\nUm Ihnen innerhalb von 24 Stunden ein verbindliches Staffelangebot zu erstellen: Welche Stückzahl, Werkstoffklasse und Zieltermin planen Sie für die erste Charge? Alternativ können wir morgen kurz 10 Minuten telefonieren.\n\nMit freundlichen Grüßen,\n${senderName} · ${supplierName}`
        : `Hi ${firstName},\n\nThank you for getting back to us! We can quote ${flagship} directly from ${supplierName} with full ${certs} compliance (MOQ ${moq}, evaluation samples in ${sampleDays} days, production lead time ${bulkDays} days, ${incoterms}).\n\nTo prepare an accurate tiered quotation within 24 hours, could you share your target annual/batch quantity and drawing or spec reference? Happy to jump on a quick 10-minute call tomorrow if easier.\n\nBest regards,\n${senderName} · ${supplierName}`,
  };
}

function classifyDeterministic(params: {
  msg: ParsedInboundMail;
  companyName: string;
  supplier: SupplierContextSummary;
  fallbackLanguage: OutreachLanguage;
  ownSenderEmails: string[];
}): ReplyIntentClassification {
  const text = `${params.msg.subject}\n${params.msg.cleanReplyText}`;
  const lang = detectReplyLanguage(text, params.fallbackLanguage);
  const referredContact = extractReferredContactFromText(
    params.msg.cleanReplyText,
    params.msg.fromEmail,
    params.ownSenderEmails,
  );

  // Priority 1: Explicit Unsubscribe (zero tolerance for missed opt-outs)
  if (UNSUBSCRIBE_PATTERNS.some((re) => re.test(text))) {
    const reply = buildSuggestedReplyDraft({
      intent: "unsubscribe",
      language: lang,
      buyerName: params.msg.fromName || params.msg.fromEmail,
      companyName: params.companyName,
      originalSubject: params.msg.subject,
      supplier: params.supplier,
    });
    return {
      label: "unsubscribe",
      confidence: 0.98,
      summaryZh: "客户明确要求退订/停止联系，已自动拉入全局黑名单并永久熔断序列。",
      suggestedAction: "已自动写入 suppression.jsonl 全局黑名单，禁止后续任何发信。",
      suggestedReplySubject: reply.subject,
      suggestedReplyDraft: reply.draft,
      mode: "deterministic",
    };
  }

  // Priority 2: Referral vs Positive RFQ disambiguation
  // Note: If a colleague says "my colleague forwarded your email to ME, please send a quote/MOQ/sample"
  // (no new referred email & strong RFQ ask), that is a high-intent `positive_rfq`, NOT an outbound referral!
  const hasPositiveRfqCue = POSITIVE_RFQ_PATTERNS.some((re) => re.test(text));
  const hasExplicitForwardToMe = /\b(?:forwarded\s+(?:this|your\s+(?:email|mail))\s+to\s+me|hat\s+mir\s+(?:ihre\s+)?(?:e-?mail|mail|nachricht)\s+weitergeleitet|m['’]a\s+transf[ée]r[ée]|me\s+reenvi[óo])\b/i.test(text);
  const hasReferralCue = REFERRAL_PATTERNS.some((re) => re.test(text));
  const isTrueReferral =
    !hasExplicitForwardToMe &&
    (Boolean(referredContact) || (hasReferralCue && !hasPositiveRfqCue));

  if (isTrueReferral) {
    const reply = buildSuggestedReplyDraft({
      intent: "referral",
      language: lang,
      buyerName: params.msg.fromName || params.msg.fromEmail,
      companyName: params.companyName,
      originalSubject: params.msg.subject,
      supplier: params.supplier,
      referredContact,
    });
    return {
      label: "referral",
      confidence: referredContact ? 0.94 : 0.86,
      summaryZh: referredContact
        ? `客户已内部转介至同事 ${referredContact.fullName} (${referredContact.email})，已自动入库 DMU 联系人并熔断原序列。`
        : "客户表示已转交负责该品类的内部同事处理，已熔断原序列等待跟进新接口人。",
      suggestedAction: referredContact
        ? `已将 ${referredContact.fullName} <${referredContact.email}> 自动写入 dmu-contacts.json，建议立即用下方草稿联系新负责人。`
        : "建议回复感谢并确认新负责人邮箱后建联。",
      suggestedReplySubject: reply.subject,
      suggestedReplyDraft: reply.draft,
      referredContact,
      mode: "deterministic",
    };
  }

  // Priority 3: Positive RFQ / High Intent
  if (hasPositiveRfqCue) {
    const reply = buildSuggestedReplyDraft({
      intent: "positive_rfq",
      language: lang,
      buyerName: params.msg.fromName || params.msg.fromEmail,
      companyName: params.companyName,
      originalSubject: params.msg.subject,
      supplier: params.supplier,
    });
    return {
      label: "positive_rfq",
      confidence: 0.93,
      summaryZh: "高意向询盘！客户主动索要报价/样品/交期/图纸或约谈，已秒级熔断后续自动邮件并推送飞书抢单卡片。",
      suggestedAction: "建议 15 分钟内采纳下方 AI 回复草稿并附上对应报价/规格 PDF 直接回复。",
      suggestedReplySubject: reply.subject,
      suggestedReplyDraft: reply.draft,
      mode: "deterministic",
    };
  }

  // Priority 4: Not Now / Deferred
  if (NOT_NOW_PATTERNS.some((re) => re.test(text))) {
    const reply = buildSuggestedReplyDraft({
      intent: "not_now",
      language: lang,
      buyerName: params.msg.fromName || params.msg.fromEmail,
      companyName: params.companyName,
      originalSubject: params.msg.subject,
      supplier: params.supplier,
    });
    return {
      label: "not_now",
      confidence: 0.89,
      summaryZh: "客户反馈当前暂无采购窗口（暂缓跟进），已自动暂停本轮序列避免打扰。",
      suggestedAction: "建议加入页面 09 大客户监控雷达，并设定 90 天后再次轻触提醒。",
      suggestedReplySubject: reply.subject,
      suggestedReplyDraft: reply.draft,
      mode: "deterministic",
    };
  }

  // Priority 5: Technical / Commercial Question
  if (QUESTION_PATTERNS.some((re) => re.test(text))) {
    const reply = buildSuggestedReplyDraft({
      intent: "question",
      language: lang,
      buyerName: params.msg.fromName || params.msg.fromEmail,
      companyName: params.companyName,
      originalSubject: params.msg.subject,
      supplier: params.supplier,
    });
    return {
      label: "question",
      confidence: 0.85,
      summaryZh: "客户提出技术规格、认证或商务条款问询，已自动熔断后续序列并置顶至统一收件箱。",
      suggestedAction: "已结合我方 S0-A 认证与交付参数起草专业答复，请在收件箱确认后发出。",
      suggestedReplySubject: reply.subject,
      suggestedReplyDraft: reply.draft,
      mode: "deterministic",
    };
  }

  const reply = buildSuggestedReplyDraft({
    intent: "unknown",
    language: lang,
    buyerName: params.msg.fromName || params.msg.fromEmail,
    companyName: params.companyName,
    originalSubject: params.msg.subject,
    supplier: params.supplier,
  });
  return {
    label: "unknown",
    confidence: 0.65,
    summaryZh: "捕获到客户真人回信，为防止追发社死已优先自动熔断后续序列，请在收件箱人工查看。",
    suggestedAction: "进入页面 08 统一回复收件箱查看完整上下文并回复。",
    suggestedReplySubject: reply.subject,
    suggestedReplyDraft: reply.draft,
    mode: "deterministic",
  };
}

async function resolveIntentLlm(runtime: FtaRuntime): Promise<ResolvedLlmEndpoint | null> {
  try {
    const chain = await runtime.providers.resolveLlmChain("fastFilterSlotId");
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

function parseJsonBlock(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const s = candidate.indexOf("{");
  const e = candidate.lastIndexOf("}");
  if (s === -1 || e === -1 || e <= s) return null;
  try {
    return JSON.parse(candidate.slice(s, e + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Classifies an inbound buyer reply into the 5 human reply intents
 * (`positive_rfq`, `referral`, `question`, `not_now`, `unsubscribe`, plus `unknown` fallback)
 * and drafts a concrete S0-A grounded reply in the buyer's language.
 * (auto_ooo is handled deterministically BEFORE calling this classifier.)
 */
export async function classifyReplyIntent(params: {
  runtime: FtaRuntime;
  msg: ParsedInboundMail;
  rootDomain: string;
  companyName: string;
  fallbackLanguage?: OutreachLanguage;
  ownSenderEmails?: string[];
  useLlm?: boolean;
  llmCaller?: OutreachLlmCaller;
}): Promise<ReplyIntentClassification> {
  const supplier = await loadSupplierContext(params.runtime.dataDir, params.runtime.db);
  const fallbackLang = params.fallbackLanguage ?? "en";
  const ownEmails = params.ownSenderEmails ?? [];

  // Hard safety fast-path: explicit unsubscribe NEVER risks LLM misclassification
  const combined = `${params.msg.subject}\n${params.msg.cleanReplyText}`;
  if (UNSUBSCRIBE_PATTERNS.some((re) => re.test(combined))) {
    return classifyDeterministic({
      msg: params.msg,
      companyName: params.companyName,
      supplier,
      fallbackLanguage: fallbackLang,
      ownSenderEmails: ownEmails,
    });
  }

  const det = classifyDeterministic({
    msg: params.msg,
    companyName: params.companyName,
    supplier,
    fallbackLanguage: fallbackLang,
    ownSenderEmails: ownEmails,
  });

  if (params.useLlm === false) {
    return det;
  }

  let caller = params.llmCaller;
  if (!caller) {
    const ep = await resolveIntentLlm(params.runtime);
    if (ep) {
      caller = async ({ systemPrompt, userPrompt }) => {
        const res = await invokeLlmCompletion({
          endpoint: ep,
          systemPrompt,
          userPrompt,
          maxTokens: 550,
          timeoutMs: 20_000,
        });
        return { text: res.text, model: ep.model };
      };
    }
  }

  if (!caller) {
    return det;
  }

  const systemPrompt = [
    "You classify inbound B2B foreign-trade buyer replies into EXACTLY one label:",
    '- "positive_rfq": asking for quote, pricing, samples, MOQ, lead time, CAD/spec sheet, or meeting/call.',
    '- "referral": forwarding/CC-ing or referring us to another colleague who owns purchasing/category.',
    '- "question": neutral technical/commercial question (certs, material grade, payment terms, warranty).',
    '- "not_now": polite deferral (no budget now, next quarter/year, after expo, currently covered).',
    '- "unsubscribe": asking to stop emails / unsubscribe / remove from list / GDPR opt-out.',
    '- "unknown": ambiguous or brief acknowledgment.',
    "Also draft a crisp, zero-cliché reply grounded ONLY in our S0-A factory profile, written in the buyer's language.",
    'Return ONLY valid JSON: { "label": "...", "confidence": 0.92, "summaryZh": "...", "suggestedAction": "...", "referredContact": { "fullName": "...", "email": "...", "title": "..." } | null, "suggestedReplySubject": "...", "suggestedReplyDraft": "..." }',
  ].join("\n");

  const userPrompt = [
    `Buyer Company: ${params.companyName} (${params.rootDomain})`,
    `From: ${params.msg.fromName} <${params.msg.fromEmail}>`,
    `Subject: ${params.msg.subject}`,
    `Reply Body:\n${params.msg.cleanReplyText.slice(0, 1500)}`,
    `Our S0-A Factory Profile: ${supplier.englishName}, Products=${supplier.flagshipModels.join(", ")}, Certs=${supplier.certifications.join(", ")}, MOQ=${supplier.moq}, SampleDays=${supplier.sampleLeadTimeDays ?? 7}, BulkDays=${supplier.bulkLeadTimeDays ?? 25}, Incoterms=${supplier.incoterms.join("/")}, Sender=${supplier.senderName}`,
  ].join("\n\n");

  try {
    const res = await caller({ systemPrompt, userPrompt });
    const parsed = parseJsonBlock(res.text);
    const validLabels = new Set(["positive_rfq", "referral", "question", "not_now", "unsubscribe", "unknown"]);
    if (parsed && typeof parsed.label === "string" && validLabels.has(parsed.label)) {
      const label = parsed.label as Exclude<ReplyIntent, "auto_ooo">;
      let referredContact = det.referredContact;
      if (
        parsed.referredContact &&
        typeof parsed.referredContact === "object" &&
        typeof (parsed.referredContact as { email?: unknown }).email === "string" &&
        /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test((parsed.referredContact as { email: string }).email)
      ) {
        const rc = parsed.referredContact as { fullName?: string; email: string; title?: string };
        referredContact = {
          fullName: rc.fullName?.trim() || rc.email.split("@")[0] || "Colleague",
          email: rc.email.trim().toLowerCase(),
          title: rc.title?.trim() || undefined,
        };
      }

      const fallbackDraft = buildSuggestedReplyDraft({
        intent: label,
        language: detectReplyLanguage(combined, fallbackLang),
        buyerName: params.msg.fromName || params.msg.fromEmail,
        companyName: params.companyName,
        originalSubject: params.msg.subject,
        supplier,
        referredContact,
      });

      return {
        label,
        confidence:
          typeof parsed.confidence === "number" && parsed.confidence >= 0 && parsed.confidence <= 1
            ? parsed.confidence
            : det.confidence,
        summaryZh:
          typeof parsed.summaryZh === "string" && parsed.summaryZh.trim()
            ? parsed.summaryZh.trim()
            : det.summaryZh,
        suggestedAction:
          typeof parsed.suggestedAction === "string" && parsed.suggestedAction.trim()
            ? parsed.suggestedAction.trim()
            : det.suggestedAction,
        suggestedReplySubject:
          typeof parsed.suggestedReplySubject === "string" && parsed.suggestedReplySubject.trim()
            ? parsed.suggestedReplySubject.trim()
            : fallbackDraft.subject,
        suggestedReplyDraft:
          typeof parsed.suggestedReplyDraft === "string" && parsed.suggestedReplyDraft.trim()
            ? parsed.suggestedReplyDraft.trim()
            : fallbackDraft.draft,
        referredContact,
        mode: "llm",
        llmModel: res.model,
      };
    }
  } catch {
    // fall back to deterministic
  }

  return det;
}
