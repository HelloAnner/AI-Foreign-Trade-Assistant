import { normalizeRootDomain } from "@fta/shared";
import {
  invokeLlmCompletion,
  resolveHunterLlmEndpoint,
  type CustomLlmCompleter,
} from "@fta/hunter-engine";
import type { ProviderService } from "@fta/core";
import {
  ColumnMappingEntrySchema,
  CsvCanonicalFieldSchema,
  type ColumnMappingEntry,
  type CsvCanonicalField,
  type CsvImportSourceKind,
} from "./schemas.js";

export const FREE_WEBMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.uk",
  "yahoo.de",
  "hotmail.com",
  "outlook.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "aol.com",
  "protonmail.com",
  "proton.me",
  "gmx.de",
  "gmx.net",
  "web.de",
  "t-online.de",
  "qq.com",
  "163.com",
  "126.com",
  "foxmail.com",
  "sina.com",
  "sohu.com",
  "aliyun.com",
  "139.com",
  "yandex.ru",
  "mail.ru",
]);

interface HeaderRule {
  field: CsvCanonicalField;
  patterns: RegExp[];
  baseConfidence: number;
  reason: string;
}

const HEADER_RULES: HeaderRule[] = [
  {
    field: "companyName",
    patterns: [
      /^(consignee|buyer|importer|company|business|organization|organisation|account|customer|client|exhibitor|firm)(\s|_|-)*(name|title)?$/i,
      /(consignee\s*name|buyer\s*name|importer\s*name|company\s*name|business\s*name|firm\s*name|notify\s*party)/i,
      /(采购商|收货人|进口商|买家|客户名称|公司名|公司名称|企业名称|参展商|展商名称|商户名称)/,
      /^(name|title|firma|unternehmen|soci[eé]t[eé])$/i,
    ],
    baseConfidence: 93,
    reason: "列名命中企业/采购商名称规范词",
  },
  {
    field: "website",
    patterns: [
      /(website|web\s*site|homepage|home\s*page|domain|url|site\s*url|buyer\s*web|company\s*url)/i,
      /(官网|网址|网站|域名|主页)/,
      /^site$/i,
    ],
    baseConfidence: 95,
    reason: "列名命中企业官网/域名字段",
  },
  {
    field: "email",
    patterns: [
      /(e-?mail|mail\s*address|contact\s*email|buyer\s*email|email\s*1|primary\s*email)/i,
      /(邮箱|电子邮箱|邮件|联络邮箱)/,
    ],
    baseConfidence: 95,
    reason: "列名命中联系邮箱字段",
  },
  {
    field: "contactName",
    patterns: [
      /(contact\s*name|contact\s*person|full\s*name|person\s*name|dmu|buyer\s*contact|representative|attn)/i,
      /(联系人|采购负责人|对接人|姓名|负责人)/,
    ],
    baseConfidence: 90,
    reason: "列名命中采购联系人姓名",
  },
  {
    field: "contactTitle",
    patterns: [
      /(job\s*title|position|role|designation|contact\s*title|department|title\s*role)/i,
      /(职位|头衔|岗位|职务|部门)/,
    ],
    baseConfidence: 88,
    reason: "列名命中联系人职位/角色",
  },
  {
    field: "phone",
    patterns: [
      /(phone|tel|telephone|mobile|cell|whatsapp|fax|contact\s*number)/i,
      /(电话|手机|座机|联系方式|whatsapp)/i,
    ],
    baseConfidence: 92,
    reason: "列名命中电话/WhatsApp字段",
  },
  {
    field: "country",
    patterns: [
      /(country|nation|destination\s*country|buyer\s*country|consignee\s*country|country\s*code|region|market)/i,
      /(国家|目的国|国别|国家代码|地区)/,
    ],
    baseConfidence: 92,
    reason: "列名命中目标国家/地区",
  },
  {
    field: "city",
    patterns: [/^(city|town|ort|stadt|ville|municipality)$/i, /(城市|所在城市)/],
    baseConfidence: 88,
    reason: "列名命中城市字段",
  },
  {
    field: "address",
    patterns: [
      /(address|street|full\s*address|consignee\s*address|location)/i,
      /(地址|详细地址|公司地址)/,
    ],
    baseConfidence: 88,
    reason: "列名命中企业地址",
  },
  {
    field: "hsCode",
    patterns: [/(hs\s*code|hts|taric|tariff\s*code|commodity\s*code|customs\s*code)/i, /(海关编码|税号|hs编码|商品编码)/i],
    baseConfidence: 96,
    reason: "列名命中 HS/TARIC 海关编码",
  },
  {
    field: "productDescription",
    patterns: [
      /(product\s*desc|goods\s*desc|cargo\s*desc|item\s*desc|commodity|products|description|main\s*products)/i,
      /(货品描述|商品描述|品名|主营产品|产品描述|货物名称)/,
    ],
    baseConfidence: 90,
    reason: "列名命中货品/主营产品描述",
  },
  {
    field: "shipmentCount",
    patterns: [
      /(shipment\s*count|shipments|bl\s*count|bill\s*of\s*lading\s*count|transactions|frequency|order\s*count)/i,
      /(提单数|交易次数|采购频次|运单数|进口次数)/,
    ],
    baseConfidence: 92,
    reason: "列名命中提单频次统计",
  },
  {
    field: "fobUsd",
    patterns: [
      /(fob|cif|value\s*usd|amount\s*usd|total\s*value|import\s*value|trade\s*value|usd\s*value|price\s*usd)/i,
      /(金额|采购额|货值|美元|fob金额|cif金额)/i,
    ],
    baseConfidence: 91,
    reason: "列名命中货值/采购金额",
  },
  {
    field: "weightKg",
    patterns: [/(weight|gross\s*wt|net\s*wt|kg|kgs|tons|metric\s*ton)/i, /(重量|毛重|净重|公斤|吨)/],
    baseConfidence: 88,
    reason: "列名命中货物重量",
  },
  {
    field: "teu",
    patterns: [/(^teu$|teu\s*count|containers?\s*count|container\s*qty)/i, /(柜量|箱量|标箱|teu)/i],
    baseConfidence: 92,
    reason: "列名命中 TEU/柜量",
  },
  {
    field: "containerType",
    patterns: [/(container\s*type|shipping\s*mode|load\s*type|fcl|lcl|mode\s*of\s*transport)/i, /(柜型|运输方式|整柜|拼箱)/],
    baseConfidence: 90,
    reason: "列名命中 FCL/LCL 柜型信号",
  },
  {
    field: "originPort",
    patterns: [/(port\s*of\s*loading|loading\s*port|origin\s*port|pol|export\s*port|departure\s*port)/i, /(起运港|装货港|出口港)/],
    baseConfidence: 92,
    reason: "列名命中起运港",
  },
  {
    field: "destPort",
    patterns: [/(port\s*of\s*discharge|dest(ination)?\s*port|arrival\s*port|pod|unloading\s*port)/i, /(目的港|卸货港|进口港)/],
    baseConfidence: 92,
    reason: "列名命中目的港",
  },
  {
    field: "shipmentDate",
    patterns: [/(shipment\s*date|arrival\s*date|bl\s*date|trade\s*date|import\s*date|date)/i, /(提单日期|到港日期|交易日期|日期)/],
    baseConfidence: 84,
    reason: "列名命中提单/交易日期",
  },
  {
    field: "category",
    patterns: [/(category|categories|industry|business\s*type|sector|primary\s*type|types)/i, /(类目|行业|分类|商户类型)/],
    baseConfidence: 86,
    reason: "列名命中 Google Maps/行业分类",
  },
  {
    field: "rating",
    patterns: [/^(rating|stars|google\s*rating|score)$/i, /(评分|星级)/],
    baseConfidence: 88,
    reason: "列名命中 Google Maps 评分",
  },
  {
    field: "reviewCount",
    patterns: [/(review\s*count|reviews|total\s*reviews|user\s*ratings\s*total)/i, /(评论数|评价数)/],
    baseConfidence: 88,
    reason: "列名命中评论数",
  },
  {
    field: "notes",
    patterns: [/(notes?|remarks?|comment|memo|booth|hall|stand)/i, /(备注|说明|展位|跟进记录)/],
    baseConfidence: 82,
    reason: "列名命中备注/展位字段",
  },
];

