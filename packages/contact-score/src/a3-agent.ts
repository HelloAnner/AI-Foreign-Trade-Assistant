import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type } from "@mariozechner/pi-ai";
import {
  normalizeRootDomain,
  type ChannelTier,
  type DmuContact,
  type TradeBloc,
} from "@fta/shared";
import {
  appendJsonl,
  atomicWriteJson,
  type FileWorkspaceDb,
  type ProviderService,
  type SseEventBus,
  type ThreeTierCacheService,
} from "@fta/core";
import type { ResolvedLlmConfig } from "@fta/s0-playbook";
import {
  classifyMultilingualDmuTitle,
  getChannelDmuProfile,
  resolveCountryLanguage,
  resolveCountryTimezone,
} from "./dmu-dictionary.js";
import { defaultDnsMxResolver, EmailVerifierService } from "./email-verifier.js";
import { extractWebsiteLeads } from "./website-extractor.js";
import { OpenRegistryLookupService } from "./registry-adapters.js";
import { PublicDmuSearchAdapter, type PublicSearchFn } from "./public-search-adapter.js";
import {
  detectDomainEmailPattern,
  generatePatternCandidates,
  type SameDomainEmailSample,
} from "./pattern-engine.js";
import {
  resolveByokEnricherPlugin,
  type ContactEnricherPlugin,
} from "./enrichment-plugins.js";
import {
  evaluateAccountScoreAndIcebreaker,
  type NormalizedIcpRules,
  type NormalizedS0Weaponry,
} from "./scoring-icebreaker.js";
import {
  AgentRuntimeStatusSchema,
  AgentStepRecordSchema,
  EnrichedDmuContactSchema,
  type AccountScoringResult,
  type AgentLifecycleState,
  type DiscoveredPersonCandidate,
  type EmailVerifyResult,
  type EnrichedDmuContact,
  type EvidenceClaimInput,
  type RegistryLookupBundle,
  type ScoringWeights,
  type WebsiteExtractionResult,
  type WebsitePageInput,
} from "./schemas.js";

// ============================================================================
// Five-Section A3 System Prompt Builder (PDF #2 Sec 1.3)
// ============================================================================

export function buildA3SystemPrompt(params: {
  rootDomain: string;
  companyName: string;
  countryCode: string;
  channelTier: ChannelTier;
  extraDmuTitles?: string[];
}): string {
  const lang = resolveCountryLanguage(params.countryCode);
  const channelProfile = getChannelDmuProfile(params.channelTier);
  const localized = channelProfile.localizedTitles[lang] ?? [];
  const priorityTitles = Array.from(
    new Set([...localized, ...channelProfile.englishTitles, ...(params.extraDmuTitles ?? [])]),
  ).slice(0, 8);

  return [
    `# A3 · DMU 决策人挖掘与邮箱验活专家`,
    `你是 B2B 采购决策人（DMU）情报与邮箱验活专家。目标：为真买家 ${params.companyName} (${params.rootDomain}, ${params.countryCode}) 锁定握有供应商准入权的实名联系人并完成无发信验活。`,
    ``,
    `[渠道层级与优先头衔]`,
    `- 买方渠道层级: ${params.channelTier}（权重 ${channelProfile.weight}）`,
    `- 目标语种: ${lang}（严禁只用英语泛词搜非英语工业国，必须优先使用母语头衔）`,
    `- 优先头衔列表: ${priorityTitles.join(" / ")}`,
    ``,
    `[自主探索与早停策略]`,
    `1. 按 L1(已缓存法定/团队页) -> L2(EU VIES/GLEIF/INPI/UK CH 免费工商) -> L3(多语种公开采购头衔/LinkedIn 线索搜索) 递进。`,
    `2. 严禁凭空猜测邮箱！仅当捕获至少 1 个同域真实个人邮箱样本时，才允许调用 gen_pattern_emails 生成最多 3 个 L4 候选地址。`,
    `3. 所有候选邮箱 100% 必须通过 verify_email_g1_g3 验活；只要产出 >= 1 名高权重且置信分 >= 85 的绿标实名 DMU，立即调用 fs_write 收敛结束，不再额外消耗搜索配额。`,
    ``,
    `[防幻觉硬红线]`,
    `- 禁止编造任何姓名、职位或邮箱；每个 L1-L3 联系人必须附带原文 sourceUrl 与 rawExcerpt。`,
    `- 无效 MX、550 退信、一次性域、未实证猜测或纯前台 info@/sales@ 泛邮由底层 85/55 闸门标红拦截。`,
    ``,
    `[Zod 输出契约]`,
    `必须严格返回符合 DmuContactsFileSchema 的 JSON 对象，校验失败时按字段报错原地自修复 1 次。`,
  ].join("\n");
}

// ============================================================================
// Dual-Layer Runtime State Recorder (PDF #2 Sec 5.1)
// ============================================================================

class A3RuntimeStateTracker {
  private seq = 0;
  private readonly startedAt = Date.now();

  constructor(
    private readonly dataDir: string | undefined,
    private readonly runId: string | undefined,
    private readonly rootDomain: string,
    private readonly maxSteps = 8,
  ) {}

