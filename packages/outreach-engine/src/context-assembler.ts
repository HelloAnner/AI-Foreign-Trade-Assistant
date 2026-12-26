import fs from "node:fs/promises";
import path from "node:path";
import {
  normalizeRootDomain,
  type AccountProfile,
  type DmuContact,
  type EvidenceItem,
  type RadarSnapshot,
} from "@fta/shared";
import type { FileWorkspaceDb } from "@fta/core";
import { S0FileStore } from "@fta/s0-playbook";
import {
  FactAnchorSchema,
  type FactAnchor,
  type OutreachLanguage,
  type OutreachPersonaStyle,
  type OutreachScenario,
} from "./schemas.js";
import { resolveTargetTimezone } from "./timezone-scheduler.js";

export interface SupplierContextSummary {
  companyName: string;
  englishName: string;
  coreCategories: string[];
  flagshipModels: string[];
  materialsAndSpecs: string[];
  certifications: string[];
  moq: string;
  sampleLeadTimeDays?: number;
  bulkLeadTimeDays?: number;
  monthlyCapacity: string;
  incoterms: string[];
  keyClientCases: string[];
  senderName: string;
  senderTitle: string;
  communicationStyle: OutreachPersonaStyle;
  signatureBlock: string;
  websiteUrl?: string;
}

export interface ExpoContextDetails {
  expoName?: string;
  expoDate?: string;
  boothNotes: string[];
  proposalFiles: string[];
}

export interface AssembledOutreachContext {
  rootDomain: string;
  profile: AccountProfile;
  contact: DmuContact;
  supplier: SupplierContextSummary;
  evidence: EvidenceItem[];
  expo: ExpoContextDetails;
  radarSnapshots: RadarSnapshot[];
  latestRadar: RadarSnapshot | null;
  factAnchors: FactAnchor[];
  inferredScenario: OutreachScenario;
  inferredLanguage: OutreachLanguage;
  timezone: string;
}

const COUNTRY_TO_LANGUAGE: Record<string, OutreachLanguage> = {
  DE: "de",
  AT: "de",
  CH: "de",
  FR: "fr",
  BE: "fr",
  ES: "es",
  MX: "es",
  CO: "es",
  AR: "es",
  CL: "es",
  PE: "es",
  AE: "ar",
  SA: "ar",
  QA: "ar",
  KW: "ar",
  OM: "ar",
  BH: "ar",
  EG: "ar",
  JO: "ar",
  JP: "ja",
};

export function inferOutreachLanguage(
  profile: AccountProfile,
  contact?: DmuContact,
): OutreachLanguage {
  const candidates = [contact?.language, profile.preferredLanguage];
  for (const raw of candidates) {
    const code = (raw ?? "").toLowerCase().slice(0, 2);
    if (code === "en" || code === "de" || code === "fr" || code === "es" || code === "ar" || code === "ja") {
      // Only honor explicit non-en language immediately; if "en", check if country strongly implies native lang?
      // Actually if profile.preferredLanguage was explicitly set to de/fr/es/ar/ja, use it!
      if (code !== "en") return code;
    }
  }
  const cc = profile.countryCode?.toUpperCase() ?? "";
  if (COUNTRY_TO_LANGUAGE[cc]) return COUNTRY_TO_LANGUAGE[cc]!;
  return "en";
}

/**
 * Extracts concrete verifiable tokens (models, alloys, DN/PN specs, certifications,
 * expo names, registration numbers, key technical nouns) from a fact string.
 */
