import crypto from "node:crypto";
import {
  RadarDraftRecordSchema,
  RadarSeveritySchema,
  RadarSignalTypeSchema,
  type AccountProfile,
  type CompanyAsset,
  type CompanyProfile,
  type RadarDraftRecord,
  type RadarSeverity,
  type RadarSignalType,
  type RadarSourceKind,
  type RadarTargetType,
} from "@fta/shared";
import type { ProviderService } from "@fta/core";
import { invokeLlmCompletion, resolveHunterLlmEndpoint } from "@fta/hunter-engine";
import type { ChunkDiffResult } from "./normalizer.js";
import { normalizeCooldownEntity } from "./normalizer.js";

export interface HistoricalCompanyContext {
  account: AccountProfile | null;
  expoNotes: string[];
  evidenceSnippets: string[];
  ourCompany: CompanyProfile | null;
  ourAssets: CompanyAsset[];
}

export interface SemanticDiffAdjudication {
  changed: boolean;
  signalType?: RadarSignalType;
  severity: RadarSeverity;
  diffSummary: string;
  diffSummaryEn?: string;
  normalizedEntity?: string;
  noiseFilteredReason?: string;
  suggestedOutreachAngle?: string;
  usedLlm: boolean;
  costUsd: number;
}

interface SignalRule {
  signalType: RadarSignalType;
  severity: RadarSeverity;
  patterns: RegExp[];
  labelZh: string;
  angleZh: string;
  competitorOnly?: boolean;
}

const NOISE_ONLY_PATTERNS: RegExp[] = [
  /\b(?:privacy\s+policy|cookie\s+policy|gdpr\s+compliance|terms\s+of\s+(?:service|use)|datenschutzerkl[äa]rung)\b/i,
  /\b(?:happy\s+(?:holidays|new\s+year|easter|christmas)|frohe\s+weihnachten|office\s+closed\s+for\s+holiday|national\s+holiday\s+notice|summer\s+break\s+hours)\b/i,
  /\b(?:website\s+redesign|new\s+look|minor\s+bug\s+fix|maintenance\s+window|updated\s+our\s+layout|css\s+update)\b/i,
];

