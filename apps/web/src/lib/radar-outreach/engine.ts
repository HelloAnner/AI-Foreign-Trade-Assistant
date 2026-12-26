import type {
  AntiAiLintIssue,
  AntiAiLintResult,
  EmailGateTier,
  ExtendedRadarSignalType,
  OutreachDraftAttachment,
  OutreachLanguage,
  OutreachPersona,
  OutreachReviewItem,
  OutreachScenario,
  PreSendGateCheck,
  PreSendGateEvaluation,
  RadarAlertRecord,
} from "./types";

/* ==========================================================================
   Deterministic Domain Engine for D4.3 Radar & Outreach UI
   - L1 Radar Diff Normalizer & Deterministic Hash (0% false positive on noise)
   - 14-Day Cooldown Dedup Key
   - Feishu Interactive Card 2.0 & WeCom Markdown Builder
   - Anti-AI 18-Cliche Linter & Auto-Polish
   - 4-Layer Pre-Send Hard Gate Evaluator (85/55, Suppression, MX, <=10MB PDF)
   - IANA Timezone Working Window Calculator (Mon-Fri / GCC Sun-Thu 08:30-17:30)
   - 6-Language Native Business Copy & <=260-char WhatsApp Short Script Engine
   ========================================================================== */

export const MAX_PDF_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB hard ceiling
export const MAX_WHATSAPP_CHARS = 260;
export const MAX_EMAIL_WORDS = 180;

export const SIGNAL_META: Record<
  ExtendedRadarSignalType,
  { label: string; severity: "high" | "medium"; shortTag: string; angleHint: string }
> = {
  new_product_line: {
    label: "新品线发布",
    severity: "high",
    shortTag: "红标 · 新品线",
    angleHint: "亮出对应材质/认证产能，提议寄送对标样品做二供验证",
  },
  factory_expansion: {
    label: "扩产 / 建新厂",
    severity: "high",
    shortTag: "红标 · 扩产",
    angleHint: "切入交期与产能弹性，主打常备毛坯与 25 天快速补货",
  },
  hiring_sourcing: {
    label: "招采购 / 供应链岗",
    severity: "high",
    shortTag: "红标 · 招采购",
    angleHint: "买方正重构供应商池，趁新流程建立前递交源头厂准入包",
  },
  executive_change: {
    label: "高管 / 采购换人",
    severity: "high",
    shortTag: "红标 · 换高管",
    angleHint: "新官上任 90 天最愿试新供应商与降本，送上简明对比表",
  },
  rfq_tender: {
    label: "公开 RFQ 招标",
    severity: "high",
    shortTag: "红标 · 招标",
    angleHint: "直击招标规格与合规认证门槛，附测试报告与快样交期",
  },
  dual_sourcing: {
    label: "双源备份 / China+1",
    severity: "high",
    shortTag: "红标 · 双源备份",
    angleHint: "切入二供备份与交期保险，强调 CE/PED/ISO 与汉堡保税仓",
  },
  trade_show_announcement: {
    label: "参展预告",
    severity: "medium",
    shortTag: "橙标 · 参展预告",
    angleHint: "提前 2 周预约展位 10 分钟面谈，带上定制选型 PDF 拜访",
  },
  competitor_anomaly: {
    label: "重点竞品异常",
    severity: "medium",
    shortTag: "橙标 · 竞品异常",
    angleHint: "向同区 A/B 级大买家精准推送替代方案、交期与报价对比",
  },
  other: {
    label: "其他动态",
    severity: "medium",
    shortTag: "橙标 · 动态",
    angleHint: "结合历史备注轻触达试探需求",
  },
};

export function getSignalMeta(signalType: ExtendedRadarSignalType): {
  label: string;
  severity: "high" | "medium";
  shortTag: string;
  angleHint: string;
} {
  return (
    SIGNAL_META[signalType] ?? {
      label: "其他动态",
      severity: "medium",
      shortTag: "橙标 · 动态",
      angleHint: "结合历史备注轻触达试探需求",
    }
  );
}

export const SCENARIO_META: Record<
  OutreachScenario,
  {
    label: string;
    shortLabel: string;
    wordRange: string;
    attachmentPolicy: string;
    recommendAttachments: boolean;
  }
> = {
  cold_hunter: {
    label: "场景 1 · 冷开发（关键词 / CSV）",
    shortLabel: "场景1 · 冷拓",
    wordRange: "90–130 词",
    attachmentPolicy: "首信默认不挂重附件防降权，仅留索样钩子（可手动勾选）",
    recommendAttachments: false,
  },
  expo_followup: {
    label: "场景 2 · 展会跟进（名片 / 扫码）",
    shortLabel: "场景2 · 展会",
    wordRange: "110–160 词",
    attachmentPolicy: "推荐自动挂载匹配品类 PDF 目录或 55s 定制方案（≤10MB）",
    recommendAttachments: true,
  },
  radar_pursuit: {
    label: "场景 3 · 雷达追击（飞书告警）",
    shortLabel: "场景3 · 雷达",
    wordRange: "80–120 词",
    attachmentPolicy: "按异动信号自动挂载认证包或新品对标表 PDF",
    recommendAttachments: true,
  },
};

