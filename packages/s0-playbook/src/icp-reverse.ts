import crypto from "node:crypto";
import { z } from "zod";
import { Type } from "@mariozechner/pi-ai";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import {
  ChannelTierSchema,
  DmuRoleSchema,
  IcpProfileSchema,
  ReverseIcpResultSchema,
  type BenchmarkUrlEvidence,
  type ChannelTier,
  type DmuRole,
  type IcpProfile,
  type ReverseIcpRequest,
  type ReverseIcpResult,
} from "./schemas.js";
import type { S0FileStore } from "./store.js";
import { WebFetcher, type FetchedPageResult } from "./web-fetcher.js";
import { generateMultiLangQueries } from "./icp-engine.js";
import {
  completeStructuredJson,
  extractJsonFromText,
  resolveLlmConfig,
  runPiAgentLoop,
  type ResolvedLlmConfig,
} from "./pi-runtime.js";

export interface ReverseIcpProgressEvent {
  type: "fetch_start" | "fetch_done" | "agent_step" | "synthesizing" | "done";
  message: string;
  domain?: string;
  elapsedMs: number;
  data?: unknown;
}

const LlmReverseSynthesisSchema = z.object({
  icpName: z.string().min(2),
  reasoningSummary: z.string().min(10),
  positiveTiers: z.array(ChannelTierSchema).min(1),
  blacklistedTiers: z.array(ChannelTierSchema).optional(),
  competitorExclusionKeywords: z.array(z.string()).min(3),
  positiveBuyerKeywords: z.array(z.string()).min(2),
  targetCountries: z.array(z.string()).min(1),
  preferredLanguages: z.array(z.string()).min(1),
  hsCodes: z.array(z.string()).optional(),
  productKeywords: z.array(z.string()).min(2),
  technicalSignals: z.array(z.string()).optional(),
  applicationScenarios: z.array(z.string()).optional(),
  mandatoryCertifications: z.array(z.string()).optional(),
  targetDmuRoles: z.array(DmuRoleSchema).min(2),
  highValueSignals: z.array(z.string()).optional(),
  perDomainInsights: z
    .array(
      z.object({
        domain: z.string(),
        companyName: z.string().optional(),
        inferredChannelTier: ChannelTierSchema.optional(),
        summary: z.string().optional(),
        dmuClues: z.array(z.string()).optional(),
      }),
    )
    .optional(),
});

