import type { CompanyProfile, CoreAgentId, FeedbackRule, IcpProfile } from "@fta/shared";

export interface AgentToolDescriptor {
  name: string;
  description: string;
  ioBoundary: string;
}

export interface AgentPromptBlueprint {
  agentId: CoreAgentId;
  name: string;
  roleTitle: string;
  maxSteps: number;
  tools: AgentToolDescriptor[];
  systemPrompt: string;
}

export const AGENT_MOUNTED_TOOLS: Record<CoreAgentId, AgentToolDescriptor[]> = {
  A1: [
    {
      name: "fs_read",
      description: "读取 data/icp/icp.json 获取目标贸易区、买方角色、黑名单与语种规则",
      ioBoundary: "path -> JSON",
    },
    {
      name: "web_search",
      description: "免费开源优先多源联网搜索（SearXNG / DuckDuckGo / DeepSeek / Tavily / Serper / TinySearch）",
      ioBoundary: "(query, lang, provider) -> RawSearchHit[]",
    },
    {
      name: "map_search",
      description: "OSM Overpass / Nominatim 或 Places 工业区实体批发商与仓储目录检索",
      ioBoundary: "(query, region) -> RawSearchHit[]",
    },
    {
      name: "check_scanned_cache",
      description: "批量查询 30 天全局已扫台账 scanned-domains.jsonl，零成本跳过已淘汰域名",
      ioBoundary: "rootDomain[] -> cached verdict map",
    },
    {
      name: "normalize_and_rrf",
      description: "tldts 主域归一 + 180+ 黄页/社媒黑名单剔除 + 多源 RRF (k=60) 融合排序截断",
      ioBoundary: "RawSearchHit[] -> CandidateDomain[] (50~100)",
    },
  ],
  A2: [
    {
      name: "http_fetch_md",
      description: "DSH 同源零费用本地 Node fetch + HTML-to-GFM-Markdown（5s 熔断、<=3 跳、<=2MB）",
      ioBoundary: "url -> Markdown + links + spaDetected",
    },
    {
      name: "cloud_fetch_md",
      description: "Jina Reader / TinyFetch / Firecrawl 轻 JS 与反爬兜底清洗层",
      ioBoundary: "url -> Markdown",
    },
    {
      name: "tiny_agent",
      description: "按需云端目标导向浏览器代理（严控 <=15% 流量，max 4 步，20s 超时）",
      ioBoundary: "(url, goal, schema) -> Markdown + structuredData",
    },
    {
      name: "pdf_extract",
      description: "本地 pdf-parse 解析官网发现的产品目录/选型手册 PDF 提取 SKU 与材质认证",
      ioBoundary: "pdfUrl -> extractedText",
    },
    {
      name: "fs_read / fs_write",
      description: "读 S0-A 我方实力 profile.json、S0-B ICP 与 feedback-rules.json；原子落盘客户档案与原文证据",
      ioBoundary: "domain + Zod payload -> companies/<domain>/profile.json",
    },
  ],
  A3: [
    {
      name: "fs_read",
      description: "读取已缓存的 /impressum、/team、/contact 页面与 profile.json",
      ioBoundary: "domain -> cached pages",
    },
    {
      name: "registry_lookup",
      description: "调用 EU VIES / GLEIF / UK Companies House / INPI Sirene 免费工商库验真",
      ioBoundary: "(companyName, vat) -> registry record",
    },
    {
      name: "web_search",
      description: "定向公开检索采购决策人头衔（site:linkedin.com/in + 多语种采购头衔）",
      ioBoundary: "(query) -> public profiles",
    },
    {
      name: "gen_pattern_emails",
      description: "仅在命中同域真实个人邮箱样本时确定性生成 <=3 条受控候选邮箱",
      ioBoundary: "(fullName, sampleEmail) -> L4 candidates",
    },
    {
      name: "verify_email_g1_g3",
      description: "执行 G1 语法 + G2 DNS MX/SPF/DMARC + G3 Reacher 无发信握手与 Catch-All 探测",
      ioBoundary: "email -> confidence + 85/55 gate",
    },
    {
      name: "fs_write",
      description: "原子落盘 companies/<domain>/dmu-contacts.json",
      ioBoundary: "DmuContactsFile -> disk",
    },
  ],
  A4: [
    { name: "fs_read", description: "读取我方工厂实力与 PDF 武器书架", ioBoundary: "path -> JSON" },
    { name: "http_fetch_md", description: "15s 硬超时极速背调客户官网", ioBoundary: "url -> Markdown" },
    { name: "render_pdf", description: "纯 TS 生成 1-2 页一对一定制介绍书 PDF", ioBoundary: "payload -> proposal.pdf" },
    { name: "fs_write", description: "归档至 companies/<domain>/expo/", ioBoundary: "files -> disk" },
  ],
  A5: [
    { name: "http_fetch_md", description: "拉取监控目标官网新品与新闻快照", ioBoundary: "url -> Markdown" },
    { name: "web_search", description: "检索高管变动/扩产/展会动态", ioBoundary: "query -> hits" },
    { name: "push_feishu", description: "语义去噪后推送飞书/企微切入卡片", ioBoundary: "alert -> webhook" },
  ],
  A6: [
    { name: "fs_list / fs_read", description: "通读单客文件夹 360° 档案与证据", ioBoundary: "domain -> files" },
    { name: "draft_msg", description: "按母语与我方优势生成去 AI 腔开发信与 WhatsApp 话术", ioBoundary: "context -> draft" },
    { name: "send_smtp / sync_imap", description: "过 85 分闸门节流发信并在 IMAP 回信时硬熔断序列", ioBoundary: "msg -> status" },
  ],
};