export const LANGUAGE_META: Record<
  OutreachLanguage,
  { label: string; nativeName: string; flag: string; greetingHint: string }
> = {
  EN: { label: "英语", nativeName: "English", flag: "EN", greetingHint: "工程顾问直奔主题" },
  DE: { label: "德语", nativeName: "Deutsch", flag: "DE", greetingHint: "Sehr geehrter 严谨参数风格" },
  FR: { label: "法语", nativeName: "Français", flag: "FR", greetingHint: "Bonjour 商务礼仪尊称" },
  ES: { label: "西语", nativeName: "Español", flag: "ES", greetingHint: "Estimado 务实交付风格" },
  AR: { label: "阿语", nativeName: "العربية", flag: "AR", greetingHint: "GCC 工程项目尊称" },
  JA: { label: "日语", nativeName: "日本語", flag: "JA", greetingHint: "標準ビジネス敬語" },
};

export const PERSONA_META: Record<OutreachPersona, { label: string; desc: string }> = {
  engineering_consultant: {
    label: "工程顾问",
    desc: "主打材质公差、PED/API 认证与样品验证参数",
  },
  founder_direct: {
    label: "工厂老板直谈",
    desc: "短平快承诺产能排期、MOQ 弹性与高层直联",
  },
  supply_chain_partner: {
    label: "供应链二供伙伴",
    desc: "强调保税仓缓冲库存、25 天补货与双源降本",
  },
};

/* --- L1 Deterministic Normalizer & Hash (Zero False Positive on Noise) --- */

export function normalizeForRadarDiff(rawText: string): {
  normalized: string;
  strippedNoise: string[];
} {
  const strippedNoise: string[] = [];
  let text = rawText;

  const noiseRules: Array<{ label: string; regex: RegExp }> = [
    {
      label: "页脚版权与年份戳 (© 202x)",
      regex: /(?:©|copyright)\s*\d{4}(?:\s*[-–]\s*\d{4})?[^\n]*/gi,
    },
    {
      label: "动态日期/更新时间",
      regex: /(?:last\s+updated|updated\s+on|today|timestamp|server\s+time)\s*[:：]?\s*[^\n]+/gi,
    },
    {
      label: "Cookie 同意横幅",
      regex: /(?:we\s+use\s+cookies|accept\s+all\s+cookies|cookie\s+settings|datenschutz\s+cookie)[^\n]*/gi,
    },
    {
      label: "会话 Token / CSRF / UTM 参数",
      regex: /(?:session_id|csrf_token|nonce|utm_[a-z]+)=[a-z0-9._-]+/gi,
    },
    {
      label: "访客计数器与随机广告位",
      regex: /(?:visitors\s+online|page\s+views|ad-slot-\d+)\s*[:：]?\s*\d*/gi,
    },
  ];

  for (const rule of noiseRules) {
    if (rule.regex.test(text)) {
      strippedNoise.push(rule.label);
      text = text.replace(rule.regex, " ");
    }
  }

  const normalized = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length >= 6)
    .join("\n")
    .trim();

  return { normalized, strippedNoise };
}

/**
 * Deterministic 64-bit hex digest (browser & Node isomorphic, zero crypto dependency).
 */
export function deterministicHexDigest(input: string): string {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const part1 = (h2 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h1 >>> 0).toString(16).padStart(8, "0");
  return `${part1}${part2}`;
}

export function computeRadarNormalizedHash(rawText: string): {
  hash: string;
  normalized: string;
  strippedNoise: string[];
} {
  const { normalized, strippedNoise } = normalizeForRadarDiff(rawText);
  return {
    hash: deterministicHexDigest(normalized),
    normalized,
    strippedNoise,
  };
}

export function buildRadarDedupKey(
  rootDomain: string,
  signalType: ExtendedRadarSignalType,
  entityToken: string
): string {
  const slug = entityToken
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return `${rootDomain.toLowerCase()}::${signalType}::${slug || "event"}`;
}

export function isWithinCooldownWindow(
  lastNotifiedIso: string,
  nowMs = Date.now(),
  cooldownDays = 14
): boolean {
  const ts = Date.parse(lastNotifiedIso);
  if (!Number.isFinite(ts)) return false;
  return nowMs - ts < cooldownDays * 24 * 3600 * 1000;
}

/* --- Feishu Interactive Card 2.0 & WeCom Markdown Contract --- */

