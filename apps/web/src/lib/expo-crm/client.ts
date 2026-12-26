import type { AccountGrade, AccountIndexEntry, AccountSource, ChannelTier } from "@fta/shared";
import type {
  BoothTokenRecord,
  CsvColumnMappingItem,
  CsvParsedTable,
  CsvRevivalRecord,
  CustomerAssetRecord,
  ExhibitorRow,
  ExpoCardRecord,
  ExtendedSourceOrigin,
} from "./types";
import {
  computeMergedGrade,
  countryToTradeBloc,
  getCountryLabel,
  isFreeEmailDomain,
  isValidEmailSyntax,
  normalizeDomainFromInput,
} from "./merge-engine";
import { createSeedCustomerAssets } from "./sample-datasets";

/* ==========================================================================
   Unified Frontend Client & Cross-Page State Bridge for Pages 05 / 06 / 07
   - Connects directly to live Next.js APIs:
     /api/companies, /api/companies/[domain], /api/auth/booth-token,
     /api/cache/stats, /api/s0/icp/feedback
   - Progressively probes D3.1 / D3.2 / D4 endpoints when merged:
     /api/expo/batches, /api/import/csv, /api/radar/watchlist, /api/outreach/queue
   - Synchronizes newly harvested Expo cards & revived CSV leads straight into
     the Customer Asset Hub (Page 07) with monotonic grade upgrade semantics
   ========================================================================== */

const LOCAL_CRM_KEY = "tradepilot.d3.customers.v1";
const LOCAL_OUTREACH_QUEUE_KEY = "tradepilot.d3.outreach_queue.v1";
const LOCAL_RADAR_WATCHLIST_KEY = "tradepilot.d3.radar_watchlist.v1";
const LOCAL_EXPO_BATCH_KEY = "tradepilot.d3.expo_batch.v1";

const CHANNEL_TIER_ZH: Record<string, string> = {
  brand_owner: "品牌 / 贴牌商",
  private_label_oem: "品牌 / 贴牌商",
  importer: "进口商",
  regional_distributor: "进口 / 区域总代",
  wholesaler_stockist: "现货批发 / Stockist",
  tier1_2_oem: "Tier-1/2 配套厂",
  epc_contractor: "EPC / 工程总包",
  buying_office: "Buying Office 采购办",
  chain_retailer: "连锁商超",
  fba_dtc: "跨境大卖",
  peer_factory: "同行工厂",
  trading_company: "纯倒手贸易商",
  freight_forwarder: "货代 / 物流",
  b2c_shop: "B2C 小店",
  unknown: "待核实买家",
};

export function mapSourceToBackendEnum(src: ExtendedSourceOrigin): AccountSource {
  if (src === "expo_batch_card" || src === "expo_exhibitor") return "expo_batch_ocr";
  return src;
}

export function getSourceLabelZh(src: ExtendedSourceOrigin): string {
  switch (src) {
    case "keyword_search":
      return "关键词冷拓";
    case "expo_batch_card":
    case "expo_batch_ocr":
      return "展会名片直识";
    case "expo_booth_qr":
      return "微信扫码 55s";
    case "expo_exhibitor":
      return "展商官网目录";
    case "csv_revival":
      return "海关 CSV 复活";
    case "radar_watchlist":
      return "监控雷达";
    case "manual":
      return "人工录入";
    default:
      return src;
  }
}

function readLocalJson<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeLocalJson<T>(key: string, value: T): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota
  }
}

async function safeJsonFetch<T>(
  url: string,
  init?: RequestInit
): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string }> {
  try {
    const res = await fetch(url, {
      ...init,
      headers: {
        ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
        ...(init?.headers as Record<string, string> | undefined),
      },
      credentials: "include",
      cache: "no-store",
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error:
          parsed && typeof parsed === "object" && "error" in parsed
            ? String((parsed as { error: unknown }).error)
            : `HTTP ${res.status}`,
      };
    }
    return { ok: true, data: parsed as T };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : "network_error",
    };
  }
}

/* ==========================================================================
   Local Customer Store (Hydrated from Backend /api/companies + Seed Baseline)
   ========================================================================== */

export function getLocalCustomerStore(): CustomerAssetRecord[] {
  const stored = readLocalJson<CustomerAssetRecord[] | null>(LOCAL_CRM_KEY, null);
  if (stored && stored.length > 0) return stored;
  const seeded = createSeedCustomerAssets();
  writeLocalJson(LOCAL_CRM_KEY, seeded);
  return seeded;
}

export function saveLocalCustomerStore(list: CustomerAssetRecord[]): void {
  writeLocalJson(LOCAL_CRM_KEY, list);
}

export function loadPersistedExpoCards(): ExpoCardRecord[] | null {
  return readLocalJson<ExpoCardRecord[] | null>(LOCAL_EXPO_BATCH_KEY, null);
}

export function savePersistedExpoCards(cards: ExpoCardRecord[]): void {
  writeLocalJson(LOCAL_EXPO_BATCH_KEY, cards);
}

function indexEntryToCustomerRecord(entry: AccountIndexEntry): CustomerAssetRecord {
  const isMultiSource = entry.sources.length >= 2;
  const hasExpo = entry.sources.includes("expo_batch_ocr") || entry.sources.includes("expo_booth_qr");
  const upgraded = isMultiSource && (hasExpo || entry.grade === "A");
  return {
    rootDomain: entry.rootDomain,
    companyName: entry.companyName,
    websiteUrl: `https://${entry.rootDomain}`,
    countryCode: entry.countryCode,
    countryLabel: getCountryLabel(entry.countryCode),
    tradeBloc: entry.tradeBloc,
    preferredLanguage: entry.countryCode === "DE" ? "de" : "en",
    timezone: entry.countryCode === "DE" ? "Europe/Berlin" : "UTC",
    channelTier: entry.channelTier,
    channelTierLabel: CHANNEL_TIER_ZH[entry.channelTier] ?? entry.channelTier,
    grade: entry.grade,
    previousGrade: upgraded && entry.grade === "A" ? "B" : undefined,
    mergedUpgraded: upgraded,
    upgradeNote: upgraded
      ? `多来源自动合并（${entry.sources.map(getSourceLabelZh).join(" + ")}），触发单调评级跃升`
      : undefined,
    score: {
      total: entry.totalScore,
      categoryFit: Math.min(100, entry.totalScore + 2),
      oemPotential: Math.max(40, entry.totalScore - 4),
      volumeFit: Math.max(40, entry.totalScore - 2),
      dmuReachability: entry.topDmuConfidence || Math.max(50, entry.totalScore - 5),
    },
    sources: entry.sources,
    status: entry.status,
    summary: `来自本地 data/companies/${entry.rootDomain}/ 档案，已验证 ${entry.verifiedDmuCount}/${entry.dmuCount} 位采购决策人。`,
    icebreakerReason: "已落盘本地一企一夹知识库，支持 A6 触达 Agent 全夹读取生成定制开发信。",
    productCategories: [],
    hsCodes: [],
    certifications: [],
    incotermsPreference: [],
    shippingMode: "UNKNOWN",
    tags: upgraded ? ["多源合并跃升"] : [],
    dmuContacts: [],
    evidence: [],
    radarSnapshots: [],
    outreachStatus:
      entry.outreachStatus === "in_progress"
        ? "in_progress"
        : entry.outreachStatus === "replied_circuit_broken"
        ? "replied_circuit_broken"
        : "none",
    outreachMessages: [],
    inRadarWatchlist: entry.sources.includes("radar_watchlist"),
    pushedToOutreach: entry.status === "active_outreach",
    files: ["profile.json", "dmu-contacts.json", "evidence.json"],
    updatedAt: entry.updatedAt,
  };
}