export function extractVerifiableTokens(text: string): string[] {
  const tokens = new Set<string>();
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];

  // 1) Technical specs, standards, models & certifications (DN250, PN40, 316L, ISO 9001, API 6D, PED, CE, DIN, ASME, ANSI, ASTM)
  const techMatches = clean.match(
    /\b(?:DN\s?\d+|PN\s?\d+|316L?|304L?|CF8M?|WCB|ISO\s?\d{4,5}|API\s?\d+[A-Z]?|ASME\s?B?\d+(?:\.\d+)?|DIN\s?\d+|EN\s?\d{4,5}|PED\s?\d*\/?\d*\/EU|CE|ATEX|UL|RoHS|REACH|TÜV|TUV|WRAS|DVGW|NSF|FOB|CIF|DDP|[A-Z]{2,5}[-_]\d{2,5}[A-Z0-9]*)\b/gi,
  );
  if (techMatches) {
    for (const m of techMatches) tokens.add(m.trim());
  }

  // 2) Expo / trade show names (Hannover Messe, Canton Fair, Valve World, ACHEMA, Electronica, IFA, etc.)
  const expoMatches = clean.match(
    /(?:Hannover\s+Messe|Valve\s+World|Canton\s+Fair|ACHEMA|Electronica|Automechanika|BAUMA|IFA|MEDICA|ISPO|Ambiente|K\s+Show|广交会|汉诺威(?:工业)?展|阀门展|慕尼黑(?:电子)?展)[^\.,;:\n]{0,20}/gi,
  );
  if (expoMatches) {
    for (const m of expoMatches) tokens.add(m.trim());
  }

  // 3) Quoted or capitalized multi-char domain nouns / numbers (e.g. "Q3 expansion", "2026", "Düsseldorf", "ball valve")
  const words = clean.split(/[\s,;:()[\]{}"'“”]+/).filter((w) => w.length >= 4);
  const stopWords = new Set([
    "this", "that", "with", "from", "have", "they", "their", "company", "buyer", "customer",
    "website", "official", "page", "about", "contact", "products", "product", "supplier",
    "industrial", "global", "service", "services", "system", "systems", "quality", "based",
    "located", "market", "business", "group", "gmbh", "corp", "limited", "http", "https",
    "need", "lead", "time", "high", "best", "good", "line", "lines", "dual", "upcoming",
    "currently", "lists", "cites", "announced", "stock", "order", "delivery", "price",
    "years", "team", "work", "into", "over", "more", "than", "your", "standards", "location",
    "verified", "entity", "active", "focus", "update", "recent", "news", "offer",
  ]);
  for (const w of words) {
    const lower = w.toLowerCase();
    if (stopWords.has(lower)) continue;
    if (/^[A-Za-z0-9\u00C0-\u024F\u4e00-\u9fa5\u3040-\u30FF\u0600-\u06FF._/-]{4,}$/.test(w)) {
      tokens.add(w);
      if (tokens.size >= 10) break;
    }
  }

  return Array.from(tokens).slice(0, 10);
}

/**
 * Loads our own supplier profile cleanly regardless of whether it was saved via
 * S0 Playbook (data/company/profile.json S0 schema) or Core WorkspaceDb (shared schema).
 */
export async function loadSupplierContext(
  dataDir: string,
  db: FileWorkspaceDb,
): Promise<SupplierContextSummary> {
  const s0Store = new S0FileStore(dataDir);
  const rawFile = await fs
    .readFile(path.join(dataDir, "company", "profile.json"), "utf8")
    .then((raw) => JSON.parse(raw) as Record<string, unknown>)
    .catch(() => null);

  // Check if it's S0-Playbook schema (has `factory`, `products`, `persona`, `trade`)
  if (rawFile && ("factory" in rawFile || "persona" in rawFile || "products" in rawFile)) {
    const s0 = await s0Store.getCompanyProfile();
    const models = s0.products.flatMap((p) => [p.name, p.skuCode]).filter(Boolean);
    const mats = s0.products.flatMap((p) => p.materials).filter(Boolean);
    const categories = s0.products.map((p) => p.category).filter(Boolean);
    const certs = Array.from(
      new Set([
        ...s0.certifications.productCertifications,
        ...s0.certifications.systemCertifications,
        ...s0.certifications.socialAudits,
      ]),
    );
    const styleMap: Record<string, OutreachPersonaStyle> = {
      engineering_consultant: "engineering_consultant",
      boss_direct: "factory_owner",
      factory_owner: "factory_owner",
      account_director: "account_executive",
      account_executive: "account_executive",
    };

    return {
      companyName: s0.factory.companyNameZh || s0.factory.companyNameEn || "Our Manufacturing Team",
      englishName: s0.factory.companyNameEn || s0.factory.companyNameZh || "Our Manufacturing Team",
      coreCategories: Array.from(new Set(categories)),
      flagshipModels: Array.from(new Set(models)),
      materialsAndSpecs: Array.from(new Set(mats)),
      certifications: certs,
      moq: s0.trade.moq || "50 pcs trial order",
      sampleLeadTimeDays: s0.trade.sampleLeadDays ?? undefined,
      bulkLeadTimeDays: s0.trade.massProductionLeadDays ?? undefined,
      monthlyCapacity: s0.factory.monthlyCapacity || "",
      incoterms: s0.trade.incoterms,
      keyClientCases: s0.certifications.benchmarkClients,
      senderName: s0.persona.senderName || "Alex Chen",
      senderTitle: s0.persona.senderTitle || "Export Engineering Director",
      communicationStyle: styleMap[s0.persona.communicationStyle] ?? "engineering_consultant",
      signatureBlock: s0.persona.signatureNote || "",
      websiteUrl: s0.persona.companyWebsite || undefined,
    };
  }

  // Otherwise read Core shared CompanyProfileSchema
  const core = await db.getCompanyProfile();
  return {
    companyName: core.factoryCapacity.companyName || core.factoryCapacity.englishName || "Our Manufacturing Team",
    englishName: core.factoryCapacity.englishName || core.factoryCapacity.companyName || "Our Manufacturing Team",
    coreCategories: core.categoriesAndProcess.coreCategories,
    flagshipModels: core.categoriesAndProcess.flagshipModels,
    materialsAndSpecs: core.categoriesAndProcess.materialsAndSpecs,
    certifications: Array.from(
      new Set([
        ...core.certificationsAndAudits.productCerts,
        ...core.certificationsAndAudits.managementSystems,
        ...core.certificationsAndAudits.factoryAudits,
      ]),
    ),
    moq: core.tradeAndFlexibility.moq || "50 pcs trial order",
    sampleLeadTimeDays: core.tradeAndFlexibility.sampleLeadTimeDays,
    bulkLeadTimeDays: core.tradeAndFlexibility.bulkLeadTimeDays,
    monthlyCapacity: core.factoryCapacity.monthlyCapacity || "",
    incoterms: core.tradeAndFlexibility.supportedIncoterms,
    keyClientCases: core.certificationsAndAudits.keyClientCases,
    senderName: core.senderPersona.senderName || "Alex Chen",
    senderTitle: core.senderPersona.senderTitle || "Export Engineering Director",
    communicationStyle: core.senderPersona.communicationStyle,
    signatureBlock: core.senderPersona.signatureBlock || "",
    websiteUrl: core.factoryCapacity.websiteUrl,
  };
}

/**
 * Reads expo/ folder artifacts (notes, cards, proposals) under data/companies/<rootDomain>/expo/.
 */
async function readExpoFolderContext(dataDir: string, rootDomain: string): Promise<ExpoContextDetails> {
  const expoDir = path.join(dataDir, "companies", rootDomain, "expo");
  const boothNotes: string[] = [];
  const proposalFiles: string[] = [];
  let expoName: string | undefined;
  let expoDate: string | undefined;

  try {
    const entries = await fs.readdir(expoDir);
    for (const file of entries.sort()) {
      const full = path.join(expoDir, file);
      if (file.toLowerCase().endsWith(".pdf")) {
        proposalFiles.push(full);
        continue;
      }
      if (file.endsWith(".json")) {
        try {
          const parsed = JSON.parse(await fs.readFile(full, "utf8")) as Record<string, unknown>;
          if (typeof parsed.expoName === "string" && parsed.expoName.trim()) {
            expoName = expoName ?? parsed.expoName.trim();
          }
          if (typeof parsed.expoDate === "string" && parsed.expoDate.trim()) {
            expoDate = expoDate ?? parsed.expoDate.trim();
          }
          if (typeof parsed.boothNotes === "string" && parsed.boothNotes.trim()) {
            boothNotes.push(parsed.boothNotes.trim());
          }
          if (typeof parsed.notes === "string" && parsed.notes.trim()) {
            boothNotes.push(parsed.notes.trim());
          }
          if (typeof parsed.content === "string" && parsed.content.trim()) {
            boothNotes.push(parsed.content.trim());
          }
          if (Array.isArray(parsed.notes)) {
            for (const item of parsed.notes) {
              if (typeof item === "string" && item.trim()) boothNotes.push(item.trim());
              if (item && typeof item === "object" && typeof (item as { content?: unknown }).content === "string") {
                boothNotes.push(String((item as { content: string }).content).trim());
              }
            }
          }
        } catch {
          // ignore malformed JSON
        }
      } else if (file.endsWith(".md") || file.endsWith(".txt")) {
        try {
          const text = (await fs.readFile(full, "utf8")).trim();
          if (text) boothNotes.push(text.slice(0, 400));
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // expo dir not populated
  }

  return {
    expoName,
    expoDate,
    boothNotes: Array.from(new Set(boothNotes)),
    proposalFiles,
  };
}

/**
 * Picks the highest-priority DMU contact for outreach when contactId is omitted.
 */
function selectBestContact(contacts: DmuContact[], explicitContactId?: string): DmuContact | null {
  if (explicitContactId) {
    const found = contacts.find((c) => c.id === explicitContactId);
    if (found) return found;
  }
  const withEmail = contacts.filter((c) => Boolean(c.email));
  if (withEmail.length === 0) return null;

  const gateRank = (g: DmuContact["verification"]["gateDecision"]) =>
    g === "auto_send" ? 3 : g === "manual_review" ? 2 : 1;

  return [...withEmail].sort(
    (a, b) =>
      gateRank(b.verification.gateDecision) - gateRank(a.verification.gateDecision) ||
      b.dmuScore - a.dmuScore ||
      b.verification.confidenceScore - a.verification.confidenceScore,
  )[0]!;
}

/**
 * Reads the complete company workspace folder (data/companies/<rootDomain>/) + our own
 * data/company/ profile and extracts structured verifiable FactAnchors for A6 copy generation.
 */
export async function assembleOutreachContext(params: {
  dataDir: string;
  db: FileWorkspaceDb;
  rootDomain: string;
  contactId?: string;
  customExpoNote?: string;
  customRadarNote?: string;
}): Promise<AssembledOutreachContext> {
  const rootDomain = normalizeRootDomain(params.rootDomain);
  if (!rootDomain) {
    throw new Error(`Invalid rootDomain: ${params.rootDomain}`);
  }

  const [profile, dmuFile, evidenceFile, radarSnapshots, expo, supplier] = await Promise.all([
    params.db.getAccount(rootDomain),
    params.db.getDmuContacts(rootDomain),
    params.db.getEvidence(rootDomain),
    params.db.listRadarSnapshots(rootDomain),
    readExpoFolderContext(params.dataDir, rootDomain),
    loadSupplierContext(params.dataDir, params.db),
  ]);

  if (!profile) {
    throw new Error(`Company workspace not found for domain: ${rootDomain}`);
  }

  const contact = selectBestContact(dmuFile.contacts, params.contactId);
  if (!contact || !contact.email) {
    throw new Error(
      `No DMU contact with email found for ${rootDomain}. Discover or add a DMU contact first.`,
    );
  }

  if (params.customExpoNote?.trim()) {
    expo.boothNotes.unshift(params.customExpoNote.trim());
  }

  // Also harvest contact.notes and expo_card_ocr evidence
  if (contact.notes?.trim()) {
    expo.boothNotes.push(contact.notes.trim());
  }
  for (const ev of evidenceFile.items) {
    if (ev.kind === "expo_card_ocr" || ev.kind === "custom_proposal") {
      if (!expo.boothNotes.includes(ev.excerpt)) {
        expo.boothNotes.push(ev.excerpt);
      }
      const m = ev.title.match(/(?:Expo|Fair|Messe|Show|展)[^\n|]*/i);
      if (m && !expo.expoName) expo.expoName = m[0].trim();
    }
  }

  const latestRadar = radarSnapshots.find((s) => s.changed && s.diffSummary.trim()) ?? radarSnapshots[0] ?? null;

  // Build prioritized FactAnchors
  const factAnchors: FactAnchor[] = [];

  if (params.customRadarNote?.trim()) {
    factAnchors.push(
      FactAnchorSchema.parse({
        id: "fact_radar_custom",
        source: "radar",
        factText: params.customRadarNote.trim(),
        verifiableTokens: extractVerifiableTokens(params.customRadarNote.trim()),
      }),
    );
  }

  if (latestRadar && latestRadar.diffSummary.trim()) {
    factAnchors.push(
      FactAnchorSchema.parse({
        id: `fact_radar_${latestRadar.id}`,
        source: "radar",
        factText: latestRadar.diffSummary.trim(),
        verifiableTokens: extractVerifiableTokens(
          `${latestRadar.diffSummary} ${latestRadar.signalType ?? ""} ${latestRadar.suggestedOutreachAngle ?? ""}`,
        ),
        sourceRef: latestRadar.watchUrl,
        capturedAt: latestRadar.capturedAt,
      }),
    );
  }

  for (let i = 0; i < expo.boothNotes.length && i < 4; i++) {
    const note = expo.boothNotes[i]!;
    const fullNote = expo.expoName ? `${expo.expoName}: ${note}` : note;
    factAnchors.push(
      FactAnchorSchema.parse({
        id: `fact_expo_${i + 1}`,
        source: "expo",
        factText: fullNote,
        verifiableTokens: extractVerifiableTokens(fullNote),
        sourceRef: expo.expoName,
      }),
    );
  }

  for (const ev of evidenceFile.items.slice(0, 6)) {
    const text = ev.title ? `${ev.title} — ${ev.excerpt}` : ev.excerpt;
    factAnchors.push(
      FactAnchorSchema.parse({
        id: `fact_ev_${ev.id}`,
        source: ev.kind === "expo_card_ocr" ? "expo" : ev.kind === "registry_record" ? "registry" : "evidence",
        factText: text.slice(0, 260),
        verifiableTokens: extractVerifiableTokens(text),
        sourceRef: ev.sourceUrl,
        capturedAt: ev.capturedAt,
      }),
    );
  }

  if (profile.registryVerification.verified && (profile.registryVerification.registrationId || profile.registryVerification.vatNumber)) {
    const regText = `Verified ${profile.registryVerification.source.toUpperCase()} entity ${profile.legalName || profile.companyName} (${profile.registryVerification.registrationId || profile.registryVerification.vatNumber})`;
    factAnchors.push(
      FactAnchorSchema.parse({
        id: "fact_registry_1",
        source: "registry",
        factText: regText,
        verifiableTokens: extractVerifiableTokens(regText),
      }),
    );
  }

  if (profile.productCategories.length > 0 || profile.certifications.length > 0 || profile.icebreakerReason) {
    const profileFact = [
      profile.icebreakerReason,
      profile.productCategories.length > 0 ? `Product lines: ${profile.productCategories.slice(0, 4).join(", ")}` : "",
      profile.certifications.length > 0 ? `Standards: ${profile.certifications.slice(0, 4).join(", ")}` : "",
      profile.city ? `Location: ${profile.city}` : "",
    ]
      .filter(Boolean)
      .join(" | ");
    if (profileFact) {
      factAnchors.push(
        FactAnchorSchema.parse({
          id: "fact_profile_1",
          source: "profile",
          factText: profileFact.slice(0, 260),
          verifiableTokens: extractVerifiableTokens(profileFact),
          sourceRef: profile.websiteUrl,
        }),
      );
    }
  }

  // Ensure at least 1 anchor exists even for sparse profiles (company name + domain)
  if (factAnchors.length === 0) {
    factAnchors.push(
      FactAnchorSchema.parse({
        id: "fact_profile_fallback",
        source: "profile",
        factText: `${profile.companyName} (${profile.rootDomain})`,
        verifiableTokens: [profile.companyName, profile.rootDomain],
        sourceRef: profile.websiteUrl,
      }),
    );
  }

  // Auto-infer best scenario
  const hasRecentRadar =
    Boolean(params.customRadarNote?.trim()) ||
    Boolean(latestRadar && latestRadar.changed && latestRadar.severity !== "low");
  const hasExpoSignal =
    Boolean(params.customExpoNote?.trim()) ||
    expo.boothNotes.length > 0 ||
    expo.proposalFiles.length > 0 ||
    profile.sources.some((s) => s.startsWith("expo_"));

  const inferredScenario: OutreachScenario = hasRecentRadar
    ? "radar_strike"
    : hasExpoSignal
      ? "expo_followup"
      : "cold_outreach";

  const inferredLanguage = inferOutreachLanguage(profile, contact);
  const timezone = resolveTargetTimezone(contact.timezone !== "UTC" ? contact.timezone : profile.timezone, profile.countryCode);

  return {
    rootDomain,
    profile,
    contact,
    supplier,
    evidence: evidenceFile.items,
    expo,
    radarSnapshots,
    latestRadar,
    factAnchors,
    inferredScenario,
    inferredLanguage,
    timezone,
  };
}
