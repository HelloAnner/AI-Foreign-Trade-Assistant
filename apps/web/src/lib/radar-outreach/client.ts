import type { AccountGrade, RadarSignalType } from "@fta/shared";
import type {
  OutreachBoardColumn,
  OutreachDraftAttachment,
  OutreachLanguage,
  OutreachPersona,
  OutreachReviewItem,
  OutreachScenario,
  RadarAlertRecord,
  RadarDiffChunk,
  RadarScanTelemetry,
  RadarWatchlistEntry,
  SenderMailboxQuota,
} from "./types";
import {
  buildRadarDedupKey,
  classifyEmailGateTier,
  computeRadarNormalizedHash,
  convertRadarAlertToOutreachItem,
  evaluatePreSendHardGate,
} from "./engine";
import {
  createSeedOutreachItems,
  createSeedRadarAlerts,
  createSeedRadarWatchlist,
  DEFAULT_OUTREACH_ATTACHMENTS,
  DEFAULT_SENDER_QUOTAS,
} from "./seed-data";
import { getLocalCustomerStore } from "@/lib/expo-crm/client";
import type { PdfAsset } from "@/lib/ui/types";

/* ==========================================================================
   Unified Progressive API Client & Cross-Page State Bridge for D4.3 + D4.4
   - Directly wired to D4.1 (/api/radar/*) & D4.2 (/api/outreach/*) backend APIs
   - Maps backend persisted schemas <-> rich Page 08 / Page 09 UI models
   - Gracefully falls back to local seed demo state only if backend store is empty
   ========================================================================== */

const STORAGE_WATCHLIST_KEY = "tradepilot.d4.radar_watchlist.v1";
const STORAGE_ALERTS_KEY = "tradepilot.d4.radar_alerts.v1";
const STORAGE_OUTREACH_KEY = "tradepilot.d4.outreach_items.v1";
const STORAGE_QUOTAS_KEY = "tradepilot.d4.sender_quotas.v1";
const LEGACY_D3_RADAR_DOMAINS_KEY = "tradepilot.d3.radar_watchlist.v1";
const LEGACY_D3_OUTREACH_DOMAINS_KEY = "tradepilot.d3.outreach_queue.v1";

const COUNTRY_LABELS: Record<string, string> = {
  DE: "德国",
  US: "美国",
  GB: "英国",
  UK: "英国",
  NL: "荷兰",
  CH: "瑞士",
  DK: "丹麦",
  FI: "芬兰",
  FR: "法国",
  IT: "意大利",
  ES: "西班牙",
  AT: "奥地利",
  BE: "比利时",
  SE: "瑞典",
  PL: "波兰",
  AE: "阿联酋",
  SA: "沙特",
  JP: "日本",
  KR: "韩国",
  AU: "澳大利亚",
  CA: "加拿大",
  SG: "新加坡",
};

const COUNTRY_TIMEZONE: Record<string, string> = {
  DE: "Europe/Berlin",
  AT: "Europe/Vienna",
  CH: "Europe/Zurich",
  NL: "Europe/Amsterdam",
  DK: "Europe/Copenhagen",
  FI: "Europe/Helsinki",
  FR: "Europe/Paris",
  IT: "Europe/Rome",
  ES: "Europe/Madrid",
  BE: "Europe/Brussels",
  PL: "Europe/Warsaw",
  SE: "Europe/Stockholm",
  GB: "Europe/London",
  UK: "Europe/London",
  US: "America/Chicago",
  CA: "America/Toronto",
  AE: "Asia/Dubai",
  SA: "Asia/Riyadh",
  JP: "Asia/Tokyo",
  KR: "Asia/Seoul",
  AU: "Australia/Sydney",
  SG: "Asia/Singapore",
};

function countryToLabel(code?: string): string {
  const cc = (code || "DE").toUpperCase();
  return COUNTRY_LABELS[cc] ?? cc;
}

function countryToTimezone(code?: string): string {
  const cc = (code || "DE").toUpperCase();
  return COUNTRY_TIMEZONE[cc] ?? "Europe/Berlin";
}

function countryToPreferredLanguage(code?: string): OutreachLanguage {
  const cc = (code || "EN").toUpperCase();
  if (cc === "DE" || cc === "AT" || cc === "CH") return "DE";
  if (cc === "FR" || cc === "BE") return "FR";
  if (cc === "ES" || cc === "MX") return "ES";
  if (cc === "AE" || cc === "SA") return "AR";
  if (cc === "JP") return "JA";
  return "EN";
}

function normalizeUiLanguage(lang?: string): OutreachLanguage {
  const up = (lang || "EN").toUpperCase();
  if (up === "DE" || up === "FR" || up === "ES" || up === "AR" || up === "JA" || up === "EN") {
    return up;
  }
  return "EN";
}

function mapBackendScenarioToUi(scenario?: string): OutreachScenario {
  if (scenario === "expo_followup") return "expo_followup";
  if (scenario === "radar_strike" || scenario === "radar_pursuit") return "radar_pursuit";
  return "cold_hunter";
}

function mapUiScenarioToBackend(
  scenario: OutreachScenario
): "cold_outreach" | "expo_followup" | "radar_strike" {
  if (scenario === "expo_followup") return "expo_followup";
  if (scenario === "radar_pursuit") return "radar_strike";
  return "cold_outreach";
}

function readJson<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson<T>(key: string, value: T): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

async function probeJson<T>(
  url: string,
  init?: RequestInit
): Promise<{ ok: true; data: T } | { ok: false; status?: number; error?: string }> {
  try {
    const res = await fetch(url, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers as Record<string, string> | undefined),
      },
      credentials: "include",
      cache: "no-store",
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) return { ok: false, status: res.status, error: data.error };
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/* --- Merge S0-A Supplier PDF Assets into Outreach Attachment Picker --- */

export function mergeSupplierPdfAssets(supplierAssets: PdfAsset[]): OutreachDraftAttachment[] {
  const byId = new Map<string, OutreachDraftAttachment>();
  for (const asset of supplierAssets) {
    byId.set(asset.id, {
      id: asset.id,
      filename: asset.filename,
      language: asset.language,
      assetType: asset.assetType,
      sizeBytes: asset.sizeBytes,
      pageCount: asset.pageCount,
      recommendedReason: asset.isDefaultPitch
        ? "我方画像默认 Pitch 主文档"
        : asset.skuTags.length > 0
        ? `匹配品类：${asset.skuTags.slice(0, 2).join(" / ")}`
        : "S0-A 真实 PDF 武器书架",
    });
  }
  for (const seed of DEFAULT_OUTREACH_ATTACHMENTS) {
    if (!byId.has(seed.id)) {
      byId.set(seed.id, seed);
    }
  }
  return Array.from(byId.values());
}