/**
 * Fetches live companies from GET /api/companies and merges with locally synced
 * D3 Expo/CSV records so Page 07 reflects both backend data/ and live UI sessions.
 */
export async function fetchCustomerAssets(): Promise<{
  customers: CustomerAssetRecord[];
  backendLive: boolean;
}> {
  const localList = getLocalCustomerStore();
  const res = await safeJsonFetch<{ ok: boolean; accounts?: AccountIndexEntry[] }>("/api/companies");

  if (!res.ok || !res.data?.ok || !Array.isArray(res.data.accounts)) {
    return { customers: localList, backendLive: false };
  }

  const byDomain = new Map<string, CustomerAssetRecord>();
  for (const item of localList) {
    byDomain.set(item.rootDomain, item);
  }

  for (const entry of res.data.accounts) {
    const existing = byDomain.get(entry.rootDomain);
    if (existing) {
      const mergedSources = Array.from(
        new Set<ExtendedSourceOrigin>([...existing.sources, ...entry.sources])
      );
      const mergedUpgraded =
        existing.mergedUpgraded ||
        (mergedSources.length >= 2 && entry.grade === "A");
      byDomain.set(entry.rootDomain, {
        ...existing,
        companyName: entry.companyName || existing.companyName,
        grade: entry.grade,
        score: { ...existing.score, total: Math.max(existing.score.total, entry.totalScore) },
        sources: mergedSources,
        mergedUpgraded,
        updatedAt: entry.updatedAt || existing.updatedAt,
      });
    } else {
      byDomain.set(entry.rootDomain, indexEntryToCustomerRecord(entry));
    }
  }

  const merged = Array.from(byDomain.values()).sort(
    (a, b) => b.score.total - a.score.total || b.updatedAt.localeCompare(a.updatedAt)
  );
  saveLocalCustomerStore(merged);
  return { customers: merged, backendLive: true };
}

/**
 * Loads full 360° workspace bundle via GET /api/companies/:domain with local enrichment fallback.
 */
export async function fetchCustomer360Detail(
  domain: string,
  fallbackRecord?: CustomerAssetRecord
): Promise<{ record: CustomerAssetRecord | null; backendSynced: boolean }> {
  const res = await safeJsonFetch<{
    ok: boolean;
    workspace?: {
      profile: {
        rootDomain: string;
        companyName: string;
        legalName?: string;
        websiteUrl: string;
        countryCode: string;
        tradeBloc: CustomerAssetRecord["tradeBloc"];
        city?: string;
        preferredLanguage: string;
        timezone: string;
        channelTier: ChannelTier;
        grade: AccountGrade;
        score: CustomerAssetRecord["score"];
        sources: AccountSource[];
        status: string;
        summary: string;
        icebreakerReason: string;
        productCategories: string[];
        hsCodes: string[];
        certifications: string[];
        incotermsPreference: string[];
        shippingMode: CustomerAssetRecord["shippingMode"];
        estimatedAnnualVolumeUsd?: string;
        registryVerification?: { verified?: boolean; source?: string; vatNumber?: string; registrationId?: string };
        tags: string[];
        updatedAt: string;
      };
      dmuContacts?: {
        contacts?: Array<{
          id: string;
          fullName: string;
          title: string;
          department?: string;
          email?: string;
          whatsapp?: string;
          discoveryLevel: string;
          dmuPriority: string;
          dmuScore: number;
          verification?: {
            confidenceScore?: number;
            gateDecision?: "auto_send" | "manual_review" | "hard_blocked";
            isCatchAll?: boolean;
          };
          notes?: string;
        }>;
      };
      evidence?: {
        items?: Array<{
          id: string;
          kind: string;
          title: string;
          excerpt: string;
          sourceUrl?: string;
          capturedByAgent: string;
          capturedAt: string;
        }>;
      };
      radarSnapshots?: Array<{
        id: string;
        signalType?: string;
        severity?: string;
        summary?: string;
        diffExcerpt?: string;
        url?: string;
        capturedAt?: string;
      }>;
      messages?: Array<{
        id: string;
        direction?: "outbound" | "inbound";
        subject?: string;
        bodyText?: string;
        status?: string;
        createdAt?: string;
      }>;
      files?: string[];
    };
  }>(`/api/companies/${encodeURIComponent(domain)}`);

  if (!res.ok || !res.data?.ok || !res.data.workspace) {
    return { record: fallbackRecord ?? null, backendSynced: false };
  }

  const ws = res.data.workspace;
  const p = ws.profile;
  const base = fallbackRecord ?? getLocalCustomerStore().find((c) => c.rootDomain === domain);
  const sources = Array.from(
    new Set<ExtendedSourceOrigin>([...(base?.sources ?? []), ...(p.sources ?? [])])
  );
  const mergedUpgraded =
    Boolean(base?.mergedUpgraded) || (sources.length >= 2 && p.grade === "A");

  const reg = p.registryVerification;
  const registryBadge =
    reg?.verified
      ? `${(reg.source ?? "REGISTRY").toUpperCase()} · ${reg.vatNumber || reg.registrationId || "已验真"}`
      : base?.registryBadge;

  const backendContacts = (ws.dmuContacts?.contacts ?? []).map((c) => ({
    id: c.id,
    fullName: c.fullName,
    title: c.title,
    department: c.department,
    email: c.email,
    whatsapp: c.whatsapp,
    discoveryLevel: c.discoveryLevel,
    dmuPriority: c.dmuPriority,
    dmuScore: c.dmuScore,
    confidenceScore: c.verification?.confidenceScore ?? 85,
    gateDecision: c.verification?.gateDecision ?? "auto_send",
    isCatchAll: c.verification?.isCatchAll,
    notes: c.notes,
  }));

  const backendEvidence = (ws.evidence?.items ?? []).map((ev) => ({
    id: ev.id,
    kind: ev.kind,
    title: ev.title || ev.kind,
    excerpt: ev.excerpt,
    sourceUrl: ev.sourceUrl,
    capturedByAgent: ev.capturedByAgent,
    capturedAt: ev.capturedAt,
    verifiedInCache: true,
  }));

  const hydrated: CustomerAssetRecord = {
    rootDomain: p.rootDomain,
    companyName: p.companyName,
    legalName: p.legalName ?? base?.legalName,
    websiteUrl: p.websiteUrl,
    countryCode: p.countryCode,
    countryLabel: getCountryLabel(p.countryCode),
    tradeBloc: p.tradeBloc,
    city: p.city ?? base?.city,
    preferredLanguage: p.preferredLanguage,
    timezone: p.timezone,
    channelTier: p.channelTier,
    channelTierLabel: CHANNEL_TIER_ZH[p.channelTier] ?? base?.channelTierLabel ?? p.channelTier,
    grade: p.grade,
    previousGrade: base?.previousGrade,
    mergedUpgraded,
    upgradeNote: base?.upgradeNote,
    score: p.score.total > 0 ? p.score : (base?.score ?? p.score),
    sources,
    status: p.status,
    summary: p.summary || base?.summary || "",
    icebreakerReason: p.icebreakerReason || base?.icebreakerReason || "",
    productCategories: p.productCategories.length ? p.productCategories : (base?.productCategories ?? []),
    hsCodes: p.hsCodes.length ? p.hsCodes : (base?.hsCodes ?? []),
    certifications: p.certifications.length ? p.certifications : (base?.certifications ?? []),
    incotermsPreference: p.incotermsPreference.length
      ? p.incotermsPreference
      : (base?.incotermsPreference ?? []),
    shippingMode: p.shippingMode !== "UNKNOWN" ? p.shippingMode : (base?.shippingMode ?? "UNKNOWN"),
    estimatedAnnualVolumeUsd: p.estimatedAnnualVolumeUsd ?? base?.estimatedAnnualVolumeUsd,
    registryBadge,
    tags: Array.from(new Set([...(base?.tags ?? []), ...(p.tags ?? [])])),
    boothNotes: base?.boothNotes,
    expoName: base?.expoName,
    customProposalPdf: base?.customProposalPdf,
    dmuContacts: backendContacts.length ? backendContacts : (base?.dmuContacts ?? []),
    evidence: backendEvidence.length ? backendEvidence : (base?.evidence ?? []),
    radarSnapshots: base?.radarSnapshots ?? [],
    outreachStatus: base?.outreachStatus ?? "none",
    outreachMessages: base?.outreachMessages ?? [],
    inRadarWatchlist: base?.inRadarWatchlist ?? false,
    pushedToOutreach: base?.pushedToOutreach ?? false,
    files: ws.files?.length ? ws.files : (base?.files ?? ["profile.json", "dmu-contacts.json"]),
    updatedAt: p.updatedAt,
  };

  return { record: hydrated, backendSynced: true };
}