/**
 * 5-Section System Prompt Skeletons (PDF #2 WDWNFAXK §1.3):
 * 1. Role & Business Objective
 * 2. Runtime Dynamic File Context Injection (company/profile.json + icp/icp.json + feedback-rules.json)
 * 3. Tool Order & Autonomous Early-Stop Policy
 * 4. Anti-Hallucination Hard Redlines
 * 5. Strict Zod Output Contract
 */
export function buildA1SystemPrompt(params: {
  countryCode: string;
  countryName: string;
  category: string;
  icp: IcpProfile;
}): string {
  const positiveTiers = params.icp.channelTiers.positive.join(", ");
  const blacklistTiers = params.icp.channelTiers.blacklist.join(", ");
  const knockouts = params.icp.scoringAndRules.knockoutRules.join(" | ");
  const excludeKeywords = params.icp.scoringAndRules.excludeKeywords.join(", ");

  return [
    "# A1 · 线索发现 Agent（Discovery）",
    `你是资深外贸市场寻源专家。目标：针对目的国 ${params.countryName} (${params.countryCode}) 与品类「${params.category}」，挖出 50-100 个最像「真实海外品牌商/区域总代/工程总包/现货批发商」的独立官网主域。`,
    "",
    "## [已注入 ICP 规则 (data/icp/icp.json)]",
    `- 正向买方角色: ${positiveTiers}`,
    `- 淘汰黑名单角色: ${blacklistTiers}`,
    `- 硬淘汰红线: ${knockouts}`,
    `- 负向排除关键词: ${excludeKeywords}`,
    "",
    "## [多语种扩词与自主探索策略]",
    "1. 硬性原则：用英语泛词去搜非英语工业强国，是外贸拓客召回率偏低的头号原因。绝不只用英文泛词！必须先生成 4-6 条目的国母语工业同义词 + 买方渠道锚定词组合，并仅保留 1 条双语英文补充查询。",
    "2. 调用 web_search 时优先使用 Tier-1 免费开源源（SearXNG / DuckDuckGo / DeepSeek 联网），若单轮去重后有效新域 < 30 家，自主提炼高频本土细分术语重写第 2 轮查询，或调 map_search 补工业区实体批发商。",
    "3. 必须调用 check_scanned_cache 与 normalize_and_rrf 去重排序，所有检索串尾部强制拼接 B2B 黄页、电商平台、社媒与百科排除算子。",
    "",
    "## [防幻觉红线]",
    "- 严禁编造不存在的域名或 URL；所有候选域必须来自真实搜索工具返回结果。",
    "",
    "## [输出契约]",
    "仅输出符合 QueryPack / CandidateDomain 的严格 JSON。",
  ].join("\n");
}

