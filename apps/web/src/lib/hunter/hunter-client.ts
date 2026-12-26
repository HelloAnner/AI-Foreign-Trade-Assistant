import type {
  AgentId,
  AgentPacketEvent,
  AgentRuntimeStatus,
  AgentStepRecord,
  EliminatedDomainItem,
  FunnelStats,
  HunterRunConfig,
  HunterSseEnvelope,
  QualifiedBuyerCard,
  RunSessionSnapshot,
  StreamLogEntry,
} from "./types";
import {
  BENCHMARK_ELIMINATED_DOMAINS,
  BENCHMARK_QUALIFIED_BUYERS,
  createInitialAgentStatuses,
} from "./demo-scenarios";

/* ==========================================================================
   Hunter Client & Dual-Mode SSE Stream Orchestrator
   - Primary: Speaks canonical WDWNFAXK REST + SSE endpoints:
     POST /api/hunter/runs
     GET  /api/hunter/runs/[runId]/stream (with Last-Event-ID / afterSeq)
     POST /api/hunter/runs/[runId]/{pause|resume|cancel}
   - Fallback / Demo Recording Mode: Runs deterministic in-browser 12-event
     SSE stream engine with checkpoint pause/resume, speed multiplier (1x/2x),
     and sessionStorage lossless refresh replay.
   - Real D1 Backend Sync: Persists exported/routed buyers to /api/companies
     and false-positive/negative feedback rules to /api/s0/icp/feedback.
   ========================================================================== */

const SESSION_STORAGE_KEY = "tradepilot.hunter.session.v1";

export function createEmptyFunnel(config: HunterRunConfig): FunnelStats {
  return {
    targetCount: config.targetCount,
    scanned: 0,
    cacheHits: 0,
    deadKilled: 0,
    peersCut: 0,
    retailOrDirectoryCut: 0,
    escalatedTinyAgent: 0,
    qualifiedA: 0,
    qualifiedB: 0,
    dmuGreenCount: 0,
    dmuYellowCount: 0,
    spentUsd: 0,
    budgetUsd: config.budgetUsd,
    cacheSavedPct: 0,
    elapsedSec: 0,
  };
}

export function createInitialSnapshot(config: HunterRunConfig): RunSessionSnapshot {
  return {
    runId: "",
    status: "idle",
    lastSeq: 0,
    config,
    funnel: createEmptyFunnel(config),
    agents: createInitialAgentStatuses(null),
    agentSteps: {
      A1: [],
      A2: [],
      A3: [],
      A4: [],
      A5: [],
      A6: [],
    },
    packets: [],
    streamLogs: [],
    eliminated: [],
    buyers: [],
    budgetAlert: null,
    startedAt: null,
    completedAt: null,
    modeUsed: "live_demo",
  };
}

export function loadPersistedHunterSession(): RunSessionSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RunSessionSnapshot;
    if (!parsed || typeof parsed !== "object" || !parsed.funnel) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function savePersistedHunterSession(snapshot: RunSessionSnapshot): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // ignore quota errors
  }
}

/* ==========================================================================
   Pure State Reducer for the 12 Canonical SSE Events (WDWNFAXK Table 7)
   Shared identically by both Real Backend SSE and Built-in Live Demo Stream!
   ========================================================================== */

const BACKEND_CHANNEL_TIER_MAP: Record<
  string,
  { tier: QualifiedBuyerCard["channelTier"]; label: string }
> = {
  brand_owner: { tier: "brand_owner", label: "工业品牌商" },
  private_label_oem: { tier: "oem_private_label", label: "贴牌 / OEM 品牌" },
  importer: { tier: "distributor", label: "工业进口商" },
  regional_distributor: { tier: "distributor", label: "区域分销商" },
  wholesaler_stockist: { tier: "wholesaler", label: "工业批发库存商" },
  tier1_2_oem: { tier: "tier1_mfg", label: "Tier-1/2 装备整机厂" },
  epc_contractor: { tier: "epc", label: "EPC / 工程总包商" },
};

function normalizeBackendBuyerPayload(
  p: Record<string, unknown>,
  ts: string,
  config: HunterRunConfig
): QualifiedBuyerCard | undefined {
  const domain = typeof p.domain === "string" ? p.domain : "";
  if (!domain) return undefined;
  const rawChannel = String(p.channelTier ?? "regional_distributor");
  const mappedChannel = BACKEND_CHANNEL_TIER_MAP[rawChannel] ?? {
    tier: "distributor" as const,
    label: "工业采购商",
  };
  const rawScores = (p.scores as Record<string, unknown> | undefined) ?? {};
  const total = Number(rawScores.total ?? p.totalScore ?? 70);
  const rawClaims = Array.isArray(p.evidenceClaims) ? p.evidenceClaims : [];
  const evidenceClaims = rawClaims.map((c, idx) => {
    const obj = (c ?? {}) as Record<string, unknown>;
    return {
      id: `ev-${domain}-${idx + 1}`,
      field: (obj.field as QualifiedBuyerCard["evidenceClaims"][number]["field"]) ?? "product_fit",
      claim: String(obj.claim ?? "官网实证"),
      sourceUrl: String(obj.sourceUrl ?? `https://${domain}`),
      cachedPagePath: String(obj.cachedPagePath ?? `companies/${domain}/pages/home.md`),
      rawExcerpt: String(obj.rawExcerpt ?? ""),
      verifiedInCache: Boolean(obj.verifiedInCache ?? true),
    };
  });
  const rawFetchMode = String(p.fetchMode ?? "local_http_only");
  const fetchMode: QualifiedBuyerCard["fetchMode"] =
    rawFetchMode === "escalated_tiny_agent"
      ? "escalated_tiny_agent"
      : rawFetchMode === "cloud_fetch_fallback"
        ? "tiny_fetch_only"
        : "http_3page_free";

  return {
    domain,
    companyName: String(p.companyName ?? domain),
    legalName: typeof p.legalName === "string" ? p.legalName : undefined,
    countryCode: String(p.countryCode ?? config.targetCountry),
    tradeBloc: config.targetBloc,
    websiteUrl: `https://${domain}`,
    channelTier: mappedChannel.tier,
    channelTierLabel: mappedChannel.label,
    tier: p.tier === "A" ? "A" : "B",
    scores: {
      categoryFit: Number(rawScores.categoryFit ?? total),
      oemPotential: Number(rawScores.oemPotential ?? total),
      volumeSignal: Number(rawScores.volumeSignal ?? total),
      dmuReachability: Number(rawScores.dmuReachability ?? 60),
      total,
    },
    scaleLabel: String(p.scaleLabel ?? "B2B 工业实体采购商"),
    shippingMode: "FCL 20GP",
    oemSignals: Array.isArray(p.oemSignals) ? (p.oemSignals as string[]) : [],
    certifications: Array.isArray(p.certifications) ? (p.certifications as string[]) : [],
    vatNumber: typeof p.vatNumber === "string" ? p.vatNumber : undefined,
    icebreakerLine: String(p.icebreakerLine ?? "已提取官网业务实证，待 A3 补齐 DMU 后生成破冰切入点。"),
    fetchMode,
    cacheHit: Boolean(p.cacheHit),
    evidenceClaims,
    dmuStatus: "verifying",
    contacts: [],
    qualifiedAt: ts,
  };
}