  async updateStatus(
    state: AgentLifecycleState,
    actionSummary: string,
    options?: {
      stepIndex?: number;
      currentTool?: string | null;
      tokensUsed?: number;
      costUsd?: number;
    },
  ): Promise<void> {
    if (!this.dataDir) return;
    const status = AgentRuntimeStatusSchema.parse({
      agentId: "A3",
      runId: this.runId ?? null,
      state,
      activeDomain: this.rootDomain,
      stepIndex: options?.stepIndex ?? this.seq,
      maxSteps: this.maxSteps,
      currentTool: options?.currentTool ?? null,
      actionSummary: actionSummary.slice(0, 160),
      elapsedMs: Date.now() - this.startedAt,
      tokensUsed: options?.tokensUsed ?? 0,
      costUsd: options?.costUsd ?? 0,
      updatedAt: new Date().toISOString(),
    });
    try {
      await atomicWriteJson(
        path.join(this.dataDir, "runtime", "agents", "A3", "status.json"),
        status,
      );
    } catch {
      // non-fatal observability write
    }
  }

  async appendStep(params: {
    state: AgentLifecycleState;
    thoughtSummary: string;
    toolName?: string | null;
    toolArgsBrief?: string | null;
    toolResultBrief?: string | null;
    writtenFiles?: string[];
    cacheHit?: boolean;
    durationMs?: number;
    packetOut?: { toAgent: string; label: string; count: number };
  }): Promise<void> {
    this.seq += 1;
    if (!this.dataDir || !this.runId) return;
    const record = AgentStepRecordSchema.parse({
      stepId: `a3_step_${this.seq}_${crypto.randomBytes(3).toString("hex")}`,
      seq: this.seq,
      agentId: "A3",
      state: params.state,
      domain: this.rootDomain,
      thoughtSummary: params.thoughtSummary.slice(0, 240),
      toolName: params.toolName ?? null,
      toolArgsBrief: params.toolArgsBrief ? params.toolArgsBrief.slice(0, 200) : null,
      toolResultBrief: params.toolResultBrief ? params.toolResultBrief.slice(0, 240) : null,
      packetOut: params.packetOut,
      writtenFiles: params.writtenFiles ?? [],
      cacheHit: params.cacheHit ?? false,
      durationMs: params.durationMs ?? 0,
      costUsd: 0,
      ts: new Date().toISOString(),
    });
    try {
      await appendJsonl(
        path.join(this.dataDir, "runs", this.runId, "agent-steps", "A3.jsonl"),
        record,
      );
    } catch {
      // non-fatal observability write
    }
  }
}

// ============================================================================
// A3 Mounted Pi-Agent Toolset (PDF #2 Table 2: 6 Orthogonal Tools)
// ============================================================================

export interface CreateA3ToolsDeps {
  dataDir: string;
  rootDomain: string;
  verifier: EmailVerifierService;
  registry: OpenRegistryLookupService;
  publicSearch: PublicDmuSearchAdapter;
  sameDomainSamples: SameDomainEmailSample[];
  onWriteContacts?: (contacts: EnrichedDmuContact[]) => Promise<void>;
}

/**
 * Exposes the exact 6 orthogonal Pi-Agent tools specified in PDF #2 Table 2 for A3:
 * `fs_read`, `registry_lookup`, `web_search`, `gen_pattern_emails`, `verify_email_g1_g3`, `fs_write`.
 */
export function createA3Tools(deps: CreateA3ToolsDeps): AgentTool<any>[] {
  const safeResolve = (relPath: string): string => {
    const root = path.resolve(deps.dataDir);
    const target = path.resolve(root, relPath);
    if (!target.startsWith(`${root}${path.sep}`) && target !== root) {
      throw new Error(`Path traversal blocked: ${relPath}`);
    }
    return target;
  };

  return [
    {
      name: "fs_read",
      label: "Read Workspace File",
      description: "Read a cached statutory/team page or company profile inside data/.",
      parameters: Type.Object({
        relativePath: Type.String({ description: "Path relative to data/, e.g. companies/<domain>/pages/impressum.md" }),
      }),
      execute: async (_id, rawArgs) => {
        const args = rawArgs as { relativePath: string };
        const full = safeResolve(args.relativePath);
        const content = await fs.readFile(full, "utf8");
        return {
          content: [{ type: "text", text: content.slice(0, 12000) }],
          details: { relativePath: args.relativePath, bytes: content.length },
        };
      },
    },
    {
      name: "registry_lookup",
      label: "Open Registry Lookup",
      description: "Query free official corporate registries (EU VIES, GLEIF, FR INPI Sirene, UK Companies House).",
      parameters: Type.Object({
        companyName: Type.String(),
        countryCode: Type.String(),
        vatNumber: Type.Optional(Type.String()),
        registrationId: Type.Optional(Type.String()),
      }),
      execute: async (_id, rawArgs) => {
        const args = rawArgs as {
          companyName: string;
          countryCode: string;
          vatNumber?: string;
          registrationId?: string;
        };
        const res = await deps.registry.lookup({
          rootDomain: deps.rootDomain,
          ...args,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(res) }],
          details: res,
        };
      },
    },
    {
      name: "web_search",
      label: "Localized DMU Public Search",
      description: "Run localized native-language public search for procurement/CEO/LinkedIn clues.",
      parameters: Type.Object({
        companyName: Type.String(),
        countryCode: Type.String(),
        channelTier: Type.Optional(Type.String()),
      }),
      execute: async (_id, rawArgs) => {
        const args = rawArgs as {
          companyName: string;
          countryCode: string;
          channelTier?: string;
        };
        const res = await deps.publicSearch.searchDmuClues({
          rootDomain: deps.rootDomain,
          companyName: args.companyName,
          countryCode: args.countryCode,
          channelTier: (args.channelTier as ChannelTier) || "regional_distributor",
        });
        return {
          content: [{ type: "text", text: JSON.stringify(res) }],
          details: res,
        };
      },
    },
    {
      name: "gen_pattern_emails",
      label: "Generate Controlled L4 Pattern Candidates",
      description: "Deterministically generate up to 3 L4 candidate emails ONLY if a verified same-domain personal sample exists.",
      parameters: Type.Object({
        fullName: Type.String(),
      }),
      execute: async (_id, rawArgs) => {
        const args = rawArgs as { fullName: string };
        const res = generatePatternCandidates({
          rootDomain: deps.rootDomain,
          fullName: args.fullName,
          sameDomainSamples: deps.sameDomainSamples,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(res) }],
          details: res,
        };
      },
    },
    {
      name: "verify_email_g1_g3",
      label: "Verify Email G1-G4",
      description: "Run no-send syntax + disposable + DNS MX/SPF/DMARC + optional Reacher SMTP & 85/55 confidence gate.",
      parameters: Type.Object({
        email: Type.String(),
        discoveryLevel: Type.Optional(Type.String()),
        isNamedPerson: Type.Optional(Type.Boolean()),
      }),
      execute: async (_id, rawArgs) => {
        const args = rawArgs as {
          email: string;
          discoveryLevel?: string;
          isNamedPerson?: boolean;
        };
        const res = await deps.verifier.verify({
          email: args.email,
          discoveryLevel: (args.discoveryLevel as any) || "L1_legal_page",
          hasVerifiedEvidence: true,
          isNamedPerson: args.isNamedPerson ?? true,
          byokVerified: false,
          skipCache: false,
          skipSmtp: false,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(res) }],
          details: res,
        };
      },
    },
    {
      name: "fs_write",
      label: "Persist DMU Output",
      description: "Signal convergence and persist verified DMU contacts to workspace.",
      parameters: Type.Object({
        summary: Type.String(),
      }),
      execute: async (_id, rawArgs) => {
        const args = rawArgs as { summary: string };
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true, summary: args.summary }) }],
          details: { ok: true },
        };
      },
    },
  ];
}