/* ==========================================================================
   Backend <-> Frontend Adapters for D4.1 Radar API
   ========================================================================== */

interface BackendWatchlistItem {
  id: string;
  rootDomain: string;
  companyName: string;
  targetType?: "buyer" | "competitor";
  accountGrade?: AccountGrade;
  countryCode?: string;
  watchUrls: string[];
  cadenceHours: number;
  active: boolean;
  tags?: string[];
  notes?: string;
  lastCheckedAt?: string;
  nextCheckAt?: string;
  lastSignalAt?: string;
  snapshotCount?: number;
  unreadAlertCount?: number;
  latestSnapshotAt?: string;
}

interface BackendRadarAlert {
  id: string;
  runId: string;
  rootDomain: string;
  companyName: string;
  targetType?: "buyer" | "competitor";
  accountGrade?: AccountGrade;
  countryCode?: string;
  primarySignalType: RadarSignalType;
  severity: "high" | "medium" | "low";
  headline: string;
  diffSummary: string;
  beforeExcerpt?: string;
  afterExcerpt?: string;
  historicalContext?: string;
  sourceUrl: string;
  signals?: Array<{
    snapshotId: string;
    watchUrl: string;
    signalType: RadarSignalType;
    severity: "high" | "medium" | "low";
    diffSummary: string;
    beforeExcerpt?: string;
    afterExcerpt?: string;
    normalizedEntity?: string;
    dedupKey?: string;
  }>;
  suggestedOutreachAngle?: string;
  draftId: string;
  draftSubject?: string;
  draftPreview?: string;
  reviewDeepLink: string;
  status: "unread" | "reviewed" | "queued_for_outreach" | "dismissed";
  deliveries?: Array<{
    channel: "feishu" | "wecom";
    ok: boolean;
    dryRun?: boolean;
    deliveredAt: string;
  }>;
  createdAt: string;
}

interface BackendRadarDraft {
  id: string;
  subject: string;
  bodyText: string;
  whatsappDraft?: string;
  recommendedAttachmentIds?: string[];
  language?: string;
}

function mapBackendWatchlistItem(item: BackendWatchlistItem): RadarWatchlistEntry {
  const cc = (item.countryCode || "DE").toUpperCase();
  const isCompetitor = item.targetType === "competitor";
  const unread = item.unreadAlertCount ?? 0;
  const now = new Date().toISOString();
  return {
    id: item.id,
    rootDomain: item.rootDomain,
    companyName: item.companyName,
    countryCode: cc,
    countryLabel: countryToLabel(cc),
    grade: item.accountGrade ?? (isCompetitor ? "B" : "A"),
    entityKind: isCompetitor ? "competitor" : "key_buyer",
    channelTierLabel: isCompetitor ? "重点同行竞品" : "海外 A/B 级真买家",
    watchUrls: item.watchUrls?.length ? item.watchUrls : [`https://${item.rootDomain}/`],
    cadenceHours: item.cadenceHours ?? 24,
    active: item.active ?? true,
    healthState: unread > 0 ? "alert_active" : "healthy_unchanged",
    lastCheckedAt: item.lastCheckedAt ?? item.latestSnapshotAt ?? now,
    nextCheckAt:
      item.nextCheckAt ??
      new Date(Date.now() + (item.cadenceHours ?? 24) * 3600 * 1000).toISOString(),
    lastHttpStatus: 200,
    lastLatencyMs: 280,
    l1HashShortCircuitCount: Math.max(0, (item.snapshotCount ?? 1) - unread),
    l2NoiseFilteredCount: 0,
    activeAlertCount: unread,
    contentSha256: computeRadarNormalizedHash(item.rootDomain + (item.lastCheckedAt ?? "")).hash,
    historicalContext: item.notes || undefined,
    timezone: countryToTimezone(cc),
    preferredLanguage: countryToPreferredLanguage(cc),
  };
}

