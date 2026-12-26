import {
  HunterEvidenceClaimSchema,
  Stage1FilterResultSchema,
  Stage2QualificationSchema,
  type AccountGrade,
  type ChannelTier,
  type HunterEvidenceClaim,
  type IcpProfile,
  type Stage1FilterResult,
  type Stage2Qualification,
} from "@fta/shared";
import type {
  CustomLlmCompleter,
  FetchedPageSnapshot,
  QualificationContext,
  ResolvedLlmEndpoint,
  SiteCrawlResult,
} from "./types.js";
import { buildA2SystemPrompt } from "./prompts.js";
import { invokeLlmCompletion } from "./llm-resolver.js";

/**
 * Deterministic 4-Dimension Weighted Total Score (PDF #2 WDWNFAXK §3.3)
 * TotalScore = (w_cat * S_cat + w_oem * S_oem + w_vol * S_vol + w_dmu * S_dmu) / sum(w)
 */
export function computeWeightedBuyerScore(
  scores: {
    categoryFit: number;
    oemPotential: number;
    volumeSignal: number;
    dmuReachability: number;
  },
  weights: IcpProfile["scoringAndRules"]["weights"],
): { total: number; tier: AccountGrade } {
  const wCat = Math.max(0, weights.categoryFit);
  const wOem = Math.max(0, weights.oemPotential);
  const wVol = Math.max(0, weights.volumeFit);
  const wDmu = Math.max(0, weights.dmuReachability);
  const sumW = wCat + wOem + wVol + wDmu || 100;

  const raw =
    (wCat * clampScore(scores.categoryFit) +
      wOem * clampScore(scores.oemPotential) +
      wVol * clampScore(scores.volumeSignal) +
      wDmu * clampScore(scores.dmuReachability)) /
    sumW;

  const total = Math.round(clampScore(raw));
  const tier: AccountGrade = total >= 80 ? "A" : total >= 65 ? "B" : total >= 50 ? "C" : "D";
  return { total, tier };
}

function clampScore(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}

function normalizeForSubstringMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_#>|[\]()]/g, " ")
    .replace(/[^\p{L}\p{N}@./+-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Anti-Hallucination Deterministic Verifier (PDF #2 WDWNFAXK §3.3)
 * Verifies that every `rawExcerpt` literally exists in the locally cached Markdown pages.
 */
export function verifyEvidenceClaimsAgainstPages(
  claims: Array<{
    field: HunterEvidenceClaim["field"];
    claim: string;
    sourceUrl: string;
    rawExcerpt: string;
  }>,
  pages: FetchedPageSnapshot[],
): { verified: HunterEvidenceClaim[]; rejectedCount: number } {
  const normalizedPages = pages.map((p) => ({
    page: p,
    norm: normalizeForSubstringMatch(p.markdown),
  }));

  const verified: HunterEvidenceClaim[] = [];
  let rejectedCount = 0;

  for (const item of claims) {
    const normExcerpt = normalizeForSubstringMatch(item.rawExcerpt);
    if (normExcerpt.length < 8) {
      rejectedCount += 1;
      continue;
    }

    // Match against specified sourceUrl page first, then any cached page of this domain
    const preferred = normalizedPages.find(
      (np) => np.page.url === item.sourceUrl || np.page.finalUrl === item.sourceUrl,
    );
    const matched =
      (preferred && preferred.norm.includes(normExcerpt) ? preferred : undefined) ??
      normalizedPages.find((np) => np.norm.includes(normExcerpt));

    if (matched) {
      verified.push(
        HunterEvidenceClaimSchema.parse({
          field: item.field,
          claim: item.claim.slice(0, 240),
          sourceUrl: matched.page.finalUrl || matched.page.url,
          rawExcerpt: item.rawExcerpt.slice(0, 320),
          verifiedInCache: true,
          cachedPagePath: matched.page.cachedPagePath,
        }),
      );
    } else {
      rejectedCount += 1;
    }
  }

  return { verified, rejectedCount };
}

// ============================================================================
// Stage 1 · Fast Coarse Filter (Kicks >=70% obvious noise cheaply)
// ============================================================================

const PEER_FACTORY_PATTERNS = [
  /\b(china\s+valve\s+manufacturer|wenzhou|zhejiang|ningbo|taizhou|yuhuan|guangdong|shenzhen|dongguan|suzhou)\b.*\b(factory|co\.,?\s*ltd|manufacturer|oem\s+factory)\b/i,
  /\b(moq|fob\s+shanghai|fob\s+ningbo|fob\s+shenzhen|china\s+supplier|made\s+in\s+china\s+factory|alibaba\s+gold\s+supplier)\b/i,
  /\b(contract\s+manufacturing\s+in\s+china|chinese\s+oem\s+factory|we\s+are\s+a\s+leading\s+manufacturer\s+in\s+china)\b/i,
  /(温州|浙江|宁波|台州|玉环|广东|东莞|深圳).{0,25}(阀门厂|制造有限公司|生产厂家|源头工厂|外贸工厂)/,
  /\b(custom\s+oem\s+factory\s+direct\s+wholesale\s+from\s+china|export\s+to\s+europe\s+from\s+our\s+china\s+plant)\b/i,
];

const FREIGHT_FORWARDER_PATTERNS = [
  /\b(freight\s+forwarder|sea\s+freight|air\s+freight|customs\s+brokerage|spedition|frachtführer|logistikdienstleister|container\s+shipping\s+line)\b/i,
];

const B2C_RETAIL_PATTERNS = [
  /\b(add\s+to\s+cart|shopping\s+cart|free\s+shipping\s+over|in\s+den\s+warenkorb|versandkostenfrei\s+ab|lieferzeit\s+1-3\s+werktage|baumarkt|heimwerker|diy\s+store|garden\s+hose)\b/i,
];

const DIRECTORY_NOISE_PATTERNS = [
  /\b(business\s+directory|supplier\s+directory|find\s+\d+\+?\s+suppliers|firmenverzeichnis|branchenbuch|lieferantenverzeichnis|compare\s+quotes\s+from\s+suppliers)\b/i,
  /\b(fachverband|branchenverband|industrieverband|trade\s+association|comit[eé]\s+europ[eé]en|e\.v\.\s+verband|weltleitmesse|trade\s+fair\s+organizer)\b/i,
];

const SANITARY_DOMESTIC_FAUCET_PATTERNS = [
  /\b(badarmaturen|sanit[aä]rarmaturen|k[uü]chenarmaturen|duschsystem|waschtischarmatur|brausebatterie|bathroom\s+faucet|kitchen\s+faucet|shower\s+mixer)\b/i,
];

const BUYER_POSITIVE_SIGNALS = [
  /\b(großhandel|fachhandel|armaturenhandel|distributor|stockist|wholesaler|importer|systemlieferant|systemanbieter|anlagenbau|epc|marken|eigenmarke|private\s+label|oem\s+partner|industrial\s+supply|lagerprogramm|sofort\s+ab\s+lager|impressum|ust-idnr|handelsregister|gmbh|ag|s\.r\.l\.|b\.v\.|s\.a\.s\.|ltd|inc)\b/i,
];

export interface Stage1Options {
  crawl: SiteCrawlResult;
  context: QualificationContext;
  llmCompleter?: CustomLlmCompleter;
  fastLlmEndpoint?: ResolvedLlmEndpoint | null;
  signal?: AbortSignal;
}

/**
 * Stage 1 Fast Coarse Filter (PDF #2 WDWNFAXK §3.3):
 * 1) Deterministic zero-cost rule & feedback-rule pre-checks
 * 2) Optional fast LLM (DeepSeek / Gemini Flash) classification
 * 3) Deterministic heuristic classifier fallback
 * Outputs: reject | pass_static | escalate_js
 */
export async function runStage1FastFilter(options: Stage1Options): Promise<Stage1FilterResult> {
  const { crawl, context } = options;

  if (!crawl.alive) {
    return Stage1FilterResultSchema.parse({
      rootDomain: crawl.rootDomain,
      decision: "reject",
      reasonCode: crawl.deadReasonCode ?? "dead_or_blocked",
      reasonText: crawl.deadReasonText ?? "站点不可达或 5s 死站熔断",
      confidence: 98,
      spaDetected: false,
      pdfUrls: [],
      judgeMode: "rule_guard",
      costUsd: 0,
    });
  }

  const combinedText = crawl.pages
    .map((p) => `### [${p.slot}] ${p.url}\n${p.markdown.slice(0, 2600)}`)
    .join("\n\n")
    .slice(0, 9000);

  // 1. Check accepted user feedback knockout rules (self-evolution loop!)
  for (const rule of context.feedbackRules.filter((r) => r.accepted && r.ruleCategory === "knockout")) {
    const tokens = rule.proposedRule
      .toLowerCase()
      .split(/[,;|/\s]+/)
      .filter((t) => t.length >= 4);
    const hits = tokens.filter((t) => combinedText.toLowerCase().includes(t));
    if (tokens.length > 0 && hits.length >= Math.min(2, tokens.length)) {
      return Stage1FilterResultSchema.parse({
        rootDomain: crawl.rootDomain,
        decision: "reject",
        reasonCode: "feedback_rule_knockout",
        reasonText: `命中人工纠偏淘汰规则 (${rule.id}): ${rule.proposedRule.slice(0, 120)}`,
        confidence: 92,
        spaDetected: crawl.spaDetected,
        pdfUrls: crawl.pdfLinks,
        judgeMode: "rule_guard",
        costUsd: 0,
      });
    }
  }

  // 2. Hard rule detection for obvious noise (peer factory, freight forwarder, B2C DIY retail, directory)
  const hardNoise = detectDeterministicNoise(crawl, combinedText, context);
  if (hardNoise) {
    return hardNoise;
  }

  // 3. SPA empty shell -> recommend Step 3 JS escalation!
  const totalChars = crawl.pages.reduce((sum, p) => sum + p.markdown.trim().length, 0);
  if (crawl.spaDetected && totalChars < 500) {
    return Stage1FilterResultSchema.parse({
      rootDomain: crawl.rootDomain,
      decision: "escalate_js",
      reasonCode: "spa_needs_escalation",
      reasonText: `检测到前端 SPA 空壳（静态正文仅 ${totalChars} 字符），需按需触发云端 JS 渲染深潜`,
      confidence: 86,
      spaDetected: true,
      pdfUrls: crawl.pdfLinks,
      judgeMode: "rule_guard",
      costUsd: 0,
    });
  }

  // 4. Optional Fast LLM Stage 1 classification (DeepSeek / Gemini Flash)
  if (options.llmCompleter || options.fastLlmEndpoint) {
    try {
      const systemPrompt = buildA2SystemPrompt({
        rootDomain: crawl.rootDomain,
        category: context.config.category,
        company: context.company,
        icp: context.icp,
        feedbackRules: context.feedbackRules,
      });
      const userPrompt = JSON.stringify({
        stage: "STAGE_1_FAST_FILTER",
        category: context.config.category,
        targetCountry: context.config.countryCode,
        rootDomain: crawl.rootDomain,
        spaDetected: crawl.spaDetected,
        pdfLinks: crawl.pdfLinks,
        pagesSummary: combinedText.slice(0, 6500),
        requiredOutputJson: {
          decision: "reject | pass_static | escalate_js",
          reasonCode:
            "qualified_candidate | spa_needs_escalation | peer_factory | b2c_retail | freight_forwarder | directory_noise | irrelevant_category",
          reasonText: "concise Chinese explanation <= 120 chars",
          confidence: "0-100 integer",
        },
      });

      const res = options.llmCompleter
        ? await options.llmCompleter({
            role: "fast",
            systemPrompt,
            userPrompt,
            signal: options.signal,
          })
        : await invokeLlmCompletion({
            endpoint: options.fastLlmEndpoint!,
            systemPrompt,
            userPrompt,
            maxTokens: 320,
            timeoutMs: 12_000,
            signal: options.signal,
          });

      const parsed = parseLooseJson(res.text);
      if (parsed && typeof parsed.decision === "string") {
        const decision = ["reject", "pass_static", "escalate_js"].includes(parsed.decision)
          ? (parsed.decision as Stage1FilterResult["decision"])
          : "pass_static";
        const allowedCodes = new Set([
          "qualified_candidate",
          "spa_needs_escalation",
          "dead_or_blocked",
          "parked_domain",
          "dns_failed",
          "peer_factory",
          "b2c_retail",
          "freight_forwarder",
          "directory_noise",
          "irrelevant_category",
          "feedback_rule_knockout",
          "cached_eliminated",
        ]);
        const reasonCode =
          typeof parsed.reasonCode === "string" && allowedCodes.has(parsed.reasonCode)
            ? (parsed.reasonCode as Stage1FilterResult["reasonCode"])
            : decision === "reject"
              ? "irrelevant_category"
              : decision === "escalate_js"
                ? "spa_needs_escalation"
                : "qualified_candidate";

        return Stage1FilterResultSchema.parse({
          rootDomain: crawl.rootDomain,
          decision,
          reasonCode,
          reasonText:
            typeof parsed.reasonText === "string" && parsed.reasonText.trim()
              ? parsed.reasonText.trim().slice(0, 260)
              : `Fast LLM 判定: ${decision}`,
          confidence: clampScore(Number(parsed.confidence ?? 80)),
          spaDetected: crawl.spaDetected,
          pdfUrls: crawl.pdfLinks,
          judgeMode: "fast_llm",
          costUsd: res.costUsd ?? 0.0004,
          tokensUsed: (res.inputTokens ?? 0) + (res.outputTokens ?? 0),
        });
      }
    } catch {
      // Fall back to deterministic heuristic classifier
    }
  }

  // 5. Deterministic Heuristic Stage 1 Classifier
  return classifyStage1Heuristic(crawl, combinedText, context);
}

function detectDeterministicNoise(
  crawl: SiteCrawlResult,
  text: string,
  context: QualificationContext,
): Stage1FilterResult | null {
  const lowDomain = crawl.rootDomain.toLowerCase();

  // Chinese peer factory detection (unless target country is CN)
  const targetIsChina = context.config.countryCode.toUpperCase() === "CN";
  const hasChinaDomain = /\.cn$/i.test(lowDomain) || /(china|cnvalve|wenzhou|ningbo|zhejiang|shenzhen|dongguan)/i.test(lowDomain);
  const matchesPeer = PEER_FACTORY_PATTERNS.some((re) => re.test(text));
  if (!targetIsChina && (matchesPeer || (hasChinaDomain && /factory|manufacturer|oem|valve|export/i.test(text)))) {
    return Stage1FilterResultSchema.parse({
      rootDomain: crawl.rootDomain,
      decision: "reject",
      reasonCode: "peer_factory",
      reasonText: "识别为同行源头代工厂/出口竞争对手（命中工厂/中国产区出口特征）",
      confidence: 92,
      spaDetected: false,
      pdfUrls: [],
      judgeMode: "rule_guard",
      costUsd: 0,
    });
  }

  if (FREIGHT_FORWARDER_PATTERNS.some((re) => re.test(text)) && !hasCategoryRelevance(text, context)) {
    return Stage1FilterResultSchema.parse({
      rootDomain: crawl.rootDomain,
      decision: "reject",
      reasonCode: "freight_forwarder",
      reasonText: "识别为国际货代/物流承运商，非目标品类采购商",
      confidence: 91,
      spaDetected: false,
      pdfUrls: [],
      judgeMode: "rule_guard",
      costUsd: 0,
    });
  }

  if (DIRECTORY_NOISE_PATTERNS.some((re) => re.test(text))) {
    return Stage1FilterResultSchema.parse({
      rootDomain: crawl.rootDomain,
      decision: "reject",
      reasonCode: "directory_noise",
      reasonText: "识别为 B2B 黄页/行业协会/展会聚合站，非独立实体采购买家官网",
      confidence: 90,
      spaDetected: false,
      pdfUrls: [],
      judgeMode: "rule_guard",
      costUsd: 0,
    });
  }

  // Sanitary/bathroom faucet exclusion for industrial valve runs (ICP Rule Patch from D2.5)
  const isIndustrialValveQuery = /阀门|valve|armaturen|kugelhahn|ventil/i.test(context.config.category);
  const isSanitaryOnly =
    isIndustrialValveQuery &&
    SANITARY_DOMESTIC_FAUCET_PATTERNS.some((re) => re.test(text)) &&
    !/\b(industriearmaturen|prozessventil|kugelhahn|absperrklappe|sicherheitsventil|regelventil|pn16|pn40|api\s*6d|din\s*en|ped\s*2014)\b/i.test(
      text,
    );
  if (isSanitaryOnly) {
    return Stage1FilterResultSchema.parse({
      rootDomain: crawl.rootDomain,
      decision: "reject",
      reasonCode: "irrelevant_category",
      reasonText: "识别为民用厨卫/卫浴水龙头品牌（Badarmaturen/Sanitär），非工业流程阀门采购商",
      confidence: 90,
      spaDetected: false,
      pdfUrls: [],
      judgeMode: "rule_guard",
      costUsd: 0,
    });
  }

  // B2C retail store detection (when strong cart/DIY retail cues appear WITHOUT industrial B2B distributor cues)
  const b2cHits = B2C_RETAIL_PATTERNS.filter((re) => re.test(text)).length;
  const hasB2bIndustrial = /\b(b2b|großhandel|fachhandel|industrial|industriearmaturen|dn\d+|pn\d+|316l|din\s*\d+|iso\s*9001|wholesale|distributor|stockist|anlagenbau|epc|rfq|inquiry|anfrage)\b/i.test(
    text,
  );
  if (b2cHits > 0 && !hasB2bIndustrial) {
    return Stage1FilterResultSchema.parse({
      rootDomain: crawl.rootDomain,
      decision: "reject",
      reasonCode: "b2c_retail",
      reasonText: "识别为 B2C 散单零售/家装网店，无 B2B 工业批发或贴牌特征",
      confidence: 88,
      spaDetected: false,
      pdfUrls: [],
      judgeMode: "rule_guard",
      costUsd: 0,
    });
  }

  return null;
}

function buildCategoryTokens(context: QualificationContext): string[] {
  const rawTokens = [
    context.config.category,
    ...context.queryPack.slots.flatMap((s) => s.nativeTerms),
    ...context.company.categoriesAndProcess.coreCategories,
    ...context.icp.hsAndTechSpecs.requiredMaterialsOrSpecs,
  ];
  const out = new Set<string>();
  for (const item of rawTokens) {
    for (const part of item.toLowerCase().split(/[\s,;/|()]+/)) {
      const clean = part.replace(/^["']|["']$/g, "").trim();
      if (clean.length >= 3) out.add(clean);
    }
  }
  return Array.from(out);
}

function hasCategoryRelevance(text: string, context: QualificationContext): boolean {
  const low = text.toLowerCase();
  const tokens = buildCategoryTokens(context);
  return tokens.some((tok) => low.includes(tok));
}

function classifyStage1Heuristic(
  crawl: SiteCrawlResult,
  text: string,
  context: QualificationContext,
): Stage1FilterResult {
  const relevant = hasCategoryRelevance(text, context);
  const hasBuyerCue = BUYER_POSITIVE_SIGNALS.some((re) => re.test(text));

  if (!relevant) {
    return Stage1FilterResultSchema.parse({
      rootDomain: crawl.rootDomain,
      decision: "reject",
      reasonCode: "irrelevant_category",
      reasonText: `官网核心页面未命中「${context.config.category}」及目标语种工业词，判定为无关行业`,
      confidence: 84,
      spaDetected: crawl.spaDetected,
      pdfUrls: crawl.pdfLinks,
      judgeMode: "heuristic",
      costUsd: 0,
    });
  }

  // Needs JS escalation if SPA detected or product page failed with very thin content
  const productPage = crawl.pages.find((p) => p.slot === "products");
  if (crawl.spaDetected || (!productPage && crawl.pages.length <= 1 && text.length < 450)) {
    return Stage1FilterResultSchema.parse({
      rootDomain: crawl.rootDomain,
      decision: "escalate_js",
      reasonCode: "spa_needs_escalation",
      reasonText: "初步命中品类词但静态页面内容稀疏/呈 JS 渲染，建议按需升阶云端抓取",
      confidence: 78,
      spaDetected: true,
      pdfUrls: crawl.pdfLinks,
      judgeMode: "heuristic",
      costUsd: 0,
    });
  }

  return Stage1FilterResultSchema.parse({
    rootDomain: crawl.rootDomain,
    decision: "pass_static",
    reasonCode: "qualified_candidate",
    reasonText: hasBuyerCue
      ? "命中目标品类与海外 B2B 买方角色信号，进入 Stage 2 深度甄别与原文实证"
      : "命中目标品类信号，放行至 Stage 2 精判",
    confidence: hasBuyerCue ? 86 : 74,
    spaDetected: false,
    pdfUrls: crawl.pdfLinks,
    judgeMode: "heuristic",
    costUsd: 0,
  });
}

// ============================================================================
// Stage 2 · Deep Judge, Deterministic 4-Dim Scoring & Evidence Verification
// ============================================================================

export interface Stage2Options {
  crawl: SiteCrawlResult;
  context: QualificationContext;
  llmCompleter?: CustomLlmCompleter;
  deepLlmEndpoint?: ResolvedLlmEndpoint | null;
  signal?: AbortSignal;
}

/**
 * Stage 2 Deep Judge (PDF #2 WDWNFAXK §3.3):
 * - Runs strong LLM (with 1x anti-hallucination self-repair if evidence fails cache substring check)
 *   or deterministic high-precision industrial analyzer fallback
 * - Applies outer TypeScript deterministic 4-dim weighted scoring formula
 * - Enforces 100% cache-verified `evidenceClaims[]` with real `sourceUrl` & verbatim `rawExcerpt`
 */
export async function runStage2DeepJudge(options: Stage2Options): Promise<Stage2Qualification> {
  const { crawl, context } = options;

  if (options.llmCompleter || options.deepLlmEndpoint) {
    const llmResult = await tryStage2WithLlm(options);
    if (llmResult) {
      return llmResult;
    }
  }

  return buildDeterministicStage2Qualification(crawl, context);
}

async function tryStage2WithLlm(options: Stage2Options): Promise<Stage2Qualification | null> {
  const { crawl, context } = options;
  const systemPrompt = buildA2SystemPrompt({
    rootDomain: crawl.rootDomain,
    category: context.config.category,
    company: context.company,
    icp: context.icp,
    feedbackRules: context.feedbackRules,
  });

  const pagesPayload = crawl.pages.map((p) => ({
    slot: p.slot,
    url: p.finalUrl || p.url,
    title: p.title,
    markdown: p.markdown.slice(0, 3800),
  }));

  const baseUserPrompt = JSON.stringify({
    stage: "STAGE_2_DEEP_JUDGE",
    rootDomain: crawl.rootDomain,
    category: context.config.category,
    targetCountry: context.config.countryCode,
    ourCompanyStrengths: {
      companyName: context.company.factoryCapacity.companyName,
      materialsAndSpecs: context.company.categoriesAndProcess.materialsAndSpecs,
      productCerts: context.company.certificationsAndAudits.productCerts,
      bulkLeadTimeDays: context.company.tradeAndFlexibility.bulkLeadTimeDays,
      moq: context.company.tradeAndFlexibility.moq,
    },
    pages: pagesPayload,
    instructions: [
      "Return ONLY strict JSON.",
      "Every evidenceClaims[].rawExcerpt MUST be an exact verbatim substring copied from one of the provided pages[].markdown strings.",
      "icebreakerLine must be 1 concrete sentence linking our certifications/materials/lead-time to a specific gap or need seen on this buyer's site.",
    ],
    schemaShape: {
      companyName: "string",
      legalName: "string (optional)",
      countryCode: "2-letter ISO code",
      vatNumber: "string | null",
      channelTier:
        "brand_owner | private_label_oem | importer | regional_distributor | wholesaler_stockist | tier1_2_oem | epc_contractor | peer_factory | trading_company | freight_forwarder | b2c_shop | unknown",
      scores: {
        categoryFit: "0-100",
        oemPotential: "0-100",
        volumeSignal: "0-100",
        dmuReachability: "0-100",
      },
      summary: "string <= 200 chars",
      icebreakerLine: "string 15-220 chars",
      productCategories: ["string"],
      certifications: ["string"],
      evidenceClaims: [
        {
          field: "channel_tier | oem_signal | product_fit | volume | compliance",
          claim: "string",
          sourceUrl: "exact url from pages",
          rawExcerpt: "exact verbatim substring from pages[].markdown (12-260 chars)",
        },
      ],
      disqualifyReason: "optional string if blacklisted/peer/not a buyer",
    },
  });

  let totalCost = 0;
  let totalTokens = 0;

  const attemptOnce = async (promptText: string) => {
    const res = options.llmCompleter
      ? await options.llmCompleter({
          role: "deep",
          systemPrompt,
          userPrompt: promptText,
          signal: options.signal,
        })
      : await invokeLlmCompletion({
          endpoint: options.deepLlmEndpoint!,
          systemPrompt,
          userPrompt: promptText,
          maxTokens: 1600,
          timeoutMs: 22_000,
          signal: options.signal,
        });
    totalCost += res.costUsd ?? 0.002;
    totalTokens += (res.inputTokens ?? 0) + (res.outputTokens ?? 0);
    return parseLooseJson(res.text);
  };

  try {
    let parsed = await attemptOnce(baseUserPrompt);
    let verifiedClaims = extractAndVerifyLlmClaims(parsed, crawl.pages);

    // 1x Anti-Hallucination Self-Repair turn if LLM claims failed verbatim cache check
    if (parsed && verifiedClaims.verified.length === 0) {
      const repairPrompt = `${baseUserPrompt}\n\n[SELF-REPAIR REQUIRED] Your previous evidenceClaims failed deterministic substring verification against cached pages (${verifiedClaims.rejectedCount} hallucinated/altered excerpts rejected). Copy EXACT verbatim sentences from pages[].markdown into rawExcerpt without paraphrasing.`;
      parsed = await attemptOnce(repairPrompt);
      verifiedClaims = extractAndVerifyLlmClaims(parsed, crawl.pages);
    }

    if (!parsed || typeof parsed.companyName !== "string") {
      return null;
    }

    // If still no verified claims from LLM, backfill from deterministic page extractor so we NEVER persist unverified claims
    const finalClaims =
      verifiedClaims.verified.length > 0
        ? verifiedClaims.verified
        : extractDeterministicEvidenceClaims(crawl, context);

    const rawScores = (parsed.scores ?? {}) as Record<string, unknown>;
    const scoresObj = {
      categoryFit: clampScore(Number(rawScores.categoryFit ?? 65)),
      oemPotential: clampScore(Number(rawScores.oemPotential ?? 60)),
      volumeSignal: clampScore(Number(rawScores.volumeSignal ?? 60)),
      dmuReachability: clampScore(Number(rawScores.dmuReachability ?? 55)),
    };

    const channelTier = sanitizeChannelTier(parsed.channelTier);
    const isBlacklisted = context.icp.channelTiers.blacklist.includes(channelTier);
    const computed = computeWeightedBuyerScore(scoresObj, context.icp.scoringAndRules.weights);
    const finalTotal = isBlacklisted ? Math.min(35, computed.total) : computed.total;
    const finalTier: AccountGrade = isBlacklisted ? "D" : computed.tier;

    const extractedVat =
      typeof parsed.vatNumber === "string" && parsed.vatNumber.trim()
        ? parsed.vatNumber.trim()
        : extractVatNumber(crawl.pages);

    return Stage2QualificationSchema.parse({
      rootDomain: crawl.rootDomain,
      companyName: parsed.companyName.trim() || inferCompanyName(crawl),
      legalName: typeof parsed.legalName === "string" ? parsed.legalName.trim() : undefined,
      countryCode:
        typeof parsed.countryCode === "string" && parsed.countryCode.trim().length >= 2
          ? parsed.countryCode.trim().toUpperCase().slice(0, 2)
          : inferCountryCode(crawl, context.config.countryCode),
      vatNumber: extractedVat,
      channelTier,
      scores: {
        ...scoresObj,
        total: finalTotal,
      },
      tier: finalTier,
      summary: typeof parsed.summary === "string" ? parsed.summary.trim().slice(0, 300) : "",
      icebreakerLine:
        typeof parsed.icebreakerLine === "string" && parsed.icebreakerLine.trim().length >= 15
          ? parsed.icebreakerLine.trim().slice(0, 300)
          : buildConcreteIcebreaker(crawl, context, channelTier),
      productCategories: Array.isArray(parsed.productCategories)
        ? parsed.productCategories.filter((x): x is string => typeof x === "string").slice(0, 8)
        : [context.config.category],
      certifications: Array.isArray(parsed.certifications)
        ? parsed.certifications.filter((x): x is string => typeof x === "string").slice(0, 10)
        : extractCertifications(crawl.pages),
      evidenceClaims: finalClaims,
      fetchMode: crawl.fetchMode,
      disqualifyReason:
        isBlacklisted
          ? typeof parsed.disqualifyReason === "string" && parsed.disqualifyReason.trim()
            ? parsed.disqualifyReason.trim()
            : `命中黑名单角色 (${channelTier})`
          : typeof parsed.disqualifyReason === "string" && parsed.disqualifyReason.trim()
            ? parsed.disqualifyReason.trim()
            : undefined,
      judgeMode: "deep_llm",
      costUsd: Number(totalCost.toFixed(5)),
      tokensUsed: totalTokens,
      updatedAt: new Date().toISOString(),
    });
  } catch {
    return null;
  }
}

function extractAndVerifyLlmClaims(
  parsed: Record<string, unknown> | null,
  pages: FetchedPageSnapshot[],
): { verified: HunterEvidenceClaim[]; rejectedCount: number } {
  if (!parsed || !Array.isArray(parsed.evidenceClaims)) {
    return { verified: [], rejectedCount: 0 };
  }
  const allowedFields = new Set<HunterEvidenceClaim["field"]>([
    "channel_tier",
    "oem_signal",
    "product_fit",
    "volume",
    "compliance",
  ]);
  const rawClaims = parsed.evidenceClaims
    .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === "object"))
    .map((c) => ({
      field: (allowedFields.has(c.field as HunterEvidenceClaim["field"])
        ? c.field
        : "product_fit") as HunterEvidenceClaim["field"],
      claim: typeof c.claim === "string" ? c.claim : "官网原文证据",
      sourceUrl: typeof c.sourceUrl === "string" && c.sourceUrl.startsWith("http") ? c.sourceUrl : pages[0]?.url ?? "https://example.com",
      rawExcerpt: typeof c.rawExcerpt === "string" ? c.rawExcerpt : "",
    }));
  return verifyEvidenceClaimsAgainstPages(rawClaims, pages);
}

/**
 * Deterministic high-precision industrial analyzer (works offline / zero-API-key / fallback)
 */
export function buildDeterministicStage2Qualification(
  crawl: SiteCrawlResult,
  context: QualificationContext,
): Stage2Qualification {
  const allText = crawl.pages.map((p) => p.markdown).join("\n");
  const lowText = allText.toLowerCase();

  const channelTier = inferChannelTier(lowText);
  const certs = extractCertifications(crawl.pages);
  const vatNumber = extractVatNumber(crawl.pages);
  const countryCode = inferCountryCode(crawl, context.config.countryCode);
  const companyName = inferCompanyName(crawl);

  // Score 1: Category Fit
  const categoryTokens = buildCategoryTokens(context);
  const matchedTokens = categoryTokens.filter((t) => lowText.includes(t));
  const specMatches = allText.match(/\b(316l|304|edelstahl|stainless|dn\d+|pn\d+|din\s*\d+|ansi|api\s*6d|iso\s*5211|ptfe)\b/gi) ?? [];
  const categoryFit = clampScore(
    45 + Math.min(35, matchedTokens.length * 10) + Math.min(20, new Set(specMatches.map((s) => s.toLowerCase())).size * 5),
  );

  // Score 2: OEM / Sourcing Potential
  let oemPotential = 52;
  if (channelTier === "brand_owner" || channelTier === "private_label_oem") oemPotential += 30;
  else if (channelTier === "regional_distributor" || channelTier === "wholesaler_stockist" || channelTier === "importer") oemPotential += 26;
  else if (channelTier === "epc_contractor" || channelTier === "tier1_2_oem") oemPotential += 20;
  if (/\b(oem|private\s+label|eigenmarke|marken|sourcing|lieferant|supplier|lager|stockist|multi-brand|sortiment)\b/i.test(allText)) {
    oemPotential += 12;
  }
  if (crawl.pages.some((p) => p.slot === "careers") && /\b(einkauf|procurement|sourcing|buyer|supply\s+chain)\b/i.test(allText)) {
    oemPotential += 10;
  }
  oemPotential = clampScore(oemPotential);

  // Score 3: Volume / Scale Signal
  let volumeSignal = 50;
  if (/\b(lager|warehouse|m2|m²|palette|container|europaweit|worldwide|weltweit|international|standorte|branches|export|bulk|großhandel)\b/i.test(allText)) {
    volumeSignal += 22;
  }
  if (certs.length >= 2) volumeSignal += 12;
  if (crawl.pdfLinks.length > 0 || crawl.pages.some((p) => p.slot === "products")) volumeSignal += 10;
  if (/\b(gmbh|ag|s\.p\.a\.|s\.a\.s\.|b\.v\.|inc\.|corp\.|ltd)\b/i.test(allText)) volumeSignal += 6;
  volumeSignal = clampScore(volumeSignal);

  // Score 4: Static DMU Reachability estimate (re-computed after A3 DMU enrichment)
  let dmuReachability = 40;
  if (crawl.pages.some((p) => p.slot === "statutory")) dmuReachability += 22;
  if (vatNumber) dmuReachability += 12;
  if (/\b(geschäftsführer|managing\s+director|einkaufsleiter|procurement|purchasing|director|vorstand|inhaber)\b/i.test(allText)) {
    dmuReachability += 16;
  }
  if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(allText)) dmuReachability += 10;
  dmuReachability = clampScore(dmuReachability);

  const isBlacklisted = context.icp.channelTiers.blacklist.includes(channelTier);
  const computed = computeWeightedBuyerScore(
    { categoryFit, oemPotential, volumeSignal, dmuReachability },
    context.icp.scoringAndRules.weights,
  );
  const finalTotal = isBlacklisted ? Math.min(35, computed.total) : computed.total;
  const finalTier: AccountGrade = isBlacklisted ? "D" : computed.tier;

  const evidenceClaims = extractDeterministicEvidenceClaims(crawl, context);
  const icebreakerLine = buildConcreteIcebreaker(crawl, context, channelTier, certs);

  return Stage2QualificationSchema.parse({
    rootDomain: crawl.rootDomain,
    companyName,
    legalName: extractLegalName(crawl.pages) ?? undefined,
    countryCode,
    vatNumber,
    channelTier,
    scores: {
      categoryFit,
      oemPotential,
      volumeSignal,
      dmuReachability,
      total: finalTotal,
    },
    tier: finalTier,
    summary: `${companyName} (${countryCode}) — ${channelTier}，匹配 ${matchedTokens.slice(0, 3).join("/")}，认证 ${certs.slice(0, 3).join("/") || "常规工业标准"}。`,
    icebreakerLine,
    productCategories: [context.config.category, ...matchedTokens.slice(0, 3)],
    certifications: certs,
    evidenceClaims,
    fetchMode: crawl.fetchMode,
    disqualifyReason: isBlacklisted ? `命中黑名单角色 (${channelTier})` : undefined,
    judgeMode: "heuristic",
    costUsd: 0,
    updatedAt: new Date().toISOString(),
  });
}

function extractDeterministicEvidenceClaims(
  crawl: SiteCrawlResult,
  context: QualificationContext,
): HunterEvidenceClaim[] {
  const claims: HunterEvidenceClaim[] = [];
  const categoryTokens = buildCategoryTokens(context);

  const findSnippet = (
    page: FetchedPageSnapshot,
    matcher: (line: string) => boolean,
  ): string | null => {
    const lines = page.markdown
      .split(/\n+/)
      .map((l) => l.replace(/^#+\s*/, "").trim())
      .filter((l) => l.length >= 16 && l.length <= 280);
    const hit = lines.find(matcher);
    if (hit) return hit;
    // Fallback: sentence split
    const sentences = page.markdown
      .split(/(?<=[.!?。])\s+/)
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter((s) => s.length >= 16 && s.length <= 280);
    return sentences.find(matcher) ?? null;
  };

  // 1. Product fit claim
  for (const page of [
    ...crawl.pages.filter((p) => p.slot === "products" || p.slot === "cloud_agent"),
    ...crawl.pages.filter((p) => p.slot === "home"),
  ]) {
    const snippet = findSnippet(page, (line) =>
      categoryTokens.some((tok) => line.toLowerCase().includes(tok)),
    );
    if (snippet) {
      claims.push({
        field: "product_fit",
        claim: `官网明确展示与「${context.config.category}」相关的工业产品线与规格`,
        sourceUrl: page.finalUrl || page.url,
        rawExcerpt: snippet.slice(0, 280),
        verifiedInCache: true,
        cachedPagePath: page.cachedPagePath,
      });
      break;
    }
  }

  // 2. Channel tier / OEM signal claim
  for (const page of crawl.pages) {
    const snippet = findSnippet(page, (line) =>
      /\b(großhandel|fachhandel|distributor|stockist|wholesaler|importer|eigenmarke|marken|oem|anlagenbau|systemlieferant|gmbh|ag|lager)\b/i.test(
        line,
      ),
    );
    if (snippet) {
      claims.push({
        field: "channel_tier",
        claim: "官网证实买方渠道角色（区域总代/批发商/品牌商/工程系统商）",
        sourceUrl: page.finalUrl || page.url,
        rawExcerpt: snippet.slice(0, 280),
        verifiedInCache: true,
        cachedPagePath: page.cachedPagePath,
      });
      break;
    }
  }

  // 3. Statutory / Compliance claim
  for (const page of [
    ...crawl.pages.filter((p) => p.slot === "statutory" || p.slot === "about"),
    ...crawl.pages,
  ]) {
    const snippet = findSnippet(page, (line) =>
      /\b(ust-idnr|vat|hrb|geschäftsführer|impressum|iso\s*9001|din\s*en|ped|ce|atex|api\s*6d|tüv)\b/i.test(
        line,
      ),
    );
    if (snippet) {
      claims.push({
        field: "compliance",
        claim: "法定公示页/资质声明核实企业注册实体或工业认证标准",
        sourceUrl: page.finalUrl || page.url,
        rawExcerpt: snippet.slice(0, 280),
        verifiedInCache: true,
        cachedPagePath: page.cachedPagePath,
      });
      break;
    }
  }

  // Guaranteed fallback: verbatim snippet from first available page
  if (claims.length === 0 && crawl.pages[0]) {
    const p = crawl.pages[0];
    const fallbackLine =
      p.markdown
        .split(/\n+/)
        .map((l) => l.trim())
        .find((l) => l.length >= 16) ?? p.markdown.slice(0, 180).trim();
    claims.push({
      field: "product_fit",
      claim: "官网抓取快照原文证据",
      sourceUrl: p.finalUrl || p.url,
      rawExcerpt: fallbackLine.slice(0, 280),
      verifiedInCache: true,
      cachedPagePath: p.cachedPagePath,
    });
  }

  return claims.slice(0, 5);
}

function inferChannelTier(lowText: string): ChannelTier {
  if (/\b(peer_factory|wenzhou|zhejiang|china\s+valve\s+factory|fob\s+ningbo)\b/i.test(lowText)) {
    return "peer_factory";
  }
  if (/\b(großhandel|fachhandel|wholesaler|stockist|lagerprogramm|sofort\s+ab\s+lager|händler)\b/i.test(lowText)) {
    return "wholesaler_stockist";
  }
  if (/\b(regional\s+distributor|authorized\s+distributor|vertriebspartner|distributeur|distributore|distribuidor)\b/i.test(lowText)) {
    return "regional_distributor";
  }
  if (/\b(anlagenbau|epc\s+contractor|process\s+engineering|systemlieferant|systemanbieter|wassertechnik|chemietechnik)\b/i.test(lowText)) {
    return "epc_contractor";
  }
  if (/\b(eigenmarke|private\s+label|oem\s+brand|markenhersteller|brand\s+owner|markenarmaturen)\b/i.test(lowText)) {
    return "brand_owner";
  }
  if (/\b(importer|importeur|importador)\b/i.test(lowText)) {
    return "importer";
  }
  if (/\b(manufacturer|hersteller|fabricant|produttore)\b/i.test(lowText)) {
    return "brand_owner";
  }
  return "regional_distributor";
}

function sanitizeChannelTier(raw: unknown): ChannelTier {
  const valid: ChannelTier[] = [
    "brand_owner",
    "private_label_oem",
    "importer",
    "regional_distributor",
    "wholesaler_stockist",
    "tier1_2_oem",
    "epc_contractor",
    "buying_office",
    "chain_retailer",
    "fba_dtc",
    "peer_factory",
    "trading_company",
    "freight_forwarder",
    "b2c_shop",
    "unknown",
  ];
  if (typeof raw === "string") {
    if (raw === "oem_private_label") return "private_label_oem";
    if (raw === "distributor") return "regional_distributor";
    if (raw === "wholesaler") return "wholesaler_stockist";
    if (raw === "tier1_mfg") return "tier1_2_oem";
    if (raw === "epc") return "epc_contractor";
    if (valid.includes(raw as ChannelTier)) return raw as ChannelTier;
  }
  return "unknown";
}

function extractVatNumber(pages: FetchedPageSnapshot[]): string | null {
  const all = pages.map((p) => p.markdown).join("\n");
  const patterns = [
    /\bDE\s?\d{9}\b/,
    /\bATU\s?\d{8}\b/,
    /\bCHE-\d{3}\.\d{3}\.\d{3}\b/,
    /\bFR\s?[A-Z0-9]{2}\s?\d{9}\b/,
    /\bNL\s?\d{9}B\d{2}\b/,
    /\bIT\s?\d{11}\b/,
    /\bES\s?[A-Z0-9]\d{7}[A-Z0-9]\b/,
    /\bGB\s?\d{9}\b/,
  ];
  for (const re of patterns) {
    const m = all.match(re);
    if (m?.[0]) return m[0].replace(/\s+/g, "");
  }
  return null;
}

function extractCertifications(pages: FetchedPageSnapshot[]): string[] {
  const all = pages.map((p) => p.markdown).join("\n");
  const known = [
    { re: /\bISO\s*9001\b/i, label: "ISO 9001" },
    { re: /\bIATF\s*16949\b/i, label: "IATF 16949" },
    { re: /\bPED\b|2014\/68\/EU/i, label: "PED / CE" },
    { re: /\bCE\b/i, label: "CE" },
    { re: /\bDIN\s*EN\b|\bDIN\b/i, label: "DIN/EN" },
    { re: /\bAPI\s*6[0D]?\b/i, label: "API" },
    { re: /\bATEX\b/i, label: "ATEX" },
    { re: /\bTA[\s-]?Luft\b/i, label: "TA-Luft" },
    { re: /\bRoHS\b/i, label: "RoHS" },
    { re: /\bREACH\b/i, label: "REACH" },
    { re: /\bUL\b/i, label: "UL" },
    { re: /\bT[ÜU]V\b/i, label: "TÜV" },
  ];
  const found: string[] = [];
  for (const item of known) {
    if (item.re.test(all)) found.push(item.label);
  }
  return Array.from(new Set(found));
}

function extractLegalName(pages: FetchedPageSnapshot[]): string | null {
  const statutory = pages.find((p) => p.slot === "statutory") ?? pages[0];
  if (!statutory) return null;
  const m = statutory.markdown.match(
    /([A-ZÄÖÜ][A-Za-zÄÖÜäöüß0-9&.\- ]{2,60}\s+(?:GmbH(?:\s*&\s*Co\.\s*KG)?|AG|KG|Ltd\.?|Limited|S\.A\.S\.|S\.r\.l\.|B\.V\.|Inc\.?|LLC))/,
  );
  return m?.[1]?.trim() ?? null;
}

function inferCompanyName(crawl: SiteCrawlResult): string {
  const legal = extractLegalName(crawl.pages);
  if (legal) return legal;
  const homeTitle = crawl.pages.find((p) => p.slot === "home")?.title ?? "";
  if (homeTitle) {
    const clean = homeTitle.split(/[|–—-]/)[0]?.trim();
    if (clean && clean.length >= 2 && clean.length <= 70) return clean;
  }
  const stem = crawl.rootDomain.split(".")[0] ?? crawl.rootDomain;
  return stem
    .split(/[-_]/)
    .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : ""))
    .join(" ");
}

function inferCountryCode(crawl: SiteCrawlResult, fallback: string): string {
  const tld = crawl.rootDomain.split(".").pop()?.toUpperCase() ?? "";
  const tldMap: Record<string, string> = {
    DE: "DE",
    AT: "AT",
    CH: "CH",
    FR: "FR",
    NL: "NL",
    IT: "IT",
    ES: "ES",
    JP: "JP",
    UK: "UK",
    BE: "BE",
    AE: "AE",
    MX: "MX",
  };
  return tldMap[tld] ?? fallback.toUpperCase().slice(0, 2);
}

function buildConcreteIcebreaker(
  crawl: SiteCrawlResult,
  context: QualificationContext,
  channelTier: ChannelTier,
  buyerCerts: string[] = [],
): string {
  const ourCerts = context.company.certificationsAndAudits.productCerts.slice(0, 2).join("/") || "PED/CE/ISO 9001";
  const ourMaterial = context.company.categoriesAndProcess.materialsAndSpecs[0] || "316L/DIN 标准件";
  const ourLead = context.company.tradeAndFlexibility.bulkLeadTimeDays
    ? `${context.company.tradeAndFlexibility.bulkLeadTimeDays} 天稳定交付`
    : "25 天快速交期";
  const roleLabel =
    channelTier === "wholesaler_stockist" || channelTier === "regional_distributor"
      ? "欧洲现货分销与常备库存"
      : channelTier === "epc_contractor"
        ? "工程总包项目交付"
        : "自有品牌 OEM/二供替代";
  const buyerCertHint = buyerCerts.length > 0 ? `且强调 ${buyerCerts.slice(0, 2).join("/")} 准入` : "";

  return `贵司官网聚焦「${context.config.category}」${roleLabel}${buyerCertHint}，我厂持有 ${ourCerts} 认证并常备 ${ourMaterial} 毛坯，可支持小批量试单与 ${ourLead}，助力贵司补齐高性价比二供产能。`;
}

function parseLooseJson(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