// ============================================================================
// End-to-End Contact Discovery, Verification, Scoring & Persistence Orchestrator
// ============================================================================

export interface ContactScoreOrchestratorOptions {
  dataDir?: string;
  db?: FileWorkspaceDb;
  cache?: ThreeTierCacheService;
  eventBus?: SseEventBus;
  providerService?: ProviderService;
  verifier?: EmailVerifierService;
  registryService?: OpenRegistryLookupService;
  publicSearchAdapter?: PublicDmuSearchAdapter;
  byokPlugin?: ContactEnricherPlugin | null;
  searchFn?: PublicSearchFn;
  llmConfig?: ResolvedLlmConfig | null;
  s0Override?: NormalizedS0Weaponry;
  icpOverride?: NormalizedIcpRules;
}

export interface DiscoverContactsInput {
  runId?: string;
  rootDomain: string;
  companyName: string;
  websiteUrl?: string;
  countryCode?: string;
  tradeBloc?: TradeBloc;
  channelTier?: ChannelTier;
  pages?: WebsitePageInput[];
  vatNumber?: string;
  registrationId?: string;
  extraDmuTitles?: string[];
  enableL2Registry?: boolean;
  enableL3PublicSearch?: boolean;
  enableL4PatternInference?: boolean;
  enableByokEnricher?: boolean;
  persistToDb?: boolean;
}

export interface DiscoverContactsResult {
  rootDomain: string;
  companyName: string;
  emailPattern?: string;
  l1Extraction: WebsiteExtractionResult;
  l2Registry?: RegistryLookupBundle;
  l3QueriesExecuted: string[];
  l4BlockedReason?: string;
  byokProviderUsed?: "hunter" | "apollo";
  earlyStopped: boolean;
  contacts: EnrichedDmuContact[];
  gateSummary: {
    total: number;
    greenAuto: number;
    yellowReview: number;
    redBlocked: number;
    noEmailClues: number;
  };
  systemPromptUsed: string;
}

export interface FullContactAndScoreInput extends DiscoverContactsInput {
  products?: string[];
  certifications?: string[];
  signals?: string[];
  estimatedAnnualVolumeUsd?: number;
  evidenceClaims?: EvidenceClaimInput[];
  overrideWeights?: ScoringWeights;
  icebreakerLanguage?: "zh" | "en" | "de";
  useLlmIcebreaker?: boolean;
}

export interface FullContactAndScoreResult {
  discovery: DiscoverContactsResult;
  scoring: AccountScoringResult;
}

export class ContactScoreEngine {
  private readonly dataDir?: string;
  private readonly db?: FileWorkspaceDb;
  private readonly cache?: ThreeTierCacheService;
  private readonly eventBus?: SseEventBus;
  private readonly providerService?: ProviderService;
  private readonly verifier: EmailVerifierService;
  private readonly registryService: OpenRegistryLookupService;
  private readonly publicSearchAdapter: PublicDmuSearchAdapter;
  private readonly explicitByokPlugin?: ContactEnricherPlugin | null;
  private readonly llmConfig?: ResolvedLlmConfig | null;
  private readonly s0Override?: NormalizedS0Weaponry;
  private readonly icpOverride?: NormalizedIcpRules;