export function buildFeishuInteractiveCard(
  alert: RadarAlertRecord,
  hostBaseUrl = "https://tradepilot.app"
) {
  const meta = getSignalMeta(alert.signalType);
  const template = alert.severity === "high" ? "red" : "orange";
  const deepLink = `${hostBaseUrl.replace(/\/$/, "")}/outreach?draftId=${encodeURIComponent(
    alert.queuedDraftId || alert.suggestedDraftId
  )}&source=radar&alertId=${encodeURIComponent(alert.id)}`;

  return {
    msg_type: "interactive",
    card: {
      schema: "2.0",
      header: {
        template,
        title: {
          tag: "plain_text",
          content: `[${meta.shortTag}] ${alert.companyName} (${alert.countryLabel} · ${alert.grade}级)`,
        },
      },
      body: {
        elements: [
          {
            tag: "markdown",
            content: `**变更证据**：${alert.diffSummary}\n> 新增原句：${alert.afterSnippet}${
              alert.historicalNote ? `\n**历史关联**：${alert.historicalNote}` : ""
            }`,
          },
          { tag: "hr" },
          {
            tag: "markdown",
            content: `**今日切入信预览（${alert.preferredLanguage} 草稿已备）**：\n> **Subject**: ${alert.suggestedSubject}\n> ${alert.suggestedBody.slice(
              0,
              150
            )}…`,
          },
          {
            tag: "column_set",
            columns: [
              {
                tag: "column",
                elements: [
                  {
                    tag: "button",
                    type: "primary",
                    text: { tag: "plain_text", content: "2步审核并入队发信" },
                    behaviors: [{ type: "open_url", default_url: deepLink }],
                  },
                ],
              },
              {
                tag: "column",
                elements: [
                  {
                    tag: "button",
                    type: "default",
                    text: { tag: "plain_text", content: "查看原文变化" },
                    behaviors: [{ type: "open_url", default_url: alert.watchUrl }],
                  },
                ],
              },
            ],
          },
        ],
      },
    },
  };
}

export function buildWecomMarkdownCard(
  alert: RadarAlertRecord,
  hostBaseUrl = "https://tradepilot.app"
): { msgtype: "markdown"; markdown: { content: string } } {
  const meta = getSignalMeta(alert.signalType);
  const color = alert.severity === "high" ? "warning" : "info";
  const deepLink = `${hostBaseUrl.replace(/\/$/, "")}/outreach?draftId=${encodeURIComponent(
    alert.queuedDraftId || alert.suggestedDraftId
  )}&source=radar&alertId=${encodeURIComponent(alert.id)}`;
  return {
    msgtype: "markdown",
    markdown: {
      content: `### <font color="${color}">[${meta.shortTag}]</font> ${alert.companyName}（${alert.countryLabel} · ${alert.grade}级）\n> **变更原句**：${alert.afterSnippet}\n> **历史备注**：${
        alert.historicalNote || "暂无历史备注"
      }\n> **建议切入**：${alert.suggestedSubject}\n\n[👉 2步审核并入队发信](${deepLink}) ｜ [🔗 查看原文](${alert.watchUrl})`,
    },
  };
}

/* --- Anti-AI 18-Cliche Linter & Auto-Polish --- */

export const ANTI_AI_CLICHE_PATTERNS: Array<{
  label: string;
  regex: RegExp;
  replacementHint: string;
}> = [
  {
    label: "hope this email finds you well",
    regex: /hope\s+this\s+(?:email|message)\s+finds\s+you\s+well/gi,
    replacementHint: "删去客套寒暄，第一句直接锚定对方官网型号或展会对话",
  },
  {
    label: "we are a leading manufacturer",
    regex: /we\s+are\s+a\s+leading\s+(?:manufacturer|supplier|factory)/gi,
    replacementHint: "改为具体资质与产线数据（如 14 条 CNC 产线 / CE PED 认证）",
  },
  {
    label: "high quality and competitive price",
    regex: /high\s+quality\s+and\s+(?:competitive|lowest|best)\s+price/gi,
    replacementHint: "替换为具体交期（25天）或检测标准（100% 水压测试）",
  },
  {
    label: "best quality and lowest price",
    regex: /best\s+quality\s+and\s+lowest\s+price/gi,
    replacementHint: "删去空洞低价承诺，改用真实工艺与 MOQ 弹性",
  },
  {
    label: "delve into",
    regex: /\bdelve\s+into\b/gi,
    replacementHint: "典型大模型高频词，改用 review / check",
  },
  {
    label: "synergy",
    regex: /\bsynergy\b/gi,
    replacementHint: "空泛商务黑话，改为具体二供备份或交期衔接",
  },
  {
    label: "unlock your potential",
    regex: /unlock\s+your\s+potential/gi,
    replacementHint: "删去营销腔，直接给具体样品/图纸动作",
  },
  {
    label: "just following up",
    regex: /\bjust\s+following\s+up\b/gi,
    replacementHint: "严禁无增量催促，必须补充测试报告/现货规格等新价值",
  },
  {
    label: "touching base",
    regex: /\btouching\s+base\b/gi,
    replacementHint: "改用具体单据/产品事件切入",
  },
  {
    label: "win-win cooperation",
    regex: /win[-\s]?win\s+(?:cooperation|partnership)/gi,
    replacementHint: "典型中式外贸模板词，直接删除",
  },
  {
    label: "do not hesitate to contact",
    regex: /(?:please\s+)?do\s+not\s+hesitate\s+to\s+contact/gi,
    replacementHint: "改为低门槛二选一轻问题（如“是否需要发 DN50 规格表？”）",
  },
  {
    label: "look forward to hearing from you soon",
    regex: /look\s+forward\s+to\s+hearing\s+from\s+you\s+soon/gi,
    replacementHint: "改用具体下一步动作提问",
  },
  {
    label: "game-changer",
    regex: /\bgame[-\s]?changer\b/gi,
    replacementHint: "删去夸张形容词，改用实测数据",
  },
  {
    label: "revolutionary solution",
    regex: /revolutionary\s+solution/gi,
    replacementHint: "删去夸大措辞",
  },
  {
    label: "ich hoffe es geht Ihnen gut",
    regex: /ich\s+hoffe,?\s+es\s+geht\s+ihnen\s+gut/gi,
    replacementHint: "德语僵硬英译，直接用项目/产品事实开头",
  },
  {
    label: "wir sind ein führender Hersteller",
    regex: /wir\s+sind\s+ein\s+führender\s+hersteller/gi,
    replacementHint: "德语自夸腔，改为 TÜV PED/ISO 具体认证编号",
  },
  {
    label: "j'espère que vous allez bien",
    regex: /j['’]espère\s+que\s+vous\s+allez\s+bien/gi,
    replacementHint: "法语空洞开场白，建议直接切入产品型号",
  },
  {
    label: "espero que este correo le encuentre bien",
    regex: /espero\s+que\s+este\s+correo\s+le\s+encuentre\s+bien/gi,
    replacementHint: "西语直译废话，改为具体交付事实",
  },
];

export function countOutreachWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  // Handle CJK characters as individual words alongside space-delimited Latin/Arabic words
  const cjkMatches = cleaned.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/g) ?? [];
  const latinWords = cleaned
    .replace(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  return latinWords.length + Math.round(cjkMatches.length * 0.55);
}