/* ==========================================================================
   Merge & Persist Expo Card / Exhibitor / CSV Lead -> Backend + Local CRM
   ========================================================================== */

export async function mergeExpoCardToWorkspace(
  card: ExpoCardRecord,
  expoName: string
): Promise<{ syncedBackend: boolean; upgraded: boolean; mergedRecord: CustomerAssetRecord | null }> {
  const rootDomain =
    card.resolvedRootDomain || normalizeDomainFromInput(card.fields.website || card.fields.email);
  if (!rootDomain) {
    return { syncedBackend: false, upgraded: false, mergedRecord: null };
  }

  const now = new Date().toISOString();
  const list = getLocalCustomerStore();
  const existingIdx = list.findIndex((c) => c.rootDomain === rootDomain);
  const existing = existingIdx >= 0 ? list[existingIdx]! : null;

  const gradeResult = existing
    ? computeMergedGrade(existing.score.total, existing.grade, card.score, true)
    : { totalScore: card.score, grade: card.grade, upgraded: card.upgradedGrade };

  const mergedSources = Array.from(
    new Set<ExtendedSourceOrigin>([...(existing?.sources ?? card.existingSources), "expo_batch_card"])
  );

  const expoDmu = {
    id: `dmu_${card.cardId}`,
    fullName: card.fields.fullName,
    title: card.fields.title,
    email: card.fields.email || undefined,
    whatsapp: card.fields.whatsappE164 || undefined,
    discoveryLevel: "expo_card",
    dmuPriority: "primary_decision_maker",
    dmuScore: 94,
    confidenceScore: Math.max(88, Math.round(card.confidence.email)),
    gateDecision: (card.fields.email && isValidEmailSyntax(card.fields.email)
      ? "auto_send"
      : "manual_review") as "auto_send" | "manual_review",
    notes: card.boothNotes || `${expoName} 现场名片`,
  };

  const mergedContacts = existing
    ? [
        expoDmu,
        ...existing.dmuContacts.filter(
          (d) =>
            d.email?.toLowerCase() !== expoDmu.email?.toLowerCase() &&
            d.fullName.toLowerCase() !== expoDmu.fullName.toLowerCase()
        ),
      ]
    : [expoDmu];

  const mergedRecord: CustomerAssetRecord = {
    rootDomain,
    companyName: card.fields.company || existing?.companyName || rootDomain,
    websiteUrl: card.fields.website || existing?.websiteUrl || `https://${rootDomain}`,
    countryCode: card.fields.countryCode || existing?.countryCode || "DE",
    countryLabel: getCountryLabel(card.fields.countryCode || existing?.countryCode || "DE"),
    tradeBloc: countryToTradeBloc(card.fields.countryCode || existing?.countryCode || "DE"),
    preferredLanguage: card.fields.language || existing?.preferredLanguage || "en",
    timezone: existing?.timezone ?? "Europe/Berlin",
    channelTier: existing?.channelTier ?? "brand_owner",
    channelTierLabel: existing?.channelTierLabel ?? card.channelTierLabel,
    grade: gradeResult.grade,
    previousGrade: existing?.grade ?? card.previousGrade,
    mergedUpgraded: Boolean(
      existing?.mergedUpgraded || gradeResult.upgraded || (mergedSources.length >= 2 && gradeResult.grade === "A")
    ),
    upgradeNote:
      existing && gradeResult.upgraded
        ? `原 ${existing.grade} 级 (${existing.score.total}分) + ${expoName} 展会名片 (+15分) → 自动跃升 ${gradeResult.grade} 级 (${gradeResult.totalScore}分)`
        : existing?.upgradeNote ??
          (card.upgradedGrade
            ? `原 ${card.previousGrade} 级 + ${expoName} 展会名片 (+15分) → 自动跃升 ${gradeResult.grade} 级`
            : undefined),
    score: {
      total: gradeResult.totalScore,
      categoryFit: existing?.score.categoryFit ?? Math.min(100, gradeResult.totalScore + 2),
      oemPotential: existing?.score.oemPotential ?? Math.max(55, gradeResult.totalScore - 4),
      volumeFit: existing?.score.volumeFit ?? Math.max(55, gradeResult.totalScore - 3),
      dmuReachability: Math.max(existing?.score.dmuReachability ?? 0, 94),
    },
    sources: mergedSources,
    status: existing?.status ?? "qualified",
    summary: existing?.summary || `${expoName} 展会名片多模态直识入库，已补全主域并关联现场沟通痛点。`,
    icebreakerReason: card.boothNotes || existing?.icebreakerReason || `承接 ${expoName} 展位交流跟进`,
    productCategories: existing?.productCategories ?? ["工业阀门 / 流体控制"],
    hsCodes: existing?.hsCodes ?? ["8481.80"],
    certifications: existing?.certifications ?? ["CE", "ISO 9001"],
    incotermsPreference: existing?.incotermsPreference ?? ["FOB", "CIF"],
    shippingMode: existing?.shippingMode ?? "UNKNOWN",
    estimatedAnnualVolumeUsd: existing?.estimatedAnnualVolumeUsd,
    registryBadge: existing?.registryBadge,
    tags: Array.from(
      new Set([
        ...(existing?.tags ?? []),
        expoName,
        ...(gradeResult.upgraded || mergedSources.length >= 2 ? ["多源合并跃升"] : []),
      ])
    ),
    boothNotes: card.boothNotes || existing?.boothNotes,
    expoName,
    customProposalPdf: existing?.customProposalPdf,
    dmuContacts: mergedContacts,
    evidence: [
      {
        id: `ev_${card.cardId}_${Date.now()}`,
        kind: "expo_card_ocr",
        title: `${expoName} 名片多模态直识 (${card.boothNo || "展位"})`,
        excerpt: `${card.fields.fullName} (${card.fields.title}) · ${card.boothNotes || "名片直识合并入库"}`,
        capturedByAgent: "A4",
        capturedAt: now,
        verifiedInCache: true,
      },
      ...(existing?.evidence ?? []),
    ],
    radarSnapshots: existing?.radarSnapshots ?? [],
    outreachStatus: existing?.outreachStatus ?? "none",
    outreachMessages: existing?.outreachMessages ?? [],
    inRadarWatchlist: existing?.inRadarWatchlist ?? card.addedToRadar,
    pushedToOutreach: existing?.pushedToOutreach ?? card.pushedToOutreach,
    files: Array.from(
      new Set([...(existing?.files ?? ["profile.json", "dmu-contacts.json"]), `expo/${card.fileName}`, "expo/booth-notes.json"])
    ),
    updatedAt: now,
  };

  if (existingIdx >= 0) {
    list[existingIdx] = mergedRecord;
  } else {
    list.unshift(mergedRecord);
  }
  saveLocalCustomerStore(list);

  // Sync to live backend POST /api/companies + POST /api/companies/:domain
  const accountRes = await safeJsonFetch("/api/companies", {
    method: "POST",
    body: JSON.stringify({
      rootDomain,
      companyName: mergedRecord.companyName,
      websiteUrl: mergedRecord.websiteUrl,
      countryCode: mergedRecord.countryCode,
      tradeBloc: mergedRecord.tradeBloc,
      preferredLanguage: mergedRecord.preferredLanguage,
      channelTier: mergedRecord.channelTier,
      grade: mergedRecord.grade,
      score: mergedRecord.score,
      sources: mergedRecord.sources.map(mapSourceToBackendEnum),
      status: "qualified",
      summary: mergedRecord.summary,
      icebreakerReason: mergedRecord.icebreakerReason,
      tags: mergedRecord.tags,
    }),
  });

  if (accountRes.ok && card.fields.fullName) {
    await safeJsonFetch(`/api/companies/${encodeURIComponent(rootDomain)}`, {
      method: "POST",
      body: JSON.stringify({
        fullName: card.fields.fullName,
        title: card.fields.title,
        email: isValidEmailSyntax(card.fields.email) ? card.fields.email : undefined,
        whatsapp: card.fields.whatsappE164 || undefined,
        discoveryLevel: "expo_card",
        dmuPriority: "primary_decision_maker",
        dmuScore: 94,
        notes: card.boothNotes || undefined,
      }),
    });
  }

  return {
    syncedBackend: accountRes.ok,
    upgraded: gradeResult.upgraded,
    mergedRecord,
  };
}

