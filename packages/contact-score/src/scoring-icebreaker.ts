import fs from "node:fs/promises";
import path from "node:path";
import type { AccountGrade, ChannelTier } from "@fta/shared";
import { completeStructuredJson, type ResolvedLlmConfig } from "@fta/s0-playbook";
import { z } from "zod";
import { verifyExcerptInText } from "./website-extractor.js";
import {
  AccountScoringInputSchema,
  AccountScoringResultSchema,
  IcebreakerResultSchema,
  type AccountScoringInput,
  type AccountScoringResult,
  type EnrichedDmuContact,
  type IcebreakerResult,
  type ScoringWeights,
  type VerifiedEvidenceClaim,
} from "./schemas.js";

/**
 * Transparent 4-Dimension A/B/C/D Scoring + Evidence Verifier + S0-Anchored 1-Sentence Icebreaker Engine
 *
 * Implements PDF #2 Sec 3.3 & DoD #3:
 * - Deterministic weighted formula:
 *     TotalScore = w_cat * S_cat + w_oem * S_oem + w_vol * S_vol + w_dmu * S_dmu (default 35/25/20/20)
 * - Grade bands: A (>=80), B (65..79), C (50..64), D (<50 or hard knockout)
 * - Anti-hallucination evidence verifier: every rawExcerpt verified against cached website text
 * - S0 Product-Library-Anchored 1-Sentence Icebreaker:
 *     Cross-matches buyer website evidence/pain points with our S0 products, materials, certs, MOQ & lead time.
 *     Enforces strict anti-cliché quality gate banning generic AI platitudes.
 */

// ============================================================================
// Normalized S0 Company Weaponry & ICP Rules (Compatible with both @fta/core & @fta/s0-playbook)
// ============================================================================

export interface NormalizedS0Product {
  name: string;
  category: string;
  skuCode?: string;
  materials: string[];
  certifications: string[];
  leadTimeDays?: number;
  moq?: string;
  sellingPoints: string[];
  targetApplications: string[];
}

export interface NormalizedS0Weaponry {
  companyName: string;
  categories: string[];
  materialsAndSpecs: string[];
  certifications: string[];
  cooperationModes: string[];
  moq: string;
  sampleLeadDays?: number;
  bulkLeadTimeDays?: number;
  overseasWarehouses: string[];
  products: NormalizedS0Product[];
}

export interface NormalizedIcpRules {
  positiveTiers: string[];
  blacklistedTiers: string[];
  targetCountries: string[];
  productKeywords: string[];
  mandatoryCerts: string[];
  competitorExclusionKeywords: string[];
  knockoutPatterns: Array<{ label: string; pattern: string }>;
  boostSignals: Array<{ label: string; signal: string; points: number }>;
  weights: ScoringWeights;
  gradeThresholds: { A: number; B: number; C: number };
  acceptedFeedbackRules: Array<{
    id: string;
    action: string;
    value: string;
  }>;
}

async function readRawJson(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim());
}

/**
 * Loads S0-A Company Weaponry from `data/company/profile.json`, normalizing both
 * `@fta/s0-playbook` and `@fta/core` schema shapes.
 */
export async function loadS0Weaponry(dataDir: string): Promise<NormalizedS0Weaponry> {
  const raw = (await readRawJson(path.join(dataDir, "company", "profile.json"))) ?? {};

  // Handle @fta/s0-playbook shape (`factory`, `process`, `trade`, `certifications`, `products`)
  // AND @fta/core shape (`factoryCapacity`, `categoriesAndProcess`, `tradeAndFlexibility`, `certificationsAndAudits`)
  const factory = (raw.factory ?? raw.factoryCapacity ?? {}) as Record<string, unknown>;
  const proc = (raw.process ?? raw.categoriesAndProcess ?? {}) as Record<string, unknown>;
  const trade = (raw.trade ?? raw.tradeAndFlexibility ?? {}) as Record<string, unknown>;
  const certs = (raw.certifications ?? raw.certificationsAndAudits ?? {}) as Record<string, unknown>;

  const rawProducts = Array.isArray(raw.products) ? (raw.products as Array<Record<string, unknown>>) : [];
  const products: NormalizedS0Product[] = rawProducts
    .filter((p) => typeof p.name === "string" && p.name.trim().length > 0)
    .map((p) => ({
      name: String(p.name).trim(),
      category: typeof p.category === "string" ? p.category.trim() : "",
      skuCode: typeof p.skuCode === "string" ? p.skuCode.trim() : undefined,
      materials: asStringArray(p.materials),
      certifications: asStringArray(p.certifications),
      leadTimeDays: typeof p.leadTimeDays === "number" ? p.leadTimeDays : undefined,
      moq: typeof p.moq === "string" ? p.moq.trim() : undefined,
      sellingPoints: asStringArray(p.sellingPoints),
      targetApplications: asStringArray(p.targetApplications),
    }));

  const categories = Array.from(
    new Set([
      ...asStringArray(proc.primaryCategories),
      ...asStringArray(proc.coreCategories),
      ...products.map((p) => p.category).filter(Boolean),
    ]),
  );

  const materialsAndSpecs = Array.from(
    new Set([
      ...asStringArray(proc.materialsAndSpecs),
      ...asStringArray(proc.tolerancesAndStandards),
      ...asStringArray(proc.coreSubModels),
      ...asStringArray(proc.flagshipModels),
      ...products.flatMap((p) => p.materials),
    ]),
  );

  const allCerts = Array.from(
    new Set([
      ...asStringArray(certs.productCertifications),
      ...asStringArray(certs.productCerts),
      ...asStringArray(certs.systemCertifications),
      ...asStringArray(certs.managementSystems),
      ...products.flatMap((p) => p.certifications),
    ]),
  );

  return {
    companyName: String(
      factory.companyNameEn || factory.englishName || factory.companyNameZh || factory.companyName || "Our Factory",
    ).trim(),
    categories,
    materialsAndSpecs,
    certifications: allCerts,
    cooperationModes: Array.from(
      new Set([...asStringArray(trade.businessModes), ...asStringArray(trade.cooperationModes)]),
    ),
    moq: String(trade.moq ?? "").trim(),
    sampleLeadDays:
      typeof trade.sampleLeadDays === "number"
        ? trade.sampleLeadDays
        : typeof trade.sampleLeadTimeDays === "number"
          ? trade.sampleLeadTimeDays
          : undefined,
    bulkLeadTimeDays:
      typeof trade.massProductionLeadDays === "number"
        ? trade.massProductionLeadDays
        : typeof trade.bulkLeadTimeDays === "number"
          ? trade.bulkLeadTimeDays
          : undefined,
    overseasWarehouses: asStringArray(trade.overseasWarehouses),
    products,
  };
}