  constructor(options: ContactScoreOrchestratorOptions = {}) {
    this.dataDir = options.dataDir ?? options.db?.dataDir;
    this.db = options.db;
    this.cache = options.cache;
    this.eventBus = options.eventBus;
    this.providerService = options.providerService;
    this.verifier = options.verifier ?? new EmailVerifierService({ cache: options.cache });
    this.registryService =
      options.registryService ?? new OpenRegistryLookupService({ cache: options.cache });
    this.publicSearchAdapter =
      options.publicSearchAdapter ??
      new PublicDmuSearchAdapter({
        cache: options.cache,
        searchFn: options.searchFn,
      });
    this.explicitByokPlugin = options.byokPlugin;
    this.llmConfig = options.llmConfig;
    this.s0Override = options.s0Override;
    this.icpOverride = options.icpOverride;
  }

  /**
   * Loads cached company pages from data/companies/<root_domain>/pages/*.md if pages were not provided inline.
   */
  private async loadCachedCompanyPages(rootDomain: string): Promise<WebsitePageInput[]> {
    if (!this.dataDir) return [];
    const pagesDir = path.join(this.dataDir, "companies", rootDomain, "pages");
    try {
      const files = (await fs.readdir(pagesDir)).filter((f) => f.endsWith(".md"));
      const pages: WebsitePageInput[] = [];
      for (const file of files) {
        const content = await fs.readFile(path.join(pagesDir, file), "utf8");
        const slug = file.replace(/\.md$/, "");
        const inferredPath = slug === "index" || slug === "home" ? "" : `/${slug.replace(/_/g, "/")}`;
        pages.push({
          url: `https://${rootDomain}${inferredPath}`,
          slug,
          content,
        });
      }
      return pages;
    } catch {
      return [];
    }
  }