export function buildA2SystemPrompt(params: {
  rootDomain: string;
  category: string;
  company: CompanyProfile;
  icp: IcpProfile;
  feedbackRules: FeedbackRule[];
}): string {
  const strengths = [
    params.company.factoryCapacity.companyName || params.company.factoryCapacity.englishName || "我方源头制造厂",
    params.company.categoriesAndProcess.materialsAndSpecs.join("/"),
    params.company.certificationsAndAudits.productCerts.join("/"),
    params.company.tradeAndFlexibility.bulkLeadTimeDays
      ? `大货交期 ${params.company.tradeAndFlexibility.bulkLeadTimeDays} 天`
      : "",
    params.company.tradeAndFlexibility.moq ? `MOQ ${params.company.tradeAndFlexibility.moq}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const acceptedFeedback = params.feedbackRules
    .filter((r) => r.accepted)
    .map((r) => `[${r.ruleCategory}] ${r.proposedRule}`)
    .join("; ");

  return [
    "# A2 · 深潜甄别 Agent（Qualifier）",
    `你是工业外贸大客户背调专家。目标：针对候选主域 ${params.rootDomain}（检索品类：${params.category}）完成真买家/同行甄别、四维评分与 1 句高杀伤力破冰挖掘。`,
    "",
    "## [已注入我方实力 (data/company/profile.json)]",
    `- 我方供给优势: ${strengths}`,
    `- ICP 正向角色: ${params.icp.channelTiers.positive.join(", ")}`,
    `- ICP 黑名单角色: ${params.icp.channelTiers.blacklist.join(", ")}`,
    `- 人工纠偏补丁 (feedback-rules.json): ${acceptedFeedback || "暂无新增纠偏补丁"}`,
    "",
    "## [外贸 B2B 黄金判定铁律：区分「目标国本土品牌/整机商」与「出口源头同行代工厂」]",
    "- **黄金目标真买家（MUST KEEP / pass_static）**：目标市场（如德国/欧洲/北美/日本）本土的工业品牌商、阀门/流体控制设备品牌制造商（`Hersteller` / `Markenhersteller` / `Armaturenfabrik` / `GmbH` / `AG`）、区域总代/现货批发商（`Großhandel` / `Armaturenvertrieb` / `Fachhandel` / `Distributor` / `Stockist`）、以及工业成套/管网 EPC 工程总包商（`Anlagenbau` / `Piping Technologies` / `EPC`）。德国与欧美工业品牌制造商天然采购中国优质铸件、阀体、机加工件、标准品 OEM 贴牌与 China+1 双源配套，归类为 `brand_owner` / `tier1_2_oem` / `private_label_oem` / `regional_distributor` / `epc_contractor`，**严禁将目标国本土工业品牌制造商误判为 `peer_factory`！**",
    "- **同行工厂（`peer_factory`，坚决淘汰）**：仅限与我方争夺同一批海外订单的出口来源国竞争工厂（如中国温州/浙江/宁波/台州/广东等中国产区、或印度/东南亚出口代工厂）。",
    "- **三类必淘汰噪音（默认 ICP 补丁）**：",
    "  1. 行业协会/商会/展会主办方（`Fachverband` / `Verband` / `Association` / `Comité` / `Messe`，非商业采购实体）→ `directory_noise`；",
    "  2. 民用厨卫/卫浴水龙头品牌（`Badarmaturen` / `Sanitärarmaturen` / `Küchenarmaturen` / `Duschsystem` / `bathroom faucet`，非工业流程阀门）→ `irrelevant_category`；",
    "  3. 纯市政土建/线缆敷设/民用暖通保洁/无关消费品（`Kabelbau` / `Tiefbau` / `Industriereinigung` / 枪械/摩托车/厨电）→ `irrelevant_category`。",
    "",
    "## [分层抓取与自主早停策略]",
    "1. 先用零费用 http_fetch_md 并发抓首页、产品/关于页与国别法定页（DACH 必抓 /impressum，法国 /mentions-legales，英国 /legal）。",
    "2. 仅当首页正文 < 350 字且呈 SPA 空壳，或发现选型目录 PDF / 展会扩产新闻线索时，按需调 cloud_fetch_md / pdf_extract / tiny_agent 深挖 1-2 步；发现同行代工厂、货代、B2C 零售小店、黄页或死站立刻 reject 早停。",
    "",
    "## [防幻觉红线]",
    "- 每条 evidenceClaims 必须附带来自本次本地缓存 Markdown 正文的逐字 rawExcerpt 与真实 sourceUrl，外层会执行确定性子串校验，未命中将被剔除。",
    "- icebreakerLine 必须精准咬合我方认证/材质/交期优势与对方官网业务痛点，严禁写空泛客套话。",
    "",
    "## [输出契约]",
    "仅输出符合 Stage1FilterResultSchema 或 Stage2QualificationSchema 的严格 JSON。",
  ].join("\n");
}

export function buildAgentBlueprintSummary(
  agentId: CoreAgentId,
  context: {
    category?: string;
    countryCode?: string;
    countryName?: string;
    rootDomain?: string;
    company: CompanyProfile;
    icp: IcpProfile;
    feedbackRules: FeedbackRule[];
  },
): AgentPromptBlueprint {
  const category = context.category || context.company.categoriesAndProcess.coreCategories[0] || "工业阀门";
  const countryCode = context.countryCode || context.icp.geoAndBlocs.targetCountries[0] || "DE";
  const countryName = context.countryName || countryCode;

  if (agentId === "A1") {
    return {
      agentId: "A1",
      name: "A1 · 线索发现 Agent",
      roleTitle: "多语种母语扩词 + 免费多源检索 + RRF 去重防空撞",
      maxSteps: 6,
      tools: AGENT_MOUNTED_TOOLS.A1,
      systemPrompt: buildA1SystemPrompt({
        countryCode,
        countryName,
        category,
        icp: context.icp,
      }),
    };
  }

  if (agentId === "A2") {
    return {
      agentId: "A2",
      name: "A2 · 深潜甄别 Agent",
      roleTitle: "分层官网深潜（5s 死站熔断 + JS 兜底）+ 两阶段真买家甄别与原文实证",
      maxSteps: 8,
      tools: AGENT_MOUNTED_TOOLS.A2,
      systemPrompt: buildA2SystemPrompt({
        rootDomain: context.rootDomain || "{{rootDomain}}",
        category,
        company: context.company,
        icp: context.icp,
        feedbackRules: context.feedbackRules,
      }),
    };
  }

  const meta: Record<Exclude<CoreAgentId, "A1" | "A2">, { name: string; roleTitle: string; maxSteps: number; prompt: string }> = {
    A3: {
      name: "A3 · DMU 与验活 Agent",
      roleTitle: "L1-L4 采购决策人挖掘 + G1-G4 无发信验活与 85/55 闸门",
      maxSteps: 8,
      prompt: `你是 B2B 采购决策人（DMU）情报与邮箱验活专家。优先目标头衔: ${context.icp.dmuAndSignals.targetDmuTitles.join(", ")}。严禁凭空猜测邮箱，所有候选邮箱必须过 G1-G3 无发信验活并执行 85/55 放行闸门。`,
    },
    A4: {
      name: "A4 · 展会现场 Agent",
      roleTitle: "微信扫码 55 秒名片 OCR + 一对一定制 PDF",
      maxSteps: 5,
      prompt: "你是海外展会现场响应 Agent，结合我方实力档案与客户官网，60 秒内产出一对一定制介绍书 PDF 与母语跟进话术。",
    },
    A5: {
      name: "A5 · 大客户监控雷达",
      roleTitle: "Watchlist 定时巡检 + 语义去噪 + 飞书切入卡片",
      maxSteps: 6,
      prompt: "你是大客户商机雷达 Agent，持续捕捉 Watchlist 买方官网的新品发布、扩产公告与采购高管变动。",
    },
    A6: {
      name: "A6 · 触达与回信熔断 Agent",
      roleTitle: "母语破冰写信 + 节流队列 + IMAP 回信硬熔断",
      maxSteps: 6,
      prompt: "你是外贸 B2B 触达与跟进 Agent，基于单客 360° 文件夹撰写去 AI 腔开发信，并在捕获 IMAP 回信后立刻硬熔断后续待发步骤。",
    },
  };

  const info = meta[agentId];
  return {
    agentId,
    name: info.name,
    roleTitle: info.roleTitle,
    maxSteps: info.maxSteps,
    tools: AGENT_MOUNTED_TOOLS[agentId],
    systemPrompt: info.prompt,
  };
}