/**
 * Loads S0-B ICP rules + accepted feedback patches from `data/icp/`.
 */
export async function loadNormalizedIcpRules(dataDir: string): Promise<NormalizedIcpRules> {
  const icpRaw =
    (await readRawJson(path.join(dataDir, "icp", "icp.json"))) ??
    (await readRawJson(path.join(dataDir, "icp", "rules.json"))) ??
    {};
  const fbRaw = (await readRawJson(path.join(dataDir, "icp", "feedback-rules.json"))) ?? {};

  const ct = (icpRaw.channelTier ?? icpRaw.channelTiers ?? {}) as Record<string, unknown>;
  const geo = (icpRaw.geoBloc ?? icpRaw.geoAndBlocs ?? {}) as Record<string, unknown>;
  const hs = (icpRaw.hsAndSpec ?? icpRaw.hsAndTechSpecs ?? {}) as Record<string, unknown>;
  const comp = (icpRaw.complianceAndEsg ?? {}) as Record<string, unknown>;
  const scoring = (icpRaw.scoring ?? icpRaw.scoringAndRules ?? {}) as Record<string, unknown>;
  const w = (scoring.weights ?? {}) as Record<string, unknown>;
  const th = (scoring.gradeThresholds ?? {}) as Record<string, unknown>;

  const rawKnockouts = Array.isArray(scoring.knockoutRules) ? scoring.knockoutRules : [];
  const knockoutPatterns: Array<{ label: string; pattern: string }> = [];
  for (const k of rawKnockouts) {
    if (typeof k === "string" && k.trim()) {
      knockoutPatterns.push({ label: k, pattern: k });
    } else if (k && typeof k === "object" && (k as { enabled?: boolean }).enabled !== false) {
      const obj = k as { label?: string; pattern?: string };
      if (obj.pattern) knockoutPatterns.push({ label: obj.label ?? obj.pattern, pattern: obj.pattern });
    }
  }

  const rawBoosts = Array.isArray(scoring.boostRules) ? scoring.boostRules : [];
  const boostSignals: Array<{ label: string; signal: string; points: number }> = [];
  for (const b of rawBoosts) {
    if (typeof b === "string" && b.trim()) {
      boostSignals.push({ label: b, signal: b, points: 6 });
    } else if (b && typeof b === "object" && (b as { enabled?: boolean }).enabled !== false) {
      const obj = b as { label?: string; signal?: string; points?: number };
      if (obj.signal) {
        boostSignals.push({
          label: obj.label ?? obj.signal,
          signal: obj.signal,
          points: typeof obj.points === "number" ? obj.points : 6,
        });
      }
    }
  }

  const fbArray = Array.isArray(fbRaw.rules) ? (fbRaw.rules as Array<Record<string, unknown>>) : [];
  const acceptedFeedbackRules = fbArray
    .filter((r) => r.status === "accepted" || r.accepted === true)
    .map((r) => ({
      id: String(r.id ?? ""),
      action: String(r.proposedAction ?? r.ruleCategory ?? ""),
      value: String(r.proposedValue ?? r.proposedRule ?? ""),
    }))
    .filter((r) => r.id && r.value);

  const positiveTiers = Array.from(
    new Set([...asStringArray(ct.positiveTiers), ...asStringArray(ct.positive)]),
  );
  const blacklistedTiers = Array.from(
    new Set([...asStringArray(ct.blacklistedTiers), ...asStringArray(ct.blacklist)]),
  );

  return {
    positiveTiers:
      positiveTiers.length > 0
        ? positiveTiers
        : ["brand_owner", "private_label_oem", "private_label_oem_odm", "importer", "regional_distributor", "wholesaler_stockist", "tier1_2_oem", "epc_contractor"],
    blacklistedTiers:
      blacklistedTiers.length > 0
        ? blacklistedTiers
        : ["peer_factory", "freight_forwarder", "b2c_shop", "trading_company"],
    targetCountries: asStringArray(geo.targetCountries),
    productKeywords: Array.from(
      new Set([
        ...asStringArray(hs.productKeywords),
        ...asStringArray(hs.technicalSignals),
        ...asStringArray(hs.requiredMaterialsOrSpecs),
      ]),
    ),
    mandatoryCerts: Array.from(
      new Set([
        ...asStringArray(comp.mandatoryCertifications),
        ...asStringArray(comp.safetyCerts),
      ]),
    ),
    competitorExclusionKeywords: Array.from(
      new Set([...asStringArray(ct.competitorExclusionKeywords), ...asStringArray(scoring.excludeKeywords)]),
    ),
    knockoutPatterns,
    boostSignals,
    weights: {
      categoryFit: typeof w.categoryFit === "number" ? w.categoryFit : 35,
      oemPotential: typeof w.oemPotential === "number" ? w.oemPotential : 25,
      volumeFit: typeof w.volumeFit === "number" ? w.volumeFit : 20,
      dmuReachability: typeof w.dmuReachability === "number" ? w.dmuReachability : 20,
    },
    gradeThresholds: {
      A: typeof th.A === "number" ? th.A : 80,
      B: typeof th.B === "number" ? th.B : 65,
      C: typeof th.C === "number" ? th.C : 50,
    },
    acceptedFeedbackRules,
  };
}