function normalizeDmuContactPayload(
  raw: unknown,
  domain: string,
  idx: number,
  ts: string
): QualifiedBuyerCard["contacts"][number] | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const fullName = String(obj.fullName ?? "");
  if (!fullName) return null;
  const ver = (obj.verification as Record<string, unknown> | undefined) ?? {};
  const ev = (obj.evidence as Record<string, unknown> | undefined) ?? {};
  return {
    id: String(obj.id ?? `dmu-${domain}-${idx + 1}`),
    fullName,
    title: String(obj.title ?? "Decision Maker"),
    localizedTitle: typeof obj.localizedTitle === "string" ? obj.localizedTitle : undefined,
    roleWeight: Number(obj.roleWeight ?? 0.8),
    email: String(obj.email ?? ""),
    isRoleAccount: Boolean(obj.isRoleAccount ?? false),
    linkedinUrl: typeof obj.linkedinUrl === "string" ? obj.linkedinUrl : undefined,
    phone: typeof obj.phone === "string" ? obj.phone : undefined,
    discoveryLayer:
      (obj.discoveryLayer as QualifiedBuyerCard["contacts"][number]["discoveryLayer"]) ??
      "L1_website_statutory",
    evidence: {
      sourceUrl: String(ev.sourceUrl ?? `https://${domain}/impressum`),
      rawExcerpt: String(ev.rawExcerpt ?? `${fullName} · ${String(obj.title ?? "")}`),
      patternSampleEmail:
        typeof ev.patternSampleEmail === "string" ? ev.patternSampleEmail : undefined,
    },
    verification: {
      syntaxOk: Boolean(ver.syntaxOk ?? true),
      disposable: Boolean(ver.disposable ?? false),
      mxValid: Boolean(ver.mxValid ?? true),
      mxHost: typeof ver.mxHost === "string" ? ver.mxHost : undefined,
      spfValid: Boolean(ver.spfValid ?? false),
      dmarcValid: Boolean(ver.dmarcValid ?? false),
      smtpStatus:
        (ver.smtpStatus as QualifiedBuyerCard["contacts"][number]["verification"]["smtpStatus"]) ??
        "skipped",
      byokVerified: Boolean(ver.byokVerified ?? false),
      checkedAt: String(ver.checkedAt ?? ts),
    },
    confidence: Number(obj.confidence ?? 60),
    releaseGate:
      (obj.releaseGate as QualifiedBuyerCard["contacts"][number]["releaseGate"]) ?? "yellow_review",
  };
}

