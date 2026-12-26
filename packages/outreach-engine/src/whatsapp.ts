import type { OutreachLanguage, OutreachScenario } from "./schemas.js";

/**
 * Default ITU-T E.164 dialing codes by ISO-3166 alpha-2 country code.
 */
const COUNTRY_CALLING_CODES: Record<string, string> = {
  DE: "49",
  AT: "43",
  CH: "41",
  GB: "44",
  UK: "44",
  FR: "33",
  ES: "34",
  IT: "39",
  NL: "31",
  BE: "32",
  SE: "46",
  NO: "47",
  DK: "45",
  FI: "358",
  PL: "48",
  CZ: "420",
  US: "1",
  CA: "1",
  MX: "52",
  BR: "55",
  CL: "56",
  CO: "57",
  AR: "54",
  AE: "971",
  SA: "966",
  QA: "974",
  KW: "965",
  OM: "968",
  BH: "973",
  EG: "20",
  TR: "90",
  JP: "81",
  KR: "82",
  SG: "65",
  MY: "60",
  TH: "66",
  VN: "84",
  ID: "62",
  AU: "61",
  NZ: "64",
  CN: "86",
  HK: "852",
  TW: "886",
  IN: "91",
};

/**
 * Normalizes any raw phone / WhatsApp number to pure E.164 digits (no leading '+').
 * Supports formats like "+49 (0)211 123-456", "0049 211 123456", "03-1234-5678" (with countryCode="JP").
 */
export function normalizeWhatsappE164Digits(
  rawPhone?: string | null,
  countryCode?: string,
): string | undefined {
  if (!rawPhone) return undefined;
  let cleaned = rawPhone.trim();
  if (!cleaned) return undefined;

  // Remove parenthesized trunk "(0)" common in DACH/EU numbers: +49 (0)211 -> +49 211
  cleaned = cleaned.replace(/\(\s*0\s*\)/g, "");

  const hasPlus = cleaned.startsWith("+");
  let digits = cleaned.replace(/\D/g, "");
  if (!digits || digits.length < 7) return undefined;

  if (digits.startsWith("00") && digits.length >= 10) {
    digits = digits.slice(2);
  } else if (!hasPlus) {
    const cc = countryCode ? COUNTRY_CALLING_CODES[countryCode.toUpperCase()] : undefined;
    if (cc) {
      if (digits.startsWith("0") && !digits.startsWith(cc)) {
        digits = `${cc}${digits.replace(/^0+/, "")}`;
      } else if (!digits.startsWith(cc) && digits.length <= 10) {
        digits = `${cc}${digits}`;
      }
    }
  }

  if (digits.length < 8 || digits.length > 15) return undefined;
  return digits;
}

/**
 * Builds canonical WhatsApp deep link: https://wa.me/<e164Digits>?text=<encoded>
 * Falls back to https://wa.me/?text=<encoded> when phone number is not yet known so
 * reps can still open WhatsApp and pick the recipient with pre-filled text.
 */
export function buildWaMeLink(params: {
  rawPhone?: string | null;
  countryCode?: string;
  message: string;
}): { e164Digits?: string; url: string; phoneMissing: boolean } {
  const e164Digits = normalizeWhatsappE164Digits(params.rawPhone, params.countryCode);
  const encoded = encodeURIComponent(params.message.trim());
  if (!e164Digits) {
    return {
      e164Digits: undefined,
      url: `https://wa.me/?text=${encoded}`,
      phoneMissing: true,
    };
  }
  return {
    e164Digits,
    url: `https://wa.me/${e164Digits}?text=${encoded}`,
    phoneMissing: false,
  };
}

/**
 * Generates a crisp, conversational 2–3 sentence (<= 260 chars) WhatsApp script in 6 languages
 * (EN/DE/FR/ES/AR/JA) for Cold Outreach, Expo Follow-up, or Radar Strike (PDF #3 VDGS9D6Q §4.1).
 */
