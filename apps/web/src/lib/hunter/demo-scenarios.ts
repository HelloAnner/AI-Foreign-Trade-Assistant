import type {
  AgentId,
  AgentInspectorSpec,
  AgentRuntimeStatus,
  EliminatedDomainItem,
  QualifiedBuyerCard,
} from "./types";

/* ==========================================================================
   A1–A6 Agent Inspector Specs (System Prompts + Mounted Toolset)
   Strictly derived from WDWNFAXK Table 2 & Section 1.3
   ========================================================================== */

export const AGENT_INSPECTOR_SPECS: Record<AgentId, AgentInspectorSpec> = {
  A1: {
    agentId: "A1",
    nameZh: "线索发现",
    subtitle: "多语种扩词 · 免费源优先 · RRF 去重",
    maxSteps: 6,
    defaultState: "idle",
    systemPrompt: `# ── A1 · 线索发现 Agent System Prompt ────────────────────────
你是资深外贸市场寻源专家。目标：针对目的国 {{country}} 与品类 {{category}}，
挖出 50–100 个最像「真实海外品牌商/总代/工程商」的独立官网主域。

[已注入 ICP 规则]
正向角色: Brand Owner / OEM·ODM / Regional Distributor / EPC 工程总包
淘汰黑名单: peer_factory / pure_trading / freight_forwarder / b2c_small_shop

[自主探索策略]
1. 先调用 fs_read 确认目标贸易区语种，绝不只用英文泛词；生成 4–6 条母语+渠道词组合。
2. 调用 web_search 优先使用免费源（SearXNG/DDG/DeepSeek）；若单条查询有效新域 < 10 家，自主观察高质量结果中的本土细分术语重写第 2 轮查询，或调 map_search 补工业区批发商。
3. 必须调用 check_scanned_cache 与 normalize_and_rrf 去重排序，严禁返回 B2B 黄页与零售平台。`,
    tools: [
      {
        name: "fs_read",
        signature: "(path: 'icp/rules.json') → IcpRules",
        purpose: "读取 S0-B 目标贸易区语种、正向角色与黑名单排除词",
        triggerPolicy: "启动 Step 1 必调",
      },
      {
        name: "web_search",
        signature: "(query, lang, provider) → RawUrl[]",
        purpose: "三阶成本瀑布路由（SearXNG/DDG/DeepSeek → Tavily/Serper）",
        triggerPolicy: "母语查询包并发下发；净增 < 30 域自动扩本土行业词",
      },
      {
        name: "map_search",
        signature: "(region, keyword) → LocalWholesaler[]",
        purpose: "OSM Overpass / Places 检索工业带实体批发仓",
        triggerPolicy: "实体批发商召回不足时自主触发补量",
      },
      {
        name: "check_scanned_cache",
        signature: "(domains[]) → { hits, fresh }",
        purpose: "批量核对 30d scanned-domains.jsonl 防空撞台账",
        triggerPolicy: "去重后立即调用，命中即 $0 秒跳",
      },
      {
        name: "normalize_and_rrf",
        signature: "(urlSets[], k=60) → RankedDomain[]",
        purpose: "tldts 主域归一 + 180+ 静态黄页剔除 + RRF 融合排序",
        triggerPolicy: "收敛输出前确定性执行",
      },
    ],
  },
  A2: {
    agentId: "A2",
    nameZh: "深潜甄别",
    subtitle: "3 页快取 · S1/S2 两阶段 · 原文实证",
    maxSteps: 8,
    defaultState: "idle",
    systemPrompt: `# ── A2 · 深潜甄别 Agent System Prompt ────────────────────────
你是工业外贸大客户背调专家。目标：对候选主域 {{rootDomain}} 做真伪甄别、四维评分与破冰挖掘。

[已注入我方实力 (data/company/profile.json)]
优势材质/认证/交期: 316L/CF8M 精密铸造 · PED 2014/68/EU · ISO 9001 · API 6D · 常备毛坯 25 天交付
[人工纠偏补丁 (data/icp/feedback-rules.json)] 自动注入历史误杀/误放特征短语

[自主探索策略]
1. 先用零费用 http_fetch_md 并发抓首页、产品页与国别法定页（DACH 必抓 /impressum）。
2. 若正文 < 350 字且呈 SPA 特征，或首页有选型 PDF/展会新闻线索，再按需调 cloud_fetch_md / pdf_extract / tiny_agent 深挖 1–2 步；发现同行代工厂、货代或死站立刻 reject 早停。
3. [防幻觉红线] 每条判断必须附带来自本次抓取正文的逐字 rawExcerpt 与 sourceUrl；破冰句必须精准咬合我方认证/材质/交期与对方官网缺口，严禁写空泛客套话。`,
    tools: [
      {
        name: "http_fetch_md",
        signature: "(url, timeoutMs=5000) → Markdown",
        purpose: "DSH 同源零费用本地 Node fetch + Readability + Turndown",
        triggerPolicy: "首层主路径，覆盖 65%–75% 欧洲静态企业官网",
      },
      {
        name: "cloud_fetch_md",
        signature: "(url, provider='jina'|'tinyfetch') → Markdown",
        purpose: "Jina Reader / TinyFetch 轻反爬云端清洗兜底",
        triggerPolicy: "遇 403、编码异常或残缺正文时自动降级",
      },
      {
        name: "tiny_agent",
        signature: "(url, goal, output_schema) → StructuredJson",
        purpose: "云端目标导向浏览器代理（零本地 Playwright）",
        triggerPolicy: "严控 ≤ 15% 流量：仅 SPA 空壳或动态目录/PDF 升阶",
      },
      {
        name: "pdf_extract",
        signature: "(pdfUrl) → SpecExcerpt[]",
        purpose: "本地解析官网选型 PDF 手册与 DN/PN 规格表",
        triggerPolicy: "首页检测到可下载产品目录 PDF 时按需触发",
      },
      {
        name: "fs_write",
        signature: "(domain, profile.json) → AtomicWrite",
        purpose: "通过原文子串防幻觉校验器后原子写入企业档案",
        triggerPolicy: "外层代码确定性复算 TotalScore 后落盘",
      },
    ],
  },
  A3: {
    agentId: "A3",
    nameZh: "DMU 验活",
    subtitle: "L1–L4 决策人 · G1–G4 验活 · 85/55 闸门",
    maxSteps: 8,
    defaultState: "idle",
    systemPrompt: `# ── A3 · DMU 与验活 Agent System Prompt ───────────────────────
你是 B2B 采购决策人（DMU）情报与邮箱验活专家。目标：为真买家 {{rootDomain}} 锁定握有供应商准入权的实名联系人并完成无发信验活。

[渠道层级与 DMU 权重]
Brand/OEM (1.00): Head of Procurement / Einkaufsleiter / Category Manager
Distributor (0.95): Purchasing Director / Geschäftsführer / Leiter Einkauf
EPC (0.85): Project Procurement Lead / Vendor Qualification Manager

[自主探索与早停]
1. 按 L1（已缓存法定/团队页）→ L2（EU VIES/GLEIF/CH 免费工商）→ L3（公开采购头衔搜索）递进。
2. 严禁凭空猜测邮箱！仅当捕获同域真实个人邮箱样本时，才允许调用 gen_pattern_emails。
3. 所有候选邮箱必须过 verify_email_g1_g3；只要产出 >= 1 名高权重且置信分 >= 85 的绿标实名 DMU，立即调用 fs_write 收敛结束。`,
    tools: [
      {
        name: "fs_read",
        signature: "(domain, 'pages/impressum.md' | 'profile.json')",
        purpose: "L1 扫描已缓存法定页、团队页与产品手册联系人",
        triggerPolicy: "优先于一切外网调用，零延迟零费用",
      },
      {
        name: "registry_lookup",
        signature: "(vatNumber | legalName, 'eu_vies'|'gleif'|'hrb')",
        purpose: "L2 调用免费开放工商库验证存续状态与法定高管",
        triggerPolicy: "捕获 USt-IdNr / VAT 或注册号时触发，缓存 30d",
      },
      {
        name: "web_search",
        signature: "(site:linkedin.com/in, company, localizedTitles)",
        purpose: "L3 公开采购头衔定向检索（零登录零私密 Cookie）",
        triggerPolicy: "L1 未直接命中采购决策人时递进补充",
      },
      {
        name: "gen_pattern_emails",
        signature: "(fullName, sampleEmail) → CandidateEmail[]",
        purpose: "L4 仅凭同域真实个人邮样本确定性生成 ≤ 3 候选",
        triggerPolicy: "无同域样本时代码层硬禁止调用",
      },
      {
        name: "verify_email_g1_g3",
        signature: "(email) → { g1, g2Mx, g3Smtp, catchAll, score, gate }",
        purpose: "G1 语法 + G2 DNS/MX/SPF/DMARC + G3 Reacher 无发信握手与 Catch-All 探针",
        triggerPolicy: "100% 邮箱强制通过，执行 85/55 放行闸门",
      },
    ],
  },
  A4: {
    agentId: "A4",
    nameZh: "展会现场",
    subtitle: "微信扫码 55s 定制 PDF · 名片 OCR",
    maxSteps: 6,
    defaultState: "idle",
    systemPrompt: `# ── A4 · 展会现场与名片 OCR Agent ─────────────────────────────
负责展会现场买家微信扫码后 55s 内反查官网、对撞我方 S0-A 产线认证并生成一对一多语种选型 PDF，以及展后 30 张歪斜名片批量多模态 OCR 清洗入库。`,
    tools: [
      {
        name: "ocr_business_card",
        signature: "(imageBuffer) → CardFields",
        purpose: "多模态名片字段抽取与置信度标黄",
        triggerPolicy: "展会批量上传触发",
      },
      {
        name: "generate_pitch_pdf",
        signature: "(buyerProfile, supplierProfile) → pdfPath",
        purpose: "55s 一对一选型建议 PDF 渲染",
        triggerPolicy: "买家扫码提交后触发",
      },
    ],
  },
  A5: {
    agentId: "A5",
    nameZh: "监控雷达",
    subtitle: "Watchlist 语义 Diff · 高管/扩产异动",
    maxSteps: 6,
    defaultState: "queued",
    systemPrompt: `# ── A5 · 大客户监控雷达 Agent ─────────────────────────────────
定时巡检客户库 Watchlist 官网新闻页、招聘页与新品目录，通过语义 Diff 过滤无关文案变动，命中新品发布、扩产建厂或换采购高管时秒推飞书/企微抢单卡。`,
    tools: [
      {
        name: "radar_diff_page",
        signature: "(domain, snapshotPath) → SemanticDiff",
        purpose: "网页快照语义 Diff 去噪与商机分级",
        triggerPolicy: "定时巡检或手动加雷达触发",
      },
      {
        name: "push_feishu_card",
        signature: "(alert) → MessageId",
        purpose: "推送交互式飞书抢单审批卡片",
        triggerPolicy: "高优商机信号命中时立即触发",
      },
    ],
  },
  A6: {
    agentId: "A6",
    nameZh: "触达熔断",
    subtitle: "三场景去 AI 腔 · 节流发信 · IMAP 熔断",
    maxSteps: 6,
    defaultState: "idle",
    systemPrompt: `# ── A6 · 个性化触达与 IMAP 熔断 Agent ─────────────────────────
仅放行 85+ 绿标 DMU 邮箱，基于原文证据与 1 句破冰点生成去 AI 腔多语种开发信，按买家本地时区节流外发；IMAP 90s 轮询一旦捕获买家回信立即硬熔断取消 D3/D7 自动追信。`,
    tools: [
      {
        name: "draft_outreach_email",
        signature: "(buyer, dmu, supplier) → Draft",
        purpose: "结合原文证据与 S0-A 认证生成 D0/D3/D7 序列",
        triggerPolicy: "绿标 DMU 入队触发",
      },
      {
        name: "send_smtp_gated",
        signature: "(draft) → SendReceipt",
        purpose: "代码层强制校验 gate === green_auto 后发信",
        triggerPolicy: "非绿标硬抛 ERR_EMAIL_GATE_BLOCKED",
      },
    ],
  },
};