const SIGNAL_RULES: SignalRule[] = [
  {
    signalType: "competitor_anomaly",
    severity: "medium",
    patterns: [
      /\b(?:price\s+(?:increase|hike|adjustment|surcharge)|tariff\s+surcharge|preiserh[öo]hung)\b/i,
      /\b(?:extended\s+lead\s+time|delivery\s+delay|supply\s+disruption|backlog\s+extended|longer\s+lead\s+times?|lieferverz[öo]gerung|l[äa]ngere\s+lieferzeiten)\b/i,
      /\b(?:product\s+recall|safety\s+recall|quality\s+alert|discontinu(?:ed|ing)\s+(?:series|line|production)|r[üu]ckruf|produktionsstopp)\b/i,
      /\b(?:withdraw(?:n|ing)\s+from\s+(?:exhibition|trade\s+show|fair)|will\s+not\s+exhibit|plant\s+closure|factory\s+shutdown|restructuring\s+layoffs)\b/i,
    ],
    labelZh: "同行竞品出现涨价/交期拉长/召回或产能异常",
    angleZh: "针对该同行异常窗口，向同区域 A/B 级大买家精准推送替代方案、现货毛坯与稳定交期承诺",
  },
  {
    signalType: "rfq_tender",
    severity: "high",
    patterns: [
      /\b(?:request\s+for\s+quotation|rfq|rfp|public\s+tender|open\s+tender|invitation\s+to\s+bid|procurement\s+notice|ausschreibung|vergabe)\b/i,
      /\b(?:seeking\s+(?:qualified\s+)?suppliers?|supplier\s+qualification\s+portal|vendor\s+registration\s+open|new\s+supplier\s+onboarding)\b/i,
    ],
    labelZh: "发布公开招标 / 供应商招募公告",
    angleZh: "直击公开寻源/招标窗口，第一时间递交我方 ISO/CE/PED 资质包与历史交付案例",
  },
  {
    signalType: "dual_sourcing",
    severity: "high",
    patterns: [
      /\b(?:dual[\s-]sourc(?:e|ing)|multi[\s-]sourc(?:e|ing)|china\s*\+\s*1|supply\s+chain\s+(?:diversification|resilience)|second[\s-]source\s+supplier|alternative\s+supplier|cost[\s-]down\s+program|lieferantendiversifizierung)\b/i,
    ],
    labelZh: "启动供应链双源备份 / 降本替代计划",
    angleZh: "切中双源备份与降本诉求，主动提议小批量对标样品验证与锁价年度框架",
  },
  {
    signalType: "executive_change",
    severity: "high",
    patterns: [
      /\b(?:appoints?|appointed|names?|named|welcomes?|joins?\s+as|promoted\s+to|new)\s+(?:[A-Z][a-z]+\s+){0,3}(?:vp|vice\s+president|head\s+of\s+procurement|chief\s+procurement\s+officer|cpo|supply\s+chain\s+director|purchasing\s+director|managing\s+director|ceo|coo|gesch[äa]ftsf[üu]hrer|einkaufsleiter)\b/i,
      /\b(?:new\s+(?:head\s+of\s+procurement|purchasing\s+director|vp\s+supply\s+chain|ceo|managing\s+director)|leadership\s+transition|executive\s+appointment|neue(?:r)?\s+(?:einkaufsleiter|gesch[äa]ftsf[üu]hrer))\b/i,
    ],
    labelZh: "关键高管 / 采购负责人发生人事变动",
    angleZh: "抓住新任决策人履新 90 天最愿意试新供应商的黄金窗口，送上 1 页纸能力对比与样品方案",
  },
  {
    signalType: "hiring_sourcing",
    severity: "high",
    patterns: [
      /\b(?:hiring|vacancy|open\s+position|job\s+opening|join\s+our\s+team|wir\s+suchen|stellenangebot)\b[\s\S]{0,120}\b(?:global\s+sourcing|procurement\s+manager|category\s+manager|strategic\s+buyer|supply\s+chain\s+manager|supplier\s+quality|vendor\s+manager|eink[äa]ufer|beschaffung)\b/i,
      /\b(?:global\s+sourcing\s+manager|senior\s+procurement\s+manager|category\s+manager\s+(?:valves|metals|components|industrial)|strategic\s+purchasing\s+manager|strategischer\s+eink[äa]ufer|leiter\s+einkauf)\b/i,
    ],
    labelZh: "正在扩招采购 / 全球寻源 / 供应链管理岗位",
    angleZh: "买方正在重构或扩容供应商池，趁新采购流程定型前递交源头厂准入资料与对标报价",
  },
  {
    signalType: "factory_expansion",
    severity: "high",
    patterns: [
      /\b(?:new\s+(?:factory|plant|manufacturing\s+facility|production\s+line|assembly\s+line|warehouse|distribution\s+center)|expand(?:s|ed|ing)\s+(?:production|manufacturing|capacity|plant|facility|warehouse)|doubl(?:e|es|ed|ing)\s+capacity|groundbreaking|commissioned\s+new\s+line|werkserweiterung|neue\s+produktionslinie|kapazit[äa]tserweiterung)\b/i,
    ],
    labelZh: "宣布扩产 / 建新厂 / 产线与海外仓扩容",
    angleZh: "切入扩产爬坡期的交期与产能弹性痛点，主打常备毛坯与 25 天快速补货能力",
  },
  {
    signalType: "new_product_line",
    severity: "high",
    patterns: [
      /\b(?:launch(?:es|ed|ing)|introduc(?:es|ed|ing)|unveil(?:s|ed|ing)|announc(?:es|ed|ing)|new\s+(?:series|product\s+line|generation|model|range|catalog(?:ue)?)|neue\s+(?:baureihe|produktlinie|serie))\b[\s\S]{0,140}\b(?:series|model|dn\d+|pn\d+|316l|304|duplex|valve|pump|actuator|flange|fitting|bearing|sensor|module|battery|inverter|hydraulic|machined|casting|oem|line)\b/i,
      /\b(?:new\s+product\s+(?:line|launch|release)|product\s+portfolio\s+expansion|added\s+(?:316l|dn\d+|pn\d+|high[\s-]pressure|cryogenic|sanitary|industrial))\b/i,
    ],
    labelZh: "官网新增产品系列 / 型号规格上线",
    angleZh: "围绕新增型号与材质规格，亮出我方对应材质/认证产能并提议寄送对标样品做二供验证",
  },
  {
    signalType: "trade_show_announcement",
    severity: "medium",
    patterns: [
      /\b(?:exhibiting\s+at|meet\s+us\s+at|visit\s+us\s+at|see\s+us\s+at|booth\s+(?:no\.?|number|#)?\s*[a-z0-9-]+|hall\s+\d+\s*,?\s*(?:stand|booth)\s*[a-z0-9-]+|messestand|halle\s+\d+)\b/i,
      /\b(?:hannover\s+messe|valve\s+world|achema|canton\s+fair|bauma|ifa|electronica|automechanika|smm\s+hamburg|otc\s+houston)\b[\s\S]{0,100}\b(?:booth|stand|hall|exhibit|visit|meet|halle|stand)\b/i,
    ],
    labelZh: "发布国际展会参展预告及展位信息",
    angleZh: "提前 2 周邮件预约展位 10 分钟面谈，并随信附上定制产品选型 PDF",
  },
];

function extractEntityFromDiff(addedText: string, signalType: RadarSignalType): string {
  // Prefer crisp technical identifiers (model/DN/PN/material), job titles, exhibition names, or first headline
  const specMatch = addedText.match(
    /\b((?:316l|304|duplex|cf8m)\s+[a-z0-9-]+\s+[a-z0-9-]+|(?:dn\d{2,4}(?:\s*[-–to]+\s*dn\d{2,4})?)|(?:series\s+[a-z0-9-]+)|(?:valve\s+world|hannover\s+messe|achema|canton\s+fair|bauma)\s*[a-z0-9-]*)/i,
  );
  if (specMatch?.[1]) {
    return normalizeCooldownEntity(specMatch[1]);
  }

  if (signalType === "hiring_sourcing") {
    const roleMatch = addedText.match(
      /\b((?:global\s+sourcing|senior\s+procurement|procurement|category|supply\s+chain|strategic\s+purchasing)\s+(?:manager|director|lead|specialist|buyer)|strategischer\s+eink[äa]ufer)\b/i,
    );
    if (roleMatch?.[1]) return normalizeCooldownEntity(roleMatch[1]);
  }

  if (signalType === "executive_change") {
    const execMatch = addedText.match(
      /\b((?:head\s+of\s+procurement|vp\s+supply\s+chain|chief\s+procurement\s+officer|managing\s+director|purchasing\s+director|ceo)\s*(?:[A-Z][a-z]+\s+[A-Z][a-z]+)?)/i,
    );
    if (execMatch?.[1]) return normalizeCooldownEntity(execMatch[1]);
  }

  const firstMeaningfulLine = addedText
    .split("\n")
    .map((l) => l.replace(/^#+\s*/, "").trim())
    .find((l) => l.length >= 12);

  if (firstMeaningfulLine) {
    return normalizeCooldownEntity(firstMeaningfulLine.split(/[.,;:!?—–|]/)[0] ?? firstMeaningfulLine);
  }
  return `${signalType}-update`;
}

/**
 * Deterministic L2 fallback adjudicator: strictly rejects cosmetic/holiday/privacy edits
 * and accurately classifies the 7+ high-value B2B procurement & competitor signals.
 */
export function adjudicateDiffDeterministic(params: {
  diff: ChunkDiffResult;
  companyName: string;
  targetType: RadarTargetType;
  sourceKind: RadarSourceKind;
}): SemanticDiffAdjudication {
  const added = params.diff.addedText.trim();
  const removed = params.diff.removedText.trim();

  if (!added || added.length < 15) {
    return {
      changed: false,
      severity: "low",
      diffSummary: "未检测到有实质内容的新增变更块",
      noiseFilteredReason: "新增正文过短或仅删除旧文本，判定为无商机版面微调",
      usedLlm: false,
      costUsd: 0,
    };
  }

  // Filter out pure holiday / privacy / UI redesign / cosmetic edits
  const hasAnySignalKeyword = SIGNAL_RULES.some((rule) => rule.patterns.some((re) => re.test(added)));
  if (!hasAnySignalKeyword) {
    if (NOISE_ONLY_PATTERNS.some((re) => re.test(added))) {
      return {
        changed: false,
        severity: "low",
        diffSummary: "仅为隐私政策、节日放假通知或页面样式改版",
        noiseFilteredReason: "L2 语义去噪过滤：隐私/Cookie/节日公告或版式微调，非采购商机",
        usedLlm: false,
        costUsd: 0,
      };
    }

    // Check if it's purely cosmetic wording polish (high token overlap with removed text)
    if (removed && computeTokenJaccard(removed, added) >= 0.65) {
      return {
        changed: false,
        severity: "low",
        diffSummary: "仅为既有文案的措辞润色或排版微调",
        noiseFilteredReason: "L2 语义去噪过滤：前后语义重合度高（措辞润色），非有效商机信号",
        usedLlm: false,
        costUsd: 0,
      };
    }

    return {
      changed: false,
      severity: "low",
      diffSummary: "未命中七类采购/扩产/招聘/高管/竞品商机特征",
      noiseFilteredReason: "L2 语义去噪过滤：常规内容微调，未触发 7 类外贸商机阈值",
      usedLlm: false,
      costUsd: 0,
    };
  }

  // Order rules: prioritize competitor_anomaly for competitor targets
  const orderedRules =
    params.targetType === "competitor"
      ? [
          ...SIGNAL_RULES.filter((r) => r.signalType === "competitor_anomaly"),
          ...SIGNAL_RULES.filter((r) => r.signalType !== "competitor_anomaly"),
        ]
      : SIGNAL_RULES;

  for (const rule of orderedRules) {
    if (rule.patterns.some((re) => re.test(added))) {
      // If a buyer mentions competitor-like price hike / delay, keep competitor_anomaly only if competitor target or explicit disruption
      const rawSnippet = params.diff.afterExcerpt || added.slice(0, 180);
      const snippet = cleanHumanSnippet(rawSnippet, 160);
      const normalizedEntity = extractEntityFromDiff(added, rule.signalType);
      const severity: RadarSeverity =
        params.targetType === "competitor" && rule.signalType === "competitor_anomaly"
          ? "medium"
          : rule.severity;

      return {
        changed: true,
        signalType: rule.signalType,
        severity,
        diffSummary: `${params.companyName} ${rule.labelZh}：${snippet}`,
        diffSummaryEn: `${params.companyName} detected ${rule.signalType.replace(/_/g, " ")}: ${snippet}`,
        normalizedEntity,
        suggestedOutreachAngle: rule.angleZh,
        usedLlm: false,
        costUsd: 0,
      };
    }
  }

  return {
    changed: false,
    severity: "low",
    diffSummary: "未命中有效外贸商机信号",
    noiseFilteredReason: "L2 语义去噪过滤：无明确采购或竞品异动意图",
    usedLlm: false,
    costUsd: 0,
  };
}

function computeTokenJaccard(a: string, b: string): number {
  const tokenize = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff\s]/g, " ")
        .split(/\s+/)
        .filter((t) => t.length >= 3),
    );
  const setA = tokenize(a);
  const setB = tokenize(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const tok of setA) {
    if (setB.has(tok)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

/**
 * L2 Semantic Diff Adjudicator (VDGS9D6Q §3.1)
 * Uses configured fast LLM (when available and enabled) to judge whether bounded added/removed
 * chunks represent a real B2B buying/competitor opportunity vs noise. Always falls back cleanly
 * to the deterministic rule engine if no LLM key is configured or LLM fails.
 */
export async function adjudicateSemanticDiff(params: {
  providers: ProviderService;
  diff: ChunkDiffResult;
  rootDomain: string;
  companyName: string;
  targetType: RadarTargetType;
  sourceKind: RadarSourceKind;
  watchUrl: string;
  history: HistoricalCompanyContext;
  useLlm?: boolean;
  signal?: AbortSignal;
}): Promise<SemanticDiffAdjudication> {
  const deterministic = adjudicateDiffDeterministic({
    diff: params.diff,
    companyName: params.companyName,
    targetType: params.targetType,
    sourceKind: params.sourceKind,
  });

  if (params.useLlm === false) {
    return deterministic;
  }

  const endpoint = await resolveHunterLlmEndpoint(params.providers, "fast");
  if (!endpoint) {
    return deterministic;
  }

  const systemPrompt = `你是资深外贸大客户情报分析师（A5 Radar Agent）。你的任务是对海外大买家或同行竞品的网页/新闻区块级 Diff 进行严格去噪裁决。
核心规则：
1. 如果变更仅为措辞润色、节日放假通知、隐私政策/Cookie 声明更新、版权年份/时间戳变化、CSS/导航版式调整或普通广告文案，必须输出 "changed": false，并填写 "noiseFilteredReason"。
2. 只有当新增内容明确命中以下 7 类真实外贸商机或竞品异常时，才输出 "changed": true：
   - new_product_line (高/high): 新品线/新型号/新材质规格发布
   - factory_expansion (高/high): 扩产、建新厂、新产线投产、海外仓扩容
   - hiring_sourcing (高/high): 招采购经理/Global Sourcing/Category Manager/供应链管理岗
   - executive_change (高/high): 高管/采购总监/VP/CEO 换人或新任命
   - rfq_tender (高/high): 公开招标、RFQ、供应商招募公告
   - dual_sourcing (高/high): China+1、双源备份、供应链多元化、降本替代计划
   - trade_show_announcement (中/medium): 官宣参加国际展会及展位号
   - competitor_anomaly (中/medium): 重点同行涨价公告、交期拉长、产品召回、停产或参展缺席
3. 严禁编造原文不存在的型号、价格或人名。输出必须是纯 JSON 对象，字段：
{
  "changed": boolean,
  "signalType": "new_product_line" | "factory_expansion" | "hiring_sourcing" | "executive_change" | "rfq_tender" | "dual_sourcing" | "trade_show_announcement" | "competitor_anomaly" | null,
  "severity": "high" | "medium" | "low",
  "diffSummary": "中文一句话摘要（引用具体型号/岗位/事件）",
  "diffSummaryEn": "One-sentence English summary citing exact fact",
  "normalizedEntity": "简短稳定实体标识，如 316l-dn250-ball-valve 或 head-of-procurement",
  "noiseFilteredReason": "若 changed=false 填写过滤原因",
  "suggestedOutreachAngle": "结合历史备注与我方优势的一句话今日切入建议"
}`;

  const userPrompt = JSON.stringify(
    {
      company: {
        name: params.companyName,
        rootDomain: params.rootDomain,
        targetType: params.targetType,
        grade: params.history.account?.grade ?? null,
        countryCode: params.history.account?.countryCode ?? "UNKNOWN",
        summary: params.history.account?.summary ?? "",
      },
      sourceUrl: params.watchUrl,
      sourceKind: params.sourceKind,
      historicalExpoNotes: params.history.expoNotes.slice(0, 4),
      ourCompanyStrengths: extractOurCompanyStrengths(params.history.ourCompany),
      removedChunks: params.diff.removedText,
      addedChunks: params.diff.addedText,
    },
    null,
    2,
  );

  try {
    const completion = await invokeLlmCompletion({
      endpoint,
      systemPrompt,
      userPrompt,
      maxTokens: 700,
      timeoutMs: 15_000,
      signal: params.signal,
    });
    const parsed = parseLooseJsonObject(completion.text);
    if (!parsed) {
      return { ...deterministic, costUsd: completion.costUsd };
    }

    const changed = Boolean(parsed.changed);
    if (!changed) {
      return {
        changed: false,
        severity: "low",
        diffSummary:
          typeof parsed.diffSummary === "string" && parsed.diffSummary.trim()
            ? parsed.diffSummary.trim()
            : "L2 模型裁决为非商机噪音变更",
        noiseFilteredReason:
          typeof parsed.noiseFilteredReason === "string" && parsed.noiseFilteredReason.trim()
            ? parsed.noiseFilteredReason.trim()
            : "L2 快模型语义去噪过滤",
        usedLlm: true,
        costUsd: completion.costUsd,
      };
    }

    const sigParsed = RadarSignalTypeSchema.safeParse(parsed.signalType);
    const signalType: RadarSignalType = sigParsed.success
      ? sigParsed.data
      : (deterministic.signalType ?? "other");
    const sevParsed = RadarSeveritySchema.safeParse(parsed.severity);
    const severity: RadarSeverity = sevParsed.success ? sevParsed.data : deterministic.severity;
    const normalizedEntity =
      typeof parsed.normalizedEntity === "string" && parsed.normalizedEntity.trim()
        ? normalizeCooldownEntity(parsed.normalizedEntity)
        : (deterministic.normalizedEntity ?? extractEntityFromDiff(params.diff.addedText, signalType));

    return {
      changed: true,
      signalType,
      severity,
      diffSummary:
        typeof parsed.diffSummary === "string" && parsed.diffSummary.trim()
          ? parsed.diffSummary.trim()
          : deterministic.diffSummary,
      diffSummaryEn:
        typeof parsed.diffSummaryEn === "string" && parsed.diffSummaryEn.trim()
          ? parsed.diffSummaryEn.trim()
          : deterministic.diffSummaryEn,
      normalizedEntity,
      suggestedOutreachAngle:
        typeof parsed.suggestedOutreachAngle === "string" && parsed.suggestedOutreachAngle.trim()
          ? parsed.suggestedOutreachAngle.trim()
          : deterministic.suggestedOutreachAngle,
      usedLlm: true,
      costUsd: completion.costUsd,
    };
  } catch {
    return deterministic;
  }
}

function parseLooseJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function inferLanguageForCountry(countryCode: string): string {
  const cc = countryCode.toUpperCase();
  if (cc === "DE" || cc === "AT" || cc === "CH") return "de";
  if (cc === "FR" || cc === "BE") return "fr";
  if (cc === "ES" || cc === "MX") return "es";
  if (cc === "JP") return "ja";
  if (cc === "AE" || cc === "SA") return "ar";
  return "en";
}

/**
 * Generates a concrete, zero-AI-cliché "今日切入开发信" + WhatsApp draft grounded in:
 * 1) Real detected radar diff signal
 * 2) Historical expo/CRM notes
 * 3) Our own S0 company profile, certifications & product PDF catalogs
 */
export async function draftRadarOutreachEmail(params: {
  providers: ProviderService;
  alertId: string;
  rootDomain: string;
  companyName: string;
  targetType: RadarTargetType;
  countryCode: string;
  signalType: RadarSignalType;
  severity: RadarSeverity;
  sourceUrl: string;
  diffSummary: string;
  afterExcerpt?: string;
  suggestedOutreachAngle?: string;
  history: HistoricalCompanyContext;
  useLlm?: boolean;
  signal?: AbortSignal;
}): Promise<{ draft: RadarDraftRecord; costUsd: number }> {
  const draftId = `drf_${crypto.randomBytes(5).toString("hex")}`;
  const language = inferLanguageForCountry(params.countryCode);
  const now = new Date().toISOString();
  const deepLinkPath = `/outreach?draftId=${draftId}&source=radar`;

  const ourStrengths = extractOurCompanyStrengths(params.history.ourCompany);
  const ourName = ourStrengths.name || "Our Manufacturing Team";
  const ourCerts = ourStrengths.certifications.slice(0, 4);
  const ourProducts = ourStrengths.mainProducts.slice(0, 3);
  const ourAdvantages = ourStrengths.coreAdvantages.slice(0, 2);
  const recommendedAttachmentIds = params.history.ourAssets.slice(0, 2).map((a) => a.id);

  const primaryNote = params.history.expoNotes[0] ?? "";
  const factLine = (params.afterExcerpt || params.diffSummary).slice(0, 220);

  // Build deterministic grounded draft first (zero clichés like "I hope this email finds you well")
  const fallback = buildDeterministicDraft({
    companyName: params.companyName,
    targetType: params.targetType,
    language,
    signalType: params.signalType,
    factLine,
    primaryNote,
    ourName,
    ourCerts,
    ourProducts,
    ourAdvantages,
  });

  let subject = fallback.subject;
  let bodyText = fallback.bodyText;
  let whatsappDraft = fallback.whatsappDraft;
  let costUsd = 0;

  if (params.useLlm !== false) {
    const endpoint = await resolveHunterLlmEndpoint(params.providers, "fast");
    if (endpoint) {
      const sys = `你是 15 年经验的工业外贸大客户经理。根据雷达捕获的最新真实异动和历史备注，写一封简短、直击业务、绝无 AI 模板腔（严禁 "I hope this email finds you well" / "Dear Sir or Madam" / "leading manufacturer"）的「今日切入开发信」和一条 2 句话 WhatsApp 短消息。
输出纯 JSON：
{
  "subject": "简短具体邮件标题（含真实型号/事件词，<=75字符）",
  "bodyText": "110-160词，引用至少1条本次雷达原文事实；若有历史备注必须自然衔接；结尾给一个低门槛动作（如寄送对标样品或发一页选型表）",
  "whatsappDraft": "<=45词口语化短消息，附具体事实切入"
}`;
      const usr = JSON.stringify(
        {
          targetLanguage: language,
          buyerCompany: params.companyName,
          targetType: params.targetType,
          signalType: params.signalType,
          radarFact: factLine,
          radarSummary: params.diffSummary,
          historicalNotes: params.history.expoNotes.slice(0, 3),
          ourCompany: {
            name: ourName,
            certifications: ourCerts,
            products: ourProducts,
            advantages: ourAdvantages,
          },
          suggestedAngle: params.suggestedOutreachAngle ?? "",
        },
        null,
        2,
      );
      try {
        const res = await invokeLlmCompletion({
          endpoint,
          systemPrompt: sys,
          userPrompt: usr,
          maxTokens: 650,
          timeoutMs: 15_000,
          signal: params.signal,
        });
        costUsd = res.costUsd;
        const parsed = parseLooseJsonObject(res.text);
        if (parsed) {
          if (typeof parsed.subject === "string" && parsed.subject.trim().length >= 6) {
            subject = parsed.subject.trim();
          }
          if (typeof parsed.bodyText === "string" && parsed.bodyText.trim().length >= 40) {
            bodyText = parsed.bodyText.trim();
          }
          if (typeof parsed.whatsappDraft === "string" && parsed.whatsappDraft.trim().length >= 15) {
            whatsappDraft = parsed.whatsappDraft.trim();
          }
        }
      } catch {
        // Keep deterministic grounded draft
      }
    }
  }

  const hookPreview = bodyText
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(" ")
    .slice(0, 260);

  const referencedFacts = [factLine, ...(primaryNote ? [`历史备注：${primaryNote}`] : [])];

  const draft = RadarDraftRecordSchema.parse({
    id: draftId,
    source: "radar",
    alertId: params.alertId,
    rootDomain: params.rootDomain,
    companyName: params.companyName,
    targetType: params.targetType,
    countryCode: params.countryCode || "US",
    language,
    signalType: params.signalType,
    severity: params.severity,
    sourceUrl: params.sourceUrl,
    subject,
    hookPreview,
    bodyText,
    whatsappDraft,
    referencedFacts,
    historicalNotesUsed: params.history.expoNotes.slice(0, 3),
    recommendedAttachmentIds,
    deepLinkPath,
    status: "draft_ready",
    createdAt: now,
    updatedAt: now,
  });

  return { draft, costUsd };
}

function buildDeterministicDraft(params: {
  companyName: string;
  targetType: RadarTargetType;
  language: string;
  signalType: RadarSignalType;
  factLine: string;
  primaryNote: string;
  ourName: string;
  ourCerts: string[];
  ourProducts: string[];
  ourAdvantages: string[];
}): { subject: string; bodyText: string; whatsappDraft: string } {
  const certsText = params.ourCerts.length > 0 ? params.ourCerts.join("/") : "ISO 9001 / CE / PED";
  const prodText = params.ourProducts.length > 0 ? params.ourProducts.join(", ") : "industrial components";
  const advText =
    params.ourAdvantages[0] || "raw material blanks in stock with 25-day rapid turnaround";
  const shortFact = cleanHumanSnippet(params.factLine, 120);

  if (params.language === "de") {
    const subjectMap: Record<RadarSignalType, string> = {
      new_product_line: `Rückfrage zu Ihrer neuen Produktlinie – ${certsText} Zweitlieferant`,
      factory_expansion: `Kapazitätserweiterung bei ${params.companyName} – 25 Tage Lieferzeit`,
      hiring_sourcing: `Unterstützung beim Ausbau Ihres Lieferantenpools (${certsText})`,
      executive_change: `Glückwunsch zur neuen Rolle & kurze Lieferanten-Übersicht`,
      rfq_tender: `Angebot / Qualifizierungspaket für Ihre aktuelle Ausschreibung`,
      dual_sourcing: `Zweitquelle (${certsText}) für stabile Lieferzeiten bei ${params.companyName}`,
      trade_show_announcement: `Kurzes 10-Min.-Treffen an Ihrem Messestand?`,
      competitor_anomaly: `Alternative Lieferkapazität (${certsText}) bei aktuellen Marktengpässen`,
      other: `Kurzer Impuls zu den aktuellen Neuigkeiten bei ${params.companyName}`,
    };
    const noteSentence = params.primaryNote
      ? `\nAus unserem letzten Austausch habe ich mir notiert: „${params.primaryNote}“. Genau hier setzen wir an.`
      : "";
    const bodyText = `Hallo Team ${params.companyName},\n\nwir haben gerade Ihre aktuelle Meldung gesehen: „${shortFact}“.${noteSentence}\n\nAls spezialisierter Fertigungspartner (${ourSafe(params.ourName)}) für ${prodText} liefern wir nach ${certsText} – mit ${advText}.\n\nSoll ich Ihnen eine 1-seitige Vergleichstabelle inkl. Richtpreisen und Mustertermin für eine unverbindliche Zweitlieferanten-Prüfung zusenden?\n\nBeste Grüße,\n${ourSafe(params.ourName)}`;
    const whatsappDraft = `Hallo Team ${params.companyName}, habe gerade Ihr Update („${shortFact.slice(0, 70)}“) gesehen. Wir fertigen ${prodText} nach ${certsText} (${advText}). Darf ich eine kurze Spec-Übersicht senden?`;
    return { subject: subjectMap[params.signalType], bodyText, whatsappDraft };
  }

  const subjectMapEn: Record<RadarSignalType, string> = {
    new_product_line: `Re: ${params.companyName} new line — ${certsText} backup sample option`,
    factory_expansion: `${params.companyName} capacity expansion — 25-day backup supply`,
    hiring_sourcing: `Supplier qualification pack for ${params.companyName} sourcing team`,
    executive_change: `Congrats on the new role at ${params.companyName} — 1-page benchmark`,
    rfq_tender: `Qualification pack & quick quote for ${params.companyName} RFQ`,
    dual_sourcing: `Dual-sourcing backup (${certsText}) for ${params.companyName}`,
    trade_show_announcement: `10-min booth chat at your upcoming exhibition?`,
    competitor_anomaly: `Fast-turnaround alternative (${certsText}) amid supplier lead-time shifts`,
    other: `Quick note regarding ${params.companyName}'s latest update`,
  };

  const noteLine = params.primaryNote
    ? `\nFrom our previous notes ("${params.primaryNote}"), keeping lead times predictable has been a key priority.`
    : "";

  const bodyText = `Hi ${params.companyName} Sourcing Team,\n\nSaw your recent update: "${shortFact}".${noteLine}\n\nAt ${ourSafe(params.ourName)}, we manufacture ${prodText} certified to ${certsText}, backed by ${advText}.\n\nWould it make sense to send over a 1-page spec & lead-time comparison sheet (or a benchmark sample schedule) for your secondary-supplier evaluation?\n\nBest regards,\n${ourSafe(params.ourName)}`;

  const whatsappDraft = `Hi ${params.companyName} team — saw your update ("${shortFact.slice(0, 75)}"). We supply ${prodText} (${certsText}, ${advText}). Happy to share a 1-page spec & lead-time sheet if helpful.`;

  return {
    subject: subjectMapEn[params.signalType],
    bodyText,
    whatsappDraft,
  };
}

function extractOurCompanyStrengths(profile: CompanyProfile | null): {
  name: string;
  certifications: string[];
  mainProducts: string[];
  coreAdvantages: string[];
} {
  if (!profile) {
    return { name: "", certifications: [], mainProducts: [], coreAdvantages: [] };
  }
  const name = (
    profile.factoryCapacity.englishName ||
    profile.factoryCapacity.companyName ||
    ""
  ).trim();
  const certifications = Array.from(
    new Set([
      ...profile.certificationsAndAudits.productCerts,
      ...profile.certificationsAndAudits.managementSystems,
    ]),
  ).filter(Boolean);
  const mainProducts = Array.from(
    new Set([
      ...profile.categoriesAndProcess.flagshipModels,
      ...profile.categoriesAndProcess.coreCategories,
    ]),
  ).filter(Boolean);

  const coreAdvantages: string[] = [];
  if (profile.tradeAndFlexibility.bulkLeadTimeDays) {
    coreAdvantages.push(`${profile.tradeAndFlexibility.bulkLeadTimeDays}-day bulk turnaround`);
  }
  if (profile.tradeAndFlexibility.sampleLeadTimeDays) {
    coreAdvantages.push(`${profile.tradeAndFlexibility.sampleLeadTimeDays}-day sample delivery`);
  }
  if (profile.factoryCapacity.monthlyCapacity) {
    coreAdvantages.push(`monthly capacity ${profile.factoryCapacity.monthlyCapacity}`);
  }
  if (profile.categoriesAndProcess.materialsAndSpecs.length > 0) {
    coreAdvantages.push(profile.categoriesAndProcess.materialsAndSpecs.slice(0, 3).join(", "));
  }
  if (profile.tradeAndFlexibility.overseasWarehouses.length > 0) {
    coreAdvantages.push(`overseas warehouse: ${profile.tradeAndFlexibility.overseasWarehouses[0]}`);
  }

  return {
    name,
    certifications: certifications.slice(0, 6),
    mainProducts: mainProducts.slice(0, 6),
    coreAdvantages: coreAdvantages.slice(0, 4),
  };
}

function ourSafe(name: string): string {
  return name.trim() || "Our Factory Team";
}

function cleanHumanSnippet(raw: string, maxLen: number): string {
  return raw
    .replace(/^#+\s*/gm, "")
    .replace(/\s*\|\s*#+\s*/g, " — ")
    .replace(/\s*\|\s*/g, " · ")
    .replace(/>\s*/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}