const EMAIL_VALUE_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const URL_VALUE_RE = /^(https?:\/\/)?(www\.)?[a-z0-9-]+\.[a-z]{2,}(\/\S*)?$/i;
const PHONE_VALUE_RE = /^\+?[\d\s().-]{7,22}$/;
const HS_CODE_VALUE_RE = /^\d{4}(\.?\d{2}(\.?\d{2,4})?)?$/;

export function detectSourceKind(
  headers: string[],
  mappings: ColumnMappingEntry[],
): CsvImportSourceKind {
  const mappedFields = new Set(mappings.map((m) => m.canonicalField));
  const joinedHeaders = headers.join(" ").toLowerCase();

  const customsSignals = [
    mappedFields.has("hsCode"),
    mappedFields.has("fobUsd"),
    mappedFields.has("teu"),
    mappedFields.has("containerType"),
    mappedFields.has("originPort"),
    mappedFields.has("destPort"),
    mappedFields.has("shipmentCount"),
    /(consignee|bill\s*of\s*lading|提单|海关|采购商|fob|teu|hs\s*code)/i.test(joinedHeaders),
  ].filter(Boolean).length;

  if (customsSignals >= 2) return "customs_bol";

  const mapsSignals = [
    mappedFields.has("rating"),
    mappedFields.has("reviewCount"),
    mappedFields.has("category") && mappedFields.has("address"),
    /(google\s*maps|place_id|cid|reviews|rating|plus_code)/i.test(joinedHeaders),
  ].filter(Boolean).length;

  if (mapsSignals >= 2) return "google_maps";

  if (/(booth|exhibitor|hall|stand|参展商|展位)/i.test(joinedHeaders)) {
    return "expo_list";
  }

  return "generic_csv";
}