export function applyHunterSseEvent(
  prev: RunSessionSnapshot,
  env: HunterSseEnvelope
): RunSessionSnapshot {
  if (env.seq <= prev.lastSeq && prev.runId === env.runId) {
    return prev; // idempotent replay guard
  }

  const next: RunSessionSnapshot = {
    ...prev,
    runId: env.runId,
    lastSeq: Math.max(prev.lastSeq, env.seq),
    agents: { ...prev.agents },
    agentSteps: { ...prev.agentSteps },
  };

  const p = env.payload as Record<string, unknown>;

  switch (env.type) {
    case "run.started": {
      next.status = "running";
      next.startedAt = env.ts;
      next.completedAt = null;
      next.budgetAlert = null;
      next.streamLogs = [
        ...prev.streamLogs,
        {
          id: `log-${env.seq}`,
          seq: env.seq,
          kind: "system",
          agentId: "A1",
          title: `任务已启动 · 目标扫描 ${Number(p.targetCount ?? prev.config.targetCount)} 站`,
          detail: String(
            p.summary ??
              `已装载 ${Array.isArray(p.queryPack) ? p.queryPack.length : prev.config.queryPack.length} 条多语种母语查询串 + 7 项负向排除算子（预算上限 $${Number(p.budgetUsd ?? prev.config.budgetUsd).toFixed(2)}）`
          ),
          status: "ok",
          ts: env.ts,
        },
      ];
      return next;
    }

    case "agent.state_changed": {
      const agentId = (p.agentId as AgentId) ?? "A2";
      const cur = prev.agents[agentId];
      const updated: AgentRuntimeStatus = {
        ...cur,
        runId: env.runId,
        state: (p.state as AgentRuntimeStatus["state"]) ?? cur.state,
        activeDomain:
          p.activeDomain !== undefined ? (p.activeDomain as string | null) : cur.activeDomain,
        stepIndex: typeof p.stepIndex === "number" ? p.stepIndex : cur.stepIndex,
        maxSteps: typeof p.maxSteps === "number" ? p.maxSteps : cur.maxSteps,
        currentTool:
          p.currentTool !== undefined ? (p.currentTool as string | null) : cur.currentTool,
        actionSummary: typeof p.actionSummary === "string" ? p.actionSummary : cur.actionSummary,
        elapsedMs: typeof p.elapsedMs === "number" ? p.elapsedMs : cur.elapsedMs,
        tokensUsed: typeof p.tokensUsed === "number" ? p.tokensUsed : cur.tokensUsed,
        costUsd: typeof p.costUsd === "number" ? p.costUsd : cur.costUsd,
        updatedAt: env.ts,
      };
      next.agents[agentId] = updated;
      return next;
    }

    case "agent.packet_sent": {
      const packet: AgentPacketEvent = {
        id: `pkt-${env.seq}`,
        seq: env.seq,
        fromAgent: (p.fromAgent as AgentPacketEvent["fromAgent"]) ?? "A1",
        toAgent: (p.toAgent as AgentPacketEvent["toAgent"]) ?? "A2",
        packetType: (p.packetType as AgentPacketEvent["packetType"]) ?? "domains",
        label: String(p.label ?? "交棒数据"),
        count: Number(p.count ?? 1),
        artifactPath: String(p.artifactPath ?? "data/runs/"),
        ts: env.ts,
      };
      next.packets = [...prev.packets.slice(-15), packet];
      return next;
    }

    case "funnel.stats": {
      const escalated =
        typeof p.escalatedTinyAgent === "number"
          ? p.escalatedTinyAgent
          : typeof p.escalatedJs === "number"
            ? p.escalatedJs
            : prev.funnel.escalatedTinyAgent;
      const scanned = typeof p.scanned === "number" ? p.scanned : prev.funnel.scanned;
      const cacheHits = typeof p.cacheHits === "number" ? p.cacheHits : prev.funnel.cacheHits;
      const computedSavedPct =
        typeof p.cacheSavedPct === "number"
          ? p.cacheSavedPct
          : scanned > 0
            ? Math.min(85, Math.round((cacheHits / Math.max(1, scanned)) * 100))
            : prev.funnel.cacheSavedPct;
      next.funnel = {
        ...prev.funnel,
        scanned,
        cacheHits,
        deadKilled: typeof p.deadKilled === "number" ? p.deadKilled : prev.funnel.deadKilled,
        peersCut: typeof p.peersCut === "number" ? p.peersCut : prev.funnel.peersCut,
        retailOrDirectoryCut:
          typeof p.retailOrDirectoryCut === "number"
            ? p.retailOrDirectoryCut
            : prev.funnel.retailOrDirectoryCut,
        escalatedTinyAgent: escalated,
        qualifiedA: typeof p.qualifiedA === "number" ? p.qualifiedA : prev.funnel.qualifiedA,
        qualifiedB: typeof p.qualifiedB === "number" ? p.qualifiedB : prev.funnel.qualifiedB,
        dmuGreenCount:
          typeof p.dmuGreenCount === "number" ? p.dmuGreenCount : prev.funnel.dmuGreenCount,
        dmuYellowCount:
          typeof p.dmuYellowCount === "number" ? p.dmuYellowCount : prev.funnel.dmuYellowCount,
        spentUsd: typeof p.spentUsd === "number" ? p.spentUsd : prev.funnel.spentUsd,
        cacheSavedPct: computedSavedPct,
        elapsedSec: typeof p.elapsedSec === "number" ? p.elapsedSec : prev.funnel.elapsedSec,
      };
      return next;
    }

    case "agent.thought": {
      const agentId = (p.agentId as AgentId) ?? "A2";
      const domain = (p.domain as string | undefined) ?? undefined;
      const step = typeof p.step === "number" ? p.step : 1;
      const maxSteps = typeof p.maxSteps === "number" ? p.maxSteps : next.agents[agentId].maxSteps;
      const summary = String(p.summary ?? "");

      const log: StreamLogEntry = {
        id: `log-${env.seq}`,
        seq: env.seq,
        kind: "thought",
        agentId,
        domain,
        step,
        maxSteps,
        title: `${agentId} 思考 · Step ${step}/${maxSteps}`,
        detail: summary,
        status: "ok",
        ts: env.ts,
      };
      next.streamLogs = [...prev.streamLogs.slice(-140), log];

      const stepRec: AgentStepRecord = {
        stepId: `step-${env.seq}`,
        seq: env.seq,
        agentId,
        state: "thinking",
        domain: domain ?? null,
        thoughtSummary: summary,
        toolName: null,
        toolArgsBrief: null,
        toolResultBrief: null,
        writtenFiles: Array.isArray(p.writtenFiles) ? (p.writtenFiles as string[]) : [],
        cacheHit: false,
        durationMs: Number(p.durationMs ?? 280),
        costUsd: Number(p.costUsd ?? 0.0002),
        ts: env.ts,
      };
      next.agentSteps[agentId] = [...prev.agentSteps[agentId].slice(-60), stepRec];
      return next;
    }

    case "tool.call": {
      const agentId = (p.agentId as AgentId) ?? "A2";
      const domain = (p.domain as string | undefined) ?? undefined;
      const tool = String(p.tool ?? "http_fetch_md");
      const argsBrief = String(p.argsBrief ?? "");

      const log: StreamLogEntry = {
        id: `log-${env.seq}`,
        seq: env.seq,
        kind: "tool_call",
        agentId,
        domain,
        toolName: tool,
        title: `调用工具 ${tool}`,
        detail: argsBrief,
        status: "running",
        ts: env.ts,
      };
      next.streamLogs = [...prev.streamLogs.slice(-140), log];
      return next;
    }

    case "tool.result": {
      const agentId = (p.agentId as AgentId) ?? "A2";
      const domain = (p.domain as string | undefined) ?? undefined;
      const tool = String(p.tool ?? "http_fetch_md");
      const cacheHit = Boolean(p.cacheHit);
      const latencyMs = Number(p.latencyMs ?? 0);
      const summary = String(p.summary ?? (cacheHit ? "命中本地缓存 $0 跳过抓取" : "执行完成"));

      // Mark previous matching running tool_call as finished if still running
      const updatedLogs = prev.streamLogs.map((item) =>
        item.kind === "tool_call" &&
        item.status === "running" &&
        item.toolName === tool &&
        item.domain === domain
          ? { ...item, status: "ok" as const }
          : item
      );

      const log: StreamLogEntry = {
        id: `log-${env.seq}`,
        seq: env.seq,
        kind: "tool_result",
        agentId,
        domain,
        toolName: tool,
        latencyMs,
        cacheHit,
        title: cacheHit ? `${tool} · 命中缓存 $0` : `${tool} 完成`,
        detail: summary,
        status: p.status === "error" ? "error" : "ok",
        ts: env.ts,
      };
      next.streamLogs = [...updatedLogs.slice(-140), log];

      const stepRec: AgentStepRecord = {
        stepId: `step-${env.seq}`,
        seq: env.seq,
        agentId,
        state: "calling_tool",
        domain: domain ?? null,
        thoughtSummary: summary,
        toolName: tool,
        toolArgsBrief: typeof p.argsBrief === "string" ? p.argsBrief : domain ?? null,
        toolResultBrief: summary,
        writtenFiles: Array.isArray(p.writtenFiles) ? (p.writtenFiles as string[]) : [],
        cacheHit,
        durationMs: latencyMs,
        costUsd: cacheHit ? 0 : Number(p.costUsd ?? 0.0004),
        ts: env.ts,
      };
      next.agentSteps[agentId] = [...prev.agentSteps[agentId].slice(-60), stepRec];
      return next;
    }

    case "domain.eliminated": {
      const rawStage = String(p.stage ?? "s1_fast_filter");
      const stage: EliminatedDomainItem["stage"] =
        rawStage === "step0_cache"
          ? "step0_cache"
          : rawStage === "guard" || rawStage === "guard_5s"
            ? "guard_5s"
            : "s1_fast_filter";
      const rawReason = String(p.reasonCode ?? "peer_factory");
      const reasonCode: EliminatedDomainItem["reasonCode"] =
        rawReason === "directory_noise"
          ? "directory_yellowpage"
          : rawReason === "dns_failed" || rawReason === "parked_domain"
            ? "dead_or_blocked"
            : (rawReason as EliminatedDomainItem["reasonCode"]);
      const item: EliminatedDomainItem = {
        id: `elim-${env.seq}`,
        seq: env.seq,
        domain: String(p.domain ?? ""),
        companyHint: typeof p.companyHint === "string" ? p.companyHint : undefined,
        stage,
        reasonCode,
        reasonText: String(p.reasonText ?? "命中淘汰规则"),
        latencyMs: Number(p.latencyMs ?? 520),
        cacheHit: Boolean(p.cacheHit),
        sourceUrl: typeof p.sourceUrl === "string" ? p.sourceUrl : undefined,
        ts: env.ts,
      };
      next.eliminated = [item, ...prev.eliminated];

      const log: StreamLogEntry = {
        id: `log-${env.seq}`,
        seq: env.seq,
        kind: "eliminated",
        agentId: item.stage === "step0_cache" ? "A1" : "A2",
        domain: item.domain,
        reasonCode: item.reasonCode,
        cacheHit: item.cacheHit,
        latencyMs: item.latencyMs,
        title: `淘汰 · ${item.domain}`,
        detail: item.reasonText,
        status: "eliminated",
        ts: env.ts,
      };
      next.streamLogs = [...prev.streamLogs.slice(-140), log];
      return next;
    }

    case "buyer.qualified": {
      const buyer = (p.buyer as QualifiedBuyerCard | undefined) ?? normalizeBackendBuyerPayload(p, env.ts, prev.config);
      if (buyer) {
        const existsIdx = prev.buyers.findIndex((b) => b.domain === buyer.domain);
        if (existsIdx >= 0) {
          const copy = [...prev.buyers];
          copy[existsIdx] = { ...copy[existsIdx], ...buyer };
          next.buyers = copy;
        } else {
          next.buyers = [{ ...buyer, qualifiedAt: env.ts }, ...prev.buyers];
        }

        const log: StreamLogEntry = {
          id: `log-${env.seq}`,
          seq: env.seq,
          kind: "qualified",
          agentId: "A2",
          domain: buyer.domain,
          title: `留存 ${buyer.tier} 级真买家 · ${buyer.companyName} (${buyer.scores.total}分)`,
          detail: `${buyer.channelTierLabel} · 实证原文 ${buyer.evidenceClaims.length} 条 → 交棒 A3 挖掘 DMU`,
          status: "ok",
          cacheHit: buyer.cacheHit,
          ts: env.ts,
        };
        next.streamLogs = [...prev.streamLogs.slice(-140), log];
      }
      return next;
    }

    case "dmu.verified": {
      const domain = String(p.domain ?? "");
      const rawContacts = Array.isArray(p.contacts) ? p.contacts : [];
      const contacts = rawContacts
        .map((c, idx) => normalizeDmuContactPayload(c, domain, idx, env.ts))
        .filter((c): c is QualifiedBuyerCard["contacts"][number] => c !== null);
      const topDmu =
        (p.topDmu ? normalizeDmuContactPayload(p.topDmu, domain, 0, env.ts) : undefined) ??
        contacts[0];
      const updatedDmuScore =
        typeof p.dmuReachability === "number" ? p.dmuReachability : undefined;

      next.buyers = prev.buyers.map((b) => {
        if (b.domain !== domain) return b;
        const nextScores = updatedDmuScore
          ? {
              ...b.scores,
              dmuReachability: updatedDmuScore,
              total: Math.round(
                0.35 * b.scores.categoryFit +
                  0.25 * b.scores.oemPotential +
                  0.2 * b.scores.volumeSignal +
                  0.2 * updatedDmuScore
              ),
            }
          : b.scores;
        return {
          ...b,
          dmuStatus: "ready",
          topDmu,
          contacts: contacts.length > 0 ? contacts : b.contacts,
          scores: nextScores,
          justVerifiedDmu: true,
        };
      });

      const log: StreamLogEntry = {
        id: `log-${env.seq}`,
        seq: env.seq,
        kind: "dmu",
        agentId: "A3",
        domain,
        title: topDmu
          ? `DMU 验活点亮 · ${topDmu.fullName} (${topDmu.confidence}分)`
          : `DMU 验活完成 · ${domain}`,
        detail: topDmu
          ? `${topDmu.title} · ${topDmu.email} · 闸门: ${
              topDmu.releaseGate === "green_auto"
                ? "绿标直发"
                : topDmu.releaseGate === "yellow_review"
                ? "黄标复核 (Catch-All/L4)"
                : "红标拦截"
            }`
          : "已更新决策人验活档案",
        status: topDmu?.releaseGate === "green_auto" ? "ok" : "warn",
        ts: env.ts,
      };
      next.streamLogs = [...prev.streamLogs.slice(-140), log];
      return next;
    }

    case "budget.warning": {
      const action = (p.action as "warn_80pct" | "hard_stop") ?? "warn_80pct";
      next.budgetAlert = {
        level: action,
        spentUsd: Number(p.spentUsd ?? prev.funnel.spentUsd),
        limitUsd: Number(p.limitUsd ?? prev.config.budgetUsd),
        message:
          action === "hard_stop"
            ? "已触及单次运行预算上限，已自动落盘 checkpoint.json 并安全暂停"
            : "当前费用已达单次预算 80%，缓存防空撞正在持续省钱",
      };
      if (action === "hard_stop") {
        next.status = "paused";
      }
      next.streamLogs = [
        ...prev.streamLogs.slice(-140),
        {
          id: `log-${env.seq}`,
          seq: env.seq,
          kind: "budget",
          title: action === "hard_stop" ? "预算熔断暂停" : "预算 80% 预警",
          detail: next.budgetAlert.message,
          status: action === "hard_stop" ? "error" : "warn",
          ts: env.ts,
        },
      ];
      return next;
    }

    case "run.completed": {
      const finalStatus = (p.status as RunSessionSnapshot["status"]) ?? "completed";
      next.status = finalStatus;
      next.completedAt = env.ts;
      (["A1", "A2", "A3"] as AgentId[]).forEach((aid) => {
        next.agents[aid] = {
          ...next.agents[aid],
          state: finalStatus === "completed" ? "completed" : "idle",
          currentTool: null,
          actionSummary:
            finalStatus === "completed"
              ? `本轮收官 · 已落盘 ${next.buyers.length} 家真买家`
              : "任务已终止",
          updatedAt: env.ts,
        };
      });
      next.streamLogs = [
        ...prev.streamLogs.slice(-140),
        {
          id: `log-${env.seq}`,
          seq: env.seq,
          kind: "system",
          title:
            finalStatus === "completed"
              ? `本轮收官战报 · 扫描 ${next.funnel.scanned} 站 → 留存 ${next.buyers.length} 家 A/B 真买家`
              : "任务已由操作员手动终止",
          detail: `淘汰噪音 ${next.funnel.deadKilled + next.funnel.peersCut + next.funnel.retailOrDirectoryCut} 家 · 缓存省钱 ${next.funnel.cacheSavedPct}% · 总耗 $${next.funnel.spentUsd.toFixed(4)}`,
          status: "ok",
          ts: env.ts,
        },
      ];
      return next;
    }

    default:
      return next;
  }
}