export function lintOutreachCopy(
  bodyText: string,
  anchoredFacts: string[],
  maxWords = MAX_EMAIL_WORDS
): AntiAiLintResult {
  const matchedCliches: string[] = [];
  const issues: AntiAiLintIssue[] = [];

  for (const rule of ANTI_AI_CLICHE_PATTERNS) {
    rule.regex.lastIndex = 0;
    if (rule.regex.test(bodyText)) {
      matchedCliches.push(rule.label);
      issues.push({
        phrase: rule.label,
        category: "cliche",
        suggestion: rule.replacementHint,
      });
    }
  }

  const wordCount = countOutreachWords(bodyText);
  if (wordCount > maxWords) {
    issues.push({
      phrase: `${wordCount} 词（上限 ${maxWords} 词）`,
      category: "word_limit",
      suggestion: "压缩至 160 词以内，确保海外采购 15 秒内读完",
    });
  }

  // Verify at least 1 concrete fact token (model, material, standard, expo, or numeric anchor) appears
  const lowerBody = bodyText.toLowerCase();
  const factTokens = anchoredFacts
    .flatMap((fact) => fact.match(/[A-Za-z0-9][A-Za-z0-9./-]{2,}/g) ?? [])
    .filter((tok) => tok.length >= 3);
  const factAnchored =
    anchoredFacts.length === 0 ||
    factTokens.some((tok) => lowerBody.includes(tok.toLowerCase())) ||
    /(\b316l\b|\bdn\d+\b|\bpn\d+\b|\bped\b|\bapi\s*6d\b|\biso\s*9001\b|\bhannover\b|\bhamburg\b|\bce\b|\btüv\b|\bastm\b|\bvalve|\bventil|\bvanne|\bválvula)/i.test(
      bodyText
    );

  if (!factAnchored) {
    issues.push({
      phrase: "缺少实体事实锚点",
      category: "missing_fact",
      suggestion: "需至少引用 1 项客户官网型号、认证、展会备注或雷达变更事实",
    });
  }

  return {
    passed: matchedCliches.length === 0 && wordCount <= maxWords && factAnchored,
    wordCount,
    maxWords,
    matchedCliches,
    factAnchored,
    issues,
  };
}