function inferFieldFromValues(values: string[]): {
  field: CsvCanonicalField;
  confidence: number;
  reason: string;
} | null {
  const nonEmpty = values.map((v) => v.trim()).filter(Boolean);
  if (nonEmpty.length === 0) return null;

  const ratio = (pred: (v: string) => boolean) =>
    nonEmpty.filter(pred).length / nonEmpty.length;

  if (ratio((v) => EMAIL_VALUE_RE.test(v)) >= 0.6) {
    return { field: "email", confidence: 88, reason: "样本值匹配邮箱格式" };
  }
  if (ratio((v) => URL_VALUE_RE.test(v) && !v.includes("@")) >= 0.6) {
    return { field: "website", confidence: 86, reason: "样本值匹配网址/域名格式" };
  }
  if (ratio((v) => HS_CODE_VALUE_RE.test(v) && v.replace(/\D/g, "").length >= 6) >= 0.6) {
    return { field: "hsCode", confidence: 84, reason: "样本值匹配 6-10 位 HS 税号格式" };
  }
  if (ratio((v) => PHONE_VALUE_RE.test(v) && v.replace(/\D/g, "").length >= 8) >= 0.6) {
    return { field: "phone", confidence: 80, reason: "样本值匹配国际电话号码格式" };
  }
  return null;
}

/**
 * Deterministic smart column mapper over headers + first 5 sample rows,
 * with optional fast LLM refinement for ambiguous/unmapped columns.
 */