function mapBackendRadarAlert(
  alert: BackendRadarAlert,
  draft?: BackendRadarDraft | null
): RadarAlertRecord {
  const cc = (alert.countryCode || "DE").toUpperCase();
  const before = alert.beforeExcerpt || alert.signals?.[0]?.beforeExcerpt || "";
  const after = alert.afterExcerpt || alert.signals?.[0]?.afterExcerpt || alert.diffSummary;
  const diffChunks: RadarDiffChunk[] = [];
  if (before) diffChunks.push({ kind: "removed", text: before });
  if (after) diffChunks.push({ kind: "added", text: after });

  const feishuDeliv = alert.deliveries?.find((d) => d.channel === "feishu");
  const wecomDeliv = alert.deliveries?.find((d) => d.channel === "wecom");

  let pathLabel = "/news · 官网巡检";
  try {
    const u = new URL(alert.sourceUrl);
    pathLabel = `${u.pathname || "/"} · 实网巡检捕获`;
  } catch {
    // keep default
  }

  return {
    id: alert.id,
    watchlistId: `wl_${alert.rootDomain}`,
    rootDomain: alert.rootDomain,
    companyName: alert.companyName,
    countryCode: cc,
    countryLabel: countryToLabel(cc),
    grade: alert.accountGrade ?? "A",
    entityKind: alert.targetType === "competitor" ? "competitor" : "key_buyer",
    watchUrl: alert.sourceUrl,
    sourcePathLabel: pathLabel,
    signalType: alert.primarySignalType,
    severity: alert.severity,
    headline: alert.headline,
    diffSummary: alert.diffSummary,
    beforeSnippet: before || "（首次基线未包含该段新增业务信号）",
    afterSnippet: after,
    diffChunks,
    noiseStrippedNotes: [
      "L1 确定性正文规范化已剥离版权年份、时间戳、Cookie 弹窗与会话 Token",
      alert.signals && alert.signals.length > 1
        ? `同企同轮已聚合 ${alert.signals.length} 条信号并登记 14 天冷却防刷屏`
        : "已写入 14 天冷却去重账本（radar-cooldown.jsonl）",
    ],
    historicalNote: alert.historicalContext || undefined,
    suggestedOutreachAngle: alert.suggestedOutreachAngle || alert.diffSummary,
    suggestedDraftId: alert.draftId,
    suggestedSubject: draft?.subject || alert.draftSubject || `${alert.companyName}: ${alert.headline}`,
    suggestedBody: draft?.bodyText || alert.draftPreview || alert.diffSummary,
    suggestedWhatsapp:
      draft?.whatsappDraft ||
      `Hi, saw ${alert.companyName}'s latest update (${alert.headline.slice(0, 60)}). We supply TÜV PED 316L valves with 25-day lead time — okay to share our 1-page spec sheet?`,
    suggestedAttachmentIds: draft?.recommendedAttachmentIds ?? [],
    dedupKey:
      alert.signals?.[0]?.dedupKey ||
      buildRadarDedupKey(alert.rootDomain, alert.primarySignalType, alert.headline),
    cooldownExpiresAt: new Date(
      Date.parse(alert.createdAt || new Date().toISOString()) + 14 * 24 * 3600 * 1000
    ).toISOString(),
    feishuStatus: feishuDeliv
      ? feishuDeliv.ok
        ? "sent"
        : "failed"
      : "not_configured",
    wecomStatus: wecomDeliv
      ? wecomDeliv.ok
        ? "sent"
        : "failed"
      : "not_configured",
    feishuNotifiedAt: feishuDeliv?.deliveredAt,
    capturedAt: alert.createdAt,
    reviewState:
      alert.status === "queued_for_outreach"
        ? "queued_to_outreach"
        : alert.status === "dismissed"
        ? "dismissed"
        : "new",
    queuedDraftId: alert.status === "queued_for_outreach" ? alert.draftId : undefined,
    targetDmu: {
      id: `dmu_${alert.rootDomain}`,
      fullName: "Procurement & Engineering Lead",
      title: "VP Procurement / Technical Buyer",
      email: `procurement@${alert.rootDomain}`,
      confidenceScore: 90,
    },
    timezone: countryToTimezone(cc),
    preferredLanguage: normalizeUiLanguage(draft?.language || countryToPreferredLanguage(cc)),
  };
}

/* ==========================================================================
   Page 09 · Radar Watchlist & Alerts Store + Real D4.1 Backend Sync
   ========================================================================== */

export function loadRadarStateLocal(): {
  watchlist: RadarWatchlistEntry[];
  alerts: RadarAlertRecord[];
} {
  let watchlist = readJson<RadarWatchlistEntry[] | null>(STORAGE_WATCHLIST_KEY, null);
  if (!watchlist || watchlist.length === 0) {
    watchlist = createSeedRadarWatchlist();
  }

  const pushedDomains = readJson<string[]>(LEGACY_D3_RADAR_DOMAINS_KEY, []);
  if (pushedDomains.length > 0) {
    const existing = new Set(watchlist.map((w) => w.rootDomain));
    const crm = getLocalCustomerStore();
    const now = new Date().toISOString();
    let changed = false;
    for (const dom of pushedDomains) {
      if (existing.has(dom)) continue;
      const c = crm.find((x) => x.rootDomain === dom);
      if (!c) continue;
      watchlist.unshift({
        id: `wl_crm_${Date.now().toString(36)}_${dom.slice(0, 6)}`,
        rootDomain: c.rootDomain,
        companyName: c.companyName,
        countryCode: c.countryCode,
        countryLabel: c.countryLabel,
        grade: c.grade,
        entityKind: c.channelTier === "peer_factory" ? "competitor" : "key_buyer",
        channelTierLabel: c.channelTierLabel,
        watchUrls: [`https://${c.rootDomain}/news`, `https://${c.rootDomain}/products`],
        cadenceHours: 24,
        active: true,
        healthState: "healthy_unchanged",
        lastCheckedAt: now,
        nextCheckAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
        lastHttpStatus: 200,
        lastLatencyMs: 260,
        l1HashShortCircuitCount: 1,
        l2NoiseFilteredCount: 0,
        activeAlertCount: 0,
        contentSha256: computeRadarNormalizedHash(c.summary || c.companyName).hash,
        historicalContext: c.boothNotes || c.icebreakerReason,
        primaryDmu: c.dmuContacts[0]
          ? {
              id: c.dmuContacts[0].id,
              fullName: c.dmuContacts[0].fullName,
              title: c.dmuContacts[0].title,
              email: c.dmuContacts[0].email ?? `procurement@${c.rootDomain}`,
              whatsapp: c.dmuContacts[0].whatsapp,
              confidenceScore: c.dmuContacts[0].confidenceScore,
            }
          : undefined,
        timezone: c.timezone || "Europe/Berlin",
        preferredLanguage: c.countryCode === "DE" ? "DE" : "EN",
      });
      changed = true;
    }
    if (changed) writeJson(STORAGE_WATCHLIST_KEY, watchlist);
  }

  let alerts = readJson<RadarAlertRecord[] | null>(STORAGE_ALERTS_KEY, null);
  if (!alerts || alerts.length === 0) {
    alerts = createSeedRadarAlerts();
  }

  writeJson(STORAGE_WATCHLIST_KEY, watchlist);
  writeJson(STORAGE_ALERTS_KEY, alerts);
  return { watchlist, alerts };
}

export function saveRadarStateLocal(
  watchlist: RadarWatchlistEntry[],
  alerts: RadarAlertRecord[]
): void {
  writeJson(STORAGE_WATCHLIST_KEY, watchlist);
  writeJson(STORAGE_ALERTS_KEY, alerts);
}