export function autoPolishAntiAiCopy(bodyText: string): string {
  let out = bodyText;
  for (const rule of ANTI_AI_CLICHE_PATTERNS) {
    rule.regex.lastIndex = 0;
    out = out.replace(rule.regex, "");
  }
  return out
    .replace(/[ \t]{2,}/g, " ")
    .replace(/^\s*[,.;:!?-]+\s*/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* --- 4-Layer Pre-Send Hard Gate Evaluator --- */

export function classifyEmailGateTier(confidenceScore: number): EmailGateTier {
  if (confidenceScore >= 85) return "green_auto";
  if (confidenceScore >= 55) return "yellow_catchall";
  return "red_blocked";
}

export function evaluatePreSendHardGate(
  item: OutreachReviewItem,
  allAttachments: OutreachDraftAttachment[]
): PreSendGateEvaluation {
  const tier = classifyEmailGateTier(item.emailConfidence);
  const checks: PreSendGateCheck[] = [];

  // 1. 85 / 55 Email Verification Gate
  if (tier === "green_auto") {
    checks.push({
      id: "email_gate",
      label: "85/55 验活闸门",
      passed: true,
      blocking: false,
      detail: `${item.emailConfidence} 分绿标直发就绪`,
    });
  } else if (tier === "yellow_catchall") {
    const confirmed = Boolean(item.manualApprovedBy);
    checks.push({
      id: "email_gate",
      label: "85/55 验活闸门",
      passed: confirmed,
      blocking: !confirmed,
      code: confirmed ? undefined : "NEEDS_CATCHALL_CONFIRM",
      detail: confirmed
        ? `${item.emailConfidence} 分 Catch-All 已由 ${item.manualApprovedBy} 人工勾选放行`
        : `${item.emailConfidence} 分 Catch-All 需人工勾选确认放行`,
    });
  } else {
    checks.push({
      id: "email_gate",
      label: "85/55 验活闸门",
      passed: false,
      blocking: true,
      code: "ERR_EMAIL_GATE_BLOCKED",
      detail: `${item.emailConfidence} 分 (<55) 触发代码级硬拦截，禁止发信以保护发件域信誉`,
    });
  }

  // 2. Suppression Blacklist Check
  checks.push({
    id: "suppression",
    label: "退订黑名单检查",
    passed: !item.suppressed,
    blocking: item.suppressed,
    code: item.suppressed ? "ERR_SUPPRESSED_RECIPIENT" : undefined,
    detail: item.suppressed
      ? "命中 suppression.jsonl 退订黑名单，已永久禁发"
      : "未命中退订/投诉黑名单",
  });

  // 3. MX & Sequence Circuit-Breaker Check
  const circuitLocked =
    item.sequenceStatus === "replied_circuit_broken" || item.sequenceStatus === "unsubscribed";
  const mxAndCircuitOk = item.mxValid && !circuitLocked;
  checks.push({
    id: "mx_circuit",
    label: "MX 与回信熔断检查",
    passed: mxAndCircuitOk,
    blocking: !mxAndCircuitOk,
    code: circuitLocked
      ? "ERR_SEQUENCE_CIRCUIT_BROKEN"
      : !item.mxValid
      ? "ERR_MX_INVALID"
      : undefined,
    detail: circuitLocked
      ? "该序列已回信硬熔断或退订，禁止自动追发"
      : !item.mxValid
      ? "域名 MX 记录无效，建议切换备用决策人"
      : "MX 有效 · 序列未熔断",
  });

  // 4. PDF Attachment <= 10 MB Size Ceiling
  const attachmentMap = new Map(allAttachments.map((a) => [a.id, a]));
  const totalAttachmentBytes = item.attachmentIds.reduce((sum, id) => {
    const found = attachmentMap.get(id);
    return sum + (found?.sizeBytes ?? 0);
  }, 0);
  const sizeOk = totalAttachmentBytes <= MAX_PDF_ATTACHMENT_BYTES;
  checks.push({
    id: "attachment_size",
    label: "PDF 附件体积校验",
    passed: sizeOk,
    blocking: !sizeOk,
    code: sizeOk ? undefined : "ERR_ATTACHMENT_OVER_10MB",
    detail: sizeOk
      ? `${(totalAttachmentBytes / (1024 * 1024)).toFixed(2)} MB / 10.00 MB（${item.attachmentIds.length} 份附件）`
      : `当前 ${(totalAttachmentBytes / (1024 * 1024)).toFixed(2)} MB 超过 10 MB 硬上限，请精简附件`,
  });

  const canSend = checks.every((c) => c.passed);
  const needsManualConfirm = tier === "yellow_catchall" && !item.manualApprovedBy;

  return {
    canSend,
    needsManualConfirm,
    checks,
    totalAttachmentBytes,
    maxAttachmentBytes: MAX_PDF_ATTACHMENT_BYTES,
  };
}

/* --- Global IANA Timezone Working Window & Jitter Calculator --- */

const GCC_COUNTRIES = new Set(["AE", "SA", "QA", "KW", "BH", "OM"]);

export interface TimezoneWindowInfo {
  timezone: string;
  localTimeLabel: string;
  localWeekday: string;
  inWorkingWindow: boolean;
  workweekLabel: string;
  nextSlotLabel: string;
}

export function computeTimezoneWindow(
  timezone: string,
  countryCode: string,
  now = new Date()
): TimezoneWindowInfo {
  const safeTz = timezone || "UTC";
  const isGcc = GCC_COUNTRIES.has(countryCode.toUpperCase());
  const workweekLabel = isGcc ? "周日–周四 08:30–17:30" : "周一–周五 08:30–17:30";

  let weekday = "Mon";
  let hour = 10;
  let minute = 0;

  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: safeTz,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);

    weekday = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
    hour = Number(parts.find((p) => p.type === "hour")?.value ?? "10") % 24;
    minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  } catch {
    // Fallback to UTC if an unknown IANA zone is provided
    weekday = "Mon";
    hour = now.getUTCHours();
    minute = now.getUTCMinutes();
  }

  const workDays = isGcc
    ? new Set(["Sun", "Mon", "Tue", "Wed", "Thu"])
    : new Set(["Mon", "Tue", "Wed", "Thu", "Fri"]);

  const minutesOfDay = hour * 60 + minute;
  const inWorkingWindow =
    workDays.has(weekday) && minutesOfDay >= 8 * 60 + 30 && minutesOfDay <= 17 * 60 + 30;

  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");

  return {
    timezone: safeTz,
    localTimeLabel: `${hh}:${mm}`,
    localWeekday: weekday,
    inWorkingWindow,
    workweekLabel,
    nextSlotLabel: inWorkingWindow
      ? `窗内可发 · 抖动 +${180 + ((minute * 13) % 280)}s`
      : `窗外顺延 · 次工作日 08:45`,
  };
}