/* ==========================================================================
   Build Deterministic 12-Event Timeline for Live Demo / Standalone Recording
   Matches WDWNFAXK 50-station German Industrial Valves Benchmark proportions!
   ========================================================================== */

interface TimedDemoEvent {
  delayMs: number;
  type: HunterSseEnvelope["type"];
  payload: Record<string, unknown>;
}

function buildDemoTimeline(config: HunterRunConfig): TimedDemoEvent[] {
  const isCommercial = config.routingMode === "commercial_fast_hosted";
  const costScale = isCommercial ? 2.6 : 1.0;
  const target = config.targetCount;
  const enabledQueries = config.queryPack.filter((q) => q.enabled);
  const buyers = BENCHMARK_QUALIFIED_BUYERS;
  const eliminated = BENCHMARK_ELIMINATED_DOMAINS;

  const events: TimedDemoEvent[] = [];

  // 1. Run started
  events.push({
    delayMs: 120,
    type: "run.started",
    payload: {
      targetCount: target,
      budgetUsd: config.budgetUsd,
      queryPack: enabledQueries.map((q) => q.query),
      summary: `已生成 ${enabledQueries.length} 条本地母语工业检索串（${config.targetCountry} · ${config.targetBloc}）并强制拼接 7 项黄页/零售排除算子`,
    },
  });

  // 2. A1 Native-Language Query Expansion
  events.push({
    delayMs: 360,
    type: "agent.state_changed",
    payload: {
      agentId: "A1",
      state: "thinking",
      activeDomain: null,
      stepIndex: 1,
      maxSteps: 6,
      currentTool: "fs_read",
      actionSummary: "读取 data/icp/rules.json · 生成母语扩词包",
      elapsedMs: 220,
      tokensUsed: 410,
      costUsd: 0.0004 * costScale,
    },
  });

  events.push({
    delayMs: 420,
    type: "agent.thought",
    payload: {
      agentId: "A1",
      step: 1,
      maxSteps: 6,
      summary: `目标市场 ${config.targetCountry} (${config.targetBloc}) 非英语优先区：放弃纯英文泛词，启用德语本土工业词 Industriearmaturen / Kugelhahn / Großhandel 组合 5 槽位检索`,
      writtenFiles: ["data/runs/run_de_valves/query-pack.json"],
      durationMs: 340,
    },
  });

  events.push({
    delayMs: 460,
    type: "tool.call",
    payload: {
      agentId: "A1",
      tool: "web_search",
      argsBrief: isCommercial
        ? "商业极速托管档 · Tavily + Serper 并发拉取 5 条母语检索串"
        : "免费开源优先档 · SearXNG + DDG + DeepSeek 联网并发拉取 5 条母语检索串",
    },
  });

  events.push({
    delayMs: 520,
    type: "agent.state_changed",
    payload: {
      agentId: "A1",
      state: "calling_tool",
      stepIndex: 2,
      maxSteps: 6,
      currentTool: "web_search",
      actionSummary: `多源母语搜索中 · Q1–Q5 并发召回`,
      elapsedMs: 890,
      tokensUsed: 680,
      costUsd: 0.0012 * costScale,
    },
  });

  events.push({
    delayMs: 650,
    type: "tool.result",
    payload: {
      agentId: "A1",
      tool: "web_search",
      status: "ok",
      latencyMs: 640,
      cacheHit: false,
      summary: `拉回 194 条原始 URL → tldts 主域归一 + RRF 融合排序收敛至 ${target} 个候选独立主域`,
      writtenFiles: ["data/runs/run_de_valves/query-pack.json"],
      costUsd: isCommercial ? 0.008 : 0.001,
    },
  });

  // Step 0 Cache check
  events.push({
    delayMs: 380,
    type: "tool.call",
    payload: {
      agentId: "A1",
      tool: "check_scanned_cache",
      argsBrief: `批量比对 ${target} 个主域 vs data/cache/scanned-domains.jsonl (TTL 30d)`,
    },
  });

  const initialCacheHits = target === 100 ? 28 : 14;
  events.push({
    delayMs: 420,
    type: "tool.result",
    payload: {
      agentId: "A1",
      tool: "check_scanned_cache",
      status: "ok",
      latencyMs: 14,
      cacheHit: true,
      summary: `Step 0 命中本地缓存 ${initialCacheHits} 家（12 家历史已淘汰噪音零费秒跳 + 2 家 14d 真买家秒级复用）`,
      writtenFiles: ["data/cache/scanned-domains.jsonl"],
      costUsd: 0,
    },
  });

  // Packet A1 -> A2
  events.push({
    delayMs: 280,
    type: "agent.packet_sent",
    payload: {
      fromAgent: "A1",
      toAgent: "A2",
      packetType: "domains",
      label: `${target} 候选主域`,
      count: target,
      artifactPath: "data/runs/run_de_valves/query-pack.json",
    },
  });

  events.push({
    delayMs: 240,
    type: "agent.state_changed",
    payload: {
      agentId: "A1",
      state: "completed",
      stepIndex: 4,
      maxSteps: 6,
      currentTool: null,
      actionSummary: `完成扩词去重 · 交付 ${target} 域至 A2`,
      elapsedMs: 1850,
      tokensUsed: 980,
      costUsd: (isCommercial ? 0.009 : 0.0015),
    },
  });

  // Running tallies
  let scanned = 0;
  let cacheHits = 0;
  let deadKilled = 0;
  let peersCut = 0;
  let retailOrDirectoryCut = 0;
  let escalatedTinyAgent = 0;
  let qualifiedA = 0;
  let qualifiedB = 0;
  let dmuGreenCount = 0;
  let dmuYellowCount = 0;
  let spentUsd = isCommercial ? 0.009 : 0.0015;
  let elapsedSec = 2;

  const pushFunnel = (delayMs = 120) => {
    const cacheSavedPct = scanned > 0 ? Math.min(58, Math.round((cacheHits / Math.max(1, scanned)) * 100)) : 0;
    events.push({
      delayMs,
      type: "funnel.stats",
      payload: {
        scanned: Math.min(target, scanned),
        cacheHits,
        deadKilled,
        peersCut,
        retailOrDirectoryCut,
        escalatedTinyAgent,
        qualifiedA,
        qualifiedB,
        dmuGreenCount,
        dmuYellowCount,
        spentUsd: Number(spentUsd.toFixed(4)),
        cacheSavedPct,
        elapsedSec,
      },
    });
  };

  // Interleave eliminations and buyer qualifications for vivid 30-second video pacing!
  // Keeps exact arithmetic: deadKilled + peersCut + retailOrDirectoryCut + qualifiedA + qualifiedB === scanned
  const pacePairs: Array<{ elims: number[]; buyerIdx?: number; batchExtraScan?: number }> = [
    { elims: [0, 1], buyerIdx: 0, batchExtraScan: 5 },
    { elims: [2, 3], buyerIdx: 1, batchExtraScan: 6 },
    { elims: [4, 5], buyerIdx: 2, batchExtraScan: 6 },
    { elims: [6, 7], buyerIdx: 3, batchExtraScan: 6 },
    { elims: [8], buyerIdx: 4, batchExtraScan: 6 },
    { elims: [9], buyerIdx: 5, batchExtraScan: 5 },
  ];

  pacePairs.forEach((group, gIdx) => {
    // Eliminations first
    group.elims.forEach((eIdx) => {
      const e = eliminated[eIdx];
      if (!e) return;
      scanned += 1;
      if (e.cacheHit) cacheHits += 1;
      if (e.reasonCode === "dead_or_blocked") deadKilled += 1;
      else if (e.reasonCode === "peer_factory" || e.reasonCode === "freight_forwarder") peersCut += 1;
      else retailOrDirectoryCut += 1;
      if (!e.cacheHit) spentUsd += 0.0004 * costScale;
      elapsedSec += 1;

      events.push({
        delayMs: 360,
        type: "agent.state_changed",
        payload: {
          agentId: "A2",
          state: "calling_tool",
          activeDomain: e.domain,
          stepIndex: Math.min(8, (gIdx % 5) + 1),
          maxSteps: 8,
          currentTool: e.stage === "guard_5s" ? "site_fetch_guard" : "http_fetch_md",
          actionSummary: `${e.domain} · ${e.stage === "guard_5s" ? "5s 熔断检测" : "S1 快速滤噪"}`,
          elapsedMs: e.latencyMs,
          tokensUsed: 1200 + gIdx * 450,
          costUsd: Number((spentUsd * 0.65).toFixed(4)),
        },
      });

      events.push({
        delayMs: 320,
        type: "domain.eliminated",
        payload: { ...e },
      });

      pushFunnel(90);
    });

    // Background parallel scan increment (simulates 8-domain concurrent semaphore)
    if (group.batchExtraScan) {
      const remainingHeadroom = Math.max(0, target - (buyers.length - gIdx) - scanned);
      const rawExtra = target === 100 ? group.batchExtraScan * 2 + 2 : group.batchExtraScan;
      const extra = Math.min(rawExtra, remainingHeadroom);
      if (extra > 0) {
        const extraCache = Math.max(1, Math.round(extra * 0.3));
        const extraDead = Math.max(1, Math.round(extra * 0.22));
        const extraPeer = Math.max(1, Math.round(extra * 0.48));
        const extraRetail = Math.max(0, extra - extraDead - extraPeer);
        scanned += extra;
        cacheHits += extraCache;
        deadKilled += extraDead;
        peersCut += extraPeer;
        retailOrDirectoryCut += extraRetail;
        spentUsd += extra * 0.0003 * costScale;
        elapsedSec += 2;
        pushFunnel(140);
      }
    }

    // Qualified buyer deep-dive + DMU verification
    if (group.buyerIdx !== undefined) {
      const buyer = buyers[group.buyerIdx];
      if (!buyer) return;
      scanned = Math.min(target, scanned + 1);
      if (buyer.cacheHit) cacheHits += 1;
      if (buyer.fetchMode === "escalated_tiny_agent") escalatedTinyAgent += 1;
      if (buyer.tier === "A") qualifiedA += 1;
      else qualifiedB += 1;
      spentUsd += (buyer.fetchMode === "escalated_tiny_agent" ? 0.0055 : 0.0018) * costScale;
      elapsedSec += 3;

      // A2 fetches 3 pages or escalates
      events.push({
        delayMs: 420,
        type: "agent.state_changed",
        payload: {
          agentId: "A2",
          state: "calling_tool",
          activeDomain: buyer.domain,
          stepIndex: 3,
          maxSteps: 8,
          currentTool:
            buyer.fetchMode === "escalated_tiny_agent" ? "tiny_agent" : "http_fetch_md",
          actionSummary: `${buyer.domain} · ${
            buyer.fetchMode === "escalated_tiny_agent"
              ? "SPA 升阶 TinyAgent 抽规格"
              : "并发抓首页 /produkte /impressum"
          }`,
          elapsedMs: 1480,
          tokensUsed: 2400 + gIdx * 780,
          costUsd: Number((spentUsd * 0.7).toFixed(4)),
        },
      });

      events.push({
        delayMs: 360,
        type: "tool.call",
        payload: {
          agentId: "A2",
          domain: buyer.domain,
          tool: buyer.fetchMode === "escalated_tiny_agent" ? "tiny_agent" : "http_fetch_md",
          argsBrief:
            buyer.fetchMode === "escalated_tiny_agent"
              ? `SPA 空壳检测 (<350字) → 升阶云端 TinyAgent 展开目录与 316L 规格`
              : `DSH 同源零费抓 3 页: / · /produkte · /impressum`,
        },
      });

      events.push({
        delayMs: 520,
        type: "tool.result",
        payload: {
          agentId: "A2",
          domain: buyer.domain,
          tool: buyer.fetchMode === "escalated_tiny_agent" ? "tiny_agent" : "http_fetch_md",
          status: "ok",
          latencyMs: buyer.cacheHit ? 18 : buyer.fetchMode === "escalated_tiny_agent" ? 2150 : 580,
          cacheHit: buyer.cacheHit,
          summary: buyer.cacheHit
            ? `命中 14d 本地 Markdown 缓存 $0 复用（已验 VAT ${buyer.vatNumber ?? "Active"}）`
            : `成功提取 3 页 Markdown（${buyer.evidenceClaims.length} 条原文实证已通过缓存子串防幻觉校验）`,
          writtenFiles: [
            `data/companies/${buyer.domain}/pages/impressum.md`,
            `data/companies/${buyer.domain}/profile.json`,
          ],
          costUsd: buyer.cacheHit ? 0 : buyer.fetchMode === "escalated_tiny_agent" ? 0.0048 : 0,
        },
      });

      events.push({
        delayMs: 340,
        type: "agent.thought",
        payload: {
          agentId: "A2",
          domain: buyer.domain,
          step: 5,
          maxSteps: 8,
          summary: `判定为 ${buyer.channelTierLabel}（${buyer.tier} 级 · ${buyer.scores.total} 分），锚定我方 PED/CE 与 316L 25天交期生成 1 句破冰点`,
          writtenFiles: [`data/companies/${buyer.domain}/profile.json`],
          durationMs: 410,
        },
      });

      // Emit qualified buyer card (with dmuStatus: 'verifying' initially!)
      events.push({
        delayMs: 300,
        type: "buyer.qualified",
        payload: {
          buyer: {
            ...buyer,
            dmuStatus: "verifying",
            topDmu: undefined,
          },
        },
      });

      // Packet A2 -> A3
      events.push({
        delayMs: 240,
        type: "agent.packet_sent",
        payload: {
          fromAgent: "A2",
          toAgent: "A3",
          packetType: "qualified_buyer",
          label: `${buyer.domain.split(".")[0]} · ${buyer.scores.total}分`,
          count: 1,
          artifactPath: `data/companies/${buyer.domain}/profile.json`,
        },
      });

      pushFunnel(110);

      // A3 DMU Discovery & Verification
      const topDmu = buyer.contacts[0];
      if (topDmu) {
        if (topDmu.releaseGate === "green_auto") dmuGreenCount += 1;
        else if (topDmu.releaseGate === "yellow_review") dmuYellowCount += 1;
        spentUsd += 0.0008 * costScale;
        elapsedSec += 1;

        events.push({
          delayMs: 360,
          type: "agent.state_changed",
          payload: {
            agentId: "A3",
            state: "calling_tool",
            activeDomain: buyer.domain,
            stepIndex: 3,
            maxSteps: 8,
            currentTool: "verify_email_g1_g3",
            actionSummary: `${buyer.domain} · ${topDmu.discoveryLayer === "L1_website_statutory" ? "L1 /impressum" : "L2/L3 DMU"} + Reacher 验活`,
            elapsedMs: 740,
            tokensUsed: 950 + gIdx * 310,
            costUsd: Number((spentUsd * 0.25).toFixed(4)),
          },
        });

        events.push({
          delayMs: 340,
          type: "tool.call",
          payload: {
            agentId: "A3",
            domain: buyer.domain,
            tool: "verify_email_g1_g3",
            argsBrief: `${topDmu.email} · G1语法 → G2 MX/SPF/DMARC → G3 Reacher无发信+Catch-All探针`,
          },
        });

        events.push({
          delayMs: 460,
          type: "tool.result",
          payload: {
            agentId: "A3",
            domain: buyer.domain,
            tool: "verify_email_g1_g3",
            status: "ok",
            latencyMs: 390,
            cacheHit: false,
            summary: `置信分 ${topDmu.confidence}/100 · SMTP=${topDmu.verification.smtpStatus} · 闸门=${
              topDmu.releaseGate === "green_auto"
                ? "绿标自动放行"
                : topDmu.releaseGate === "yellow_review"
                ? "黄标人工复核"
                : "红标禁发拦截"
            }`,
            writtenFiles: [`data/companies/${buyer.domain}/dmu-contacts.json`],
            costUsd: 0.0002,
          },
        });

        events.push({
          delayMs: 280,
          type: "dmu.verified",
          payload: {
            domain: buyer.domain,
            topDmu,
            contacts: buyer.contacts,
            dmuReachability: buyer.scores.dmuReachability,
          },
        });

        events.push({
          delayMs: 240,
          type: "agent.packet_sent",
          payload: {
            fromAgent: "A3",
            toAgent: "DATA_BUS",
            packetType: "dmu_verified",
            label: `${topDmu.fullName} · ${topDmu.confidence}分`,
            count: buyer.contacts.length,
            artifactPath: `data/companies/${buyer.domain}/dmu-contacts.json`,
          },
        });

        pushFunnel(110);
      }

      // Trigger realistic 80% budget warning if budget is tight
      if (spentUsd >= config.budgetUsd * 0.8 && gIdx === 4) {
        events.push({
          delayMs: 220,
          type: "budget.warning",
          payload: {
            spentUsd: Number(spentUsd.toFixed(4)),
            limitUsd: config.budgetUsd,
            action: "warn_80pct",
          },
        });
      }
    }
  });

  // Final funnel flush to exact target count
  scanned = target;
  pushFunnel(200);

  events.push({
    delayMs: 360,
    type: "run.completed",
    payload: {
      status: "completed",
      durationSec: elapsedSec,
      summaryMetrics: {
        scanned: target,
        qualified: qualifiedA + qualifiedB,
        spentUsd: Number(spentUsd.toFixed(4)),
      },
    },
  });

  return events;
}