export async function inferColumnMappings(options: {
  headers: string[];
  sampleRows: Array<Record<string, string>>;
  providers?: ProviderService;
  useLlm?: boolean;
  llmCompleter?: CustomLlmCompleter;
}): Promise<{ mappings: ColumnMappingEntry[]; sourceKind: CsvImportSourceKind }> {
  const sampleSlice = options.sampleRows.slice(0, 5);
  const usedUniqueFields = new Set<CsvCanonicalField>();
  const singleUseFields = new Set<CsvCanonicalField>([
    "companyName",
    "website",
    "email",
    "contactName",
    "contactTitle",
    "phone",
    "country",
    "city",
    "address",
    "hsCode",
    "shipmentCount",
    "fobUsd",
    "weightKg",
    "teu",
    "containerType",
    "originPort",
    "destPort",
    "shipmentDate",
    "rating",
    "reviewCount",
  ]);

  const mappings: ColumnMappingEntry[] = options.headers.map((header) => {
    const samples = sampleSlice
      .map((r) => (r[header] ?? "").trim())
      .filter(Boolean)
      .slice(0, 5);

    let bestField: CsvCanonicalField = "ignore";
    let bestConfidence = 0;
    let bestReason = "未识别为标准导入字段，默认忽略";

    for (const rule of HEADER_RULES) {
      if (singleUseFields.has(rule.field) && usedUniqueFields.has(rule.field)) {
        continue;
      }
      if (rule.patterns.some((re) => re.test(header.trim()))) {
        bestField = rule.field;
        bestConfidence = rule.baseConfidence;
        bestReason = rule.reason;
        break;
      }
    }

    // Fallback to value-pattern sniffing when header is opaque (e.g. Col_1, Field A)
    if (bestField === "ignore") {
      const valueGuess = inferFieldFromValues(samples);
      if (valueGuess && !(singleUseFields.has(valueGuess.field) && usedUniqueFields.has(valueGuess.field))) {
        bestField = valueGuess.field;
        bestConfidence = valueGuess.confidence;
        bestReason = valueGuess.reason;
      }
    }

    if (bestField !== "ignore" && singleUseFields.has(bestField)) {
      usedUniqueFields.add(bestField);
    }

    return ColumnMappingEntrySchema.parse({
      sourceColumn: header,
      canonicalField: bestField,
      confidence: bestConfidence,
      sampleValues: samples,
      mappedBy: "heuristic",
      reason: bestReason,
    });
  });

  // Optional fast LLM refinement when key fields are missing or unmapped columns exist
  const hasCompany = mappings.some((m) => m.canonicalField === "companyName");
  const hasDomainSource = mappings.some(
    (m) => m.canonicalField === "website" || m.canonicalField === "email",
  );
  const ambiguousCols = mappings.filter((m) => m.canonicalField === "ignore" || m.confidence < 82);

  if (options.useLlm && (!hasCompany || !hasDomainSource || ambiguousCols.length > 0)) {
    const endpoint =
      !options.llmCompleter && options.providers
        ? await resolveHunterLlmEndpoint(options.providers, "fast")
        : null;

    if (options.llmCompleter || endpoint) {
      try {
        const systemPrompt =
          "You are a foreign-trade CSV/Excel schema mapper. Map source columns to canonical fields using only the allowed enum. Return strict JSON: {\"mappings\": [{\"sourceColumn\": \"...\", \"canonicalField\": \"...\", \"confidence\": 0-100, \"reason\": \"...\"}]}.";
        const userPrompt = JSON.stringify({
          allowedCanonicalFields: CsvCanonicalFieldSchema.options,
          headers: options.headers,
          sampleRows: sampleSlice,
          currentHeuristicMappings: mappings.map((m) => ({
            sourceColumn: m.sourceColumn,
            canonicalField: m.canonicalField,
            confidence: m.confidence,
          })),
        });

        const res = options.llmCompleter
          ? await options.llmCompleter({ role: "fast", systemPrompt, userPrompt })
          : await invokeLlmCompletion({
              endpoint: endpoint!,
              systemPrompt,
              userPrompt,
              maxTokens: 700,
              timeoutMs: 10_000,
            });

        const parsed = parseJsonSafe(res.text);
        if (parsed && Array.isArray(parsed.mappings)) {
          for (const item of parsed.mappings) {
            if (!item || typeof item !== "object") continue;
            const rec = item as Record<string, unknown>;
            const sourceCol = typeof rec.sourceColumn === "string" ? rec.sourceColumn : "";
            const canonical = CsvCanonicalFieldSchema.safeParse(rec.canonicalField);
            if (!sourceCol || !canonical.success) continue;

            const idx = mappings.findIndex((m) => m.sourceColumn === sourceCol);
            if (idx === -1) continue;
            const existing = mappings[idx]!;
            const llmConf = Number(rec.confidence ?? 85);
            if (existing.canonicalField === "ignore" || llmConf > existing.confidence) {
              mappings[idx] = ColumnMappingEntrySchema.parse({
                ...existing,
                canonicalField: canonical.data,
                confidence: Math.max(0, Math.min(100, Math.round(llmConf))),
                mappedBy: "llm",
                reason:
                  typeof rec.reason === "string" && rec.reason.trim()
                    ? rec.reason.trim().slice(0, 140)
                    : "快模型结合样本内容智能映射",
              });
            }
          }
        }
      } catch {
        // Keep deterministic mappings silently on LLM failure
      }
    }
  }

  // Last-resort safeguard: if still no companyName column, pick first text-like column
  if (!mappings.some((m) => m.canonicalField === "companyName") && mappings.length > 0) {
    const firstCandidate = mappings.find((m) => m.canonicalField === "ignore") ?? mappings[0]!;
    firstCandidate.canonicalField = "companyName";
    firstCandidate.confidence = 60;
    firstCandidate.reason = "未命中标准列名，兜底选取首列作为企业名称（建议人工确认）";
  }

  const sourceKind = detectSourceKind(options.headers, mappings);
  return { mappings, sourceKind };
}

/**
 * Extracts canonical rootDomain from website cell first, falling back to corporate email domain.
 */
export function resolveRowRootDomain(
  websiteRaw?: string,
  emailRaw?: string,
): { rootDomain: string | null; websiteUrl?: string; domainSource: "website_col" | "email_col" | "unresolved" } {
  const cleanWebsite = (websiteRaw ?? "").trim();
  if (cleanWebsite && !cleanWebsite.includes("@")) {
    // Handle multi-URL cells separated by ; or whitespace
    const firstToken = cleanWebsite.split(/[;,\s]+/).find(Boolean) ?? "";
    const root = normalizeRootDomain(firstToken);
    if (root && !FREE_WEBMAIL_DOMAINS.has(root)) {
      const normalizedUrl = /^https?:\/\//i.test(firstToken) ? firstToken : `https://${root}`;
      return { rootDomain: root, websiteUrl: normalizedUrl, domainSource: "website_col" };
    }
  }

  const cleanEmail = (emailRaw ?? "").trim().toLowerCase();
  if (cleanEmail) {
    const firstEmail = cleanEmail.split(/[;,\s]+/).find((t) => t.includes("@")) ?? "";
    const root = normalizeRootDomain(firstEmail);
    if (root && !FREE_WEBMAIL_DOMAINS.has(root)) {
      return { rootDomain: root, websiteUrl: `https://${root}`, domainSource: "email_col" };
    }
  }

  return { rootDomain: null, domainSource: "unresolved" };
}

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) {
      try {
        return JSON.parse(fenced[1].trim()) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    return null;
  }
}