// ============================================================================
// DMU Reachability Score (S_dmu) Calculator from Verified A3 Contacts
// ============================================================================

export function computeDmuReachabilityScore(contacts: EnrichedDmuContact[]): {
  raw: number;
  reason: string;
  matchedSignals: string[];
} {
  if (contacts.length === 0) {
    return {
      raw: 15,
      reason: "尚未提取到实名采购决策人（DMU）或可触达邮箱",
      matchedSignals: [],
    };
  }

  let bestScore = 0;
  let bestContact: EnrichedDmuContact | undefined;
  const matchedSignals: string[] = [];

  for (const c of contacts) {
    const roleBase = Math.round(c.roleWeight * 100);
    const verif = c.verification;
    let score = roleBase;

    if (verif) {
      if (verif.gateDecision === "auto_send") {
        // Green auto-send verified DMU -> full or boosted score
        score = Math.min(100, Math.round(roleBase * 0.65 + verif.confidenceScore * 0.4));
      } else if (verif.gateDecision === "manual_review") {
        // Yellow review -> moderate reachability
        score = Math.min(82, Math.round(roleBase * 0.5 + verif.confidenceScore * 0.35));
      } else {
        // Red hard_blocked -> heavily penalized
        score = Math.min(30, Math.round(roleBase * 0.25));
      }

      if (verif.roleKind === "generic_role") {
        score = Math.min(score, 25);
      } else if (verif.roleKind === "procurement_role") {
        score = Math.min(score, 62);
      }
    } else if (c.linkedinUrl) {
      // Named DMU with verified LinkedIn profile but no email yet
      score = Math.min(68, Math.round(roleBase * 0.68));
    } else {
      score = Math.min(50, Math.round(roleBase * 0.5));
    }

    if (score > bestScore) {
      bestScore = score;
      bestContact = c;
    }
  }

  const greenCount = contacts.filter((c) => c.verification?.gateDecision === "auto_send").length;
  const yellowCount = contacts.filter((c) => c.verification?.gateDecision === "manual_review").length;
  if (greenCount > 0) matchedSignals.push(`绿标可自动触达 DMU ×${greenCount}`);
  if (yellowCount > 0) matchedSignals.push(`黄标待复核联系人 ×${yellowCount}`);
  if (bestContact) {
    matchedSignals.push(
      `核心决策人: ${bestContact.fullName} (${bestContact.title || bestContact.normalizedRole}, 权重 ${bestContact.roleWeight})`,
    );
  }

  const reason = bestContact
    ? bestContact.verification?.gateDecision === "auto_send"
      ? `锁定绿标实名 DMU ${bestContact.fullName}（${bestContact.title || bestContact.normalizedRole}，验活 ${bestContact.verification.confidenceScore} 分）`
      : bestContact.verification?.gateDecision === "manual_review"
        ? `命中 DMU ${bestContact.fullName}（${bestContact.title || bestContact.normalizedRole}），邮箱处于黄标复核区（${bestContact.verification.confidenceScore} 分）`
        : bestContact.linkedinUrl
          ? `已定位 DMU ${bestContact.fullName}（${bestContact.title}）公开 LinkedIn 线索，待补齐实名邮箱`
          : `仅捕获低置信或公共邮箱（${bestContact.email ?? bestContact.fullName}），DMU 得分已按规则降权`
    : "无有效 DMU 联系人";

  return {
    raw: Math.max(0, Math.min(100, bestScore)),
    reason,
    matchedSignals,
  };
}

// ============================================================================
// Transparent 4-Dimension A/B/C/D Scoring Engine
// ============================================================================