function uniqStrings(arr: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of arr) {
    const clean = s.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

function inferCountryAndLanguage(domain: string, text: string): { country: string; language: string } {
  const lower = domain.toLowerCase();
  if (lower.endsWith(".de")) return { country: "DE", language: "de" };
  if (lower.endsWith(".at")) return { country: "AT", language: "de" };
  if (lower.endsWith(".ch")) return { country: "CH", language: "de" };
  if (lower.endsWith(".fr")) return { country: "FR", language: "fr" };
  if (lower.endsWith(".es")) return { country: "ES", language: "es" };
  if (lower.endsWith(".it")) return { country: "IT", language: "it" };
  if (lower.endsWith(".nl")) return { country: "NL", language: "nl" };
  if (lower.endsWith(".uk") || lower.endsWith(".co.uk")) return { country: "UK", language: "en" };
  if (lower.endsWith(".jp")) return { country: "JP", language: "ja" };
  if (lower.endsWith(".au")) return { country: "AU", language: "en" };
  if (lower.endsWith(".ca")) return { country: "CA", language: "en" };
  if (lower.endsWith(".ae")) return { country: "AE", language: "en" };

  if (/\b(gmbh|impressum|geschäftsführer|armaturen|großhandel|deutschland)\b/i.test(text)) {
    return { country: "DE", language: "de" };
  }
  if (/\b(mentions\s+légales|société|sarl|sas|france)\b/i.test(text)) {
    return { country: "FR", language: "fr" };
  }
  if (/\b(united\s+kingdom|ltd\.|ukca|england|london)\b/i.test(text)) {
    return { country: "UK", language: "en" };
  }
  return { country: "US", language: "en" };
}

function inferChannelTierFromText(text: string): ChannelTier {
  const t = text.toLowerCase();
  if (/(epc|engineering\s+contractor|turnkey\s+project|plant\s+engineering)/i.test(t)) {
    return "epc_contractor";
  }
  if (/(distributor|großhandel|wholesaler|stockist|fachhandel|distribution\s+center|supply\s+company)/i.test(t)) {
    return "regional_distributor";
  }
  if (/(importer|importeur|importing|global\s+sourcing|wholesale\s+import)/i.test(t)) {
    return "importer";
  }
  if (/(private\s+label|oem|odm|custom\s+brand)/i.test(t)) {
    return "private_label_oem_odm";
  }
  return "brand_owner";
}

function extractDomainDeterministicEvidence(
  inputUrl: string,
  rootDomain: string,
  pages: FetchedPageResult[],
): BenchmarkUrlEvidence {
  const combinedText = pages.map((p) => p.markdown).join("\n\n");
  const firstOk = pages.find((p) => p.status !== "failed");
  const companyName =
    (firstOk?.title || "")
      .split(/[|–—·:]/)[0]
      ?.trim() || rootDomain;

  const { country, language } = inferCountryAndLanguage(rootDomain, combinedText);
  const inferredChannelTier = inferChannelTierFromText(combinedText);

  const certList = [
    "CE", "ISO 9001", "ISO 14001", "IATF 16949", "API 6D", "API 607", "PED",
    "ATEX", "UL", "cUL", "RoHS", "REACH", "FDA", "LFGB", "ENEC", "DLC", "TÜV", "DIN", "ASME", "NSF",
  ];
  const certificationsDetected = certList.filter((c) =>
    new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(combinedText),
  );

  // Extract domain product nouns/phrases
  const productVocabulary = [
    "ball valve", "butterfly valve", "gate valve", "check valve", "control valve", "actuator",
    "industrial valves", "Kugelhahn", "Armaturen", "fluid control", "pumps", "fittings",
    "brake caliper", "brake pad", "suspension", "chassis", "auto parts", "Autoteile",
    "LED high bay", "linear lighting", "luminaire", "floodlight", "DALI", "commercial lighting",
    "drinkware", "kitchenware", "stainless steel", "hydraulic", "pneumatic", "sensors", "fasteners",
    "CNC machining", "bearings", "seals", "gaskets", "pipes", "flanges",
  ];
  const productsDetected = productVocabulary.filter((kw) =>
    new RegExp(kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(combinedText),
  );

  // Extract DMU clues from text (statutory officers / procurement mentions)
  const dmuClues: string[] = [];
  const dmuPatterns = [
    /Geschäftsführer[:\s]+([A-ZÄÖÜ][a-zäöüß]+(?:\s+[A-ZÄÖÜ][a-zäöüß]+){1,2})/i,
    /(?:Head of Procurement|Purchasing Director|Category Manager|VP of Supply Chain|Einkaufsleiter|Technical Buyer|Global Sourcing)/gi,
  ];
  for (const re of dmuPatterns) {
    const matches = combinedText.match(re);
    if (matches) {
      dmuClues.push(...matches.slice(0, 3));
    }
  }
  if (combinedText.toLowerCase().includes("impressum")) {
    dmuClues.push("Impressum statutory leadership page detected");
  }

  const allFailed = pages.every((p) => p.status === "failed");
  const summary = allFailed
    ? `无法直连抓取 ${rootDomain}（${pages[0]?.error || "network error"}），已基于域名与 TLD (${country}) 推断基础画像特征。`
    : `${companyName}（${country} · ${inferredChannelTier}），成功抓取 ${pages.filter((p) => p.status !== "failed").length}/${pages.length} 页${
        productsDetected.length ? `，识别核心品类：${productsDetected.slice(0, 4).join(", ")}` : ""
      }${certificationsDetected.length ? `，标准/认证：${certificationsDetected.slice(0, 4).join(", ")}` : ""}。`;

  return {
    inputUrl,
    normalizedDomain: rootDomain,
    companyName,
    detectedCountry: country,
    detectedLanguage: language,
    inferredChannelTier,
    productsDetected: uniqStrings(productsDetected),
    certificationsDetected: uniqStrings(certificationsDetected),
    dmuClues: uniqStrings(dmuClues),
    pagesFetched: pages.map((p) => ({
      url: p.url,
      pathType: p.pathType,
      status: p.status,
      provider: p.provider,
      chars: p.chars,
      latencyMs: p.latencyMs,
    })),
    fetchError: allFailed ? pages[0]?.error : undefined,
    summary,
  };
}

function buildDefaultDmuRolesForCountries(
  countries: string[],
  products: string[],
): DmuRole[] {
  const productLabel = products.slice(0, 2).join(" / ") || "Core Product Line";
  const hasDach = countries.some((c) => ["DE", "AT", "CH"].includes(c.toUpperCase()));
  return [
    {
      titleEn: "Head of Procurement / Purchasing Director",
      department: "Procurement",
      priorityWeight: 95,
      localizedTitles: {
        de: "Einkaufsleiter / Leiter Einkauf",
        fr: "Directeur des Achats",
        es: "Director de Compras",
      },
      outreachAngle: `Direct factory supply for ${productLabel} with verifiable certs & dual-sourcing lead time`,
    },
    {
      titleEn: "Category Manager / Product Manager",
      department: "Product & Category Management",
      priorityWeight: 90,
      localizedTitles: {
        de: "Category Manager / Produktmanager",
        fr: "Chef de Produit",
        es: "Gerente de Categoría",
      },
      outreachAngle: `OEM/Private-label expansion for ${productLabel} with low trial MOQ & rapid sampling`,
    },
    {
      titleEn: hasDach ? "Technical Buyer / Strategic Purchaser" : "Global Sourcing Manager",
      department: "Global Sourcing",
      priorityWeight: 86,
      localizedTitles: {
        de: "Technischer Einkäufer / Strategischer Einkäufer",
        fr: "Acheteur Technique / International",
        es: "Comprador Técnico / Global Sourcing",
      },
      outreachAngle: "Technical spec matching (CAD/datasheet/3.1 test certs) and stable container delivery",
    },
    {
      titleEn: "Quality Assurance / Compliance Manager",
      department: "QA & Compliance",
      priorityWeight: 78,
      localizedTitles: {
        de: "Qualitätsleiter / QM-Beauftragter",
        fr: "Responsable Qualité",
        es: "Gerente de Calidad",
      },
      outreachAngle: "100% batch traceability and international export compliance certificates",
    },
  ];
}

export class ReverseIcpService {
  private readonly fetcher: WebFetcher;

  constructor(private readonly store: S0FileStore) {
    this.fetcher = new WebFetcher(store);
  }

  async reverseEngineerFromUrls(
    request: ReverseIcpRequest,
    options?: {
      llmOverride?: Partial<ResolvedLlmConfig>;
      usePiAgentLoop?: boolean;
      onProgress?: (event: ReverseIcpProgressEvent) => void;
    },
  ): Promise<ReverseIcpResult> {
    const startTime = Date.now();
    const runId = `rev_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
    const totalBudgetMs = Math.min(28000, request.timeoutMs ?? 24000);
    const traceSteps: ReverseIcpResult["traceSteps"] = [];

    const pushTrace = (
      phase: string,
      message: string,
      eventType: ReverseIcpProgressEvent["type"] = "agent_step",
      domain?: string,
    ) => {
      const elapsedMs = Date.now() - startTime;
      traceSteps.push({ step: traceSteps.length + 1, phase, message, elapsedMs });
      options?.onProgress?.({ type: eventType, message, domain, elapsedMs });
    };

    await this.store.ensureLayout();
    const [existingIcp, companyProfile] = await Promise.all([
      this.store.getIcpProfile(),
      this.store.getCompanyProfile(),
    ]);

    // Phase 1: Concurrent Zero-Playwright multi-page fetch across all benchmark URLs (budget <= 10s)
    pushTrace(
      "fetch",
      `开始并发抓取 ${request.urls.length} 个标杆老客户官网（首页 + 产品页 + 法定/关于页，优先命中本地缓存）`,
      "fetch_start",
    );

    const perPageTimeoutMs = Math.min(4200, Math.floor(totalBudgetMs * 0.28));
    const siteResults = await Promise.all(
      request.urls.map(async (rawUrl) => {
        const res = await this.fetcher.fetchBenchmarkSite(rawUrl, {
          perPageTimeoutMs,
          useCache: true,
        });
        const okCount = res.pages.filter((p) => p.status !== "failed").length;
        const cachedCount = res.pages.filter((p) => p.status === "cached").length;
        pushTrace(
          "fetch_site",
          `完成抓取 ${res.target.rootDomain}（成功 ${okCount}/${res.pages.length} 页，缓存命中 ${cachedCount} 页）`,
          "fetch_done",
          res.target.rootDomain,
        );
        return res;
      }),
    );

    // Phase 2: Build per-domain deterministic evidence cards
    const evidences: BenchmarkUrlEvidence[] = siteResults.map((sr) =>
      extractDomainDeterministicEvidence(sr.target.inputUrl, sr.target.rootDomain, sr.pages),
    );

    const siteDigestForLlm = siteResults.map((sr, i) => ({
      domain: sr.target.rootDomain,
      detectedCountry: evidences[i]!.detectedCountry,
      detectedLanguage: evidences[i]!.detectedLanguage,
      inferredChannelTier: evidences[i]!.inferredChannelTier,
      certificationsDetected: evidences[i]!.certificationsDetected,
      productsDetected: evidences[i]!.productsDetected,
      excerpts: sr.pages
        .filter((p) => p.status !== "failed")
        .map((p) => ({
          pathType: p.pathType,
          url: p.url,
          title: p.title,
          markdown: p.markdown.slice(0, 1800),
        })),
    }));

    // Phase 3: LLM / Pi Agent ReAct synthesis (bounded to stay strictly < 30s total!)
    const llmConfig = await resolveLlmConfig(this.store, options?.llmOverride);
    const remainingBudgetMs = totalBudgetMs - (Date.now() - startTime);
    let llmSynthesis: z.infer<typeof LlmReverseSynthesisSchema> | null = null;
    let mode: "pi_agent_llm" | "heuristic_fallback" = "heuristic_fallback";

    if (llmConfig && remainingBudgetMs > 5500) {
      pushTrace(
        "synthesize",
        `启动 Pi Agent / ${llmConfig.provider} (${llmConfig.model}) 反推 8 维 ICP、同行排除词与采购决策人 (DMU) 角色`,
        "synthesizing",
      );

      const systemPrompt = [
        "You are an expert B2B Foreign-Trade ICP Strategist (外贸获客大客户专家).",
        "Analyze the fetched benchmark ideal customer websites and our supplier weaponry profile to reverse-engineer a structured 8-dimension B2B Ideal Customer Profile (ICP).",
        "CRITICAL REQUIREMENTS:",
        "1. Clearly distinguish BUYERS (brand_owner, importer, regional_distributor, wholesaler_stockist, epc_contractor, etc.) from COMPETITORS (Chinese OEM factories, pure trading companies, freight forwarders, B2B directories, B2C retail shops).",
        "2. Generate at least 6 high-precision competitorExclusionKeywords (multi-language if non-English buyers).",
        "3. Pay special attention to DMU (采购决策人 / Decision Making Unit): produce 3-4 prioritized targetDmuRoles with localized titles (de/fr/es where applicable) and sharp outreach angles.",
        "4. Return ONLY valid JSON matching the requested schema.",
      ].join("\n");

      const userPrompt = JSON.stringify({
        hintIndustry: request.hintIndustry || companyProfile.process.primaryCategories.join(", "),
        ourFactorySummary: {
          categories: companyProfile.process.primaryCategories,
          hsCodes: companyProfile.process.hsCodes,
          certifications: companyProfile.certifications.productCertifications,
          materials: companyProfile.process.materialsAndSpecs,
        },
        benchmarkSites: siteDigestForLlm,
        requiredJsonShape: {
          icpName: "string",
          reasoningSummary: "string (Chinese, concrete and grounded in the benchmark sites)",
          positiveTiers: ["brand_owner | private_label_oem_odm | importer | regional_distributor | wholesaler_stockist | tier1_tier2_manufacturer | epc_contractor | buying_office | chain_retailer | fba_dtc_seller"],
          blacklistedTiers: ["competitor_factory", "pure_trading_company", "freight_forwarder", "b2c_small_shop", "b2b_directory_marketplace"],
          competitorExclusionKeywords: ["string (min 6 items)"],
          positiveBuyerKeywords: ["string (min 4 items)"],
          targetCountries: ["ISO 2-letter code e.g. DE, US, UK"],
          preferredLanguages: ["en, de, fr, es, ..."],
          hsCodes: ["6-digit HS codes e.g. 8481.80"],
          productKeywords: ["specific B2B product keywords"],
          technicalSignals: ["e.g. DIN EN 10204 3.1, CAD/STEP, TecDoc, PED"],
          applicationScenarios: ["industry end-use applications"],
          mandatoryCertifications: ["CE, ISO 9001, API 6D, UL, ..."],
          targetDmuRoles: [
            {
              titleEn: "Head of Procurement",
              department: "Procurement",
              priorityWeight: 95,
              localizedTitles: { de: "Einkaufsleiter", fr: "Directeur des Achats", es: "Director de Compras" },
              outreachAngle: "Concrete value proposition for this DMU",
            },
          ],
          highValueSignals: ["Dual Sourcing / China+1", "Public RFQ", "Trade Show Exhibitor"],
          perDomainInsights: [
            {
              domain: "example.de",
              companyName: "string",
              inferredChannelTier: "regional_distributor",
              summary: "Chinese 1-2 sentence buyer positioning summary",
              dmuClues: ["string"],
            },
          ],
        },
      });

      try {
        if (options?.usePiAgentLoop && remainingBudgetMs > 12000) {
          // True Pi Agent ReAct loop with bounded file-read tools
          const inspectSiteParams = Type.Object({
            domain: Type.String({ description: "Root domain of benchmark customer" }),
          });
          const inspectSiteTool: AgentTool<typeof inspectSiteParams> = {
            name: "inspect_benchmark_page",
            label: "Read cached benchmark website page",
            description: "Inspect full cached Markdown text of a fetched benchmark customer domain.",
            parameters: inspectSiteParams,
            execute: async (_id, params) => {
              const found = siteResults.find((s) => s.target.rootDomain === params.domain.toLowerCase());
              const text = found
                ? found.pages
                    .filter((p) => p.status !== "failed")
                    .map((p) => `## ${p.pathType} (${p.url})\n${p.markdown.slice(0, 2500)}`)
                    .join("\n\n")
                : "Domain not found";
              return { content: [{ type: "text", text }], details: { domain: params.domain } };
            },
          };

          const loopRes = await runPiAgentLoop({
            llmConfig,
            systemPrompt,
            userPrompt,
            tools: [inspectSiteTool],
            maxSteps: 3,
            timeoutMs: Math.min(14000, remainingBudgetMs - 1500),
            onEvent: (ev) => {
              if (ev.type === "tool_execution_start") {
                pushTrace("pi_tool", `Pi Agent 调用工具 ${ev.toolName}`);
              }
            },
          });
          if (loopRes.finalText) {
            llmSynthesis = LlmReverseSynthesisSchema.parse(extractJsonFromText(loopRes.finalText));
            mode = "pi_agent_llm";
          }
        } else {
          llmSynthesis = await completeStructuredJson({
            llmConfig,
            systemPrompt,
            userPrompt,
            schema: LlmReverseSynthesisSchema,
            timeoutMs: Math.min(13000, remainingBudgetMs - 1000),
            maxTokens: 2400,
          });
          mode = "pi_agent_llm";
        }
        pushTrace("synthesize_done", "完成结构化 8 维 ICP、同行排除词与 DMU 采购决策人提炼");
      } catch (err) {
        pushTrace(
          "synthesize_fallback",
          `LLM 反推超时或受限 (${(err as Error).message.slice(0, 80)})，平滑切换确定性外贸规则反推引擎`,
        );
      }
    } else {
      pushTrace(
        "synthesize_heuristic",
        "当前未配置在线 LLM Key，启用本地确定性外贸规则与多语种 DMU 反推引擎",
      );
    }

    // Merge LLM insights back into per-domain evidences
    if (llmSynthesis?.perDomainInsights) {
      for (const insight of llmSynthesis.perDomainInsights) {
        const target = evidences.find(
          (e) => e.normalizedDomain.toLowerCase() === insight.domain.toLowerCase(),
        );
        if (target) {
          if (insight.companyName) target.companyName = insight.companyName;
          if (insight.inferredChannelTier) target.inferredChannelTier = insight.inferredChannelTier;
          if (insight.summary) target.summary = insight.summary;
          if (insight.dmuClues?.length) {
            target.dmuClues = uniqStrings([...target.dmuClues, ...insight.dmuClues]);
          }
        }
      }
    }

    // Build final proposed 8-dimension ICP Profile
    const detectedCountries = uniqStrings(
      llmSynthesis?.targetCountries || evidences.map((e) => e.detectedCountry),
    );
    const detectedLanguages = uniqStrings(
      llmSynthesis?.preferredLanguages || evidences.map((e) => e.detectedLanguage),
    );
    const detectedProducts = uniqStrings([
      ...(llmSynthesis?.productKeywords || []),
      ...evidences.flatMap((e) => e.productsDetected),
      ...companyProfile.process.primaryCategories,
    ]);
    const detectedCerts = uniqStrings([
      ...(llmSynthesis?.mandatoryCertifications || []),
      ...evidences.flatMap((e) => e.certificationsDetected),
      ...companyProfile.certifications.productCertifications,
    ]);
    const inferredTiers = uniqStrings(
      llmSynthesis?.positiveTiers || evidences.map((e) => e.inferredChannelTier),
    ) as ChannelTier[];

    const competitorExclusionKeywords = uniqStrings([
      ...(llmSynthesis?.competitorExclusionKeywords || []),
      ...existingIcp.channelTier.competitorExclusionKeywords,
      "china factory",
      "oem manufacturer china",
      "alibaba",
      "made-in-china",
      "globalsources",
      "freight forwarder",
      "amazon",
      "ebay",
      ...(detectedLanguages.includes("de") ? ["china hersteller", "spedition", "paketdienst"] : []),
    ]);

    const recommendedDmuRoles =
      llmSynthesis?.targetDmuRoles && llmSynthesis.targetDmuRoles.length > 0
        ? llmSynthesis.targetDmuRoles
        : buildDefaultDmuRolesForCountries(detectedCountries, detectedProducts);

    const tradeBlocs = new Set<IcpProfile["geoBloc"]["targetBlocs"][number]>();
    for (const c of detectedCountries) {
      const cc = c.toUpperCase();
      if (["DE", "AT", "CH"].includes(cc)) tradeBlocs.add("DACH");
      if (["DE", "AT", "FR", "NL", "IT", "ES", "PL", "BE", "SE"].includes(cc)) tradeBlocs.add("EU-27");
      if (cc === "UK" || cc === "GB") tradeBlocs.add("UK");
      if (["US", "CA", "MX"].includes(cc)) tradeBlocs.add("USMCA");
      if (["AE", "SA", "QA", "KW"].includes(cc)) tradeBlocs.add("GCC");
      if (["JP", "KR"].includes(cc)) tradeBlocs.add("JP-KR");
      if (["AU", "NZ"].includes(cc)) tradeBlocs.add("ANZ");
    }
    if (tradeBlocs.size === 0) tradeBlocs.add("EU-27");

    const now = new Date().toISOString();
    const proposedIcp = IcpProfileSchema.parse({
      ...existingIcp,
      name:
        llmSynthesis?.icpName ||
        `基于 ${evidences.map((e) => e.normalizedDomain).join(" / ")} 反推的 ICP 画像`,
      channelTier: {
        ...existingIcp.channelTier,
        positiveTiers: inferredTiers.length > 0 ? inferredTiers : existingIcp.channelTier.positiveTiers,
        blacklistedTiers:
          llmSynthesis?.blacklistedTiers && llmSynthesis.blacklistedTiers.length > 0
            ? llmSynthesis.blacklistedTiers
            : existingIcp.channelTier.blacklistedTiers,
        competitorExclusionKeywords,
        positiveBuyerKeywords: uniqStrings([
          ...(llmSynthesis?.positiveBuyerKeywords || []),
          ...detectedProducts.map((p) => `${p} distributor`),
          ...existingIcp.channelTier.positiveBuyerKeywords,
        ]).slice(0, 15),
      },
      geoBloc: {
        ...existingIcp.geoBloc,
        targetBlocs: Array.from(tradeBlocs),
        targetCountries: detectedCountries.length > 0 ? detectedCountries : ["DE", "US"],
        preferredLanguages: detectedLanguages.length > 0 ? detectedLanguages : ["en"],
      },
      hsAndSpec: {
        ...existingIcp.hsAndSpec,
        hsCodes: uniqStrings([...(llmSynthesis?.hsCodes || []), ...companyProfile.process.hsCodes]),
        productKeywords: detectedProducts.slice(0, 16),
        technicalSignals: uniqStrings([
          ...(llmSynthesis?.technicalSignals || []),
          ...detectedCerts,
          ...existingIcp.hsAndSpec.technicalSignals,
        ]).slice(0, 12),
        applicationScenarios: uniqStrings([
          ...(llmSynthesis?.applicationScenarios || []),
          ...existingIcp.hsAndSpec.applicationScenarios,
        ]).slice(0, 10),
      },
      complianceAndEsg: {
        ...existingIcp.complianceAndEsg,
        mandatoryCertifications: detectedCerts.slice(0, 10),
      },
      dmuAndSignals: {
        ...existingIcp.dmuAndSignals,
        targetDmuRoles: recommendedDmuRoles,
        highValueSignals: uniqStrings([
          ...(llmSynthesis?.highValueSignals || []),
          ...existingIcp.dmuAndSignals.highValueSignals,
        ]).slice(0, 10),
      },
      benchmarkUrls: uniqStrings([...request.urls, ...existingIcp.benchmarkUrls]).slice(0, 10),
      updatedAt: now,
    });

    const multiLangSearchQueries = generateMultiLangQueries(proposedIcp);
    proposedIcp.multiLangSearchQueries = multiLangSearchQueries;

    let appliedToIcp = false;
    if (request.apply) {
      await this.store.saveIcpProfile(proposedIcp);
      appliedToIcp = true;
    }

    const durationMs = Date.now() - startTime;
    const reasoningSummary =
      llmSynthesis?.reasoningSummary ||
      `已分析 ${evidences.length} 家标杆老客户（${evidences.map((e) => `${e.normalizedDomain}[${e.detectedCountry}/${e.inferredChannelTier}]`).join("、")}），反推出 ${detectedProducts.slice(0, 4).join(" / ") || "目标品类"} 的 8 维买家画像、${competitorExclusionKeywords.length} 条同行排除词及 ${recommendedDmuRoles.length} 类优先采购决策人（DMU）角色，全程耗时 ${(durationMs / 1000).toFixed(1)}s。`;

    pushTrace("done", `反推完成（耗时 ${(durationMs / 1000).toFixed(1)}s）`, "done");

    const result = ReverseIcpResultSchema.parse({
      runId,
      durationMs,
      mode,
      appliedToIcp,
      benchmarkEvidences: evidences,
      proposedIcp,
      competitorExclusionKeywords,
      recommendedDmuRoles,
      multiLangSearchQueries,
      reasoningSummary,
      traceSteps,
    });

    await this.store.saveReverseRun(runId, result);
    return result;
  }
}