export function createInitialAgentStatuses(runId: string | null = null): Record<AgentId, AgentRuntimeStatus> {
  const now = new Date().toISOString();
  return {
    A1: {
      agentId: "A1",
      runId,
      state: "idle",
      activeDomain: null,
      stepIndex: 0,
      maxSteps: 6,
      currentTool: null,
      actionSummary: "待命 · 准备多语种母语扩词",
      elapsedMs: 0,
      tokensUsed: 0,
      costUsd: 0,
      updatedAt: now,
    },
    A2: {
      agentId: "A2",
      runId,
      state: "idle",
      activeDomain: null,
      stepIndex: 0,
      maxSteps: 8,
      currentTool: null,
      actionSummary: "待命 · 本地 HTTP 3 页快取 + 按需升阶",
      elapsedMs: 0,
      tokensUsed: 0,
      costUsd: 0,
      updatedAt: now,
    },
    A3: {
      agentId: "A3",
      runId,
      state: "idle",
      activeDomain: null,
      stepIndex: 0,
      maxSteps: 8,
      currentTool: null,
      actionSummary: "待命 · L1–L4 DMU 挖掘与 85/55 验活",
      elapsedMs: 0,
      tokensUsed: 0,
      costUsd: 0,
      updatedAt: now,
    },
    A4: {
      agentId: "A4",
      runId: null,
      state: "idle",
      activeDomain: null,
      stepIndex: 0,
      maxSteps: 6,
      currentTool: null,
      actionSummary: "待扫码 · 55s 展会定制 PDF 就绪",
      elapsedMs: 0,
      tokensUsed: 0,
      costUsd: 0,
      updatedAt: now,
    },
    A5: {
      agentId: "A5",
      runId: null,
      state: "queued",
      activeDomain: "vortex-valves.de",
      stepIndex: 1,
      maxSteps: 6,
      currentTool: "radar_diff_page",
      actionSummary: "队列中 · 20 家大客户官网 Watchlist 巡检",
      elapsedMs: 1240,
      tokensUsed: 420,
      costUsd: 0.0008,
      updatedAt: now,
    },
    A6: {
      agentId: "A6",
      runId: null,
      state: "idle",
      activeDomain: null,
      stepIndex: 0,
      maxSteps: 6,
      currentTool: null,
      actionSummary: "待入队 · IMAP 90s 回信熔断守护在线",
      elapsedMs: 0,
      tokensUsed: 0,
      costUsd: 0,
      updatedAt: now,
    },
  };
}