function normalizeWeights(w: ScoringWeights): ScoringWeights {
  const sum = w.categoryFit + w.oemPotential + w.volumeFit + w.dmuReachability;
  if (sum <= 0) return { categoryFit: 35, oemPotential: 25, volumeFit: 20, dmuReachability: 20 };
  return {
    categoryFit: Number(((w.categoryFit / sum) * 100).toFixed(2)),
    oemPotential: Number(((w.oemPotential / sum) * 100).toFixed(2)),
    volumeFit: Number(((w.volumeFit / sum) * 100).toFixed(2)),
    dmuReachability: Number(((w.dmuReachability / sum) * 100).toFixed(2)),
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeChannelAlias(tier: ChannelTier): string[] {
  if (tier === "private_label_oem") return ["private_label_oem", "private_label_oem_odm", "oem_private_label"];
  return [tier];
}

export function scoreProspectTransparently(params: {
  input: AccountScoringInput;
  s0: NormalizedS0Weaponry;
  icp: NormalizedIcpRules;
}): Omit<AccountScoringResult, "icebreaker" | "scoredAt"> {
  const input = AccountScoringInputSchema.parse(params.input);
  const { s0, icp } = params;
  const weights = normalizeWeights(input.overrideWeights ?? icp.weights);

  const pagesText = input.pages.map((p) => p.content).join("\n\n");
  const corpus = [
    input.rootDomain,
    input.companyName,
    input.countryCode,
    pagesText,
    ...input.products,
    ...input.certifications,
    ...input.signals,
  ]
    .join(" \n ")
    .toLowerCase();

  // ---- Anti-Hallucination Evidence Verification ----
  const verifiedEvidence: VerifiedEvidenceClaim[] = [];
  let unverifiedEvidenceDropped = 0;
  for (const claim of input.evidenceClaims) {
    const pageForUrl = input.pages.find((p) => p.url === claim.sourceUrl);
    const verified =
      (pageForUrl ? verifyExcerptInText(claim.rawExcerpt, pageForUrl.content) : false) ||
      verifyExcerptInText(claim.rawExcerpt, pagesText);
    if (verified) {
      verifiedEvidence.push({ ...claim, verifiedInCache: true });
    } else {
      unverifiedEvidenceDropped += 1;
    }
  }

  // ---- Hard Knockouts ----
  const knockoutReasons: string[] = [];
  const feedbackRulesApplied: string[] = [];

  const tierAliases = normalizeChannelAlias(input.channelTier);
  if (tierAliases.some((t) => icp.blacklistedTiers.includes(t))) {
    knockoutReasons.push(`买方渠道层级命中黑名单: ${input.channelTier}`);
  }

  for (const kw of icp.competitorExclusionKeywords) {
    const clean = kw.trim().toLowerCase();
    // Avoid false-matching common short words; match whole domain or explicit competitor phrase
    if (clean.length >= 4 && (input.rootDomain.toLowerCase().includes(clean) || new RegExp(`\\b${escapeRegExp(clean)}\\b`, "i").test(corpus))) {
      knockoutReasons.push(`命中排除词: "${kw}"`);
    }
  }

  for (const fb of icp.acceptedFeedbackRules) {
    if (fb.action === "blacklist_domain" && input.rootDomain.toLowerCase().includes(fb.value.toLowerCase())) {
      knockoutReasons.push(`人工纠偏黑名单域名: ${fb.value}`);
      feedbackRulesApplied.push(fb.id);
    } else if (fb.action === "add_exclusion_keyword" && corpus.includes(fb.value.toLowerCase())) {
      knockoutReasons.push(`人工纠偏排除词命中: "${fb.value}"`);
      feedbackRulesApplied.push(fb.id);
    }
  }

  // ---- Dimension 1: Category & S0 Product Fit (S_cat) ----
  const searchTerms = Array.from(
    new Set([
      ...s0.categories,
      ...s0.materialsAndSpecs,
      ...s0.products.flatMap((p) => [p.name, p.category, ...p.materials]),
      ...icp.productKeywords,
    ]),
  ).filter((t) => t.length >= 2);

  const matchedProductTerms = searchTerms.filter((term) => corpus.includes(term.toLowerCase()));
  const targetCerts = Array.from(new Set([...s0.certifications, ...icp.mandatoryCerts])).filter((c) => c.length >= 2);
  const matchedCerts = targetCerts.filter((cert) => new RegExp(`\\b${escapeRegExp(cert)}\\b`, "i").test(corpus));

  let catRaw = 30;
  if (searchTerms.length > 0) {
    const ratio = Math.min(1, matchedProductTerms.length / Math.min(4, searchTerms.length));
    catRaw = Math.round(22 + ratio * 63);
  } else if (input.products.length > 0) {
    catRaw = 65;
  }
  if (matchedCerts.length > 0) {
    catRaw = Math.min(100, catRaw + Math.min(15, matchedCerts.length * 6));
  }
  const catReason =
    matchedProductTerms.length > 0
      ? `与 S0 产品库命中 ${matchedProductTerms.slice(0, 4).join(" / ")}${matchedCerts.length ? `；认证匹配 ${matchedCerts.slice(0, 3).join("/")}` : ""}`
      : "未直接命中 S0 核心品类/材质词，建议复核对方产品目录";

  // ---- Dimension 2: OEM / Private-Label / Channel Potential (S_oem) ----
  let oemRaw = 40;
  const oemSignals: string[] = [];
  const isPositiveTier = tierAliases.some((t) => icp.positiveTiers.includes(t));
  if (isPositiveTier) {
    const premiumTiers = new Set(["brand_owner", "private_label_oem", "regional_distributor", "importer"]);
    oemRaw = premiumTiers.has(input.channelTier) ? 88 : 76;
    oemSignals.push(`目标渠道层级: ${input.channelTier}`);
  }
  if (/(oem|odm|private\s+label|eigenmarke|sourcing|second\s+source|china\+1|lieferant|supplier\s+portal)/i.test(corpus)) {
    oemRaw = Math.min(100, oemRaw + 10);
    oemSignals.push("命中 OEM/贴牌或二供寻源信号");
  }
  if (/(großhandel|fachhandel|distributor|stockist|wholesaler|systemanbieter|anlagenbau)/i.test(corpus)) {
    oemRaw = Math.min(100, Math.max(oemRaw, 78) + 6);
    oemSignals.push("命中本土分销/总代/系统集成特征词");
  }
  const oemReason =
    oemSignals.length > 0 ? oemSignals.join("；") : "官网未显露明确贴牌或区域分销渠道信号";

  // ---- Dimension 3: Volume & Geo Fit (S_vol) ----
  let volRaw = 45;
  const volSignals: string[] = [];
  const targetCountriesUpper = icp.targetCountries.map((c) => c.toUpperCase());
  if (
    targetCountriesUpper.length === 0 ||
    targetCountriesUpper.includes(input.countryCode.toUpperCase())
  ) {
    volRaw += 22;
    volSignals.push(`位于目标贸易国 ${input.countryCode.toUpperCase()}`);
  }
  if (typeof input.estimatedAnnualVolumeUsd === "number") {
    if (input.estimatedAnnualVolumeUsd >= 500_000) {
      volRaw += 28;
      volSignals.push(`年采购体量约 $${input.estimatedAnnualVolumeUsd.toLocaleString()}`);
    } else if (input.estimatedAnnualVolumeUsd >= 100_000) {
      volRaw += 18;
      volSignals.push(`中等采购体量 $${input.estimatedAnnualVolumeUsd.toLocaleString()}`);
    } else {
      volRaw += 5;
      volSignals.push(`小体量试单潜客 $${input.estimatedAnnualVolumeUsd.toLocaleString()}`);
    }
  } else {
    if (input.products.length >= 3) {
      volRaw += 18;
      volSignals.push(`多条产品线（${input.products.length} 类）`);
    }
    if (/(gmbh|ag\b|iso\s*9001|warehouses?|lager|stock|ab\s+lager|export|worldwide|europe)/i.test(corpus)) {
      volRaw += 12;
      volSignals.push("具备现货仓/ISO体系或跨区域经销体量信号");
    }
  }
  volRaw = Math.max(0, Math.min(100, volRaw));
  const volReason = volSignals.length > 0 ? volSignals.join("；") : "体量信号有限，按中性分估算";

  // ---- Dimension 4: DMU Reachability (S_dmu) ----
  const dmuEval = computeDmuReachabilityScore(input.dmuContacts);

  // ---- Soft Boost Rules ----
  const boostApplied: Array<{ label: string; points: number }> = [];
  for (const boost of icp.boostSignals) {
    if (corpus.includes(boost.signal.toLowerCase())) {
      boostApplied.push({ label: boost.label, points: boost.points });
    }
  }
  for (const fb of icp.acceptedFeedbackRules) {
    if (fb.action === "add_boost_signal" && corpus.includes(fb.value.toLowerCase())) {
      boostApplied.push({ label: `人工纠偏加分: ${fb.value}`, points: 8 });
      feedbackRulesApplied.push(fb.id);
    }
  }

  const catWeighted = Number(((catRaw * weights.categoryFit) / 100).toFixed(2));
  const oemWeighted = Number(((oemRaw * weights.oemPotential) / 100).toFixed(2));
  const volWeighted = Number(((volRaw * weights.volumeFit) / 100).toFixed(2));
  const dmuWeighted = Number(((dmuEval.raw * weights.dmuReachability) / 100).toFixed(2));

  const boostTotal = Math.min(15, boostApplied.reduce((acc, b) => acc + b.points, 0));
  const knockedOut = knockoutReasons.length > 0;
  const totalScore = knockedOut
    ? 0
    : Math.min(100, Math.round(catWeighted + oemWeighted + volWeighted + dmuWeighted + boostTotal));

  const grade: AccountGrade = knockedOut
    ? "D"
    : totalScore >= icp.gradeThresholds.A
      ? "A"
      : totalScore >= icp.gradeThresholds.B
        ? "B"
        : totalScore >= icp.gradeThresholds.C
          ? "C"
          : "D";

  return {
    rootDomain: input.rootDomain,
    companyName: input.companyName,
    totalScore,
    grade,
    knockedOut,
    knockoutReasons,
    boostApplied,
    feedbackRulesApplied: Array.from(new Set(feedbackRulesApplied)),
    breakdown: {
      categoryFit: {
        raw: catRaw,
        weight: weights.categoryFit,
        weighted: catWeighted,
        reason: catReason,
        matchedSignals: [...matchedProductTerms.slice(0, 5), ...matchedCerts.slice(0, 3)],
      },
      oemPotential: {
        raw: oemRaw,
        weight: weights.oemPotential,
        weighted: oemWeighted,
        reason: oemReason,
        matchedSignals: oemSignals,
      },
      volumeFit: {
        raw: volRaw,
        weight: weights.volumeFit,
        weighted: volWeighted,
        reason: volReason,
        matchedSignals: volSignals,
      },
      dmuReachability: {
        raw: dmuEval.raw,
        weight: weights.dmuReachability,
        weighted: dmuWeighted,
        reason: dmuEval.reason,
        matchedSignals: dmuEval.matchedSignals,
      },
    },
    verifiedEvidence,
    unverifiedEvidenceDropped,
  };
}

// ============================================================================
// Anti-Cliché 1-Sentence Icebreaker Engine (Anchored in S0 Weaponry + Buyer Evidence)
// ============================================================================

const CLICHE_PHRASES_RE = [
  /希望与贵司建立长期合作关系/,
  /期待与贵司携手共赢/,
  /我们产品质量好.*价格优/,
  /物美价廉/,
  /竭诚为您服务/,
  /we are a leading manufacturer/i,
  /hope to establish a long[- ]term business relationship/i,
  /high quality and competitive price/i,
  /look forward to cooperating with you/i,
  /best quality and best price/i,
];

export function validateIcebreakerQuality(
  line: string,
  language: "zh" | "en" | "de",
  s0Proofs: string[],
): { ok: boolean; issues: string[] } {
  const issues: string[] = [];
  const trimmed = line.trim();

  const minLen = language === "zh" ? 18 : 40;
  const maxLen = language === "zh" ? 220 : 300;
  if (trimmed.length < minLen) issues.push(`Too short (${trimmed.length} < ${minLen} chars)`);
  if (trimmed.length > maxLen) issues.push(`Too long (${trimmed.length} > ${maxLen} chars)`);

  // Must be a single crisp sentence (at most 1 sentence-ending period/exclamation/question inside)
  const sentenceBreaks = trimmed.split(/[。！？!?]+/).filter((s) => s.trim().length > 0);
  if (sentenceBreaks.length > 2) {
    issues.push("Must be a single crisp icebreaker sentence, not a multi-paragraph pitch");
  }

  for (const re of CLICHE_PHRASES_RE) {
    if (re.test(trimmed)) {
      issues.push(`Contains banned generic sales cliché (${re.source})`);
    }
  }

  // Must anchor at least 1 concrete proof token (cert, material, days, MOQ, SKU, or number)
  const hasConcreteAnchor =
    /\d/.test(trimmed) ||
    s0Proofs.some((p) => p.length >= 2 && trimmed.toLowerCase().includes(p.toLowerCase()));
  if (!hasConcreteAnchor) {
    issues.push("Missing concrete S0 capability proof (certification, material spec, MOQ, or lead-time number)");
  }

  return { ok: issues.length === 0, issues };
}

function extractBuyerPainSignal(input: AccountScoringInput, pagesText: string): {
  buyerSignalZh: string;
  buyerSignalEn: string;
  buyerSignalDe: string;
  evidenceUrls: string[];
} {
  const lower = `${pagesText} ${input.products.join(" ")} ${input.signals.join(" ")}`.toLowerCase();
  const urls = Array.from(
    new Set([
      ...input.evidenceClaims.map((e) => e.sourceUrl),
      ...input.pages.slice(0, 2).map((p) => p.url),
    ]),
  ).slice(0, 3);

  // Detect specific industrial/trade pain points in buyer's pages (supports both EN & DE word order)
  const leadTimeMatch =
    pagesText.match(/(\d{1,2})\s*(?:weeks?|wochen|woche)\s*(?:lead\s*time|delivery|lieferzeit)/i) ??
    pagesText.match(/(?:lead\s*time|delivery\s*time|lieferzeit)[^.\n]{0,36}?(\d{1,2})\s*(?:weeks?|wochen|woche)/i);
  const specMatch = pagesText.match(/\b(316L|304|CF8M|PN16|PN40|PN63|DN\d{2,3}|ANSI\s*\d{3}|DIN\s*\d{3,4}|ISO\s*5211)\b/i);
  const productLabel = input.products[0] || specMatch?.[0] || "核心工业品目录";
  const productLabelEn = input.products[0] || specMatch?.[0] || "core industrial product line";

  if (leadTimeMatch?.[1]) {
    const weeks = leadTimeMatch[1];
    return {
      buyerSignalZh: `贵司官网 ${productLabel} 标注交期需 ${weeks} 周`,
      buyerSignalEn: `your ${productLabelEn} catalog currently lists a ${weeks}-week delivery lead time`,
      buyerSignalDe: `Ihr Katalog für ${productLabelEn} aktuell ${weeks} Wochen Lieferzeit ausweist`,
      evidenceUrls: urls,
    };
  }

  if (/(hiring|recruiting|stellenangebote).*(sourcing|procurement|einkauf|buyer)/i.test(lower)) {
    return {
      buyerSignalZh: `贵司近期正在扩招采购/寻源岗位并拓展 ${productLabel} 供应链`,
      buyerSignalEn: `your team is actively expanding procurement headcount for ${productLabelEn}`,
      buyerSignalDe: `Ihr Team aktuell Einkaufskapazitäten für ${productLabelEn} ausbaut`,
      evidenceUrls: urls,
    };
  }

  if (/(oem|private\s+label|eigenmarke|custom|kundenspezifisch)/i.test(lower)) {
    return {
      buyerSignalZh: `贵司官网主推 ${productLabel} 自有品牌/定制方案`,
      buyerSignalEn: `your catalog emphasizes private-label/custom ${productLabelEn} configurations`,
      buyerSignalDe: `Ihr Sortiment gezielt auf kundenspezifische ${productLabelEn}-Lösungen setzt`,
      evidenceUrls: urls,
    };
  }

  if (specMatch?.[0]) {
    return {
      buyerSignalZh: `贵司官网重点布局 ${specMatch[0]} 规格的 ${productLabel}`,
      buyerSignalEn: `your catalog highlights ${specMatch[0]}-spec ${productLabelEn}`,
      buyerSignalDe: `Ihr Programm gezielt ${specMatch[0]}-Ausführungen im Bereich ${productLabelEn} führt`,
      evidenceUrls: urls,
    };
  }

  return {
    buyerSignalZh: `贵司在 ${input.countryCode.toUpperCase()} 市场经销 ${productLabel}`,
    buyerSignalEn: `your ${input.countryCode.toUpperCase()} distribution line focuses on ${productLabelEn}`,
    buyerSignalDe: `Ihr Unternehmen im Markt ${input.countryCode.toUpperCase()} ${productLabelEn} vertreibt`,
    evidenceUrls: urls,
  };
}

function buildS0ProofTokens(s0: NormalizedS0Weaponry, buyerCorpusLower: string): {
  matchedCerts: string[];
  matchedSpecs: string[];
  matchedProduct?: NormalizedS0Product;
  proofsSummary: string[];
  leadTimeStrZh: string;
  leadTimeStrEn: string;
  leadTimeStrDe: string;
} {
  const matchedProduct =
    s0.products.find(
      (p) =>
        buyerCorpusLower.includes(p.name.toLowerCase()) ||
        (p.category && buyerCorpusLower.includes(p.category.toLowerCase())) ||
        p.materials.some((m) => buyerCorpusLower.includes(m.toLowerCase())),
    ) ?? s0.products[0];

  const matchedCerts = Array.from(
    new Set([...(matchedProduct?.certifications ?? []), ...s0.certifications]),
  ).slice(0, 3);
  const matchedSpecs = Array.from(
    new Set([...(matchedProduct?.materials ?? []), ...s0.materialsAndSpecs]),
  ).slice(0, 3);

  const bulkDays = matchedProduct?.leadTimeDays ?? s0.bulkLeadTimeDays ?? 25;
  const sampleDays = s0.sampleLeadDays ?? 7;
  const moq = matchedProduct?.moq || s0.moq;

  const proofsSummary: string[] = [];
  if (matchedCerts.length > 0) proofsSummary.push(...matchedCerts);
  if (matchedSpecs.length > 0) proofsSummary.push(...matchedSpecs);
  proofsSummary.push(`${bulkDays}d bulk lead time`);
  if (moq) proofsSummary.push(`MOQ ${moq}`);

  const leadTimeStrZh = s0.sampleLeadDays
    ? `打样 ${sampleDays} 天、常规批量 ${bulkDays} 天交付`
    : `常备毛坯 ${bulkDays} 天交付`;
  const leadTimeStrEn = `samples in ${sampleDays} days and volume delivery in ${bulkDays} days`;
  const leadTimeStrDe = `Muster in ${sampleDays} Tagen und Serienlieferung in ${bulkDays} Tagen`;

  return {
    matchedCerts,
    matchedSpecs,
    matchedProduct,
    proofsSummary,
    leadTimeStrZh,
    leadTimeStrEn,
    leadTimeStrDe,
  };
}

export function buildDeterministicIcebreaker(params: {
  input: AccountScoringInput;
  s0: NormalizedS0Weaponry;
}): IcebreakerResult {
  const { input, s0 } = params;
  const pagesText = input.pages.map((p) => p.content).join("\n");
  const corpusLower = `${pagesText} ${input.products.join(" ")} ${input.certifications.join(" ")}`.toLowerCase();

  const pain = extractBuyerPainSignal(input, pagesText);
  const proofs = buildS0ProofTokens(s0, corpusLower);

  const certPartZh =
    proofs.matchedCerts.length > 0 ? `持有 ${proofs.matchedCerts.join("/")} 认证` : "具备完整出厂材质与压力检测报告";
  const specPartZh =
    proofs.matchedSpecs.length > 0 ? `、常备 ${proofs.matchedSpecs.slice(0, 2).join("/")} 规格` : "";
  const moqPartZh = proofs.matchedProduct?.moq || s0.moq ? `（支持小批量 MOQ ${proofs.matchedProduct?.moq || s0.moq} 试单）` : "";

  let line: string;
  if (input.icebreakerLanguage === "en") {
    const certEn =
      proofs.matchedCerts.length > 0
        ? `holds ${proofs.matchedCerts.join("/")} certifications`
        : "supplies full EN 10204 3.1 mill test certificates";
    const specEn =
      proofs.matchedSpecs.length > 0 ? ` in ${proofs.matchedSpecs.slice(0, 2).join("/")}` : "";
    line = `Noticed ${pain.buyerSignalEn}; our source factory ${certEn}${specEn} and ships ${proofs.leadTimeStrEn} as a qualified second source.`;
  } else if (input.icebreakerLanguage === "de") {
    const certDe =
      proofs.matchedCerts.length > 0
        ? `verfügt über ${proofs.matchedCerts.join("/")}-Zertifizierungen`
        : "liefert vollständige EN-10204-3.1-Werkstoffprüfzeugnisse";
    const specDe =
      proofs.matchedSpecs.length > 0 ? ` für ${proofs.matchedSpecs.slice(0, 2).join("/")}` : "";
    line = `Uns ist aufgefallen, dass ${pain.buyerSignalDe}; unser Werk ${certDe}${specDe} und garantiert ${proofs.leadTimeStrDe} als Zweitlieferant.`;
  } else {
    line = `注意到${pain.buyerSignalZh}，我厂${certPartZh}${specPartZh}且${proofs.leadTimeStrZh}${moqPartZh}，可作为高性价比二供直接补齐交期与规格缺口。`;
  }

  const qa = validateIcebreakerQuality(line, input.icebreakerLanguage, proofs.proofsSummary);

  return IcebreakerResultSchema.parse({
    icebreakerLine: line,
    language: input.icebreakerLanguage,
    targetedBuyerGap:
      input.icebreakerLanguage === "en"
        ? pain.buyerSignalEn
        : input.icebreakerLanguage === "de"
          ? pain.buyerSignalDe
          : pain.buyerSignalZh,
    matchedS0Proofs: proofs.proofsSummary,
    evidenceUrls: pain.evidenceUrls,
    generatedBy: "deterministic",
    passedQualityGate: qa.ok,
    qualityIssues: qa.issues,
  });
}

const LlmIcebreakerSchema = z.object({
  icebreakerLine: z.string().min(15).max(300),
  targetedBuyerGap: z.string().min(5).max(160),
  matchedS0Proofs: z.array(z.string()).min(1).max(6),
});

export async function generateIcebreaker(params: {
  input: AccountScoringInput;
  s0: NormalizedS0Weaponry;
  llmConfig?: ResolvedLlmConfig | null;
}): Promise<IcebreakerResult> {
  const deterministic = buildDeterministicIcebreaker({ input: params.input, s0: params.s0 });
  if (!params.input.useLlmIcebreaker || !params.llmConfig) {
    return deterministic;
  }

  const pagesExcerpt = params.input.pages
    .map((p) => `[${p.url}]\n${p.content.slice(0, 1500)}`)
    .join("\n---\n")
    .slice(0, 4500);

  const langPrompt =
    params.input.icebreakerLanguage === "en"
      ? "Write in crisp, technical B2B English (max 240 chars)."
      : params.input.icebreakerLanguage === "de"
        ? "Write in natural B2B German (Sie-Form, max 240 chars)."
        : "用简洁专业的外贸工业中文（不超过 120 字）写成唯一 1 句话。";

  try {
    const llmOut = await completeStructuredJson({
      llmConfig: params.llmConfig,
      systemPrompt: [
        "You are a senior B2B export technical sales engineer crafting ONE razor-sharp icebreaker sentence.",
        "Hard rules:",
        "1. Output EXACTLY ONE sentence anchoring a specific product/lead-time/spec gap from the buyer's website to concrete S0 factory proofs (certifications, materials, MOQ, or lead-time days).",
        "2. STRICTLY FORBIDDEN: generic platitudes like 'we are a leading manufacturer', 'high quality competitive price', '希望建立长期合作关系'.",
        `3. ${langPrompt}`,
        'Return strict JSON: { "icebreakerLine": string, "targetedBuyerGap": string, "matchedS0Proofs": string[] }',
      ].join("\n"),
      userPrompt: JSON.stringify({
        buyer: {
          companyName: params.input.companyName,
          rootDomain: params.input.rootDomain,
          countryCode: params.input.countryCode,
          channelTier: params.input.channelTier,
          products: params.input.products,
          signals: params.input.signals,
          websiteExcerpt: pagesExcerpt,
        },
        ourS0Weaponry: {
          companyName: params.s0.companyName,
          categories: params.s0.categories,
          materialsAndSpecs: params.s0.materialsAndSpecs,
          certifications: params.s0.certifications,
          moq: params.s0.moq,
          sampleLeadDays: params.s0.sampleLeadDays,
          bulkLeadTimeDays: params.s0.bulkLeadTimeDays,
          products: params.s0.products.slice(0, 5),
        },
      }),
      schema: LlmIcebreakerSchema,
      timeoutMs: 12000,
    });

    const qa = validateIcebreakerQuality(
      llmOut.icebreakerLine,
      params.input.icebreakerLanguage,
      llmOut.matchedS0Proofs,
    );
    if (qa.ok) {
      return IcebreakerResultSchema.parse({
        icebreakerLine: llmOut.icebreakerLine.trim(),
        language: params.input.icebreakerLanguage,
        targetedBuyerGap: llmOut.targetedBuyerGap,
        matchedS0Proofs: llmOut.matchedS0Proofs,
        evidenceUrls: deterministic.evidenceUrls,
        generatedBy: "llm",
        passedQualityGate: true,
        qualityIssues: [],
      });
    }
  } catch {
    // Graceful fallback to deterministic S0-anchored icebreaker
  }

  return deterministic;
}

/**
 * End-to-end scoring + evidence verification + 1-sentence icebreaker evaluation.
 */
export async function evaluateAccountScoreAndIcebreaker(params: {
  input: AccountScoringInput;
  dataDir?: string;
  s0Override?: NormalizedS0Weaponry;
  icpOverride?: NormalizedIcpRules;
  llmConfig?: ResolvedLlmConfig | null;
}): Promise<AccountScoringResult> {
  const s0 =
    params.s0Override ??
    (params.dataDir
      ? await loadS0Weaponry(params.dataDir)
      : {
          companyName: "Our Factory",
          categories: [],
          materialsAndSpecs: [],
          certifications: [],
          cooperationModes: ["OEM", "ODM"],
          moq: "",
          overseasWarehouses: [],
          products: [],
        });

  const icp =
    params.icpOverride ??
    (params.dataDir
      ? await loadNormalizedIcpRules(params.dataDir)
      : {
          positiveTiers: [
            "brand_owner",
            "private_label_oem",
            "importer",
            "regional_distributor",
            "wholesaler_stockist",
            "tier1_2_oem",
            "epc_contractor",
          ],
          blacklistedTiers: ["peer_factory", "freight_forwarder", "b2c_shop", "trading_company"],
          targetCountries: [],
          productKeywords: [],
          mandatoryCerts: [],
          competitorExclusionKeywords: [],
          knockoutPatterns: [],
          boostSignals: [],
          weights: { categoryFit: 35, oemPotential: 25, volumeFit: 20, dmuReachability: 20 },
          gradeThresholds: { A: 80, B: 65, C: 50 },
          acceptedFeedbackRules: [],
        });

  const scoreCore = scoreProspectTransparently({
    input: params.input,
    s0,
    icp,
  });

  const icebreaker = await generateIcebreaker({
    input: params.input,
    s0,
    llmConfig: params.llmConfig,
  });

  return AccountScoringResultSchema.parse({
    ...scoreCore,
    icebreaker,
    scoredAt: new Date().toISOString(),
  });
}