export async function importExhibitorsToWorkspace(
  rows: ExhibitorRow[],
  expoLabel: string
): Promise<{ importedCount: number; upgradedCount: number; syncedBackend: boolean }> {
  const selected = rows.filter((r) => r.selected && r.rootDomain);
  let upgradedCount = 0;
  let anySynced = false;
  const list = getLocalCustomerStore();
  const now = new Date().toISOString();

  for (const row of selected) {
    const idx = list.findIndex((c) => c.rootDomain === row.rootDomain);
    const existing = idx >= 0 ? list[idx]! : null;
    const baseScore = row.estimatedGrade === "A" ? 84 : row.estimatedGrade === "B" ? 73 : 58;
    const gradeRes = existing
      ? computeMergedGrade(existing.score.total, existing.grade, baseScore, false)
      : { totalScore: baseScore, grade: row.estimatedGrade ?? ("B" as AccountGrade), upgraded: false };

    if (existing && (gradeRes.upgraded || existing.sources.length >= 1)) {
      upgradedCount += 1;
    }

    const mergedSources = Array.from(
      new Set<ExtendedSourceOrigin>([...(existing?.sources ?? []), "expo_exhibitor"])
    );

    const record: CustomerAssetRecord = existing
      ? {
          ...existing,
          grade: gradeRes.grade,
          mergedUpgraded: existing.mergedUpgraded || mergedSources.length >= 2,
          upgradeNote:
            existing.upgradeNote ??
            `命中 ${expoLabel} 参展商目录 (${row.boothNo})，已自动合并并触发背调更新`,
          sources: mergedSources,
          tags: Array.from(new Set([...existing.tags, expoLabel, row.boothNo])),
          updatedAt: now,
        }
      : {
          rootDomain: row.rootDomain,
          companyName: row.companyName,
          websiteUrl: row.websiteUrl || `https://${row.rootDomain}`,
          countryCode: row.countryCode,
          countryLabel: row.countryLabel,
          tradeBloc: countryToTradeBloc(row.countryCode),
          preferredLanguage: row.countryCode === "DE" ? "de" : "en",
          timezone: "Europe/Berlin",
          channelTier: "brand_owner",
          channelTierLabel: "参展买家 / 品牌商",
          grade: gradeRes.grade,
          mergedUpgraded: false,
          score: {
            total: gradeRes.totalScore,
            categoryFit: gradeRes.totalScore,
            oemPotential: Math.max(50, gradeRes.totalScore - 4),
            volumeFit: Math.max(50, gradeRes.totalScore - 6),
            dmuReachability: 72,
          },
          sources: mergedSources,
          status: "qualified",
          summary: `${expoLabel} 参展商 (${row.boothNo})，主营：${row.category}。`,
          icebreakerReason: `同场参展 ${expoLabel} (${row.boothNo})，可提前预约展位 10 分钟技术对接。`,
          productCategories: [row.category],
          hsCodes: ["8481.80"],
          certifications: ["CE"],
          incotermsPreference: ["FOB", "CIF"],
          shippingMode: "UNKNOWN",
          tags: [expoLabel, row.boothNo],
          dmuContacts: [],
          evidence: [
            {
              id: `ev_exh_${row.id}`,
              kind: "official_page",
              title: `${expoLabel} 官方展商目录抽取`,
              excerpt: `展位 ${row.boothNo} · ${row.companyName} · ${row.category}`,
              sourceUrl: row.websiteUrl,
              capturedByAgent: "A4",
              capturedAt: now,
              verifiedInCache: true,
            },
          ],
          radarSnapshots: [],
          outreachStatus: "none",
          outreachMessages: [],
          inRadarWatchlist: false,
          pushedToOutreach: false,
          files: ["profile.json", "evidence.json"],
          updatedAt: now,
        };

    if (idx >= 0) list[idx] = record;
    else list.unshift(record);

    const res = await safeJsonFetch("/api/companies", {
      method: "POST",
      body: JSON.stringify({
        rootDomain: record.rootDomain,
        companyName: record.companyName,
        websiteUrl: record.websiteUrl,
        countryCode: record.countryCode,
        tradeBloc: record.tradeBloc,
        channelTier: record.channelTier,
        grade: record.grade,
        score: record.score,
        sources: record.sources.map(mapSourceToBackendEnum),
        status: "qualified",
        summary: record.summary,
        icebreakerReason: record.icebreakerReason,
        tags: record.tags,
      }),
    });
    if (res.ok) anySynced = true;
  }

  saveLocalCustomerStore(list);
  return { importedCount: selected.length, upgradedCount, syncedBackend: anySynced };
}