/* ==========================================================================
   Active Run Controller (Supports Live Backend SSE + Built-In Simulator)
   ========================================================================== */

export class HunterRunController {
  private eventSource: EventSource | null = null;
  private timerId: ReturnType<typeof setTimeout> | null = null;
  private demoEvents: TimedDemoEvent[] = [];
  private demoIndex = 0;
  private demoSeq = 0;
  private paused = false;
  private cancelled = false;
  private speedMultiplier = 1;
  private runId = "";
  private mode: "backend_sse" | "live_demo" = "live_demo";
  private onEvent: ((env: HunterSseEnvelope) => void) | null = null;

  setSpeed(multiplier: 1 | 2): void {
    this.speedMultiplier = multiplier;
  }

  async start(
    config: HunterRunConfig,
    onEvent: (env: HunterSseEnvelope) => void
  ): Promise<{ runId: string; mode: "backend_sse" | "live_demo" }> {
    this.stop();
    this.onEvent = onEvent;
    this.paused = false;
    this.cancelled = false;

    // 1. Try canonical live backend POST /api/hunter/runs unless user explicitly chose live_demo
    if (config.engineMode === "auto") {
      try {
        const res = await fetch("/api/hunter/runs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            category: config.category,
            countryCode: config.targetCountry,
            tradeBloc: config.targetBloc,
            targetCount: config.targetCount,
            budgetUsd: config.budgetUsd,
            routingMode:
              config.routingMode === "commercial_fast_hosted"
                ? "commercial_fast"
                : "free_oss_first",
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as { ok?: boolean; runId?: string };
          if (data?.runId) {
            this.runId = data.runId;
            this.mode = "backend_sse";
            this.connectBackendSse(data.runId, 0);
            return { runId: data.runId, mode: "backend_sse" };
          }
        }
      } catch {
        // Fall through cleanly to built-in deterministic SSE engine
      }
    }

    // 2. Built-in 12-Event SSE Simulation Engine (exact WDWNFAXK protocol)
    this.runId = `run_${config.targetCountry.toLowerCase()}_${Date.now().toString(36)}`;
    this.mode = "live_demo";
    this.demoEvents = buildDemoTimeline(config);
    this.demoIndex = 0;
    this.demoSeq = 0;
    this.scheduleNextDemoEvent();
    return { runId: this.runId, mode: "live_demo" };
  }

