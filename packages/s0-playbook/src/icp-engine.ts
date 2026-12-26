import crypto from "node:crypto";
import {
  FeedbackRuleSchema,
  IcpSimulateResultSchema,
  type FeedbackRule,
  type FeedbackSubmission,
  type IcpProfile,
  type IcpScoringWeights,
  type IcpSimulateResult,
  type ProspectSimulationInput,
} from "./schemas.js";
import type { S0FileStore } from "./store.js";

const DEFAULT_NEGATIVE_OPERATORS = [
  "-alibaba",
  "-made-in-china",
  "-amazon",
  "-ebay",
  "-wikipedia",
];

const COUNTRY_TO_LANG: Record<string, { lang: string; buyerTerms: string[] }> = {
  DE: { lang: "de", buyerTerms: ["Großhandel", "Markenhersteller", "Distributor", "Fachhandel"] },
  AT: { lang: "de", buyerTerms: ["Großhandel", "Fachhandel", "Importeur"] },
  CH: { lang: "de", buyerTerms: ["Großhandel", "Importeur", "Fachhändler"] },
  FR: { lang: "fr", buyerTerms: ["grossiste", "distributeur", "importateur"] },
  ES: { lang: "es", buyerTerms: ["mayorista", "distribuidor", "importador"] },
  IT: { lang: "it", buyerTerms: ["grossista", "distributore", "importatore"] },
  NL: { lang: "nl", buyerTerms: ["groothandel", "distributeur", "importeur"] },
  JP: { lang: "ja", buyerTerms: ["卸売", "輸入商社", "代理店"] },
  AE: { lang: "en", buyerTerms: ["distributor", "stockist", "trading EPC"] },
  SA: { lang: "ar", buyerTerms: ["موزع", "مستورد", "distributor"] },
  US: { lang: "en", buyerTerms: ["distributor", "importer", "wholesaler", "brand"] },
  UK: { lang: "en", buyerTerms: ["distributor", "stockist", "wholesaler", "importer"] },
  CA: { lang: "en", buyerTerms: ["distributor", "importer", "wholesaler"] },
  AU: { lang: "en", buyerTerms: ["distributor", "wholesaler", "importer"] },
};

/**
 * Generates multi-language native search queries with strong negative exclusion operators
 * matching Architecture v4 Step 1 Search Playbook.
 */