/* ==========================================================================
   Page 05 Tab C: Live Booth QR Token API (/api/auth/booth-token)
   ========================================================================== */

export async function listBoothTokens(): Promise<{ tokens: BoothTokenRecord[]; live: boolean }> {
  const res = await safeJsonFetch<{ ok: boolean; tokens?: BoothTokenRecord[] }>("/api/auth/booth-token");
  if (res.ok && res.data?.ok && Array.isArray(res.data.tokens)) {
    return { tokens: res.data.tokens, live: true };
  }
  return { tokens: [], live: false };
}

export async function createBoothToken(input: {
  expoName: string;
  ttlHours: number;
}): Promise<{ tokenRecord: BoothTokenRecord | null; live: boolean; error?: string }> {
  const res = await safeJsonFetch<{
    ok: boolean;
    token?: string;
    record?: BoothTokenRecord;
    jti?: string;
    expiresAt?: string;
  }>("/api/auth/booth-token", {
    method: "POST",
    body: JSON.stringify({
      expoName: input.expoName,
      ttlHours: input.ttlHours,
    }),
  });
  if (res.ok && res.data?.ok) {
    const rec: BoothTokenRecord = res.data.record
      ? { ...res.data.record, token: res.data.token }
      : {
          jti: res.data.jti ?? `booth_${Date.now()}`,
          expoName: input.expoName,
          createdAt: new Date().toISOString(),
          expiresAt:
            res.data.expiresAt ??
            new Date(Date.now() + input.ttlHours * 3600 * 1000).toISOString(),
          revoked: false,
          token: res.data.token,
        };
    return { tokenRecord: rec, live: true };
  }
  // Fallback local signed token for standalone UI preview
  const now = new Date();
  return {
    tokenRecord: {
      jti: `booth_local_${Date.now().toString(36)}`,
      expoName: input.expoName,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + input.ttlHours * 3600 * 1000).toISOString(),
      revoked: false,
      token: `tp_booth_${btoa(`${input.expoName}:${Date.now()}`).slice(0, 28)}`,
    },
    live: false,
  };
}

export async function revokeBoothToken(jti: string): Promise<boolean> {
  const res = await safeJsonFetch(`/api/auth/booth-token?jti=${encodeURIComponent(jti)}`, {
    method: "DELETE",
  });
  return res.ok;
}

/* ==========================================================================
   Page 06: CSV Dead-List Cleaning, Cache Dedup & Domain Revival Engine
   ========================================================================== */

export async function fetchCacheTelemetry(): Promise<{
  scannedDomains: number;
  cachedPages: number;
  estimatedSavedUsd: number;
}> {
  const res = await safeJsonFetch<{
    ok: boolean;
    stats?: {
      scannedDomains?: number;
      cachedPages?: number;
      estimatedCostSavedUsd?: number;
    };
  }>("/api/cache/stats");
  if (res.ok && res.data?.ok && res.data.stats) {
    return {
      scannedDomains: res.data.stats.scannedDomains ?? 142,
      cachedPages: res.data.stats.cachedPages ?? 318,
      estimatedSavedUsd: res.data.stats.estimatedCostSavedUsd ?? 4.86,
    };
  }
  return { scannedDomains: 142, cachedPages: 318, estimatedSavedUsd: 4.86 };
}