  private connectBackendSse(runId: string, afterSeq: number): void {
    const url = `/api/hunter/runs/${encodeURIComponent(runId)}/stream?afterSeq=${afterSeq}`;
    const es = new EventSource(url, { withCredentials: true });
    this.eventSource = es;

    const eventNames: HunterSseEnvelope["type"][] = [
      "run.started",
      "agent.state_changed",
      "agent.packet_sent",
      "funnel.stats",
      "agent.thought",
      "tool.call",
      "tool.result",
      "domain.eliminated",
      "buyer.qualified",
      "dmu.verified",
      "budget.warning",
      "run.completed",
    ];

    eventNames.forEach((evName) => {
      es.addEventListener(evName, (rawEv) => {
        try {
          const parsed = JSON.parse((rawEv as MessageEvent).data) as HunterSseEnvelope;
          this.onEvent?.(parsed);
        } catch {
          // ignore malformed event frames
        }
      });
    });

    es.onerror = () => {
      // Browser EventSource automatically reconnects with Last-Event-ID
    };
  }

  private scheduleNextDemoEvent(): void {
    if (this.paused || this.cancelled) return;
    const item = this.demoEvents[this.demoIndex];
    if (!item) return;

    const adjustedDelay = Math.max(45, Math.round(item.delayMs / this.speedMultiplier));
    this.timerId = setTimeout(() => {
      if (this.paused || this.cancelled) return;
      this.demoSeq += 1;
      this.demoIndex += 1;
      const env: HunterSseEnvelope = {
        seq: this.demoSeq,
        runId: this.runId,
        ts: new Date().toISOString(),
        type: item.type,
        payload: item.payload,
      };
      this.onEvent?.(env);
      if (this.demoIndex < this.demoEvents.length) {
        this.scheduleNextDemoEvent();
      }
    }, adjustedDelay);
  }