export function generateMultiLangQueries(icp: IcpProfile): IcpProfile["multiLangSearchQueries"] {
  const countries = icp.geoBloc.targetCountries.length > 0 ? icp.geoBloc.targetCountries : ["DE", "US"];
  const productKws =
    icp.hsAndSpec.productKeywords.length > 0
      ? icp.hsAndSpec.productKeywords.slice(0, 3)
      : icp.channelTier.positiveBuyerKeywords.slice(0, 2);
  const coreProductExpr =
    productKws.length > 0 ? `(${productKws.map((k) => `"${k}"`).join(" OR ")})` : '"industrial products"';

  const extraNegatives = icp.channelTier.competitorExclusionKeywords
    .filter((kw) => kw.length >= 3 && !kw.includes(" "))
    .slice(0, 3)
    .map((kw) => `-${kw.toLowerCase()}`);

  const negativeOperators = Array.from(new Set([...DEFAULT_NEGATIVE_OPERATORS, ...extraNegatives]));

  return countries.slice(0, 5).map((countryCode) => {
    const cc = countryCode.toUpperCase();
    const locale = COUNTRY_TO_LANG[cc] || {
      lang: icp.geoBloc.preferredLanguages[0] || "en",
      buyerTerms: ["distributor", "importer", "wholesaler"],
    };
    const buyerExpr = `(${locale.buyerTerms.slice(0, 3).join(" OR ")})`;
    const query = `${coreProductExpr} ${buyerExpr}`;
    const fullQuery = `${query} ${negativeOperators.join(" ")}`;
    return {
      language: locale.lang,
      country: cc,
      query,
      negativeOperators,
      fullQuery,
    };
  });
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesPattern(haystack: string, pattern: string): boolean {
  if (!pattern.trim()) return false;
  try {
    return new RegExp(pattern, "i").test(haystack);
  } catch {
    return haystack.toLowerCase().includes(pattern.toLowerCase());
  }
}

/**
 * Deterministic 8-Dimension ICP Rule Engine & 4-Weight Real-Time Score Simulator ("实时试算").
 * Gives explicit, first-class scoring to DMU (采购决策人) Reachability honoring the Gate-0 highlight.
 */
export function simulateProspectScore(
  icp: IcpProfile,
  prospect: ProspectSimulationInput,
  acceptedFeedbackRules: FeedbackRule[] = [],
  overrideWeights?: IcpScoringWeights,
): IcpSimulateResult {
  const weights = overrideWeights ?? icp.scoring.weights;
  const corpus = [
    prospect.domain,
    prospect.companyName,
    prospect.country,
    prospect.websiteText,
    ...prospect.products,
    ...prospect.certifications,
    ...prospect.signals,
  ]
    .join(" \n ")
    .toLowerCase();

  const knockoutReasons: string[] = [];
  const feedbackRulesApplied: string[] = [];

  // 1. Hard Knock-out: blacklisted channel tier
  if (prospect.channelTier && icp.channelTier.blacklistedTiers.includes(prospect.channelTier)) {
    knockoutReasons.push(`渠道层级命中黑名单: ${prospect.channelTier}`);
  }

  // 2. Hard Knock-out: competitor exclusion keywords
  for (const kw of icp.channelTier.competitorExclusionKeywords) {
    const clean = kw.trim().toLowerCase();
    if (clean && corpus.includes(clean)) {
      knockoutReasons.push(`命中同行/非目标排除词: "${kw}"`);
    }
  }

  // 3. Hard Knock-out: enabled knockoutRules
  for (const rule of icp.scoring.knockoutRules) {
    if (!rule.enabled) continue;
    if (rule.type === "excluded_domain" && prospect.domain.toLowerCase().includes(rule.pattern.toLowerCase())) {
      knockoutReasons.push(`域名硬淘汰: ${rule.label}`);
    } else if (matchesPattern(corpus, rule.pattern)) {
      knockoutReasons.push(`触发硬淘汰规则 [${rule.label}]`);
    }
  }

  // 4. Accepted Feedback Rules check
  for (const fb of acceptedFeedbackRules) {
    if (fb.status !== "accepted") continue;
    if (fb.proposedAction === "blacklist_domain" && prospect.domain.toLowerCase().includes(fb.proposedValue.toLowerCase())) {
      knockoutReasons.push(`纠偏黑名单域名: ${fb.proposedValue}`);
      feedbackRulesApplied.push(fb.id);
    } else if (
      fb.proposedAction === "add_exclusion_keyword" &&
      corpus.includes(fb.proposedValue.toLowerCase())
    ) {
      knockoutReasons.push(`纠偏排除词命中: "${fb.proposedValue}"`);
      feedbackRulesApplied.push(fb.id);
    }
  }

  // ---- Dimension A: Category & Spec Fit (raw 0-100) ----
  const targetProductKws = [
    ...icp.hsAndSpec.productKeywords,
    ...icp.hsAndSpec.technicalSignals,
    ...icp.hsAndSpec.applicationScenarios,
  ];
  const matchedProductKws = targetProductKws.filter((kw) =>
    corpus.includes(kw.toLowerCase()),
  );
  const matchedCerts = icp.complianceAndEsg.mandatoryCertifications.filter((cert) =>
    new RegExp(`\\b${escapeRegExp(cert)}\\b`, "i").test(corpus),
  );
  let categoryRaw = 35;
  if (targetProductKws.length > 0) {
    const ratio = Math.min(1, matchedProductKws.length / Math.min(4, targetProductKws.length));
    categoryRaw = Math.round(20 + ratio * 65);
  }
  if (matchedCerts.length > 0) {
    categoryRaw = Math.min(100, categoryRaw + Math.min(15, matchedCerts.length * 8));
  }
  const categoryReason =
    matchedProductKws.length > 0
      ? `命中品类/技术词 ${matchedProductKws.slice(0, 4).join(", ")}${matchedCerts.length ? ` + 认证 ${matchedCerts.join("/")}` : ""}`
      : "未直接命中核心品类关键词，需进一步人工确认产品目录";

  // ---- Dimension B: OEM / Channel Potential (raw 0-100) ----
  let oemRaw = 40;
  let oemReason = "渠道角色待确认";
  if (prospect.channelTier && icp.channelTier.positiveTiers.includes(prospect.channelTier)) {
    const highOemTiers = new Set(["brand_owner", "private_label_oem_odm", "importer", "regional_distributor"]);
    oemRaw = highOemTiers.has(prospect.channelTier) ? 90 : 75;
    oemReason = `正向目标买方层级: ${prospect.channelTier}`;
  } else if (
    icp.channelTier.positiveBuyerKeywords.some((kw) => corpus.includes(kw.toLowerCase()))
  ) {
    oemRaw = 78;
    oemReason = "官网正文命中正向分销/品牌商特征词";
  }

  // ---- Dimension C: Volume & Geo Fit (raw 0-100) ----
  let volumeRaw = 45;
  const volReasons: string[] = [];
  const targetCountriesUpper = icp.geoBloc.targetCountries.map((c) => c.toUpperCase());
  if (prospect.country && targetCountriesUpper.includes(prospect.country.toUpperCase())) {
    volumeRaw += 25;
    volReasons.push(`目标贸易国 ${prospect.country.toUpperCase()}`);
  }
  if (
    prospect.estimatedAnnualImportUsd !== undefined &&
    prospect.estimatedAnnualImportUsd !== null
  ) {
    const min = icp.volumeAndFcl.annualImportSpendMinUsd ?? 50000;
    const max = icp.volumeAndFcl.annualImportSpendMaxUsd ?? 50000000;
    if (prospect.estimatedAnnualImportUsd >= min && prospect.estimatedAnnualImportUsd <= max) {
      volumeRaw += 30;
      volReasons.push(`预估年采购额 $${prospect.estimatedAnnualImportUsd.toLocaleString()} 落在目标区间`);
    } else if (prospect.estimatedAnnualImportUsd > max) {
      volumeRaw += 18;
      volReasons.push("大型超标采购体量");
    } else {
      volumeRaw -= 10;
      volReasons.push("采购体量偏低于目标下限");
    }
  } else if (prospect.products.length >= 3) {
    volumeRaw += 20;
    volReasons.push(`SKU 广度较高 (${prospect.products.length} 条产品线)`);
  }
  volumeRaw = Math.max(0, Math.min(100, volumeRaw));
  const volumeReason = volReasons.length > 0 ? volReasons.join("；") : "体量与区域信息有限，按中性分估算";

  // ---- Dimension D: DMU Reachability (采购决策人可达性, raw 0-100) ----
  let dmuRaw = 20;
  let dmuReason = "未发现采购决策人（DMU）联系人";
  if (prospect.dmuContacts.length > 0) {
    let bestContactScore = 0;
    let bestSummary = "";

    const targetTitles = icp.dmuAndSignals.targetDmuRoles.flatMap((role) => {
      const locals = Object.values(role.localizedTitles || {}).filter(Boolean) as string[];
      return [role.titleEn, ...locals].map((t) => ({
        title: t.toLowerCase(),
        weight: role.priorityWeight,
        canonical: role.titleEn,
      }));
    });

    for (const c of prospect.dmuContacts) {
      const titleLower = (c.title || "").toLowerCase();
      const emailLower = (c.email || "").toLowerCase();
      const isGeneric =
        icp.dmuAndSignals.penalizeGenericInboxes &&
        icp.dmuAndSignals.genericInboxPrefixes.some((prefix) =>
          emailLower.startsWith(prefix.toLowerCase()),
        );

      const matchedRole = targetTitles.find(
        (t) => titleLower.includes(t.title) || t.title.split(/\s+/).some((w) => w.length >= 5 && titleLower.includes(w)),
      );

      let contactScore = 35;
      if (matchedRole) {
        contactScore = matchedRole.weight;
      } else if (/(procurement|purchasing|sourcing|buyer|supply\s*chain|category|einkauf|achat|compras)/i.test(titleLower)) {
        contactScore = 85;
      } else if (/(director|vp|head|founder|ceo|managing|owner|geschäftsführer)/i.test(titleLower)) {
        contactScore = 72;
      }

      if (isGeneric) {
        contactScore = Math.min(contactScore, 38);
      }

      if (typeof c.verifiedConfidence === "number") {
        if (c.verifiedConfidence >= 85) {
          contactScore = Math.min(100, contactScore + 8);
        } else if (c.verifiedConfidence < 55) {
          contactScore = Math.round(contactScore * 0.45);
        }
      }

      if (contactScore > bestContactScore) {
        bestContactScore = contactScore;
        bestSummary = isGeneric
          ? `仅有泛公共邮箱 (${c.email})，已按规则降权，建议深挖实名采购决策人 (DMU)`
          : `命中目标采购决策人 (DMU): ${c.title || "决策人"}${c.email ? ` <${c.email}>` : ""}${
              typeof c.verifiedConfidence === "number" ? ` (验活 ${c.verifiedConfidence}分)` : ""
            }`;
      }
    }
    dmuRaw = Math.max(0, Math.min(100, bestContactScore));
    dmuReason = bestSummary;
  }

  // ---- Soft Boost Rules ----
  const boostApplied: Array<{ label: string; points: number }> = [];
  for (const boost of icp.scoring.boostRules) {
    if (!boost.enabled) continue;
    if (matchesPattern(corpus, boost.signal)) {
      boostApplied.push({ label: boost.label, points: boost.points });
    }
  }
  for (const fb of acceptedFeedbackRules) {
    if (fb.status !== "accepted") continue;
    if (fb.proposedAction === "add_boost_signal" && corpus.includes(fb.proposedValue.toLowerCase())) {
      boostApplied.push({ label: `纠偏加分信号: ${fb.proposedValue}`, points: 8 });
      feedbackRulesApplied.push(fb.id);
    }
  }

  const categoryWeighted = Number(((categoryRaw * weights.categoryFit) / 100).toFixed(2));
  const oemWeighted = Number(((oemRaw * weights.oemPotential) / 100).toFixed(2));
  const volumeWeighted = Number(((volumeRaw * weights.volumeFit) / 100).toFixed(2));
  const dmuWeighted = Number(((dmuRaw * weights.dmuReachability) / 100).toFixed(2));

  const boostTotal = Math.min(
    20,
    boostApplied.reduce((sum, b) => sum + b.points, 0),
  );
  const knockedOut = knockoutReasons.length > 0;
  const totalScore = knockedOut
    ? 0
    : Math.min(100, Math.round(categoryWeighted + oemWeighted + volumeWeighted + dmuWeighted + boostTotal));

  const thresholds = icp.scoring.gradeThresholds;
  const grade: "A" | "B" | "C" | "D" = knockedOut
    ? "D"
    : totalScore >= thresholds.A
      ? "A"
      : totalScore >= thresholds.B
        ? "B"
        : totalScore >= thresholds.C
          ? "C"
          : "D";

  return IcpSimulateResultSchema.parse({
    score: totalScore,
    grade,
    knockedOut,
    knockoutReasons,
    boostApplied,
    feedbackRulesApplied: Array.from(new Set(feedbackRulesApplied)),
    dimensionBreakdown: {
      categoryFit: { raw: categoryRaw, weight: weights.categoryFit, weighted: categoryWeighted, reason: categoryReason },
      oemPotential: { raw: oemRaw, weight: weights.oemPotential, weighted: oemWeighted, reason: oemReason },
      volumeFit: { raw: volumeRaw, weight: weights.volumeFit, weighted: volumeWeighted, reason: volumeReason },
      dmuReachability: { raw: dmuRaw, weight: weights.dmuReachability, weighted: dmuWeighted, reason: dmuReason },
    },
  });
}

/**
 * Self-learning Feedback Rule Manager (data/icp/feedback-rules.json).
 * Converts salesperson false_positive (误放) / false_negative (误杀) marks into concrete ICP rule patches.
 */
export class FeedbackRuleManager {
  constructor(private readonly store: S0FileStore) {}

  async listRules(): Promise<FeedbackRule[]> {
    return this.store.listFeedbackRules();
  }

  async submitFeedback(submission: FeedbackSubmission): Promise<{
    rule: FeedbackRule;
    icpUpdated: boolean;
  }> {
    const now = new Date().toISOString();
    const id = `fb_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const patch = this.synthesizePatch(submission);

    const rule = FeedbackRuleSchema.parse({
      id,
      feedbackType: submission.feedbackType,
      domain: submission.domain.trim().toLowerCase(),
      companyName: submission.companyName || "",
      userReason: submission.userReason.trim(),
      evidenceSnippet: submission.evidenceSnippet || "",
      proposedAction: patch.action,
      proposedValue: patch.value,
      rationale: patch.rationale,
      status: submission.autoAccept ? "accepted" : "pending",
      createdAt: now,
      appliedAt: submission.autoAccept ? now : null,
    });

    const rules = await this.store.listFeedbackRules();
    rules.unshift(rule);
    await this.store.saveFeedbackRules(rules);

    let icpUpdated = false;
    if (submission.autoAccept) {
      await this.applyRuleToIcp(rule);
      icpUpdated = true;
    }

    return { rule, icpUpdated };
  }

  async updateRuleStatus(
    ruleId: string,
    status: "pending" | "accepted" | "rejected",
  ): Promise<{ rule: FeedbackRule; icpUpdated: boolean } | null> {
    const rules = await this.store.listFeedbackRules();
    const idx = rules.findIndex((r) => r.id === ruleId);
    if (idx === -1) return null;

    const current = rules[idx]!;
    const now = new Date().toISOString();
    const updated: FeedbackRule = {
      ...current,
      status,
      appliedAt: status === "accepted" ? now : current.appliedAt,
    };
    rules[idx] = updated;
    await this.store.saveFeedbackRules(rules);

    let icpUpdated = false;
    if (status === "accepted") {
      await this.applyRuleToIcp(updated);
      icpUpdated = true;
    }

    return { rule: updated, icpUpdated };
  }

  async deleteRule(ruleId: string): Promise<boolean> {
    const rules = await this.store.listFeedbackRules();
    const next = rules.filter((r) => r.id !== ruleId);
    if (next.length === rules.length) return false;
    await this.store.saveFeedbackRules(next);
    return true;
  }

  private synthesizePatch(sub: FeedbackSubmission): {
    action: FeedbackRule["proposedAction"];
    value: string;
    rationale: string;
  } {
    const combined = `${sub.userReason} ${sub.evidenceSnippet || ""}`;
    const quotedMatch = combined.match(/["'「“]([^"'」”]{2,40})["'」”]/);

    if (sub.feedbackType === "false_positive") {
      // System wrongly let a non-buyer / competitor through -> add exclusion keyword or domain blacklist
      if (quotedMatch && quotedMatch[1]) {
        return {
          action: "add_exclusion_keyword",
          value: quotedMatch[1].trim(),
          rationale: `根据业务员「误放」反馈（${sub.domain}），将高频非目标特征词 "${quotedMatch[1].trim()}" 加入同行排除词库。`,
        };
      }
      if (/(同行|工厂|foundry|factory|manufacturer|货代|logistics|forwarder|零售|shop)/i.test(combined)) {
        const token = combined.match(/(foundry|factory|manufacturer|freight forwarder|logistics|retail shop|wholesale directory)/i)?.[1];
        if (token) {
          return {
            action: "add_exclusion_keyword",
            value: token.toLowerCase(),
            rationale: `识别到误放对象属于非买方渠道（${token}），新增排除词防止同类误放。`,
          };
        }
      }
      return {
        action: "blacklist_domain",
        value: sub.domain.trim().toLowerCase(),
        rationale: `将误放域名 ${sub.domain} 加入硬淘汰黑名单并留痕复盘。`,
      };
    }

    // false_negative: System wrongly killed a genuine buyer
    if (/(dmu|采购|einkauf|procurement|buyer|category|director)/i.test(combined) && quotedMatch?.[1]) {
      return {
        action: "add_dmu_title",
        value: quotedMatch[1].trim(),
        rationale: `识别到被误杀真买家的目标决策人头衔 "${quotedMatch[1].trim()}"，补充至 DMU 目标角色池。`,
      };
    }
    if (quotedMatch && quotedMatch[1]) {
      return {
        action: "add_boost_signal",
        value: quotedMatch[1].trim(),
        rationale: `根据「误杀」纠偏（${sub.domain}），将真买家信号 "${quotedMatch[1].trim()}" 纳入软加分规则。`,
      };
    }
    const cleanToken = sub.userReason
      .replace(/[^\w\u4e00-\u9fa5\s-]/g, " ")
      .trim()
      .slice(0, 32);
    return {
      action: "add_positive_keyword",
      value: cleanToken || sub.domain,
      rationale: `根据「误杀」纠偏，补充正向买家特征词 "${cleanToken || sub.domain}" 以提升同类真买家召回率。`,
    };
  }

  private async applyRuleToIcp(rule: FeedbackRule): Promise<void> {
    const icp = await this.store.getIcpProfile();
    const val = rule.proposedValue.trim();
    if (!val) return;

    switch (rule.proposedAction) {
      case "add_exclusion_keyword":
        if (!icp.channelTier.competitorExclusionKeywords.some((k) => k.toLowerCase() === val.toLowerCase())) {
          icp.channelTier.competitorExclusionKeywords.push(val);
        }
        break;
      case "remove_exclusion_keyword":
        icp.channelTier.competitorExclusionKeywords = icp.channelTier.competitorExclusionKeywords.filter(
          (k) => k.toLowerCase() !== val.toLowerCase(),
        );
        break;
      case "add_positive_keyword":
        if (!icp.channelTier.positiveBuyerKeywords.some((k) => k.toLowerCase() === val.toLowerCase())) {
          icp.channelTier.positiveBuyerKeywords.push(val);
        }
        break;
      case "add_boost_signal":
        if (!icp.scoring.boostRules.some((b) => b.signal.toLowerCase() === val.toLowerCase())) {
          icp.scoring.boostRules.push({
            id: `boost_${rule.id}`,
            label: `纠偏学习信号: ${val}`,
            signal: val,
            points: 8,
            enabled: true,
            source: "feedback_patch",
          });
        }
        break;
      case "add_dmu_title":
        if (!icp.dmuAndSignals.targetDmuRoles.some((r) => r.titleEn.toLowerCase() === val.toLowerCase())) {
          icp.dmuAndSignals.targetDmuRoles.push({
            titleEn: val,
            department: "Procurement / Sourcing",
            priorityWeight: 88,
            localizedTitles: {},
            outreachAngle: `Added from salesperson feedback on ${rule.domain}`,
          });
        }
        break;
      case "blacklist_domain":
        if (!icp.scoring.knockoutRules.some((k) => k.pattern.toLowerCase() === val.toLowerCase())) {
          icp.scoring.knockoutRules.push({
            id: `ko_${rule.id}`,
            type: "excluded_domain",
            label: `误放域名黑名单: ${val}`,
            pattern: val,
            enabled: true,
            source: "feedback_patch",
          });
        }
        break;
    }

    icp.multiLangSearchQueries = generateMultiLangQueries(icp);
    await this.store.saveIcpProfile(icp);
  }
}