export function buildConversationalWhatsappScript(params: {
  scenario: OutreachScenario;
  language: OutreachLanguage;
  contactName: string;
  buyerCompany: string;
  supplierName: string;
  senderName: string;
  factSnippet: string;
  valueHook: string;
  expoName?: string;
}): string {
  const firstName = extractFirstName(params.contactName);
  const lastName = extractLastName(params.contactName);
  const fact = clampSnippet(params.factSnippet, 68);
  const hook = clampSnippet(params.valueHook, 58);
  const sender = params.senderName || params.supplierName;
  const expo = params.expoName || "the exhibition";

  let text = "";
  switch (params.language) {
    case "de":
      if (params.scenario === "expo_followup") {
        text = `Hallo ${firstName}, hier ist ${sender} (${params.supplierName}) – danke für unser Gespräch auf der ${expo} zu ${fact}. Unsere ${hook} liegt bereit. Darf ich Ihnen das PDF hier kurz senden?`;
      } else if (params.scenario === "radar_strike") {
        text = `Hallo Herr/Frau ${lastName}, ${sender} von ${params.supplierName}. Zu Ihrem Update (${fact}) haben wir passende ${hook}. Soll ich Ihnen kurz die 1-seitige Spezifikation schicken?`;
      } else {
        text = `Hallo ${firstName}, ${sender} von ${params.supplierName}. Bei ${params.buyerCompany} sah ich ${fact} – wir liefern ${hook}. Darf ich Ihnen die Kurzübersicht als PDF senden?`;
      }
      break;

    case "fr":
      if (params.scenario === "expo_followup") {
        text = `Bonjour ${firstName}, c'est ${sender} (${params.supplierName}) suite à notre échange à ${expo} sur ${fact}. Notre ${hook} est prête. Puis-je vous l'envoyer en PDF ici ?`;
      } else if (params.scenario === "radar_strike") {
        text = `Bonjour ${firstName}, ${sender} de ${params.supplierName}. Suite à ${fact}, nous avons ${hook} disponible. Voulez-vous recevoir la fiche technique ici ?`;
      } else {
        text = `Bonjour ${firstName}, ${sender} (${params.supplierName}). En voyant ${fact} chez ${params.buyerCompany}, nous proposons ${hook}. Puis-je vous partager la fiche PDF ?`;
      }
      break;

    case "es":
      if (params.scenario === "expo_followup") {
        text = `Hola ${firstName}, soy ${sender} (${params.supplierName}), un gusto coincidir en ${expo} sobre ${fact}. Ya tengo listo ${hook}. ¿Te paso el PDF por aquí?`;
      } else if (params.scenario === "radar_strike") {
        text = `Hola ${firstName}, soy ${sender} de ${params.supplierName}. Vi su novedad (${fact}) y contamos con ${hook}. ¿Puedo enviarte la ficha técnica breve por aquí?`;
      } else {
        text = `Hola ${firstName}, soy ${sender} (${params.supplierName}). Vi ${fact} en ${params.buyerCompany}; fabricamos ${hook}. ¿Te comparto el catálogo PDF breve?`;
      }
      break;

    case "ar":
      if (params.scenario === "expo_followup") {
        text = `مرحباً ${firstName}، معك ${sender} من ${params.supplierName} بعد لقائنا في ${expo} بخصوص ${fact}. جهّزت ملف ${hook}. هل أرسله لك هنا بصيغة PDF؟`;
      } else if (params.scenario === "radar_strike") {
        text = `مرحباً ${firstName}، معك ${sender} من ${params.supplierName}. اطلعت على خبر ${fact} ولدينا ${hook}. هل تود استلام ورقة المواصفات هنا؟`;
      } else {
        text = `مرحباً ${firstName}، معك ${sender} من ${params.supplierName}. لاحظت ${fact} لدى ${params.buyerCompany} ونوفر ${hook}. هل أشاركك الكتالوج المختصر هنا؟`;
      }
      break;

    case "ja":
      if (params.scenario === "expo_followup") {
        text = `${lastName}様、${expo}でお話しした${params.supplierName}の${sender}です。${fact}向けの${hook}をご用意しました。こちらにPDFをお送りしてよろしいでしょうか？`;
      } else if (params.scenario === "radar_strike") {
        text = `${lastName}様、${params.supplierName}の${sender}です。${fact}の発表を拝見し、${hook}の資料をまとめました。1ページ仕様書をお送りできますか？`;
      } else {
        text = `${lastName}様、${params.supplierName}の${sender}です。${params.buyerCompany}様の${fact}を拝見しご連絡しました。${hook}の比較表PDFをお送りしてよろしいでしょうか？`;
      }
      break;

    case "en":
    default:
      if (params.scenario === "expo_followup") {
        text = `Hi ${firstName}, ${sender} here from ${params.supplierName}—great talking at ${expo} about ${fact}. I put together ${hook}. Mind if I drop the PDF here?`;
      } else if (params.scenario === "radar_strike") {
        text = `Hi ${firstName}, ${sender} from ${params.supplierName}. Saw your update on ${fact}—we stock ${hook}. Can I send over a 1-page spec sheet?`;
      } else {
        text = `Hi ${firstName}, ${sender} at ${params.supplierName}. Noticed ${fact} on ${params.buyerCompany}'s lineup—we supply ${hook}. Okay to send our quick spec PDF?`;
      }
      break;
  }

  return enforceMaxWhatsappChars(text, 260);
}

export function enforceMaxWhatsappChars(text: string, maxChars = 260): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  // Try trimming cleanly at a word or clause boundary while keeping final question mark if present
  const trimmed = clean.slice(0, maxChars - 1).trimEnd();
  return `${trimmed.replace(/[,;:\-–\s]+$/, "")}?`;
}

function clampSnippet(s: string, maxLen: number): string {
  const clean = s.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

export function extractFirstName(fullName: string): string {
  const cleaned = fullName
    .replace(/^(Dr\.|Prof\.|Mr\.|Mrs\.|Ms\.|Herr|Frau|Dipl\.-Ing\.)\s+/i, "")
    .trim();
  return cleaned.split(/\s+/)[0] || "there";
}

export function extractLastName(fullName: string): string {
  const cleaned = fullName
    .replace(/^(Dr\.|Prof\.|Mr\.|Mrs\.|Ms\.|Herr|Frau|Dipl\.-Ing\.)\s+/i, "")
    .trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1]! : parts[0] || "Team";
}