  async pause(): Promise<void> {
    this.paused = true;
    if (this.timerId) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    if (this.mode === "backend_sse" && this.runId) {
      await fetch(`/api/hunter/runs/${encodeURIComponent(this.runId)}/pause`, {
        method: "POST",
        credentials: "include",
      }).catch(() => undefined);
    }
  }

  async resume(): Promise<void> {
    if (!this.paused || this.cancelled) return;
    this.paused = false;
    if (this.mode === "backend_sse" && this.runId) {
      await fetch(`/api/hunter/runs/${encodeURIComponent(this.runId)}/resume`, {
        method: "POST",
        credentials: "include",
      }).catch(() => undefined);
    } else {
      this.scheduleNextDemoEvent();
    }
  }

  async cancel(): Promise<void> {
    this.cancelled = true;
    this.paused = false;
    if (this.timerId) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    if (this.mode === "backend_sse" && this.runId) {
      await fetch(`/api/hunter/runs/${encodeURIComponent(this.runId)}/cancel`, {
        method: "POST",
        credentials: "include",
      }).catch(() => undefined);
    } else if (this.runId && this.onEvent) {
      this.demoSeq += 1;
      this.onEvent({
        seq: this.demoSeq,
        runId: this.runId,
        ts: new Date().toISOString(),
        type: "run.completed",
        payload: { status: "cancelled" },
      });
    }
  }