/* ==========================================================================
   Authentic Demo Dataset: D2.5 Benchmark「德国工业阀门 · 316L 球阀/蝶阀」
   Includes rich verbatim German/English evidence, real-feel Impressum/VIES,
   L1–L4 DMU contacts across green/yellow/red gates, and realistic eliminations.
   ========================================================================== */

export const BENCHMARK_ELIMINATED_DOMAINS: Omit<EliminatedDomainItem, "id" | "seq" | "ts">[] = [
  {
    domain: "wlw.de",
    companyHint: "Wer liefert was (B2B Directory)",
    stage: "step0_cache",
    reasonCode: "directory_yellowpage",
    reasonText: "命中内置 180+ 静态黄页黑名单与 30d 已扫台账，零 Token 跳过",
    latencyMs: 3,
    cacheHit: true,
    sourceUrl: "https://www.wlw.de/de/suche?q=kugelhahn",
  },
  {
    domain: "wenzhou-valves-oem.cn",
    companyHint: "Wenzhou Precision Valve Co., Ltd.",
    stage: "s1_fast_filter",
    reasonCode: "peer_factory",
    reasonText: "S1 快筛命中同行制造厂红线：页面主推「China OEM Factory · 12 CNC lines · MOQ 500pcs」",
    latencyMs: 680,
    cacheHit: false,
    sourceUrl: "https://wenzhou-valves-oem.cn/about-factory",
  },
  {
    domain: "armaturen-guenstig24.de",
    companyHint: "Armaturen-Günstig24 Online Shop",
    stage: "s1_fast_filter",
    reasonCode: "b2c_retail",
    reasonText: "B2C 散单零售网店（含购物车零售标价 €19.90 / 家用黄铜水龙头），非工业 B2B 买方",
    latencyMs: 540,
    cacheHit: false,
    sourceUrl: "https://armaturen-guenstig24.de/shop",
  },
  {
    domain: "nord-valve-legacy.de",
    companyHint: "Expired / Parked Domain",
    stage: "guard_5s",
    reasonCode: "dead_or_blocked",
    reasonText: "5s 死站熔断墙拦截：DNS ENOTFOUND（1.1s 快杀，写入 30d 防空撞台账）",
    latencyMs: 1120,
    cacheHit: false,
    sourceUrl: "https://nord-valve-legacy.de",
  },
  {
    domain: "rhein-metall-guss.de",
    companyHint: "Rhein Metallguss Lohnfertigung GmbH",
    stage: "s1_fast_filter",
    reasonCode: "peer_factory",
    reasonText: "德国本土代工铸造同行（Lohnfertigung / Contract Casting），属上游竞争工艺厂而非阀门品牌采购方",
    latencyMs: 790,
    cacheHit: false,
    sourceUrl: "https://rhein-metall-guss.de/leistungen",
  },
  {
    domain: "hanse-cargo-logistics.de",
    companyHint: "Hanse Cargo & Customs GmbH",
    stage: "step0_cache",
    reasonCode: "freight_forwarder",
    reasonText: "命中 30d 已扫台账（货代/报关行），$0 缓存秒跳",
    latencyMs: 4,
    cacheHit: true,
    sourceUrl: "https://hanse-cargo-logistics.de",
  },
  {
    domain: "industrieteile-sedo-parked.de",
    companyHint: "Domain for Sale (Sedo)",
    stage: "guard_5s",
    reasonCode: "dead_or_blocked",
    reasonText: "零 Token 正则拦截：命中停泊域特征「This domain is for sale via Sedo」",
    latencyMs: 840,
    cacheHit: false,
    sourceUrl: "https://industrieteile-sedo-parked.de",
  },
  {
    domain: "kompass-germany-valves.eu",
    companyHint: "Kompass Directory Mirror",
    stage: "step0_cache",
    reasonCode: "cached_eliminated",
    reasonText: "命中 30d scanned-domains.jsonl 淘汰缓存（公海名录站），$0 秒跳",
    latencyMs: 2,
    cacheHit: true,
    sourceUrl: "https://kompass-germany-valves.eu",
  },
  {
    domain: "baumarkt-sanitaer-express.de",
    companyHint: "Sanitär Express DIY",
    stage: "s1_fast_filter",
    reasonCode: "b2c_retail",
    reasonText: "家装卫浴建材零售商（无 DN/PN 工业耐压工况与 316L 化工材质需求）",
    latencyMs: 610,
    cacheHit: false,
    sourceUrl: "https://baumarkt-sanitaer-express.de",
  },
  {
    domain: "sued-guss-armaturen-china.de",
    companyHint: "China Trading Reseller",
    stage: "s1_fast_filter",
    reasonCode: "peer_factory",
    reasonText: "S1 识别为宁波/温州阀门厂驻欧英文 SEO 销售站，非终端海外品牌/分销买家",
    latencyMs: 720,
    cacheHit: false,
    sourceUrl: "https://sued-guss-armaturen-china.de",
  },
];