/* --- WhatsApp E.164 & wa.me Launcher --- */

export function cleanWhatsAppDigits(raw: string): string {
  return raw.replace(/[^\d]/g, "");
}

export function buildWhatsAppLaunchUrl(phone: string, script: string): string {
  const digits = cleanWhatsAppDigits(phone);
  if (!digits) return "";
  return `https://wa.me/${digits}?text=${encodeURIComponent(script.trim())}`;
}

export function validateWhatsAppScript(script: string): {
  valid: boolean;
  charCount: number;
  maxChars: number;
} {
  const charCount = script.trim().length;
  return {
    valid: charCount > 0 && charCount <= MAX_WHATSAPP_CHARS,
    charCount,
    maxChars: MAX_WHATSAPP_CHARS,
  };
}

/* --- 6-Language Native Copy Localizer (Preserving Fact Anchors) --- */

export function localizeOutreachDraft(
  item: Pick<
    OutreachReviewItem,
    "companyName" | "contactName" | "scenario" | "anchoredFacts" | "grade"
  >,
  lang: OutreachLanguage,
  persona: OutreachPersona
): { subject: string; bodyText: string; whatsappScript: string } {
  const firstName = item.contactName.split(/\s+/)[0] || "Team";
  const lastName = item.contactName.split(/\s+/).slice(-1)[0] || firstName;
  const fact1 = item.anchoredFacts[0] || "316L DN50–DN250 stainless steel ball valve program";
  const fact2 = item.anchoredFacts[1] || "CE/PED 2014/68/EU & 25-day backup lead time";

  const personaTag: Record<OutreachPersona, Record<OutreachLanguage, string>> = {
    engineering_consultant: {
      EN: "100% hydrostatic testing + EN 10204 3.1 MTC",
      DE: "100 % Druckprüfung nach EN 12266 & 3.1-Abnahmeprüfzeugnis",
      FR: "essai hydrostatique 100 % et certificat EN 10204 3.1",
      ES: "prueba hidrostática 100 % y certificado EN 10204 3.1",
      AR: "اختبار ضغط هيدروستاتيكي 100% وشهادة EN 10204 3.1",
      JA: "全数水圧検査および EN 10204 3.1 ミルシート対応",
    },
    founder_direct: {
      EN: "14 CNC lines in Wenzhou + 50-pc mixed trial MOQ",
      DE: "14 eigene CNC-Linien & 50 Stk. Misch-Erstauftrag direkt ab Werk",
      FR: "14 lignes CNC en direct d'usine et MOQ d'essai de 50 pièces",
      ES: "14 líneas CNC propias y pedido piloto desde 50 unidades",
      AR: "14 خط إنتاج CNC مباشر من المصنع مع حد أدنى مرن 50 قطعة",
      JA: "自社CNC14ライン・最小50個からの混載試作に対応",
    },
    supply_chain_partner: {
      EN: "Hamburg bonded stock (48h EU dispatch) + 25-day replenishment",
      DE: "Hamburger Zolllager (48 h EU-Abruf) & 25 Tage Nachschub",
      FR: "stock sous douane à Hambourg (48 h) et réassort en 25 jours",
      ES: "stock en depósito aduanero en Hamburgo (48 h) y reposición en 25 días",
      AR: "مخزون احتياطي في هامبورغ وشحن خلال 25 يوماً",
      JA: "ハンブルク保税倉庫（48時間出荷）と25日補充体制",
    },
  };

  const strength = personaTag[persona][lang];

  switch (lang) {
    case "DE":
      return {
        subject:
          item.scenario === "radar_pursuit"
            ? `Re: ${fact1.slice(0, 48)} — 25 Tage PED/CE Zweitlieferant`
            : item.scenario === "expo_followup"
            ? `Nachgang Messegespräch — ${item.companyName} / 316L Muster & Datenblatt`
            : `${item.companyName}: 316L/CF8M Armaturen mit TÜV PED 2014/68/EU`,
        bodyText: `Sehr geehrter Herr/Frau ${lastName},\n\nmit Bezug auf ${fact1} bei ${item.companyName} melde ich mich kurz aus unserer Armaturenfertigung (Huafa Precision, ISO 9001 & TÜV PED 2014/68/EU).\n\nFür Ihre ${fact2}-Anforderungen bieten wir ${strength} — passend als verlässlicher Zweitlieferant ohne lange 10-Wochen-Vorlaufzeiten.\n\nSoll ich Ihnen das 316L-Datenblatt samt Vergleichsangebot für ein DN50-Prüfmuster zusenden?\n\nMit freundlichen Grüßen,\nDavid Chen · Huafa Precision Fluid Tech`,
        whatsappScript: `Guten Tag Herr/Frau ${lastName}, hier ist David von Huafa Precision (PED/CE 316L Armaturen). Zu ${fact1.slice(
          0,
          55
        )}: Darf ich Ihnen kurz unser 316L-Datenblatt & 7-Tage-Musterangebot senden?`,
      };
    case "FR":
      return {
        subject:
          item.scenario === "radar_pursuit"
            ? `Suite à votre annonce : ${fact1.slice(0, 45)} — secours PED/CE 25j`
            : `Suivi ${item.companyName} — Vannes inox 316L certifiées PED 2014/68/EU`,
        bodyText: `Bonjour ${firstName},\n\nNous avons relevé votre actualité concernant ${fact1} chez ${item.companyName}.\n\nEn tant qu'usine spécialisée CF8M/316L (CE PED 2014/68/EU & API 6D), nous appuyons déjà des distributeurs européens avec ${strength} pour sécuriser ${fact2}.\n\nSouhaitez-vous recevoir notre fiche technique DN15–DN250 ou un échantillon sous 7 jours ?\n\nCordialement,\nDavid Chen · Huafa Precision Fluid Tech`,
        whatsappScript: `Bonjour ${firstName}, c'est David de Huafa Precision (vannes 316L PED/CE). Suite à ${fact1.slice(
          0,
          50
        )}, puis-je vous envoyer notre catalogue 316L ici ?`,
      };
    case "ES":
      return {
        subject:
          item.scenario === "radar_pursuit"
            ? `Sobre ${fact1.slice(0, 46)} — respaldo 316L en 25 días`
            : `${item.companyName}: Válvulas inox 316L con CE/PED y API 6D`,
        bodyText: `Estimado/a ${firstName},\n\nVimos la actualización de ${item.companyName} sobre ${fact1}.\n\nFabricamos válvulas de bola y mariposa 316L/CF8M (TÜV PED 2014/68/EU, API 6D) con ${strength}, ideal para reforzar ${fact2} sin demoras de 10 semanas.\n\n¿Le comparto la tabla técnica DN50–DN250 y plazo de muestra en 7 días?\n\nSaludos cordiales,\nDavid Chen · Huafa Precision Fluid Tech`,
        whatsappScript: `Hola ${firstName}, soy David de Huafa Precision (válvulas 316L CE/API 6D). Sobre ${fact1.slice(
          0,
          50
        )}, ¿te envío la ficha técnica y muestra en 7 días?`,
      };
    case "AR":
      return {
        subject: `توريد صمامات 316L معتمدة API 6D / PED لمشروع ${item.companyName}`,
        bodyText: `تحية طيبة أستاذ ${firstName}،\n\nاطلعنا على مستجدات ${item.companyName} بخصوص ${fact1}.\n\nنوفر في مصنع Huafa Precision صمامات 316L معتمدة بشهادات API 6D و CE/PED مع ${strength} لدعم ${fact2} بسرعة توريد 25 يوماً.\n\nهل يناسبكم إرسال جدول المواصفات الفنية وعرض عينة اختبار خلال 7 أيام؟\n\nمع التقدير،\nDavid Chen · Huafa Precision`,
        whatsappScript: `مرحباً أستاذ ${firstName}، معك David من Huafa Precision لصمامات 316L المعتمدة API 6D. بخصوص ${fact1.slice(
          0,
          42
        )}، هل أرسل لكم الكتالوج الفني الآن؟`,
      };
    case "JA":
      return {
        subject: `${item.companyName}様｜316L産業用バルブ（PED/API 6D認証・25日納期）のご提案`,
        bodyText: `${lastName}様\n\n初めてご連絡いたします。ステンレスバルブ専門工場 Huafa Precision の David Chen と申します。\n\n貴社の「${fact1}」を拝見いたしました。弊社では TÜV PED / API 6D 認証取得の 316L/CF8M 製品につき、${strength}にて ${fact2} のセカンドソース体制を支援しております。\n\nDN50〜DN250 の技術仕様書と7日間サンプル手配表をお送りしてもよろしいでしょうか。\n\nよろしくお願いいたします。\nDavid Chen · Huafa Precision Fluid Tech`,
        whatsappScript: `${lastName}様、Huafa PrecisionのDavidです。${fact1.slice(
          0,
          36
        )}の件で、316L認証バルブ仕様書（7日サンプル対応）をお送りしてもよろしいでしょうか？`,
      };
    case "EN":
    default:
      return {
        subject:
          item.scenario === "radar_pursuit"
            ? `Re: ${fact1.slice(0, 50)} — 25-day PED/CE 316L backup supply`
            : item.scenario === "expo_followup"
            ? `Great speaking at the booth — ${item.companyName} 316L spec sheet`
            : `${item.companyName}: 316L/CF8M valves with TÜV PED 2014/68/EU`,
        bodyText: `Hi ${firstName},\n\nSaw ${item.companyName}'s update regarding ${fact1}.\n\nWe manufacture 316L/CF8M industrial ball and sanitary valves (TÜV PED 2014/68/EU, API 6D) with ${strength} — built to back up ${fact2} without 10-week bottlenecks.\n\nWorth sending over our DN15–DN250 spec sheet and a 7-day sample benchmark quote?\n\nBest,\nDavid Chen · Huafa Precision Fluid Tech`,
        whatsappScript: `Hi ${firstName}, David from Huafa Precision (TÜV PED 316L valves). Noticed ${fact1.slice(
          0,
          55
        )} — okay if I share our 316L spec sheet & 7-day sample lead time here?`,
      };
  }
}