  /**
   * Runs A3 L1-L4 DMU Discovery + optional Hunter/Apollo BYOK + G1-G4 Email Verification.
   */
  async discoverAndVerifyContacts(input: DiscoverContactsInput): Promise<DiscoverContactsResult> {
    const rootDomain = normalizeRootDomain(input.rootDomain);
    if (!rootDomain) {
      throw new Error(`Invalid root domain: ${input.rootDomain}`);
    }

    const countryCode = (input.countryCode ?? "DE").toUpperCase();
    const channelTier: ChannelTier = input.channelTier ?? "regional_distributor";
    const language = resolveCountryLanguage(countryCode);
    const timezone = resolveCountryTimezone(countryCode);

    const tracker = new A3RuntimeStateTracker(this.dataDir, input.runId, rootDomain, 8);
    const systemPromptUsed = buildA3SystemPrompt({
      rootDomain,
      companyName: input.companyName,
      countryCode,
      channelTier,
      extraDmuTitles: input.extraDmuTitles,
    });

    await tracker.updateStatus("thinking", `L1 扫描 ${rootDomain} 官网/Impressum/团队页关键人`, {
      stepIndex: 1,
    });

    // Load pages (inline or cached workspace pages)
    const pages =
      input.pages && input.pages.length > 0
        ? input.pages
        : await this.loadCachedCompanyPages(rootDomain);

    // ---- Step L1: Website Public Emails & Impressum / Team Page Key Persons ----
    const tL1 = Date.now();
    const l1Extraction = extractWebsiteLeads({ rootDomain, pages, countryCode });
    await tracker.appendStep({
      state: "calling_tool",
      thoughtSummary: `L1 解析 ${pages.length} 个官网页面，发现 ${l1Extraction.persons.length} 名候选与 ${l1Extraction.emails.length} 个邮箱`,
      toolName: "fs_read",
      toolArgsBrief: `pages=${pages.length}, domain=${rootDomain}`,
      toolResultBrief: `persons=${l1Extraction.persons.length}, emails=${l1Extraction.emails.length}, vat=${l1Extraction.vatNumber ?? "none"}`,
      durationMs: Date.now() - tL1,
    });

    const candidates: DiscoveredPersonCandidate[] = [...l1Extraction.persons];

    // Collect verified same-domain personal email samples for L4 pattern guard
    const sameDomainSamples: SameDomainEmailSample[] = [];
    for (const e of l1Extraction.emails) {
      if (e.sameDomain && e.roleKind === "personal") {
        const owner = l1Extraction.persons.find((p) => p.email?.toLowerCase() === e.email);
        sameDomainSamples.push({
          email: e.email,
          sourceUrl: e.sourceUrl,
          ownerFullName: owner?.fullName,
        });
      }
    }

    // ---- Step L2: Free Open Corporate Registry Lookup ----
    let l2Registry: RegistryLookupBundle | undefined;
    if (input.enableL2Registry !== false) {
      await tracker.updateStatus("calling_tool", `L2 核验工商库 (EU VIES / GLEIF / INPI)`, {
        stepIndex: 2,
        currentTool: "registry_lookup",
      });
      const tL2 = Date.now();
      l2Registry = await this.registryService.lookup({
        rootDomain,
        companyName: l1Extraction.legalName ?? input.companyName,
        countryCode,
        vatNumber: input.vatNumber ?? l1Extraction.vatNumber,
        registrationId: input.registrationId ?? l1Extraction.registrationId,
      });
      for (const officer of l2Registry.officers) {
        candidates.push({
          fullName: officer.fullName,
          title: officer.title,
          discoveryLevel: "L2_official_registry",
          evidence: {
            sourceUrl: officer.sourceUrl,
            rawExcerpt: officer.rawExcerpt,
            verifiedInSource: true,
          },
          language,
        });
      }
      await tracker.appendStep({
        state: "calling_tool",
        thoughtSummary: `L2 工商查询完成 (${l2Registry.sourcesQueried.join(",") || "none"})`,
        toolName: "registry_lookup",
        toolArgsBrief: `${input.companyName} (${countryCode})`,
        toolResultBrief: `verified=${l2Registry.verification.verified}, officers=${l2Registry.officers.length}`,
        cacheHit: l2Registry.cacheHit,
        durationMs: Date.now() - tL2,
      });
    }

    // Preliminary verify L1/L2 emails to check early-stop condition (>=1 green_auto high-weight named DMU)
    const verifyCache = new Map<string, EmailVerifyResult>();
    const verifyCandidateEmail = async (c: DiscoveredPersonCandidate): Promise<EmailVerifyResult | undefined> => {
      if (!c.email) return undefined;
      const key = `${c.email.toLowerCase()}|${c.discoveryLevel}|${c.byokEmailStatus ?? ""}`;
      const existing = verifyCache.get(key);
      if (existing) return existing;
      const isNamed = !/^(Procurement Desk|Company Inbox)\s*\(/i.test(c.fullName);
      const res = await this.verifier.verify({
        email: c.email,
        discoveryLevel: c.discoveryLevel,
        hasVerifiedEvidence: c.evidence.verifiedInSource,
        isNamedPerson: isNamed,
        byokVerified: Boolean(c.byokSource),
        byokStatus: c.byokEmailStatus,
        skipCache: false,
        skipSmtp: false,
      });
      verifyCache.set(key, res);
      return res;
    };

    const hasGreenNamedDmu = async (): Promise<boolean> => {
      for (const c of candidates) {
        const isNamed = !/^(Procurement Desk|Company Inbox)\s*\(/i.test(c.fullName);
        if (!isNamed || !c.email) continue;
        const role = classifyMultilingualDmuTitle(c.title, channelTier, false);
        if (role.roleWeight < 0.75) continue;
        const verif = await verifyCandidateEmail(c);
        if (verif && verif.gateDecision === "auto_send") {
          return true;
        }
      }
      return false;
    };

    let earlyStopped = await hasGreenNamedDmu();
    let l3QueriesExecuted: string[] = [];

    // ---- Step L3: Localized Public Search for Procurement / CEO / LinkedIn Clues ----
    if (!earlyStopped && input.enableL3PublicSearch !== false) {
      await tracker.updateStatus("calling_tool", `L3 本地语种公开检索采购/CEO 与 LinkedIn 线索`, {
        stepIndex: 3,
        currentTool: "web_search",
      });
      const tL3 = Date.now();
      const l3Out = await this.publicSearchAdapter.searchDmuClues({
        rootDomain,
        companyName: input.companyName,
        countryCode,
        channelTier,
        extraDmuTitles: input.extraDmuTitles,
      });
      l3QueriesExecuted = l3Out.queriesExecuted;
      candidates.push(...l3Out.candidates);
      await tracker.appendStep({
        state: "calling_tool",
        thoughtSummary: `L3 公开检索返回 ${l3Out.candidates.length} 条实证 DMU/LinkedIn 线索`,
        toolName: "web_search",
        toolArgsBrief: l3QueriesExecuted[0] ?? input.companyName,
        toolResultBrief: `candidates=${l3Out.candidates.length}, providers=${l3Out.providersUsed.join(",") || "none"}`,
        cacheHit: l3Out.cacheHits > 0,
        durationMs: Date.now() - tL3,
      });
    }

    // ---- Optional BYOK Plugin Slot (Hunter.io / Apollo.io) ----
    let byokProviderUsed: "hunter" | "apollo" | undefined;
    let byokPattern: string | undefined;
    if (!earlyStopped && input.enableByokEnricher !== false) {
      const plugin =
        this.explicitByokPlugin !== undefined
          ? this.explicitByokPlugin
          : await resolveByokEnricherPlugin({ providerService: this.providerService });
      if (plugin && plugin.isConfigured()) {
        await tracker.updateStatus("calling_tool", `调用 BYOK 插件 (${plugin.displayName}) 富化决策人`, {
          stepIndex: 4,
          currentTool: `byok_${plugin.kind}`,
        });
        const channelProfile = getChannelDmuProfile(channelTier);
        const byokOut = await plugin.enrichDomain({
          rootDomain,
          companyName: input.companyName,
          targetTitles: channelProfile.englishTitles,
          limit: 5,
        });
        byokProviderUsed = plugin.kind;
        byokPattern = byokOut.pattern;
        for (const bc of byokOut.candidates) {
          candidates.push(bc);
          if (bc.email) {
            const d = normalizeRootDomain(bc.email);
            if (d === rootDomain) {
              sameDomainSamples.push({
                email: bc.email,
                sourceUrl: bc.evidence.sourceUrl,
                ownerFullName: bc.fullName,
              });
            }
          }
        }
        earlyStopped = await hasGreenNamedDmu();
      }
    }

    // ---- Step L4: Strictly Controlled Same-Domain Pattern Inference ----
    let l4BlockedReason: string | undefined;
    const detectedPattern = detectDomainEmailPattern(rootDomain, sameDomainSamples);

    if (input.enableL4PatternInference !== false) {
      const namedWithoutEmail = candidates.filter(
        (c) => !c.email && !/^(Procurement Desk|Company Inbox)\s*\(/i.test(c.fullName),
      );
      if (namedWithoutEmail.length > 0) {
        await tracker.updateStatus("calling_tool", `L4 受控同域命名格式推断 (严格要求同域真实样本)`, {
          stepIndex: 5,
          currentTool: "gen_pattern_emails",
        });
        for (const person of namedWithoutEmail.slice(0, 4)) {
          const gen = generatePatternCandidates({
            rootDomain,
            fullName: person.fullName,
            sameDomainSamples,
            maxCandidates: 2,
          });
          if (gen.blockedReason) {
            l4BlockedReason = gen.blockedReason;
            break;
          }
          for (const cand of gen.candidates) {
            candidates.push({
              fullName: person.fullName,
              title: person.title,
              department: person.department,
              email: cand.email,
              linkedinUrl: person.linkedinUrl,
              discoveryLevel: "L4_pattern_inferred",
              evidence: {
                sourceUrl: person.evidence.sourceUrl,
                rawExcerpt: person.evidence.rawExcerpt,
                verifiedInSource: person.evidence.verifiedInSource,
                patternSampleEmail: cand.patternSampleEmail,
                patternSampleSourceUrl: cand.patternSampleSourceUrl,
              },
              language: person.language,
            });
          }
        }
      }
    }

    // ---- Step G1-G4: Verify 100% of candidate emails & merge deduplicated DMU records ----
    await tracker.updateStatus("calling_tool", `G1-G4 全量无发信验活并执行 85/55 放行闸门`, {
      stepIndex: 6,
      currentTool: "verify_email_g1_g3",
    });

    const now = new Date().toISOString();
    const enrichedMap = new Map<string, EnrichedDmuContact>();

    // Lazy domain-level G2 MX/SPF/DMARC probe for contacts without published email or contact-form-only enterprises
    let domainMxPromise: Promise<Awaited<ReturnType<typeof defaultDnsMxResolver>>> | null = null;
    const getDomainMx = () => {
      if (!domainMxPromise) {
        domainMxPromise = defaultDnsMxResolver(rootDomain).catch(() => ({
          mxOk: false,
          mxHosts: [],
          hasSpf: false,
          hasDmarc: false,
        }));
      }
      return domainMxPromise;
    };

    const buildDomainMxVerification = async (): Promise<EmailVerifyResult> => {
      const dnsRes = await getDomainMx();
      return {
        email: "",
        emailNormalized: "",
        domain: rootDomain,
        discoveryLevel: "L1_legal_page",
        g1SyntaxOk: false,
        isDisposable: false,
        roleKind: "generic_role",
        isRoleBased: true,
        g2MxOk: dnsRes.mxOk,
        mxHosts: dnsRes.mxHosts,
        hasSpf: dnsRes.hasSpf,
        hasDmarc: dnsRes.hasDmarc,
        mxCacheHit: false,
        g3SmtpChecked: false,
        smtpStatus: "skipped",
        smtpDeliverable: "skipped",
        isCatchAll: false,
        byokVerified: false,
        confidenceScore: 0,
        gateDecision: "hard_blocked",
        releaseGate: "red_blocked",
        breakdown: {
          baseLayerScore: 0,
          smtpDelta: 0,
          catchAllPenalty: 0,
          rolePenalty: 0,
          byokBonus: 0,
          shortCircuited: true,
          shortCircuitReason: dnsRes.mxOk
            ? `官网采用表单/未公开个人邮箱，已完成域名 G2 MX/SPF/DMARC 验活（MX=${dnsRes.mxHosts[0] ?? "valid"}），禁止盲发`
            : "未公开邮箱且无有效 MX 记录，禁止发信",
          formulaSummary: "Domain G2 MX probe only (no published email -> hard_blocked)",
        },
        blockReasons: ["未公开直达邮箱（已标注域名 MX 验活状态，建议通过官网联系页或补齐 L3 DMU）"],
        verifiedAt: now,
      };
    };

    for (const c of candidates) {
      const verification = c.email
        ? await verifyCandidateEmail(c)
        : pages.length > 0
          ? await buildDomainMxVerification()
          : undefined;
      const isGenericInbox =
        verification?.roleKind === "generic_role" ||
        /^Company Inbox\s*\(/i.test(c.fullName);
      const roleInfo = classifyMultilingualDmuTitle(c.title, channelTier, isGenericInbox);

      const dedupeKey = c.email
        ? `email:${c.email.toLowerCase()}`
        : `person:${c.fullName.toLowerCase()}`;

      const enriched = EnrichedDmuContactSchema.parse({
        id: `dmu_${crypto.createHash("sha1").update(`${rootDomain}:${dedupeKey}`).digest("hex").slice(0, 12)}`,
        rootDomain,
        fullName: c.fullName,
        title: c.title,
        department: c.department,
        normalizedRole: roleInfo.normalizedRole,
        dmuPriority: roleInfo.dmuPriority,
        roleWeight: roleInfo.roleWeight,
        dmuScore: roleInfo.dmuScore,
        email: c.email,
        emailNormalized: c.email?.toLowerCase(),
        phone: c.phone,
        whatsapp: c.whatsapp,
        linkedinUrl: c.linkedinUrl,
        discoveryLevel: c.discoveryLevel,
        evidence: c.evidence,
        verification,
        byokSource: c.byokSource,
        language: c.language || language,
        timezone,
        createdAt: now,
        updatedAt: now,
      });

      const prev = enrichedMap.get(dedupeKey);
      if (!prev) {
        enrichedMap.set(dedupeKey, enriched);
      } else {
        // Keep higher confidence / stronger discovery layer & merge linkedin
        const prevConf = prev.verification?.confidenceScore ?? 0;
        const nextConf = enriched.verification?.confidenceScore ?? 0;
        if (nextConf > prevConf || (!prev.linkedinUrl && enriched.linkedinUrl)) {
          enrichedMap.set(dedupeKey, {
            ...prev,
            ...enriched,
            linkedinUrl: enriched.linkedinUrl ?? prev.linkedinUrl,
            title: enriched.title || prev.title,
          });
        }
      }
    }

    // If website uses contact forms only (0 plain emails & 0 named persons extracted), record honest Domain G2 MX verification
    if (enrichedMap.size === 0 && pages.length > 0) {
      const contactPage =
        pages.find((p) => /contact|kontakt|impressum|legal/i.test(`${p.slug} ${p.url}`)) ?? pages[0]!;
      const domainVerification = await buildDomainMxVerification();
      const roleInfo = classifyMultilingualDmuTitle("Corporate Contact Portal", channelTier, true);
      enrichedMap.set(`portal:${rootDomain}`, EnrichedDmuContactSchema.parse({
        id: `dmu_${crypto.createHash("sha1").update(`${rootDomain}:portal`).digest("hex").slice(0, 12)}`,
        rootDomain,
        fullName: `Corporate Contact Portal (${rootDomain})`,
        title: "Official Web Contact / Impressum Portal",
        normalizedRole: roleInfo.normalizedRole,
        dmuPriority: roleInfo.dmuPriority,
        roleWeight: roleInfo.roleWeight,
        dmuScore: roleInfo.dmuScore,
        discoveryLevel: "L1_legal_page",
        evidence: {
          sourceUrl: contactPage.url,
          rawExcerpt: `官网未公开明文邮箱（表单联系），已完成 G2 域名 MX(${domainVerification.g2MxOk ? domainVerification.mxHosts[0] ?? "OK" : "NONE"})/SPF(${domainVerification.hasSpf})/DMARC(${domainVerification.hasDmarc}) 验活`,
          verifiedInSource: true,
        },
        verification: domainVerification,
        language,
        timezone,
        createdAt: now,
        updatedAt: now,
      }));
    }

    // If a person has BOTH an email-less entry and an email entry (e.g. from L4), drop the redundant email-less duplicate
    const namesWithEmail = new Set(
      Array.from(enrichedMap.values())
        .filter((c) => Boolean(c.email))
        .map((c) => c.fullName.toLowerCase()),
    );
    const contacts = Array.from(enrichedMap.values())
      .filter((c) => Boolean(c.email) || !namesWithEmail.has(c.fullName.toLowerCase()))
      .sort((a, b) => {
        const scoreA = (a.verification?.confidenceScore ?? 30) * 0.6 + a.roleWeight * 40;
        const scoreB = (b.verification?.confidenceScore ?? 30) * 0.6 + b.roleWeight * 40;
        return scoreB - scoreA;
      });

    const gateSummary = {
      total: contacts.length,
      greenAuto: contacts.filter((c) => c.verification?.gateDecision === "auto_send").length,
      yellowReview: contacts.filter((c) => c.verification?.gateDecision === "manual_review").length,
      redBlocked: contacts.filter((c) => c.verification?.gateDecision === "hard_blocked").length,
      noEmailClues: contacts.filter((c) => !c.email).length,
    };

    const emailPattern = detectedPattern?.template ?? byokPattern;

    // ---- Persist to FileWorkspaceDb & Emit SSE ----
    if (this.db && input.persistToDb !== false) {
      const writtenFiles: string[] = [`companies/${rootDomain}/dmu-contacts.json`];

      // Ensure account skeleton exists with registry verification
      await this.db.upsertAccount({
        rootDomain,
        companyName: input.companyName,
        legalName: l2Registry?.legalName ?? l1Extraction.legalName,
        websiteUrl: input.websiteUrl ?? `https://${rootDomain}`,
        countryCode,
        tradeBloc: input.tradeBloc,
        channelTier,
        preferredLanguage: language,
        timezone,
        registryVerification: l2Registry?.verification,
      });

      for (const c of contacts) {
        const ev = await this.db.addEvidence(rootDomain, {
          kind: c.discoveryLevel === "L2_official_registry" ? "registry_record" : "impressum_legal",
          sourceUrl: c.evidence.sourceUrl,
          title: `DMU (${c.discoveryLevel}): ${c.fullName}`,
          excerpt: c.evidence.rawExcerpt,
          matchedDimensions: ["dmuReachability"],
          capturedByAgent: "A3",
        });

        const dbContact: Partial<DmuContact> & { fullName: string } = {
          id: c.id,
          fullName: c.fullName,
          title: c.title,
          department: c.department,
          normalizedRole: c.normalizedRole,
          dmuPriority: c.dmuPriority,
          dmuScore: c.dmuScore,
          email: c.email,
          emailNormalized: c.emailNormalized,
          phone: c.phone,
          whatsapp: c.whatsapp,
          linkedinUrl: c.linkedinUrl,
          discoveryLevel: c.discoveryLevel,
          evidenceRefs: [ev.id],
          language: c.language,
          timezone: c.timezone,
          notes: c.evidence.patternSampleEmail
            ? `L4 pattern inferred from sample ${c.evidence.patternSampleEmail} (${c.evidence.patternSampleSourceUrl ?? ""})`
            : c.byokSource
              ? `Enriched via BYOK ${c.byokSource}`
              : undefined,
          verification: c.verification
            ? {
                g1SyntaxOk: c.verification.g1SyntaxOk,
                isDisposable: c.verification.isDisposable,
                isRoleBased: c.verification.isRoleBased,
                g2MxOk: c.verification.g2MxOk,
                mxHosts: c.verification.mxHosts,
                hasSpf: c.verification.hasSpf,
                hasDmarc: c.verification.hasDmarc,
                g3SmtpChecked: c.verification.g3SmtpChecked,
                smtpDeliverable: c.verification.smtpDeliverable,
                isCatchAll: c.verification.isCatchAll,
                reacherRawStatus: c.verification.reacherRawStatus,
                confidenceScore: c.verification.confidenceScore,
                gateDecision: c.verification.gateDecision,
                verifiedAt: c.verification.verifiedAt,
              }
            : undefined,
        };

        await this.db.upsertDmuContact(rootDomain, dbContact, emailPattern);
      }

      const topDmu = contacts[0];
      this.eventBus?.publish({
        type: "dmu.verified",
        topic: "companies",
        taskId: input.runId,
        rootDomain,
        agentId: "A3",
        data: {
          domain: rootDomain,
          totalContacts: contacts.length,
          gateSummary,
          topDmu: topDmu
            ? {
                fullName: topDmu.fullName,
                title: topDmu.title,
                email: topDmu.email,
                confidence: topDmu.verification?.confidenceScore ?? 0,
                releaseGate: topDmu.verification?.releaseGate ?? "yellow_review",
                discoveryLevel: topDmu.discoveryLevel,
              }
            : null,
        },
      });

      await tracker.appendStep({
        state: "completed",
        thoughtSummary: `A3 落盘 ${contacts.length} 名联系人（绿标 ${gateSummary.greenAuto} / 黄标 ${gateSummary.yellowReview} / 红标 ${gateSummary.redBlocked}）`,
        toolName: "fs_write",
        toolResultBrief: JSON.stringify(gateSummary),
        writtenFiles,
        packetOut: {
          toAgent: "customer_db",
          label: `DMU ×${contacts.length} (绿标 ${gateSummary.greenAuto})`,
          count: contacts.length,
        },
      });
    }

    await tracker.updateStatus(
      "completed",
      `完成 ${rootDomain}：${gateSummary.greenAuto} 绿标 / ${gateSummary.yellowReview} 黄标 / ${gateSummary.redBlocked} 红标拦截`,
      { stepIndex: 7, currentTool: null },
    );

    return {
      rootDomain,
      companyName: input.companyName,
      emailPattern,
      l1Extraction,
      l2Registry,
      l3QueriesExecuted,
      l4BlockedReason,
      byokProviderUsed,
      earlyStopped,
      contacts,
      gateSummary,
      systemPromptUsed,
    };
  }

  /**
   * Runs A3 DMU Discovery + Verification + Transparent 4-Dim A/B/C/D Scoring + 1-Sentence Icebreaker,
   * then updates `data/companies/<root_domain>/profile.json` and emits `account.updated`.
   */
  async runContactAndScorePipeline(
    input: FullContactAndScoreInput,
  ): Promise<FullContactAndScoreResult> {
    const discovery = await this.discoverAndVerifyContacts(input);
    const rootDomain = discovery.rootDomain;
    const pages =
      input.pages && input.pages.length > 0
        ? input.pages
        : await this.loadCachedCompanyPages(rootDomain);

    const scoring = await evaluateAccountScoreAndIcebreaker({
      input: {
        rootDomain,
        companyName: input.companyName,
        countryCode: (input.countryCode ?? "DE").toUpperCase(),
        tradeBloc: input.tradeBloc,
        channelTier: input.channelTier ?? "regional_distributor",
        pages,
        products: input.products ?? [],
        certifications: input.certifications ?? [],
        signals: input.signals ?? [],
        estimatedAnnualVolumeUsd: input.estimatedAnnualVolumeUsd,
        dmuContacts: discovery.contacts,
        evidenceClaims: input.evidenceClaims ?? [],
        overrideWeights: input.overrideWeights,
        icebreakerLanguage: input.icebreakerLanguage ?? "zh",
        useLlmIcebreaker: input.useLlmIcebreaker ?? false,
      },
      dataDir: this.dataDir,
      s0Override: this.s0Override,
      icpOverride: this.icpOverride,
      llmConfig: this.llmConfig,
    });

    if (this.db && input.persistToDb !== false) {
      await this.db.upsertAccount({
        rootDomain,
        companyName: input.companyName,
        websiteUrl: input.websiteUrl ?? `https://${rootDomain}`,
        countryCode: (input.countryCode ?? "DE").toUpperCase(),
        tradeBloc: input.tradeBloc,
        channelTier: input.channelTier ?? "regional_distributor",
        grade: scoring.grade,
        status: scoring.knockedOut ? "disqualified" : "qualified",
        disqualifyReason: scoring.knockedOut ? scoring.knockoutReasons.join("; ") : undefined,
        score: {
          total: scoring.totalScore,
          categoryFit: scoring.breakdown.categoryFit.raw,
          oemPotential: scoring.breakdown.oemPotential.raw,
          volumeFit: scoring.breakdown.volumeFit.raw,
          dmuReachability: scoring.breakdown.dmuReachability.raw,
        },
        icebreakerReason: scoring.icebreaker.icebreakerLine,
        productCategories: input.products ?? [],
        certifications: input.certifications ?? [],
      });

      this.eventBus?.publish({
        type: "account.updated",
        topic: "companies",
        taskId: input.runId,
        rootDomain,
        agentId: "A3",
        data: {
          domain: rootDomain,
          companyName: input.companyName,
          grade: scoring.grade,
          totalScore: scoring.totalScore,
          icebreakerLine: scoring.icebreaker.icebreakerLine,
          dmuCount: discovery.contacts.length,
          greenAutoCount: discovery.gateSummary.greenAuto,
        },
      });
    }

    return { discovery, scoring };
  }
}