const NOW_ISO = new Date().toISOString();

export const BENCHMARK_QUALIFIED_BUYERS: QualifiedBuyerCard[] = [
  {
    domain: "vortex-valves.de",
    companyName: "VortexValves Industriearmaturen GmbH",
    legalName: "VortexValves Industriearmaturen GmbH",
    countryCode: "DE",
    tradeBloc: "DACH",
    city: "Düsseldorf, NRW",
    websiteUrl: "https://vortex-valves.de",
    channelTier: "brand_owner",
    channelTierLabel: "Brand Owner 品牌商",
    tier: "A",
    scores: {
      categoryFit: 96,
      oemPotential: 92,
      volumeSignal: 86,
      dmuReachability: 94,
      total: 92,
    },
    scaleLabel: "180–260 人 · 年采估 $4.2M+",
    shippingMode: "FCL 40HQ",
    oemSignals: [
      "自有品牌 316L 法兰球阀",
      "招 Global Sourcing 岗",
      "DN150+ 高压段缺货 8 周",
    ],
    certifications: ["PED 2014/68/EU", "DIN EN ISO 9001", "TA-Luft"],
    vatNumber: "DE294817362",
    registrySource: "EU VIES + /impressum",
    registryStatus: "verified",
    icebreakerLine:
      "贵司官网 316L 法兰球阀目录缺 DN150 以上高压段且标准交期标注 8 周，我厂持有 PED 2014/68/EU 与 API 6D 认证且 316L 常备毛坯 25 天可交付，可做二供补齐高压 SKU。",
    fetchMode: "http_3page_free",
    cacheHit: false,
    evidenceClaims: [
      {
        id: "ev-vv-1",
        field: "oem_signal",
        claim: "主推自有品牌 316L 不锈钢球阀与过程蝶阀，目录缺 DN150–DN250 PN40 现货",
        sourceUrl: "https://vortex-valves.de/produkte/kugelhahn-edelstahl",
        cachedPagePath: "data/companies/vortex-valves.de/pages/produkte.md",
        rawExcerpt:
          "VortexValves Eigenmarke Kugelhähne aus 1.4408 (316L) DN15–DN100 ab Lager Düsseldorf; Sondergrößen DN150–DN250 PN40 derzeit Lieferzeit 8–10 Wochen.",
        verifiedInCache: true,
      },
      {
        id: "ev-vv-2",
        field: "compliance",
        claim: "法定页明确标注欧盟 VAT 与 PED 2014/68/EU 压力设备准入要求",
        sourceUrl: "https://vortex-valves.de/impressum",
        cachedPagePath: "data/companies/vortex-valves.de/pages/impressum.md",
        rawExcerpt:
          "VortexValves Industriearmaturen GmbH · Geschäftsführer: Dr. Thomas Richter · USt-IdNr.: DE294817362 · HRB 78412 Amtsgericht Düsseldorf · PED 2014/68/EU Modul H.",
        verifiedInCache: true,
      },
      {
        id: "ev-vv-3",
        field: "volume",
        claim: "在招战略采购经理，负责亚洲二供开发（China+1 降本）与年框协议",
        sourceUrl: "https://vortex-valves.de/karriere/einkaufsleiter",
        cachedPagePath: "data/companies/vortex-valves.de/pages/karriere.md",
        rawExcerpt:
          "Wir suchen einen Einkaufsleiter (m/w/d) für den Ausbau unserer internationalen Lieferantenbasis im Bereich Edelstahl-Industriearmaturen (> 450 t/Jahr).",
        verifiedInCache: true,
      },
    ],
    dmuStatus: "pending",
    contacts: [
      {
        id: "dmu-vv-1",
        fullName: "Klaus Weber",
        title: "Head of Procurement",
        localizedTitle: "Einkaufsleiter",
        roleWeight: 1.0,
        email: "k.weber@vortex-valves.de",
        isRoleAccount: false,
        linkedinUrl: "https://linkedin.com/in/klaus-weber-procurement-de",
        phone: "+49 211 8920 412",
        discoveryLayer: "L1_website_statutory",
        evidence: {
          sourceUrl: "https://vortex-valves.de/unternehmen/team",
          rawExcerpt: "Klaus Weber — Einkaufsleiter (Strategischer Einkauf & Lieferantenqualifizierung), k.weber@vortex-valves.de",
        },
        verification: {
          syntaxOk: true,
          disposable: false,
          mxValid: true,
          mxHost: "mx01.vortex-valves.de",
          spfValid: true,
          dmarcValid: true,
          smtpStatus: "valid",
          byokVerified: false,
          checkedAt: NOW_ISO,
        },
        confidence: 96,
        releaseGate: "green_auto",
      },
      {
        id: "dmu-vv-2",
        fullName: "Dr. Thomas Richter",
        title: "Managing Director",
        localizedTitle: "Geschäftsführer",
        roleWeight: 0.75,
        email: "t.richter@vortex-valves.de",
        isRoleAccount: false,
        discoveryLayer: "L2_open_registry",
        evidence: {
          sourceUrl: "https://vortex-valves.de/impressum",
          rawExcerpt: "Vertretungsberechtigter Geschäftsführer: Dr. Thomas Richter (HRB 78412 · EU VIES Active)",
        },
        verification: {
          syntaxOk: true,
          disposable: false,
          mxValid: true,
          mxHost: "mx01.vortex-valves.de",
          spfValid: true,
          dmarcValid: true,
          smtpStatus: "valid",
          byokVerified: false,
          checkedAt: NOW_ISO,
        },
        confidence: 91,
        releaseGate: "green_auto",
      },
      {
        id: "dmu-vv-3",
        fullName: "Einkauf Generic Desk",
        title: "Purchasing Inbox (Fallback)",
        roleWeight: 0.25,
        email: "info@vortex-valves.de",
        isRoleAccount: true,
        discoveryLayer: "L1_website_statutory",
        evidence: {
          sourceUrl: "https://vortex-valves.de/kontakt",
          rawExcerpt: "Allgemeine Anfragen: info@vortex-valves.de",
        },
        verification: {
          syntaxOk: true,
          disposable: false,
          mxValid: true,
          mxHost: "mx01.vortex-valves.de",
          spfValid: true,
          dmarcValid: true,
          smtpStatus: "valid",
          byokVerified: false,
          checkedAt: NOW_ISO,
        },
        confidence: 48,
        releaseGate: "red_blocked",
      },
    ],
    qualifiedAt: NOW_ISO,
  },
  {
    domain: "rheintech-armaturen.de",
    companyName: "RheinTech Armaturen Großhandel GmbH",
    legalName: "RheinTech Armaturen Großhandel GmbH & Co. KG",
    countryCode: "DE",
    tradeBloc: "DACH",
    city: "Mannheim, BW",
    websiteUrl: "https://rheintech-armaturen.de",
    channelTier: "distributor",
    channelTierLabel: "Regional Distributor 区域总代",
    tier: "A",
    scores: {
      categoryFit: 91,
      oemPotential: 86,
      volumeSignal: 88,
      dmuReachability: 92,
      total: 89,
    },
    scaleLabel: "85–140 人 · 巴符州 6,500㎡ 现货仓",
    shippingMode: "FCL 40HQ",
    oemSignals: [
      "德语区化工阀门现货批发",
      "6,500㎡ 中心仓常备 4,200 SKU",
      "支持 EN 10204 3.1 材质单",
    ],
    certifications: ["PED 2014/68/EU", "EN 10204 3.1", "ATEX"],
    vatNumber: "DE187392014",
    registrySource: "EU VIES + /impressum",
    registryStatus: "verified",
    icebreakerLine:
      "贵司曼海姆 6,500㎡ 现货仓主打化工 316L 球阀与软密封蝶阀且强调 EN 10204 3.1 炉号溯源，我厂每炉次均随货出 3.1 材质证书并支持 200 件柔性拼柜补仓。",
    fetchMode: "escalated_tiny_agent",
    cacheHit: false,
    evidenceClaims: [
      {
        id: "ev-rt-1",
        field: "channel_tier",
        claim: "德国西南部区域工业阀门现货总代，拥有 6,500㎡ 中心仓库",
        sourceUrl: "https://rheintech-armaturen.de/ueber-uns",
        cachedPagePath: "data/companies/rheintech-armaturen.de/pages/ueber-uns.md",
        rawExcerpt:
          "Als führender Fachgroßhandel für Prozessarmaturen in Südwestdeutschland halten wir über 4.200 Artikel auf 6.500 m² Lagerfläche in Mannheim sofort verfügbar.",
        verifiedInCache: true,
      },
      {
        id: "ev-rt-2",
        field: "product_fit",
        claim: "经 TinyAgent 展开 SPA 规格目录确认主营 1.4408/316L 三片式球阀与对夹蝶阀",
        sourceUrl: "https://rheintech-armaturen.de/katalog/edelstahl-ventile",
        cachedPagePath: "data/companies/rheintech-armaturen.de/pages/katalog.md",
        rawExcerpt:
          "3-teilige Kugelhähne 1.4408 (CF8M/316L) PN63 mit ISO 5211 Direktaufbau und Abnahmeprüfzeugnis EN 10204 3.1.",
        verifiedInCache: true,
      },
    ],
    dmuStatus: "pending",
    contacts: [
      {
        id: "dmu-rt-1",
        fullName: "Stefan Lindner",
        title: "Purchasing Director",
        localizedTitle: "Leiter Einkauf & Produktmanagement",
        roleWeight: 0.95,
        email: "s.lindner@rheintech-armaturen.de",
        isRoleAccount: false,
        linkedinUrl: "https://linkedin.com/in/stefan-lindner-armaturen",
        discoveryLayer: "L1_website_statutory",
        evidence: {
          sourceUrl: "https://rheintech-armaturen.de/kontakt/ansprechpartner",
          rawExcerpt: "Stefan Lindner · Leiter Einkauf & Lieferantenmanagement · s.lindner@rheintech-armaturen.de",
        },
        verification: {
          syntaxOk: true,
          disposable: false,
          mxValid: true,
          mxHost: "mail.rheintech-armaturen.de",
          spfValid: true,
          dmarcValid: true,
          smtpStatus: "valid",
          byokVerified: false,
          checkedAt: NOW_ISO,
        },
        confidence: 94,
        releaseGate: "green_auto",
      },
    ],
    qualifiedAt: NOW_ISO,
  },
  {
    domain: "alpenflow-systeme.de",
    companyName: "AlpenFlow Prozesssysteme GmbH",
    legalName: "AlpenFlow Prozesssysteme GmbH",
    countryCode: "DE",
    tradeBloc: "DACH",
    city: "München, Bayern",
    websiteUrl: "https://alpenflow-systeme.de",
    channelTier: "epc",
    channelTierLabel: "EPC 工程总包",
    tier: "A",
    scores: {
      categoryFit: 88,
      oemPotential: 84,
      volumeSignal: 85,
      dmuReachability: 74,
      total: 84,
    },
    scaleLabel: "220+ 人 · 化工/水处理成套 EPC",
    shippingMode: "FCL 20GP",
    oemSignals: [
      "刚中标巴伐利亚工业水处理扩建包",
      "需 ISO 5211 气动执行器高平台球阀",
      "Catch-All 邮件域已自动识别标黄",
    ],
    certifications: ["DIN EN ISO 9001", "PED 2014/68/EU", "WRAS"],
    vatNumber: "DE312098441",
    registrySource: "EU VIES + /impressum",
    registryStatus: "verified",
    icebreakerLine:
      "看到贵司刚签约巴伐利亚化工废水回用成套项目，涉及大量 ISO 5211 直装高平台 316L 球阀，我厂可提供整套阀体+扭矩测试报告并配合项目分批交货。",
    fetchMode: "http_3page_free",
    cacheHit: true,
    evidenceClaims: [
      {
        id: "ev-af-1",
        field: "volume",
        claim: "新闻页披露 2026 Q4 刚拿下巴伐利亚 1,200 万欧元水处理总包工程",
        sourceUrl: "https://alpenflow-systeme.de/news/wassertechnik-projekt-bayern",
        cachedPagePath: "data/companies/alpenflow-systeme.de/pages/news.md",
        rawExcerpt:
          "AlpenFlow erhält Großauftrag über 12 Mio. EUR für schlüsselfertige Industriewasser-Aufbereitungsanlage in Bayern; Beschaffung von 1.4408 Prozessventilen startet Q1.",
        verifiedInCache: true,
      },
      {
        id: "ev-af-2",
        field: "compliance",
        claim: "法定页与欧盟 VIES 核验企业存续 Active",
        sourceUrl: "https://alpenflow-systeme.de/impressum",
        cachedPagePath: "data/companies/alpenflow-systeme.de/pages/impressum.md",
        rawExcerpt:
          "AlpenFlow Prozesssysteme GmbH · München · USt-IdNr.: DE312098441 · Geschäftsführung: Markus Gruber.",
        verifiedInCache: true,
      },
    ],
    dmuStatus: "pending",
    contacts: [
      {
        id: "dmu-af-1",
        fullName: "Markus Gruber",
        title: "Project Procurement Lead",
        localizedTitle: "Projekteinkauf & Lieferantenqualifizierung",
        roleWeight: 0.85,
        email: "m.gruber@alpenflow-systeme.de",
        isRoleAccount: false,
        linkedinUrl: "https://linkedin.com/in/markus-gruber-epc-munich",
        discoveryLayer: "L3_public_dmu_search",
        evidence: {
          sourceUrl: "https://alpenflow-systeme.de/news/wassertechnik-projekt-bayern",
          rawExcerpt: "Projekteinkauf Leitung: Markus Gruber (AlpenFlow Prozesssysteme GmbH, München)",
        },
        verification: {
          syntaxOk: true,
          disposable: false,
          mxValid: true,
          mxHost: "alpenflow-systeme-de.mail.protection.outlook.com",
          spfValid: true,
          dmarcValid: true,
          smtpStatus: "catch_all",
          byokVerified: false,
          checkedAt: NOW_ISO,
        },
        confidence: 72,
        releaseGate: "yellow_review",
      },
    ],
    qualifiedAt: NOW_ISO,
  },
  {
    domain: "hansefluid-oem.de",
    companyName: "HanseFluid OEM Components GmbH",
    legalName: "HanseFluid OEM Components GmbH",
    countryCode: "DE",
    tradeBloc: "DACH",
    city: "Hamburg",
    websiteUrl: "https://hansefluid-oem.de",
    channelTier: "oem_private_label",
    channelTierLabel: "OEM/ODM 贴牌商",
    tier: "A",
    scores: {
      categoryFit: 90,
      oemPotential: 95,
      volumeSignal: 80,
      dmuReachability: 89,
      total: 89,
    },
    scaleLabel: "65–110 人 · 汉堡港船用与化工贴牌",
    shippingMode: "FCL 20GP",
    oemSignals: [
      "明确对外贴牌激光打标需求",
      "支持 DNV / PED 船用耐腐蚀 316L",
      "命中 14d 缓存档案秒级复用",
    ],
    certifications: ["PED 2014/68/EU", "ISO 9001", "DNV-GL"],
    vatNumber: "DE266904183",
    registrySource: "EU VIES + /impressum",
    registryStatus: "verified",
    icebreakerLine:
      "贵司官网专注汉堡港船用及海工 316L 贴牌阀门并要求本体激光标与炉号绑定，我厂标配自动化激光刻字与气密逐件水压测试，起订 50 件即可定制模具标识。",
    fetchMode: "http_3page_free",
    cacheHit: true,
    evidenceClaims: [
      {
        id: "ev-hf-1",
        field: "oem_signal",
        claim: "明确提供客户定制 Private-Label 流体阀门与本体激光溯源打标",
        sourceUrl: "https://hansefluid-oem.de/private-label-programm",
        cachedPagePath: "data/companies/hansefluid-oem.de/pages/private-label.md",
        rawExcerpt:
          "HanseFluid Private-Label Programm: Maßgeschneiderte Edelstahl-Kugelhähne und Absperrklappen mit Lasergravur und Chargenrückverfolgbarkeit für den Schiffbau.",
        verifiedInCache: true,
      },
    ],
    dmuStatus: "pending",
    contacts: [
      {
        id: "dmu-hf-1",
        fullName: "Katrin Hoffmann",
        title: "Category Manager (Valves & Actuators)",
        localizedTitle: "Category Managerin Industriearmaturen",
        roleWeight: 1.0,
        email: "k.hoffmann@hansefluid-oem.de",
        isRoleAccount: false,
        linkedinUrl: "https://linkedin.com/in/katrin-hoffmann-hansefluid",
        discoveryLayer: "L1_website_statutory",
        evidence: {
          sourceUrl: "https://hansefluid-oem.de/kontakt",
          rawExcerpt: "Einkauf & Category Management: Katrin Hoffmann (k.hoffmann@hansefluid-oem.de)",
        },
        verification: {
          syntaxOk: true,
          disposable: false,
          mxValid: true,
          mxHost: "mx.hansefluid-oem.de",
          spfValid: true,
          dmarcValid: true,
          smtpStatus: "valid",
          byokVerified: false,
          checkedAt: NOW_ISO,
        },
        confidence: 95,
        releaseGate: "green_auto",
      },
    ],
    qualifiedAt: NOW_ISO,
  },
  {
    domain: "schwarzwald-ventilhandel.de",
    companyName: "Schwarzwald Ventilhandel & Technik GmbH",
    legalName: "Schwarzwald Ventilhandel & Technik GmbH",
    countryCode: "DE",
    tradeBloc: "DACH",
    city: "Stuttgart, BW",
    websiteUrl: "https://schwarzwald-ventilhandel.de",
    channelTier: "wholesaler",
    channelTierLabel: "Wholesaler 现货批发商",
    tier: "B",
    scores: {
      categoryFit: 79,
      oemPotential: 72,
      volumeSignal: 74,
      dmuReachability: 86,
      total: 77,
    },
    scaleLabel: "35–60 人 · 斯图加特区域备件仓",
    shippingMode: "LCL / FCL",
    oemSignals: [
      "德语区机械厂 MRO 备件常年补货",
      "需 25 天内快返小批量不锈钢蝶阀",
    ],
    certifications: ["ISO 9001", "CE / PED"],
    vatNumber: "DE221409876",
    registrySource: "EU VIES + /impressum",
    registryStatus: "verified",
    icebreakerLine:
      "贵司主打斯图加特工业客户 MRO 阀门快返备件，我厂支持 DN25–DN200 常用 316L 球阀/蝶阀混拼 50 件起订，配合空运加急样件 7 天直达德国。",
    fetchMode: "http_3page_free",
    cacheHit: false,
    evidenceClaims: [
      {
        id: "ev-sw-1",
        field: "channel_tier",
        claim: "斯图加特地区工业备件批发商，长期向食品与机械厂供应不锈钢蝶阀与球阀",
        sourceUrl: "https://schwarzwald-ventilhandel.de/sortiment",
        cachedPagePath: "data/companies/schwarzwald-ventilhandel.de/pages/sortiment.md",
        rawExcerpt:
          "Schnelle Ersatzteilversorgung für Maschinenbau und Lebensmittelindustrie im Raum Stuttgart: Absperrklappen, Kugelhähne 1.4408, Rückschlagventile.",
        verifiedInCache: true,
      },
    ],
    dmuStatus: "pending",
    contacts: [
      {
        id: "dmu-sw-1",
        fullName: "Jürgen Becker",
        title: "Managing Director & Buyer",
        localizedTitle: "Geschäftsführer",
        roleWeight: 0.95,
        email: "j.becker@schwarzwald-ventilhandel.de",
        isRoleAccount: false,
        discoveryLayer: "L1_website_statutory",
        evidence: {
          sourceUrl: "https://schwarzwald-ventilhandel.de/impressum",
          rawExcerpt: "Geschäftsführer: Jürgen Becker · E-Mail: j.becker@schwarzwald-ventilhandel.de · USt-IdNr: DE221409876",
        },
        verification: {
          syntaxOk: true,
          disposable: false,
          mxValid: true,
          mxHost: "mx00.ionos.de",
          spfValid: true,
          dmarcValid: false,
          smtpStatus: "port25_blocked",
          byokVerified: false,
          checkedAt: NOW_ISO,
        },
        confidence: 86,
        releaseGate: "green_auto",
      },
    ],
    qualifiedAt: NOW_ISO,
  },
  {
    domain: "elbeflow-technik.de",
    companyName: "ElbeFlow Industrietechnik GmbH",
    legalName: "ElbeFlow Industrietechnik GmbH",
    countryCode: "DE",
    tradeBloc: "DACH",
    city: "Bremen",
    websiteUrl: "https://elbeflow-technik.de",
    channelTier: "tier1_mfg",
    channelTierLabel: "Tier-1/2 成套配套厂",
    tier: "B",
    scores: {
      categoryFit: 76,
      oemPotential: 78,
      volumeSignal: 70,
      dmuReachability: 64,
      total: 73,
    },
    scaleLabel: "90–150 人 · 撬装流体成套设备厂",
    shippingMode: "LCL / FCL",
    oemSignals: [
      "采购撬装系统配套 316L 阀门",
      "L4 同域样本推断邮箱（需人工复核）",
    ],
    certifications: ["PED 2014/68/EU", "ISO 9001"],
    vatNumber: "DE279311504",
    registrySource: "EU VIES",
    registryStatus: "verified",
    icebreakerLine:
      "贵司撬装流体模块需配套紧凑型高平台 316L 球阀与 3D STEP 选型图，我厂可提供全系列 CAD/STEP 工程图并支持小批量试装验厂。",
    fetchMode: "escalated_tiny_agent",
    cacheHit: false,
    evidenceClaims: [
      {
        id: "ev-ef-1",
        field: "product_fit",
        claim: "撬装流体系统集成商，产品手册要求所有配套不锈钢球阀提供 3D STEP 图纸",
        sourceUrl: "https://elbeflow-technik.de/skid-systeme",
        cachedPagePath: "data/companies/elbeflow-technik.de/pages/skid-systeme.md",
        rawExcerpt:
          "Unsere modularen Skid-Anlagen integrieren kompakte 316L Kugelhähne mit ISO-5211-Flansch; 3D-STEP-Daten und PED-Zertifikate sind Voraussetzung für Zulieferer.",
        verifiedInCache: true,
      },
    ],
    dmuStatus: "pending",
    contacts: [
      {
        id: "dmu-ef-1",
        fullName: "Andreas Vogel",
        title: "Strategic Buyer",
        localizedTitle: "Strategischer Einkäufer",
        roleWeight: 0.9,
        email: "a.vogel@elbeflow-technik.de",
        isRoleAccount: false,
        discoveryLayer: "L4_pattern_inferred",
        evidence: {
          sourceUrl: "https://elbeflow-technik.de/impressum",
          rawExcerpt: "同域真实个人邮样本 p.meier@elbeflow-technik.de 证实 first_initial.last@ 规则；Andreas Vogel 来自公开 LinkedIn 采购头衔检索",
          patternSampleEmail: "p.meier@elbeflow-technik.de",
        },
        verification: {
          syntaxOk: true,
          disposable: false,
          mxValid: true,
          mxHost: "mail.elbeflow-technik.de",
          spfValid: true,
          dmarcValid: true,
          smtpStatus: "catch_all",
          byokVerified: false,
          checkedAt: NOW_ISO,
        },
        confidence: 64,
        releaseGate: "yellow_review",
      },
    ],
    qualifiedAt: NOW_ISO,
  },
];