export function runCsvRevivalCleaning(
  table: CsvParsedTable,
  mappings: CsvColumnMappingItem[],
  existingCustomers: CustomerAssetRecord[]
): CsvRevivalRecord[] {
  const fieldIndex = new Map<string, number>();
  mappings.forEach((m, idx) => {
    if (m.targetField !== "ignore" && !fieldIndex.has(m.targetField)) {
      fieldIndex.set(m.targetField, idx);
    }
  });

  const existingMap = new Map(existingCustomers.map((c) => [c.rootDomain, c]));
  const aggregated = new Map<
    string,
    {
      rootDomain: string;
      companyName: string;
      websiteUrl: string;
      countryCode: string;
      contactName: string;
      email: string;
      shipmentCount: number;
      fclTotal: number;
      hsCodes: Set<string>;
      notes: string[];
    }
  >();

  table.rows.forEach((row, rowIdx) => {
    const getVal = (f: string) => {
      const idx = fieldIndex.get(f);
      return idx !== undefined ? (row[idx] ?? "").trim() : "";
    };
    const companyName = getVal("companyName") || `Row #${rowIdx + 1}`;
    const rawUrl = getVal("websiteUrl");
    const email = getVal("email");
    const countryCode = (getVal("countryCode") || "DE").slice(0, 2).toUpperCase();
    const contactName = getVal("contactName");
    const volumeRaw = getVal("volumeSignal");
    const hsCode = getVal("hsCode");
    const note = getVal("notes");

    const fromUrl = normalizeDomainFromInput(rawUrl);
    const fromEmail =
      email && isValidEmailSyntax(email) && !isFreeEmailDomain(normalizeDomainFromInput(email))
        ? normalizeDomainFromInput(email)
        : "";
    const rootDomain = fromUrl || fromEmail || `unresolved-${rowIdx + 1}.invalid`;

    const fclMatch = volumeRaw.match(/(\d+)\s*fcl/i);
    const fclCount = fclMatch ? Number(fclMatch[1]) : 0;

    const bucket = aggregated.get(rootDomain);
    if (bucket) {
      bucket.shipmentCount += 1;
      bucket.fclTotal += fclCount;
      if (hsCode) bucket.hsCodes.add(hsCode);
      if (note && !bucket.notes.includes(note)) bucket.notes.push(note);
      if (!bucket.email && email) bucket.email = email;
      if (!bucket.contactName && contactName) bucket.contactName = contactName;
    } else {
      aggregated.set(rootDomain, {
        rootDomain,
        companyName,
        websiteUrl: rawUrl || (rootDomain.endsWith(".invalid") ? "" : `https://${rootDomain}`),
        countryCode,
        contactName,
        email,
        shipmentCount: 1,
        fclTotal: fclCount,
        hsCodes: new Set(hsCode ? [hsCode] : []),
        notes: note ? [note] : [],
      });
    }
  });

  const results: CsvRevivalRecord[] = [];
  let idx = 0;

  for (const item of aggregated.values()) {
    idx += 1;
    const blob = `${item.companyName} ${item.rootDomain} ${item.notes.join(" ")}`.toLowerCase();
    const volumeSignal =
      item.fclTotal > 0
        ? `${item.fclTotal} FCL (${item.shipmentCount} 票提单聚合)`
        : `${item.shipmentCount} 票提单`;

    const isCachedDead =
      blob.includes("cached") ||
      blob.includes("dead") ||
      blob.includes("nxdomain") ||
      blob.includes("parked") ||
      blob.includes("dissolved") ||
      blob.includes("brokensite") ||
      item.rootDomain.endsWith(".invalid");

    const isPeerOrForwarder =
      blob.includes("foundry") ||
      blob.includes("peer") ||
      blob.includes("forwarder") ||
      blob.includes("nvocc") ||
      blob.includes("freight") ||
      blob.includes("cargo") ||
      blob.includes("trading company") ||
      blob.includes("b2c") ||
      blob.includes("retail") ||
      blob.includes("fba") ||
      item.countryCode === "CN";

    if (isCachedDead && blob.includes("cached")) {
      results.push({
        id: `csv_${idx}`,
        rootDomain: item.rootDomain,
        companyName: item.companyName,
        websiteUrl: item.websiteUrl,
        countryCode: item.countryCode,
        tradeBloc: countryToTradeBloc(item.countryCode),
        contactName: item.contactName,
        email: item.email,
        emailConfidence: 0,
        shipmentCount: item.shipmentCount,
        volumeSignal,
        hsCodes: Array.from(item.hsCodes),
        notes: item.notes.join("；"),
        disposition: "cache_skipped",
        grade: "D",
        totalScore: 12,
        channelTier: blob.includes("forwarder")
          ? "freight_forwarder"
          : blob.includes("peer")
          ? "peer_factory"
          : "unknown",
        channelTierLabel: blob.includes("forwarder")
          ? "货代 / 物流"
          : blob.includes("peer")
          ? "同行工厂"
          : "已判死站点",
        reason: "命中 scanned-domains.jsonl 30 天台账，零成本跳过",
        cacheHitSavedUsd: 0.04,
        mergedSources: [],
        selected: false,
      });
      continue;
    }

    if (isCachedDead || isPeerOrForwarder) {
      const channelTier: ChannelTier = blob.includes("forwarder") || blob.includes("freight")
        ? "freight_forwarder"
        : blob.includes("b2c") || blob.includes("retail") || blob.includes("fba")
        ? "b2c_shop"
        : blob.includes("trading")
        ? "trading_company"
        : blob.includes("peer") || blob.includes("foundry") || item.countryCode === "CN"
        ? "peer_factory"
        : "unknown";
      results.push({
        id: `csv_${idx}`,
        rootDomain: item.rootDomain,
        companyName: item.companyName,
        websiteUrl: item.websiteUrl,
        countryCode: item.countryCode,
        tradeBloc: countryToTradeBloc(item.countryCode),
        contactName: item.contactName,
        email: item.email,
        emailConfidence: 15,
        shipmentCount: item.shipmentCount,
        volumeSignal,
        hsCodes: Array.from(item.hsCodes),
        notes: item.notes.join("；"),
        disposition: blob.includes("forwarder") || blob.includes("peer") ? "cache_skipped" : "eliminated",
        grade: "D",
        totalScore: 18,
        channelTier,
        channelTierLabel: CHANNEL_TIER_ZH[channelTier] ?? "淘汰线索",
        reason:
          channelTier === "peer_factory"
            ? "识别为中国同行工厂/铸造厂，自动拦截防撞单"
            : channelTier === "freight_forwarder"
            ? "识别为货代/NVOCC，非终端采购买家"
            : channelTier === "b2c_shop"
            ? "B2C 散单小店，不符合 B2B 柜量门槛"
            : "域名 DNS/HTTP 不可达或停放死站，已记入 30 天黑名单缓存",
        cacheHitSavedUsd: channelTier === "peer_factory" || channelTier === "freight_forwarder" ? 0.03 : 0.01,
        mergedSources: [],
        selected: false,
      });
      continue;
    }

    // Valid revived buyer
    const existing = existingMap.get(item.rootDomain);
    const fclBonus = Math.min(18, item.fclTotal * 1.4);
    const baseScore = Math.min(93, Math.round(67 + fclBonus + (item.email ? 5 : 0)));
    const incomingGrade: AccountGrade = baseScore >= 80 ? "A" : baseScore >= 65 ? "B" : "C";

    if (existing) {
      const merged = computeMergedGrade(existing.score.total, existing.grade, baseScore, false);
      const mergedSources = Array.from(
        new Set<ExtendedSourceOrigin>([...existing.sources, "csv_revival"])
      );
      results.push({
        id: `csv_${idx}`,
        rootDomain: item.rootDomain,
        companyName: existing.companyName || item.companyName,
        websiteUrl: existing.websiteUrl,
        countryCode: existing.countryCode,
        tradeBloc: existing.tradeBloc,
        contactName: item.contactName || existing.dmuContacts[0]?.fullName || "Procurement",
        email: item.email || existing.dmuContacts[0]?.email || "",
        emailConfidence: item.email && isValidEmailSyntax(item.email) ? 92 : 76,
        shipmentCount: item.shipmentCount,
        volumeSignal,
        hsCodes: Array.from(item.hsCodes),
        notes: item.notes.join("；"),
        disposition: "merged_upgrade",
        grade: merged.grade,
        previousGrade: existing.grade,
        totalScore: merged.totalScore,
        channelTier: existing.channelTier,
        channelTierLabel: existing.channelTierLabel,
        reason: `命中已有客户库 (${existing.grade} 级) · 叠加 ${volumeSignal} 货量信号并保留全量历史证据`,
        cacheHitSavedUsd: 0.02,
        mergedSources,
        selected: true,
      });
    } else {
      const channelTier: ChannelTier = blob.includes("epc") || blob.includes("contract")
        ? "epc_contractor"
        : blob.includes("stockist") || blob.includes("wholesale")
        ? "wholesaler_stockist"
        : blob.includes("distributor") || blob.includes("water")
        ? "regional_distributor"
        : "brand_owner";
      results.push({
        id: `csv_${idx}`,
        rootDomain: item.rootDomain,
        companyName: item.companyName,
        websiteUrl: item.websiteUrl,
        countryCode: item.countryCode,
        tradeBloc: countryToTradeBloc(item.countryCode),
        contactName: item.contactName || "Purchasing Desk",
        email: item.email,
        emailConfidence: item.email && isValidEmailSyntax(item.email) ? 89 : 68,
        shipmentCount: item.shipmentCount,
        volumeSignal,
        hsCodes: Array.from(item.hsCodes),
        notes: item.notes.join("；"),
        disposition: "revived_buyer",
        grade: incomingGrade,
        totalScore: baseScore,
        channelTier,
        channelTierLabel: CHANNEL_TIER_ZH[channelTier] ?? "进口商",
        reason: `官网存活 · 按提单货量 (${volumeSignal}) 与 HS ${Array.from(item.hsCodes).join("/") || "8481.80"} 复活重评`,
        cacheHitSavedUsd: 0,
        mergedSources: ["csv_revival"],
        selected: incomingGrade === "A" || incomingGrade === "B",
      });
    }
  }

  return results.sort((a, b) => b.totalScore - a.totalScore);
}