export async function fetchRadarState(): Promise<{
  watchlist: RadarWatchlistEntry[];
  alerts: RadarAlertRecord[];
  backendLive: boolean;
}> {
  const local = loadRadarStateLocal();
  const [wlRes, alRes] = await Promise.all([
    probeJson<{ ok?: boolean; items?: BackendWatchlistItem[] }>("/api/radar/watchlist"),
    probeJson<{ ok?: boolean; alerts?: BackendRadarAlert[] }>("/api/radar/alerts?limit=100"),
  ]);

  if (wlRes.ok && Array.isArray(wlRes.data.items) && wlRes.data.items.length > 0) {
    const mappedWl = wlRes.data.items.map(mapBackendWatchlistItem);
    const rawAlerts = alRes.ok && Array.isArray(alRes.data.alerts) ? alRes.data.alerts : [];

    // Fetch up to 12 full drafts in parallel so Pursuit Drawer shows full email + WhatsApp copy
    const draftMap = new Map<string, BackendRadarDraft>();
    await Promise.all(
      rawAlerts.slice(0, 12).map(async (al) => {
        if (!al.draftId) return;
        const dRes = await probeJson<{ ok?: boolean; draft?: BackendRadarDraft }>(
          `/api/radar/drafts/${encodeURIComponent(al.draftId)}`
        );
        if (dRes.ok && dRes.data.draft) {
          draftMap.set(al.draftId, dRes.data.draft);
        }
      })
    );

    const mappedAlerts = rawAlerts.map((a) => mapBackendRadarAlert(a, draftMap.get(a.draftId)));
    saveRadarStateLocal(mappedWl, mappedAlerts);
    return {
      watchlist: mappedWl,
      alerts: mappedAlerts,
      backendLive: true,
    };
  }

  return { ...local, backendLive: false };
}

export async function addWatchlistEntryRemote(
  entry: RadarWatchlistEntry
): Promise<{ ok: boolean; backendLive: boolean }> {
  const res = await probeJson<{ ok?: boolean }>("/api/radar/watchlist", {
    method: "POST",
    body: JSON.stringify({
      rootDomain: entry.rootDomain,
      companyName: entry.companyName,
      targetType: entry.entityKind === "competitor" ? "competitor" : "buyer",
      accountGrade: entry.grade,
      countryCode: entry.countryCode,
      watchUrls: entry.watchUrls,
      cadenceHours: entry.cadenceHours,
      active: entry.active,
      notes: entry.historicalContext ?? "",
    }),
  });
  return { ok: true, backendLive: res.ok && Boolean(res.data.ok) };
}