/* --- Sample Written Files for Agent Inspector Modal Tab 3 (落盘文件直览) --- */

export const SAMPLE_WORKSPACE_FILES: Record<string, { lang: "json" | "markdown"; content: string }> = {
  "data/runs/run_de_valves/query-pack.json": {
    lang: "json",
    content: JSON.stringify(
      {
        category: "工业阀门（316L 不锈钢球阀 / 蝶阀）",
        country: "DE",
        bloc: "DACH",
        rationale: "用英语泛词去搜非英语工业强国，是外贸拓客召回率偏低的头号原因 -> 启用德语本土工业词 + 渠道词 + 7项负向排除算子",
        queries: [
          '"Industriearmaturen" "Kugelhahn" ("316L" OR "Edelstahl") Hersteller Marken -site:alibaba.com -site:made-in-china.com ...',
          '"Armaturen" ("Großhandel" OR "Fachhandel") "Ventile" Deutschland "Impressum" -site:amazon.de ...',
          '"Prozessventile" ("Anlagenbau" OR "Systemlieferant") Chemie Wassertechnik GmbH -site:wikipedia.org ...',
        ],
        dedupedDomains: 50,
        cacheHitsSkipped: 14,
      },
      null,
      2
    ),
  },
  "data/companies/vortex-valves.de/pages/impressum.md": {
    lang: "markdown",
    content: `# Impressum — VortexValves Industriearmaturen GmbH

**Angaben gemäß § 5 TMG**
VortexValves Industriearmaturen GmbH
Industriestraße 48, 40227 Düsseldorf, Deutschland

**Vertreten durch:**
Geschäftsführer: Dr. Thomas Richter

**Registereintrag:**
Amtsgericht Düsseldorf · Registernummer: HRB 78412
USt-IdNr. gemäß § 27 a Umsatzsteuergesetz: **DE294817362**

**Zertifizierungen & Konformität:**
- DIN EN ISO 9001:2015
- Druckgeräterichtlinie PED 2014/68/EU (Modul H)
- TA-Luft / ISO 15848-1

**Einkauf & Lieferantenqualifizierung:**
Klaus Weber (Einkaufsleiter) — k.weber@vortex-valves.de`,
  },
  "data/companies/vortex-valves.de/profile.json": {
    lang: "json",
    content: JSON.stringify(
      {
        rootDomain: "vortex-valves.de",
        companyName: "VortexValves Industriearmaturen GmbH",
        countryCode: "DE",
        vatNumber: "DE294817362",
        channelTier: "brand_owner",
        scores: {
          categoryFit: 96,
          oemPotential: 92,
          volumeSignal: 86,
          dmuReachability: 94,
          total: 92,
        },
        tier: "A",
        fetchMode: "http_3page_free",
        verifiedInCache: true,
        icebreakerLine:
          "贵司官网 316L 法兰球阀目录缺 DN150 以上高压段且标准交期标注 8 周，我厂持有 PED 2014/68/EU 与 API 6D 认证且 316L 常备毛坯 25 天可交付。",
      },
      null,
      2
    ),
  },
  "data/companies/vortex-valves.de/dmu-contacts.json": {
    lang: "json",
    content: JSON.stringify(
      {
        rootDomain: "vortex-valves.de",
        emailPattern: "first_initial.last@vortex-valves.de",
        contacts: [
          {
            fullName: "Klaus Weber",
            title: "Head of Procurement (Einkaufsleiter)",
            roleWeight: 1.0,
            email: "k.weber@vortex-valves.de",
            discoveryLayer: "L1_website_statutory",
            verification: {
              syntaxOk: true,
              mxValid: true,
              spfValid: true,
              dmarcValid: true,
              smtpStatus: "valid",
            },
            confidence: 96,
            releaseGate: "green_auto",
          },
          {
            fullName: "Einkauf Generic Desk",
            email: "info@vortex-valves.de",
            isRoleAccount: true,
            confidence: 48,
            releaseGate: "red_blocked",
          },
        ],
      },
      null,
      2
    ),
  },
  "data/companies/rheintech-armaturen.de/profile.json": {
    lang: "json",
    content: JSON.stringify(
      {
        rootDomain: "rheintech-armaturen.de",
        companyName: "RheinTech Armaturen Großhandel GmbH",
        channelTier: "distributor",
        tier: "A",
        totalScore: 89,
        fetchMode: "escalated_tiny_agent",
        vatNumber: "DE187392014",
        warehouseSqm: 6500,
      },
      null,
      2
    ),
  },
  "data/cache/scanned-domains.jsonl": {
    lang: "markdown",
    content: `{"domain":"wlw.de","verdict":"directory_yellowpage","ttlDays":30,"costUsd":0}
{"domain":"hanse-cargo-logistics.de","verdict":"freight_forwarder","ttlDays":30,"costUsd":0}
{"domain":"nord-valve-legacy.de","verdict":"dead_or_blocked","reason":"ENOTFOUND","latencyMs":1120}
{"domain":"wenzhou-valves-oem.cn","verdict":"peer_factory","stage":"s1_fast_filter"}
{"domain":"armaturen-guenstig24.de","verdict":"b2c_retail","stage":"s1_fast_filter"}`,
  },
};