export async function commitRevivedCsvToWorkspace(
  records: CsvRevivalRecord[]
): Promise<{ savedCount: number; syncedBackend: boolean }> {
  const chosen = records.filter(
    (r) => r.selected && (r.disposition === "revived_buyer" || r.disposition === "merged_upgrade")
  );
  const list = getLocalCustomerStore();
  const now = new Date().toISOString();
  let anySynced = false;

  for (const r of chosen) {
    const idx = list.findIndex((c) => c.rootDomain === r.rootDomain);
    const existing = idx >= 0 ? list[idx]! : null;
    const sources = Array.from(
      new Set<ExtendedSourceOrigin>([...(existing?.sources ?? []), "csv_revival"])
    );
    const mergedUpgraded =
      Boolean(existing?.mergedUpgraded) || (sources.length >= 2 && r.grade === "A");

    const next: CustomerAssetRecord = existing
      ? {
          ...existing,
          grade: r.grade,
          score: { ...existing.score, total: Math.max(existing.score.total, r.totalScore) },
          sources,
          mergedUpgraded,
          upgradeNote:
            existing.upgradeNote ??
            `叠加海关 CSV 提单复活（${r.volumeSignal}），多源合并跃升`,
          estimatedAnnualVolumeUsd: existing.estimatedAnnualVolumeUsd || r.volumeSignal,
          hsCodes: Array.from(new Set([...existing.hsCodes, ...r.hsCodes])),
          tags: Array.from(new Set([...existing.tags, "海关 CSV 复活", ...(mergedUpgraded ? ["多源合并跃升"] : [])])),
          updatedAt: now,
        }
      : {
          rootDomain: r.rootDomain,
          companyName: r.companyName,
          websiteUrl: r.websiteUrl || `https://${r.rootDomain}`,
          countryCode: r.countryCode,
          countryLabel: getCountryLabel(r.countryCode),
          tradeBloc: r.tradeBloc,
          preferredLanguage: r.countryCode === "DE" ? "de" : "en",
          timezone: r.countryCode === "DE" ? "Europe/Berlin" : "UTC",
          channelTier: r.channelTier,
          channelTierLabel: r.channelTierLabel,
          grade: r.grade,
          mergedUpgraded: false,
          score: {
            total: r.totalScore,
            categoryFit: Math.min(100, r.totalScore + 2),
            oemPotential: Math.max(55, r.totalScore - 4),
            volumeFit: Math.min(100, 68 + r.shipmentCount * 8),
            dmuReachability: r.emailConfidence,
          },
          sources,
          status: "qualified",
          summary: `从海关/CSV 死名单复活：${r.volumeSignal}，${r.notes || "历史进口阀门买家"}。`,
          icebreakerReason: `海关提单显示其有 ${r.volumeSignal} 稳定采购记录，适合以同规格交期优势切入。`,
          productCategories: [r.notes || "工业阀门"],
          hsCodes: r.hsCodes,
          certifications: ["CE", "ISO 9001"],
          incotermsPreference: ["FOB", "CIF"],
          shippingMode: r.volumeSignal.includes("FCL") ? "FCL" : "LCL",
          estimatedAnnualVolumeUsd: r.volumeSignal,
          tags: ["海关 CSV 复活"],
          dmuContacts: r.email
            ? [
                {
                  id: `dmu_csv_${r.id}`,
                  fullName: r.contactName || "Purchasing Manager",
                  title: "Procurement Contact",
                  email: r.email,
                  discoveryLevel: "L3_public_search",
                  dmuPriority: "primary_decision_maker",
                  dmuScore: 84,
                  confidenceScore: r.emailConfidence,
                  gateDecision: r.emailConfidence >= 85 ? "auto_send" : "manual_review",
                },
              ]
            : [],
          evidence: [
            {
              id: `ev_csv_${r.id}`,
              kind: "buying_signal",
              title: "海关提单 / CSV 死名单复活记录",
              excerpt: `${r.volumeSignal} · HS ${r.hsCodes.join(", ") || "8481.80"} · ${r.notes}`,
              capturedByAgent: "A2",
              capturedAt: now,
              verifiedInCache: true,
            },
          ],
          radarSnapshots: [],
          outreachStatus: "none",
          outreachMessages: [],
          inRadarWatchlist: false,
          pushedToOutreach: false,
          files: ["profile.json", "dmu-contacts.json", "evidence.json"],
          updatedAt: now,
        };

    if (idx >= 0) list[idx] = next;
    else list.unshift(next);

    const res = await safeJsonFetch("/api/companies", {
      method: "POST",
      body: JSON.stringify({
        rootDomain: next.rootDomain,
        companyName: next.companyName,
        websiteUrl: next.websiteUrl,
        countryCode: next.countryCode,
        tradeBloc: next.tradeBloc,
        channelTier: next.channelTier,
        grade: next.grade,
        score: next.score,
        sources: next.sources.map(mapSourceToBackendEnum),
        status: "qualified",
        summary: next.summary,
        icebreakerReason: next.icebreakerReason,
        hsCodes: next.hsCodes,
        tags: next.tags,
      }),
    });
    if (res.ok) anySynced = true;
  }

  saveLocalCustomerStore(list);
  return { savedCount: chosen.length, syncedBackend: anySynced };
}