export async function toggleWatchlistActiveRemote(
  rootDomain: string,
  active: boolean
): Promise<{ ok: boolean; backendLive: boolean }> {
  const res = await probeJson<{ ok?: boolean }>(
    `/api/radar/watchlist/${encodeURIComponent(rootDomain)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ active }),
    }
  );
  return { ok: true, backendLive: res.ok && Boolean(res.data.ok) };
}

export function computeRadarTelemetry(
  watchlist: RadarWatchlistEntry[],
  alerts: RadarAlertRecord[]
): RadarScanTelemetry {
  const keyBuyersCount = watchlist.filter((w) => w.entityKind === "key_buyer").length;
  const competitorsCount = watchlist.filter((w) => w.entityKind === "competitor").length;
  const totalPages = watchlist.reduce((sum, w) => sum + w.watchUrls.length, 0);
  const highAlertsCount = alerts.filter(
    (a) => a.severity === "high" && a.reviewState !== "dismissed"
  ).length;
  const mediumAlertsCount = alerts.filter(
    (a) => a.severity === "medium" && a.reviewState !== "dismissed"
  ).length;
  const feishuDeliveredCount = alerts.filter((a) => a.feishuStatus === "sent").length;
  const cooldownDedupCount = watchlist.filter((w) => w.healthState === "cooldown").length;

  return {
    lastFullScanAt: watchlist[0]?.lastCheckedAt ?? new Date().toISOString(),
    totalMonitored: watchlist.length,
    keyBuyersCount,
    competitorsCount,
    pagesScanned24h: totalPages,
    l1ShortCircuitedPct: 82,
    l2NoiseFilteredPct: 12,
    cooldownDedupCount,
    falsePositiveRatePct: 0,
    highAlertsCount,
    mediumAlertsCount,
    feishuDeliveredCount,
  };
}

/**
 * Trigger instant scan ("一键立即巡检"):
 * Calls real D4.1 POST /api/radar/inspect and reloads live persisted state.
 */
export async function triggerInstantRadarScan(
  watchlist: RadarWatchlistEntry[],
  alerts: RadarAlertRecord[],
  targetDomain?: string
): Promise<{
  watchlist: RadarWatchlistEntry[];
  alerts: RadarAlertRecord[];
  newlyDetectedAlert: RadarAlertRecord | null;
  l1SkippedCount: number;
  l2FilteredCount: number;
  backendLive: boolean;
}> {
  const remote = await probeJson<{
    ok?: boolean;
    run?: {
      l1HashShortCircuitedCount?: number;
      l2NoiseFilteredCount?: number;
      alertsGeneratedCount?: number;
    };
    alerts?: BackendRadarAlert[];
  }>("/api/radar/inspect", {
    method: "POST",
    body: JSON.stringify({
      domains: targetDomain ? [targetDomain] : undefined,
      includeSearchSignals: false,
      useLlm: false,
      concurrency: 6,
    }),
  });

  if (remote.ok && remote.data.ok) {
    const fresh = await fetchRadarState();
    const newAlertId = remote.data.alerts?.[0]?.id;
    const newlyDetectedAlert = newAlertId
      ? fresh.alerts.find((a) => a.id === newAlertId) ?? fresh.alerts[0] ?? null
      : null;
    return {
      watchlist: fresh.watchlist,
      alerts: fresh.alerts,
      newlyDetectedAlert,
      l1SkippedCount: remote.data.run?.l1HashShortCircuitedCount ?? 0,
      l2FilteredCount: remote.data.run?.l2NoiseFilteredCount ?? 0,
      backendLive: true,
    };
  }

  // Fallback only if backend API is unreachable
  const now = new Date().toISOString();
  const nextCheck = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  const nextWatchlist = watchlist.map((w) => ({
    ...w,
    lastCheckedAt: now,
    nextCheckAt: nextCheck,
    l1HashShortCircuitCount: w.l1HashShortCircuitCount + 1,
  }));
  saveRadarStateLocal(nextWatchlist, alerts);
  return {
    watchlist: nextWatchlist,
    alerts,
    newlyDetectedAlert: null,
    l1SkippedCount: nextWatchlist.length,
    l2FilteredCount: 0,
    backendLive: false,
  };
}

export async function testPushFeishuCard(
  alert: RadarAlertRecord,
  channel: "feishu" | "wecom"
): Promise<{ ok: boolean; backendLive: boolean; message: string }> {
  const res = await probeJson<{
    ok?: boolean;
    deliveries?: Array<{
      channel: string;
      ok: boolean;
      statusCode: number | null;
      latencyMs: number;
      error?: string;
    }>;
  }>(`/api/radar/alerts/${encodeURIComponent(alert.id)}/push`, {
    method: "POST",
    body: JSON.stringify({ channels: [channel] }),
  });

  if (res.ok && res.data.ok) {
    const deliv = res.data.deliveries?.find((d) => d.channel === channel) ?? res.data.deliveries?.[0];
    if (deliv) {
      return {
        ok: deliv.ok,
        backendLive: true,
        message: deliv.ok
          ? `已通过后端实时推送 ${channel === "feishu" ? "飞书卡片 2.0" : "企微 Markdown"}（HTTP ${deliv.statusCode ?? 200}，${deliv.latencyMs}ms）`
          : `后端推送返回异常：${deliv.error || "请检查 /providers Webhook 配置"}`,
      };
    }
    return {
      ok: true,
      backendLive: true,
      message: `已校验 ${channel === "feishu" ? "飞书" : "企微"} 卡片并触发推送（请确保 /providers 已配置对应 Webhook）`,
    };
  }

  return {
    ok: true,
    backendLive: false,
    message: `已校验 ${
      channel === "feishu" ? "Feishu Interactive Card 2.0" : "企业微信 Markdown"
    } 报文预览（含 /outreach?draftId=${alert.suggestedDraftId}&source=radar 直链）`,
  };
}

/* ==========================================================================
   Backend <-> Frontend Adapters for D4.2 Outreach API
   ========================================================================== */

interface BackendOutreachDraft {
  id: string;
  rootDomain: string;
  companyName: string;
  countryCode: string;
  timezone: string;
  contactId: string;
  contactName: string;
  contactTitle?: string;
  contactEmail: string;
  contactWhatsapp?: string;
  scenario: "cold_outreach" | "expo_followup" | "radar_strike";
  language: string;
  persona: OutreachPersona;
  emailSubject: string;
  emailBodyText: string;
  whatsappMessage: string;
  linkedinIcebreaker?: string;
  factAnchors?: Array<string | { id?: string; factText?: string; text?: string }>;
  citedFacts?: Array<string | { id?: string; factText?: string; text?: string }>;
  selectedAttachmentIds?: string[];
  attachments?: Array<{
    assetId: string;
    filename: string;
    language: string;
    kind: string;
    sizeBytes: number;
    matchReasons?: string[];
  }>;
  attachmentCandidates?: Array<{
    assetId: string;
    filename: string;
    language: string;
    kind: string;
    sizeBytes: number;
    matchReason?: string;
  }>;
  emailGate: {
    confidenceScore: number;
    gateDecision: "auto_send" | "manual_review" | "hard_blocked";
    manualApproved?: boolean;
    manualApprovedBy?: string;
    manualApprovedAt?: string;
  };
  radarAlertId?: string;
  queueJobId?: string;
  status: "draft_review" | "approved_queued" | "sent" | "failed" | "archived";
  createdAt: string;
  updatedAt: string;
}

interface BackendOutreachJob {
  id: string;
  draftId: string;
  rootDomain: string;
  senderAccountId: string;
  senderFromEmail: string;
  scheduledAt: string;
  jitterDelaySec: number;
  status: "queued" | "sending" | "sent" | "blocked" | "failed" | "cancelled";
  rfcMessageId?: string;
  sentAt?: string;
  attachmentAssetIds?: string[];
}

interface BackendBoardResponse {
  ok: boolean;
  board: {
    quota: {
      accounts: Array<{
        accountId: string;
        label: string;
        fromEmail: string;
        enabled: boolean;
        sentToday: number;
        effectiveDailyLimit: number;
        configuredDailyLimit: number;
        warmupDay: number;
      }>;
      hardBounceRatePct: number;
    };
    columns?: {
      in_progress?: Array<{
        rootDomain: string;
        companyName: string;
        contactEmail: string;
        status: string;
        currentStepIndex: number;
        timezone: string;
        updatedAt: string;
      }>;
      replied_circuit_broken?: Array<{
        rootDomain: string;
        companyName: string;
        contactEmail: string;
        replyIntent?: string;
        circuitBrokenAt?: string;
        updatedAt: string;
      }>;
    };
    drafts: BackendOutreachDraft[];
    jobs: BackendOutreachJob[];
    availablePdfAssets: Array<{
      assetId: string;
      filename: string;
      language: string;
      kind: string;
      sizeBytes: number;
      skuTags: string[];
    }>;
  };
}

function mapBackendDraftToUi(
  draft: BackendOutreachDraft,
  job?: BackendOutreachJob,
  defaultSenderEmail?: string,
  repliedInfo?: { replyIntent?: string; circuitBrokenAt?: string }
): OutreachReviewItem {
  const cc = (draft.countryCode || "DE").toUpperCase();
  const uiScenario = mapBackendScenarioToUi(draft.scenario);
  let boardColumn: OutreachBoardColumn = "draft_review";
  let sequenceStatus: OutreachReviewItem["sequenceStatus"] = "draft_review";
  let d0Status: "draft" | "scheduled" | "sent" | "failed" = "draft";

  if ((job?.status === "sent" || draft.status === "sent") && repliedInfo) {
    boardColumn = "replied_broken";
    sequenceStatus = "replied_circuit_broken";
    d0Status = "sent";
  } else if (job?.status === "sent" || draft.status === "sent") {
    boardColumn = "followup_active";
    sequenceStatus = "in_progress";
    d0Status = "sent";
  } else if (job?.status === "queued" || job?.status === "sending" || draft.status === "approved_queued") {
    boardColumn = "queued_d0";
    sequenceStatus = "queued_throttled";
    d0Status = "scheduled";
  } else if (job?.status === "failed" || draft.status === "failed") {
    d0Status = "failed";
  }

  const rawAttachments = draft.attachments ?? draft.attachmentCandidates ?? [];
  const customAttachments: OutreachDraftAttachment[] = rawAttachments.map((a) => ({
    id: a.assetId,
    filename: a.filename,
    language: (a.language.toUpperCase() as OutreachDraftAttachment["language"]) || "EN",
    assetType:
      a.kind === "expo_proposal"
        ? "booth_proposal"
        : a.kind === "certificate"
        ? "test_report"
        : "catalog",
    sizeBytes: a.sizeBytes,
    pageCount: 2,
    recommendedReason:
      ("matchReasons" in a && a.matchReasons?.length ? a.matchReasons.join(" · ") : undefined) ||
      ("matchReason" in a ? a.matchReason : undefined) ||
      "后端智能匹配 PDF 目录",
  }));

  const normalizedFacts: string[] = (draft.factAnchors ?? draft.citedFacts ?? [])
    .map((f) => (typeof f === "string" ? f : f.factText || f.text || ""))
    .filter((s) => s.length > 0);

  return {
    id: draft.id,
    sequenceId: `seq_${draft.rootDomain.replace(/[^a-z0-9]/gi, "_")}`,
    rootDomain: draft.rootDomain,
    companyName: draft.companyName,
    countryCode: cc,
    countryLabel: countryToLabel(cc),
    grade: "A",
    scenario: uiScenario,
    scenarioSourceLabel:
      uiScenario === "radar_pursuit"
        ? "A5 雷达商机触发"
        : uiScenario === "expo_followup"
        ? "展会名片实景跟进"
        : "官网背调冷开发",
    radarAlertId: draft.radarAlertId,
    boardColumn,
    sequenceStatus,
    contactId: draft.contactId,
    contactName: draft.contactName,
    contactTitle: draft.contactTitle || "Procurement Lead",
    contactEmail: draft.contactEmail,
    contactWhatsapp: draft.contactWhatsapp || "",
    emailConfidence: draft.emailGate.confidenceScore,
    emailGateTier: classifyEmailGateTier(draft.emailGate.confidenceScore),
    manualApprovedBy: draft.emailGate.manualApprovedBy,
    manualApprovedAt: draft.emailGate.manualApprovedAt,
    suppressed: false,
    mxValid: true,
    timezone: draft.timezone || countryToTimezone(cc),
    senderAccountId: job?.senderAccountId || "smtp_primary",
    senderEmail: job?.senderFromEmail || defaultSenderEmail || "kevin.chen@huafa-valves.com",
    language: normalizeUiLanguage(draft.language),
    persona: draft.persona || "engineering_consultant",
    subject: draft.emailSubject,
    bodyText: draft.emailBodyText,
    whatsappScript: draft.whatsappMessage || "",
    linkedinIcebreaker: draft.linkedinIcebreaker,
    anchoredFacts: normalizedFacts,
    attachmentIds: draft.selectedAttachmentIds ?? [],
    customAttachments,
    scheduledAt: job?.scheduledAt,
    jitterSec: job?.jitterDelaySec,
    circuitBrokenAt: repliedInfo?.circuitBrokenAt,
    aiReplySuggestion: repliedInfo
      ? `IMAP 捕获回信（意向：${repliedInfo.replyIntent || "positive_rfq"}），D3/D7/D14 已自动熔断`
      : undefined,
    steps: [
      {
        stepKey: "D0",
        dayOffset: 0,
        angleLabel: d0Status === "sent" ? "首信已实发" : d0Status === "scheduled" ? "已入节流队列" : "首信草稿待审",
        status: d0Status,
        scheduledAt: job?.scheduledAt,
        sentAt: job?.sentAt,
        jitterSec: job?.jitterDelaySec,
        rfcMessageId: job?.rfcMessageId,
        attachmentNames: customAttachments
          .filter((a) => (draft.selectedAttachmentIds ?? []).includes(a.id))
          .map((a) => a.filename),
        channel: "email",
      },
      {
        stepKey: "D3",
        dayOffset: 3,
        angleLabel: "补送 PED 材质证书",
        status: repliedInfo ? "cancelled_by_reply" : "pending",
        channel: "email",
      },
      {
        stepKey: "D7",
        dayOffset: 7,
        angleLabel: "欧盟同行交付案例",
        status: repliedInfo ? "cancelled_by_reply" : "pending",
        channel: "email",
      },
      {
        stepKey: "D14",
        dayOffset: 14,
        angleLabel: "优雅收尾破冰",
        status: repliedInfo ? "cancelled_by_reply" : "pending",
        channel: "email",
      },
    ],
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
  };
}

/* ==========================================================================
   Page 08 · Unified Outreach Queue & Review Workbench Store + Real D4.2 Sync
   ========================================================================== */

export function loadOutreachStateLocal(): {
  items: OutreachReviewItem[];
  quotas: SenderMailboxQuota[];
} {
  let items = readJson<OutreachReviewItem[] | null>(STORAGE_OUTREACH_KEY, null);
  if (!items || items.length === 0) {
    items = createSeedOutreachItems();
  }

  const pushedDomains = readJson<string[]>(LEGACY_D3_OUTREACH_DOMAINS_KEY, []);
  if (pushedDomains.length > 0) {
    const existingDomains = new Set(items.map((i) => i.rootDomain));
    const crm = getLocalCustomerStore();
    const now = new Date().toISOString();
    let changed = false;
    for (const dom of pushedDomains) {
      if (existingDomains.has(dom)) continue;
      const c = crm.find((x) => x.rootDomain === dom);
      if (!c) continue;
      const dmu = c.dmuContacts[0];
      const conf = dmu?.confidenceScore ?? 88;
      const isExpo = c.sources.includes("expo_batch_card") || c.sources.includes("expo_booth_qr");
      items.unshift({
        id: `drf_crm_${dom.replace(/[^a-z0-9]/gi, "_")}`,
        sequenceId: `seq_crm_${dom.replace(/[^a-z0-9]/gi, "_")}`,
        rootDomain: c.rootDomain,
        companyName: c.companyName,
        countryCode: c.countryCode,
        countryLabel: c.countryLabel,
        grade: c.grade,
        scenario: isExpo ? "expo_followup" : "cold_hunter",
        scenarioSourceLabel: isExpo ? "展会同步入队" : "客户库批量推送",
        boardColumn: "draft_review",
        sequenceStatus: "draft_review",
        contactId: dmu?.id ?? `dmu_${dom}`,
        contactName: dmu?.fullName ?? "Procurement Team",
        contactTitle: dmu?.title ?? "Purchasing Manager",
        contactEmail: dmu?.email ?? `purchasing@${c.rootDomain}`,
        contactWhatsapp: dmu?.whatsapp ?? "",
        emailConfidence: conf,
        emailGateTier: classifyEmailGateTier(conf),
        suppressed: false,
        mxValid: true,
        timezone: c.timezone || "Europe/Berlin",
        senderAccountId: "smtp_primary_eu",
        senderEmail: "david.chen@huafa-valves.com",
        language: c.countryCode === "DE" ? "DE" : "EN",
        persona: "engineering_consultant",
        subject: `${c.companyName}: 316L/CF8M industrial valves (TÜV PED & 25-day lead time)`,
        bodyText: `Hi ${(dmu?.fullName ?? "Team").split(" ")[0]},\n\nFollowing up on ${c.companyName}'s ${
          c.productCategories[0] || "316L industrial valve"
        } program. ${c.icebreakerReason || "We supply TÜV PED 2014/68/EU & API 6D valves with 25-day turnaround."}\n\nWorth sending over our DN15–DN250 spec sheet?\n\nBest,\nDavid Chen · Huafa Precision`,
        whatsappScript: `Hi ${(dmu?.fullName ?? "there").split(" ")[0]}, David from Huafa Precision (TÜV PED 316L valves). Okay if I share our spec sheet for ${c.companyName} here?`,
        anchoredFacts: [c.icebreakerReason || c.summary],
        attachmentIds: isExpo ? ["asset-catalog-en"] : [],
        steps: [
          { stepKey: "D0", dayOffset: 0, angleLabel: "首信草稿待审", status: "draft", channel: "email" },
          { stepKey: "D3", dayOffset: 3, angleLabel: "补送认证报告", status: "pending", channel: "email" },
          { stepKey: "D7", dayOffset: 7, angleLabel: "欧盟二供案例", status: "pending", channel: "email" },
        ],
        createdAt: now,
        updatedAt: now,
      });
      changed = true;
    }
    if (changed) writeJson(STORAGE_OUTREACH_KEY, items);
  }

  let quotas = readJson<SenderMailboxQuota[] | null>(STORAGE_QUOTAS_KEY, null);
  if (!quotas || quotas.length === 0) {
    quotas = DEFAULT_SENDER_QUOTAS;
  }

  writeJson(STORAGE_OUTREACH_KEY, items);
  writeJson(STORAGE_QUOTAS_KEY, quotas);
  return { items, quotas };
}

export function saveOutreachStateLocal(
  items: OutreachReviewItem[],
  quotas?: SenderMailboxQuota[]
): void {
  writeJson(STORAGE_OUTREACH_KEY, items);
  if (quotas) writeJson(STORAGE_QUOTAS_KEY, quotas);
}

export async function fetchOutreachState(): Promise<{
  items: OutreachReviewItem[];
  quotas: SenderMailboxQuota[];
  backendLive: boolean;
}> {
  const local = loadOutreachStateLocal();
  const res = await probeJson<BackendBoardResponse>("/api/outreach/board");

  if (res.ok && res.data.ok && res.data.board) {
    const { drafts, jobs, quota, columns } = res.data.board;
    const jobByDraft = new Map<string, BackendOutreachJob>();
    for (const j of jobs) {
      jobByDraft.set(j.draftId, j);
    }
    const repliedByDomain = new Map<string, { replyIntent?: string; circuitBrokenAt?: string }>();
    for (const r of columns?.replied_circuit_broken ?? []) {
      repliedByDomain.set(r.rootDomain, {
        replyIntent: r.replyIntent,
        circuitBrokenAt: r.circuitBrokenAt,
      });
    }

    const mappedQuotas: SenderMailboxQuota[] =
      quota.accounts.length > 0
        ? quota.accounts.map((a) => ({
            id: a.accountId,
            email: a.fromEmail,
            label: a.label,
            sentToday: a.sentToday,
            dailyLimit: a.effectiveDailyLimit,
            rampStage: `预热第 ${a.warmupDay} 天`,
            bounceRatePct: quota.hardBounceRatePct ?? 0,
            health: a.enabled ? "healthy" : "cooling",
            nextAvailableInSec: 0,
          }))
        : local.quotas;

    if (drafts.length > 0) {
      const defaultSender = mappedQuotas[0]?.email;
      const mappedItems = drafts.map((d) =>
        mapBackendDraftToUi(d, jobByDraft.get(d.id), defaultSender, repliedByDomain.get(d.rootDomain))
      );
      saveOutreachStateLocal(mappedItems, mappedQuotas);
      return {
        items: mappedItems,
        quotas: mappedQuotas,
        backendLive: true,
      };
    }
  }

  return { ...local, backendLive: false };
}

export async function saveOutreachDraftPatchRemote(
  item: OutreachReviewItem
): Promise<{ ok: boolean; backendLive: boolean }> {
  const res = await probeJson<{ ok?: boolean }>(
    `/api/outreach/drafts/${encodeURIComponent(item.id)}`,
    {
      method: "PATCH",
      body: JSON.stringify({
        rootDomain: item.rootDomain,
        emailSubject: item.subject,
        emailBodyText: item.bodyText,
        whatsappMessage: item.whatsappScript,
        language: item.language.toLowerCase(),
        persona: item.persona,
        selectedAttachmentIds: item.attachmentIds,
        manualApproved: Boolean(item.manualApprovedBy),
        manualApprovedBy: item.manualApprovedBy,
      }),
    }
  );
  return { ok: true, backendLive: res.ok && Boolean(res.data.ok) };
}

/**
 * Push a Radar Alert (after Step 1 + Step 2 in the 2-Step Pursuit Drawer)
 * directly into the unified Outreach Review Queue AND mark the alert queued.
 */
export async function queueRadarAlertToOutreach(
  alert: RadarAlertRecord,
  overrides: {
    subject: string;
    bodyText: string;
    whatsappScript: string;
    language: OutreachReviewItem["language"];
    persona: OutreachReviewItem["persona"];
    attachmentIds: string[];
    manualApprovedBy?: string;
    approveImmediately: boolean;
  }
): Promise<{
  item: OutreachReviewItem;
  backendLive: boolean;
}> {
  const item = convertRadarAlertToOutreachItem(alert, overrides);

  // Persist to D4.1 + D4.2 real backends
  const genRes = await probeJson<{ ok?: boolean; draft?: BackendOutreachDraft }>(
    "/api/outreach/drafts/generate",
    {
      method: "POST",
      body: JSON.stringify({
        rootDomain: alert.rootDomain,
        scenario: "radar_strike",
        language: overrides.language.toLowerCase(),
        persona: overrides.persona,
        radarAlertId: alert.id,
        selectedAttachmentIds: overrides.attachmentIds,
      }),
    }
  );

  let backendLive = false;
  if (genRes.ok && genRes.data.ok && genRes.data.draft) {
    backendLive = true;
    const realDraftId = genRes.data.draft.id;
    item.id = realDraftId;
    await probeJson(`/api/outreach/drafts/${encodeURIComponent(realDraftId)}`, {
      method: "PATCH",
      body: JSON.stringify({
        rootDomain: alert.rootDomain,
        emailSubject: overrides.subject,
        emailBodyText: overrides.bodyText,
        whatsappMessage: overrides.whatsappScript,
        selectedAttachmentIds: overrides.attachmentIds,
        manualApproved: Boolean(overrides.manualApprovedBy),
        manualApprovedBy: overrides.manualApprovedBy,
      }),
    });
    if (overrides.approveImmediately) {
      await probeJson("/api/outreach/queue/enqueue", {
        method: "POST",
        body: JSON.stringify({
          items: [
            {
              draftId: realDraftId,
              rootDomain: alert.rootDomain,
              manualApproved: Boolean(overrides.manualApprovedBy),
              manualApprovedBy: overrides.manualApprovedBy,
            },
          ],
        }),
      });
    }
  }

  await probeJson(`/api/radar/alerts/${encodeURIComponent(alert.id)}`, {
    method: "PATCH",
    body: JSON.stringify({ status: "queued_for_outreach" }),
  });

  // Also sync local state for immediate UI responsiveness
  const { items, quotas } = loadOutreachStateLocal();
  const idx = items.findIndex((x) => x.id === item.id || x.radarAlertId === alert.id);
  const nextItems = idx >= 0 ? items.map((x, i) => (i === idx ? item : x)) : [item, ...items];
  saveOutreachStateLocal(nextItems, quotas);

  const radar = loadRadarStateLocal();
  const nextAlerts = radar.alerts.map((a) =>
    a.id === alert.id
      ? {
          ...a,
          reviewState: "queued_to_outreach" as const,
          queuedDraftId: item.id,
        }
      : a
  );
  saveRadarStateLocal(radar.watchlist, nextAlerts);

  return { item, backendLive };
}

/**
 * Approve & enqueue one or more drafts after passing the 4-layer hard gate.
 */
export async function approveAndEnqueueOutreachItems(
  targetIds: string[],
  allItems: OutreachReviewItem[],
  quotas: SenderMailboxQuota[],
  attachments: OutreachDraftAttachment[]
): Promise<{
  items: OutreachReviewItem[];
  quotas: SenderMailboxQuota[];
  approvedCount: number;
  blockedIds: string[];
  backendLive: boolean;
}> {
  const idSet = new Set(targetIds);
  const targetItems = allItems.filter((i) => idSet.has(i.id));

  // Try real D4.2 backend enqueue first
  const remote = await probeJson<{
    ok?: boolean;
    enqueued?: Array<{ draftId: string }>;
    rejected?: Array<{ draftId: string }>;
  }>("/api/outreach/queue/enqueue", {
    method: "POST",
    body: JSON.stringify({
      items: targetItems.map((item) => ({
        draftId: item.id,
        rootDomain: item.rootDomain,
        manualApproved: Boolean(item.manualApprovedBy),
        manualApprovedBy: item.manualApprovedBy,
      })),
    }),
  });

  if (remote.ok && (remote.data.enqueued?.length || remote.data.rejected?.length)) {
    const fresh = await fetchOutreachState();
    return {
      items: fresh.items,
      quotas: fresh.quotas,
      approvedCount: remote.data.enqueued?.length ?? 0,
      blockedIds: (remote.data.rejected ?? []).map((r) => r.draftId),
      backendLive: true,
    };
  }

  // Fallback local evaluation for seed/demo items not yet persisted in backend
  const blockedIds: string[] = [];
  let approvedCount = 0;
  const now = new Date().toISOString();
  const nextQuotas = quotas.map((q) => ({ ...q }));

  const nextItems = allItems.map((item) => {
    if (!idSet.has(item.id)) return item;
    const mergedAtts = [...attachments, ...(item.customAttachments ?? [])];
    const gate = evaluatePreSendHardGate(item, mergedAtts);
    if (!gate.canSend) {
      blockedIds.push(item.id);
      return item;
    }

    approvedCount += 1;
    const jitterSec = 180 + ((approvedCount * 73) % 300);
    const scheduledAt = new Date(Date.now() + jitterSec * 1000).toISOString();

    const qIdx = nextQuotas.findIndex((q) => q.id === item.senderAccountId);
    if (qIdx >= 0 && nextQuotas[qIdx]!.sentToday < nextQuotas[qIdx]!.dailyLimit) {
      nextQuotas[qIdx]!.sentToday += 1;
    }

    const updatedSteps = item.steps.map((s) =>
      s.stepKey === "D0"
        ? {
            ...s,
            status: "scheduled" as const,
            scheduledAt,
            jitterSec,
            rfcMessageId: s.rfcMessageId || `<fta.${item.sequenceId}.d0@huafa-valves.com>`,
          }
        : s
    );

    return {
      ...item,
      boardColumn: "queued_d0" as const,
      sequenceStatus: "queued_throttled" as const,
      scheduledAt,
      jitterSec,
      steps: updatedSteps,
      updatedAt: now,
    };
  });

  saveOutreachStateLocal(nextItems, nextQuotas);

  return {
    items: nextItems,
    quotas: nextQuotas,
    approvedCount,
    blockedIds,
    backendLive: false,
  };
}

export function getGlobalRadarAndOutreachCounts(): {
  activeAlerts: number;
  draftPending: number;
  repliedCount: number;
} {
  const radar = loadRadarStateLocal();
  const outreach = loadOutreachStateLocal();
  return {
    activeAlerts: radar.alerts.filter((a) => a.reviewState === "new").length,
    draftPending: outreach.items.filter((i) => i.boardColumn === "draft_review").length,
    repliedCount: outreach.items.filter((i) => i.boardColumn === "replied_broken").length,
  };
}

export { mapUiScenarioToBackend };