/* --- Convert Radar Alert into Unified Outreach Review Item (2-Step Flow) --- */

export function convertRadarAlertToOutreachItem(
  alert: RadarAlertRecord,
  overrides?: {
    subject?: string;
    bodyText?: string;
    whatsappScript?: string;
    language?: OutreachLanguage;
    persona?: OutreachPersona;
    attachmentIds?: string[];
    manualApprovedBy?: string;
    approveImmediately?: boolean;
  }
): OutreachReviewItem {
  const now = new Date().toISOString();
  const draftId = alert.queuedDraftId || alert.suggestedDraftId || `drf_rad_${alert.id}`;
  const language = overrides?.language ?? alert.preferredLanguage ?? "EN";
  const persona = overrides?.persona ?? "engineering_consultant";
  const tier = classifyEmailGateTier(alert.targetDmu.confidenceScore);
  const approveNow = Boolean(overrides?.approveImmediately);
  const tzInfo = computeTimezoneWindow(alert.timezone, alert.countryCode);

  return {
    id: draftId,
    sequenceId: `seq_${alert.rootDomain.replace(/[^a-z0-9]/gi, "_")}_radar`,
    rootDomain: alert.rootDomain,
    companyName: alert.companyName,
    countryCode: alert.countryCode,
    countryLabel: alert.countryLabel,
    grade: alert.grade,
    scenario: "radar_pursuit",
    scenarioSourceLabel: `雷达告警 · ${getSignalMeta(alert.signalType).label}`,
    radarAlertId: alert.id,
    boardColumn: approveNow ? "queued_d0" : "draft_review",
    sequenceStatus: approveNow ? "queued_throttled" : "draft_review",
    contactId: alert.targetDmu.id,
    contactName: alert.targetDmu.fullName,
    contactTitle: alert.targetDmu.title,
    contactEmail: alert.targetDmu.email,
    contactWhatsapp: alert.targetDmu.whatsapp || "",
    emailConfidence: alert.targetDmu.confidenceScore,
    emailGateTier: tier,
    manualApprovedBy: overrides?.manualApprovedBy,
    manualApprovedAt: overrides?.manualApprovedBy ? now : undefined,
    suppressed: false,
    mxValid: true,
    timezone: alert.timezone,
    senderAccountId: "smtp_primary_eu",
    senderEmail: "david.chen@huafa-valves.com",
    language,
    persona,
    subject: overrides?.subject ?? alert.suggestedSubject,
    bodyText: overrides?.bodyText ?? alert.suggestedBody,
    whatsappScript: overrides?.whatsappScript ?? alert.suggestedWhatsapp,
    anchoredFacts: [
      alert.afterSnippet,
      ...(alert.historicalNote ? [alert.historicalNote] : []),
    ],
    attachmentIds: overrides?.attachmentIds ?? alert.suggestedAttachmentIds,
    scheduledAt: approveNow
      ? new Date(Date.now() + 240 * 1000).toISOString()
      : undefined,
    jitterSec: 240,
    steps: [
      {
        stepKey: "D0",
        dayOffset: 0,
        angleLabel: `雷达异动切入（${getSignalMeta(alert.signalType).label}）`,
        status: approveNow ? "scheduled" : "draft",
        scheduledAt: approveNow
          ? new Date(Date.now() + 240 * 1000).toISOString()
          : undefined,
        jitterSec: 240,
        rfcMessageId: `<fta.${draftId}.d0@huafa-valves.com>`,
        channel: "email",
      },
      {
        stepKey: "D3",
        dayOffset: 3,
        angleLabel: "补充 TÜV PED/3.1 测试报告与汉堡现货交期",
        status: "pending",
        channel: "email",
      },
      {
        stepKey: "D7",
        dayOffset: 7,
        angleLabel: "欧洲同类大买家替代案例 + 7 天快样",
        status: "pending",
        channel: "email",
      },
      {
        stepKey: "D14",
        dayOffset: 14,
        angleLabel: "轻告别留存二供档案",
        status: "pending",
        channel: "email",
      },
    ],
    createdAt: now,
    updatedAt: now,
    ...(tzInfo.inWorkingWindow ? {} : {}),
  };
}