/* ==========================================================================
   Batch Actions & Feedback Patch (Page 07 -> Page 08 / Page 09 / S0-B ICP)
   ========================================================================== */

export async function batchPushCustomers(
  domains: string[],
  destination: "outreach" | "radar"
): Promise<{ count: number; syncedBackend: boolean }> {
  const list = getLocalCustomerStore();
  const domainSet = new Set(domains);
  const now = new Date().toISOString();
  let anySynced = false;

  const updated = list.map((c) => {
    if (!domainSet.has(c.rootDomain)) return c;
    if (destination === "outreach") {
      return {
        ...c,
        pushedToOutreach: true,
        outreachStatus: c.outreachStatus === "none" ? ("queued" as const) : c.outreachStatus,
        status: "active_outreach",
        updatedAt: now,
      };
    }
    return {
      ...c,
      inRadarWatchlist: true,
      sources: Array.from(new Set<ExtendedSourceOrigin>([...c.sources, "radar_watchlist"])),
      updatedAt: now,
    };
  });
  saveLocalCustomerStore(updated);

  const storageKey = destination === "outreach" ? LOCAL_OUTREACH_QUEUE_KEY : LOCAL_RADAR_WATCHLIST_KEY;
  const existingQueue = readLocalJson<string[]>(storageKey, []);
  writeLocalJson(storageKey, Array.from(new Set([...existingQueue, ...domains])));

  await Promise.all(
    domains.map(async (domain) => {
      const item = updated.find((c) => c.rootDomain === domain);
      if (!item) return;
      const res = await safeJsonFetch("/api/companies", {
        method: "POST",
        body: JSON.stringify({
          rootDomain: item.rootDomain,
          companyName: item.companyName,
          websiteUrl: item.websiteUrl,
          grade: item.grade,
          status: destination === "outreach" ? "active_outreach" : item.status,
          sources: item.sources.map(mapSourceToBackendEnum),
          tags: Array.from(
            new Set([
              ...item.tags,
              destination === "outreach" ? "已入触达队列" : "已入监控雷达",
            ])
          ),
        }),
      });
      if (res.ok) anySynced = true;
    })
  );

  return { count: domains.length, syncedBackend: anySynced };
}

export async function updateCustomerGradeOrNote(
  domain: string,
  patch: { grade?: AccountGrade; boothNotes?: string; feedbackReason?: string; markFalsePositive?: boolean }
): Promise<{ updated: CustomerAssetRecord | null; feedbackPersisted: boolean }> {
  const list = getLocalCustomerStore();
  const idx = list.findIndex((c) => c.rootDomain === domain);
  if (idx < 0) return { updated: null, feedbackPersisted: false };

  const cur = list[idx]!;
  const next: CustomerAssetRecord = {
    ...cur,
    grade: patch.grade ?? cur.grade,
    boothNotes: patch.boothNotes !== undefined ? patch.boothNotes : cur.boothNotes,
    status: patch.markFalsePositive ? "disqualified" : cur.status,
    tags: patch.markFalsePositive
      ? Array.from(new Set([...cur.tags, "人工标记误放"]))
      : cur.tags,
    updatedAt: new Date().toISOString(),
  };
  list[idx] = next;
  saveLocalCustomerStore(list);

  await safeJsonFetch("/api/companies", {
    method: "POST",
    body: JSON.stringify({
      rootDomain: next.rootDomain,
      companyName: next.companyName,
      websiteUrl: next.websiteUrl,
      grade: next.grade,
      status: next.status,
      icebreakerReason: next.boothNotes || next.icebreakerReason,
      tags: next.tags,
    }),
  });

  let feedbackPersisted = false;
  if (patch.feedbackReason || patch.markFalsePositive) {
    const fbRes = await safeJsonFetch("/api/s0/icp/feedback", {
      method: "POST",
      body: JSON.stringify({
        rootDomain: domain,
        companyName: next.companyName,
        feedbackType: patch.markFalsePositive ? "false_positive" : "grade_override",
        note:
          patch.feedbackReason ||
          `人工将 ${next.companyName} (${domain}) 调整为 ${next.grade} 级`,
      }),
    });
    feedbackPersisted = fbRes.ok;
  }

  return { updated: next, feedbackPersisted };
}