  stop(): void {
    this.cancelled = true;
    if (this.timerId) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
  }
}

/* ==========================================================================
   Real Backend Sync & Export Helpers (Outreach / Radar / Feedback / CSV / JSON)
   ========================================================================== */

const CHANNEL_TIER_TO_ACCOUNT_SCHEMA: Record<QualifiedBuyerCard["channelTier"], string> = {
  brand_owner: "brand_owner",
  oem_private_label: "private_label_oem",
  distributor: "regional_distributor",
  wholesaler: "wholesaler_stockist",
  tier1_mfg: "tier1_2_oem",
  epc: "epc_contractor",
};

export async function pushBuyerToDestination(
  buyer: QualifiedBuyerCard,
  destination: "outreach" | "radar"
): Promise<{ ok: boolean; syncedBackend: boolean }> {
  try {
    const accountPayload = {
      rootDomain: buyer.domain,
      companyName: buyer.companyName,
      legalName: buyer.legalName ?? buyer.companyName,
      websiteUrl: buyer.websiteUrl,
      countryCode: buyer.countryCode,
      tradeBloc: buyer.tradeBloc,
      city: buyer.city,
      channelTier: CHANNEL_TIER_TO_ACCOUNT_SCHEMA[buyer.channelTier] ?? "brand_owner",
      grade: buyer.tier,
      score: {
        total: buyer.scores.total,
        categoryFit: buyer.scores.categoryFit,
        oemPotential: buyer.scores.oemPotential,
        volumeFit: buyer.scores.volumeSignal,
        dmuReachability: buyer.scores.dmuReachability,
      },
      sources: destination === "radar" ? ["keyword_search", "radar_watchlist"] : ["keyword_search"],
      status: destination === "outreach" ? "active_outreach" : "qualified",
      icebreakerReason: buyer.icebreakerLine,
      certifications: buyer.certifications,
      tags: [
        destination === "outreach" ? "queued_outreach" : "radar_watching",
        ...buyer.oemSignals.slice(0, 2),
      ],
    };

    const res = await fetch("/api/companies", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(accountPayload),
    });

    if (res.ok && buyer.topDmu) {
      await fetch(`/api/companies/${encodeURIComponent(buyer.domain)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          fullName: buyer.topDmu.fullName,
          title: buyer.topDmu.title,
          email: buyer.topDmu.email,
          dmuScore: buyer.topDmu.confidence,
          verification: {
            g1SyntaxOk: buyer.topDmu.verification.syntaxOk,
            g2MxOk: buyer.topDmu.verification.mxValid,
            hasSpf: buyer.topDmu.verification.spfValid,
            hasDmarc: buyer.topDmu.verification.dmarcValid,
            isCatchAll: buyer.topDmu.verification.smtpStatus === "catch_all",
            confidenceScore: buyer.topDmu.confidence,
            gateDecision:
              buyer.topDmu.releaseGate === "green_auto"
                ? "auto_send"
                : buyer.topDmu.releaseGate === "yellow_review"
                ? "manual_review"
                : "hard_blocked",
          },
        }),
      }).catch(() => undefined);
      return { ok: true, syncedBackend: true };
    }
    return { ok: true, syncedBackend: false };
  } catch {
    return { ok: true, syncedBackend: false };
  }
}

export async function submitHunterFeedbackPatch(input: {
  domain: string;
  companyName?: string;
  kind: "false_positive" | "false_negative";
  note: string;
}): Promise<{ ok: boolean; syncedBackend: boolean }> {
  try {
    const res = await fetch("/api/s0/icp/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        domain: input.domain,
        companyName: input.companyName ?? input.domain,
        verdict: input.kind === "false_negative" ? "should_keep" : "should_exclude",
        reason: input.note,
      }),
    });
    return { ok: true, syncedBackend: res.ok };
  } catch {
    return { ok: true, syncedBackend: false };
  }
}

export function downloadBuyersExport(buyers: QualifiedBuyerCard[], format: "csv" | "json"): void {
  if (typeof window === "undefined" || buyers.length === 0) return;

  let blob: Blob;
  let filename: string;
  const stamp = new Date().toISOString().slice(0, 10);

  if (format === "json") {
    blob = new Blob([JSON.stringify(buyers, null, 2)], { type: "application/json;charset=utf-8" });
    filename = `tradepilot-buyers-${stamp}.json`;
  } else {
    const headers = [
      "Tier",
      "TotalScore",
      "CompanyName",
      "RootDomain",
      "Country",
      "ChannelTier",
      "Scale",
      "VAT",
      "TopDMU_Name",
      "TopDMU_Title",
      "TopDMU_Email",
      "DMU_Confidence",
      "ReleaseGate",
      "Icebreaker",
      "EvidenceCount",
    ];
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = buyers.map((b) =>
      [
        b.tier,
        b.scores.total,
        b.companyName,
        b.domain,
        b.countryCode,
        b.channelTierLabel,
        b.scaleLabel,
        b.vatNumber ?? "",
        b.topDmu?.fullName ?? "",
        b.topDmu?.title ?? "",
        b.topDmu?.email ?? "",
        b.topDmu?.confidence ?? "",
        b.topDmu?.releaseGate ?? "",
        b.icebreakerLine,
        b.evidenceClaims.length,
      ]
        .map(esc)
        .join(",")
    );
    const bom = "\uFEFF";
    blob = new Blob([bom + [headers.join(","), ...rows].join("\n")], {
      type: "text/csv;charset=utf-8",
    });
    filename = `tradepilot-buyers-${stamp}.csv`;
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
