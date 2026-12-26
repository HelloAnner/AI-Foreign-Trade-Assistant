import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  RadarAlertRecordSchema,
  RadarCardDeliveryResultSchema,
  RadarDraftRecordSchema,
  RadarRunSummarySchema,
  RadarSignalTypeSchema,
  RadarTargetTypeSchema,
  RadarWatchlistItemSchema,
  normalizeRootDomain,
  type AccountGrade,
  type RadarAlertRecord,
  type RadarCardDeliveryResult,
  type RadarDraftRecord,
  type RadarRunSummary,
  type RadarSeverity,
  type RadarSignalType,
  type RadarTargetType,
  type RadarWatchlistItem,
} from "@fta/shared";
import {
  AsyncKeyLock,
  appendJsonl,
  atomicWriteJson,
  atomicWriteText,
  ensureDir,
  pathExists,
  readJsonFile,
  readJsonl,
  type FtaRuntime,
} from "@fta/core";

export const UpsertWatchlistInputSchema = z.object({
  rootDomain: z.string().min(3),
  companyName: z.string().min(1).optional(),
  targetType: RadarTargetTypeSchema.default("buyer"),
  accountGrade: z.enum(["A", "B", "C", "D"]).optional(),
  countryCode: z.string().max(8).optional(),
  watchUrls: z.array(z.string().url()).min(1).max(8).optional(),
  searchQueries: z.array(z.string().min(2)).max(6).optional(),
  enableSearchSignals: z.boolean().default(true),
  cadenceHours: z.number().int().min(1).max(720).default(24),
  active: z.boolean().default(true),
  tags: z.array(z.string()).default([]),
  notes: z.string().default(""),
});
export type UpsertWatchlistInput = z.infer<typeof UpsertWatchlistInputSchema>;

export const PatchWatchlistInputSchema = z.object({
  companyName: z.string().min(1).optional(),
  targetType: RadarTargetTypeSchema.optional(),
  accountGrade: z.enum(["A", "B", "C", "D"]).optional(),
  countryCode: z.string().max(8).optional(),
  watchUrls: z.array(z.string().url()).min(1).max(8).optional(),
  searchQueries: z.array(z.string().min(2)).max(6).optional(),
  enableSearchSignals: z.boolean().optional(),
  cadenceHours: z.number().int().min(1).max(720).optional(),
  active: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  notes: z.string().optional(),
});
export type PatchWatchlistInput = z.infer<typeof PatchWatchlistInputSchema>;

export const ImportFromCrmInputSchema = z.object({
  grades: z.array(z.enum(["A", "B", "C", "D"])).default(["A", "B"]),
  domains: z.array(z.string().min(3)).optional(),
  targetType: RadarTargetTypeSchema.default("buyer"),
  cadenceHours: z.number().int().min(1).max(720).default(24),
  includeSubpaths: z.boolean().default(true),
  limit: z.number().int().min(1).max(100).default(25),
});
export type ImportFromCrmInput = z.infer<typeof ImportFromCrmInputSchema>;

export interface RadarWatchlistOverview {
  items: Array<
    RadarWatchlistItem & {
      snapshotCount: number;
      unreadAlertCount: number;
      latestSnapshotAt?: string;
    }
  >;
  stats: {
    total: number;
    active: number;
    buyers: number;
    competitors: number;
    gradeA: number;
    gradeB: number;
    dueNow: number;
    totalAlerts: number;
    unreadAlerts: number;
  };
}

/**
 * Generates default 2-4 high-signal watch URLs for a domain (home + /news + /products + /careers).
 */
export function buildDefaultWatchUrls(websiteUrlOrDomain: string, includeSubpaths = true): string[] {
  let origin = "";
  try {
    const parsed = new URL(
      /^https?:\/\//i.test(websiteUrlOrDomain) ? websiteUrlOrDomain : `https://${websiteUrlOrDomain}`,
    );
    origin = parsed.origin;
  } catch {
    const root = normalizeRootDomain(websiteUrlOrDomain) ?? websiteUrlOrDomain;
    origin = `https://${root}`;
  }
  if (!includeSubpaths) return [origin];
  return [origin, `${origin}/news`, `${origin}/products`, `${origin}/careers`];
}

/**
 * Persistence & Management Service for Radar Watchlist, Alerts, Drafts, and Inspection Runs.
 * All files live cleanly under data/radar/ and data/companies/<domain>/radar-snapshots/.
 */
export class RadarWatchlistService {
  private readonly lock = new AsyncKeyLock();
  private readonly alertsPath: string;
  private readonly draftsDir: string;
  private readonly runsDir: string;

  constructor(readonly runtime: FtaRuntime) {
    this.alertsPath = path.join(runtime.dataDir, "radar", "alerts.jsonl");
    this.draftsDir = path.join(runtime.dataDir, "radar", "drafts");
    this.runsDir = path.join(runtime.dataDir, "radar", "runs");
  }

  // ==================== Watchlist Management ====================

  async upsertWatchlistTarget(rawInput: UpsertWatchlistInput): Promise<RadarWatchlistItem> {
    await this.runtime.ensureInitialized();
    const input = UpsertWatchlistInputSchema.parse(rawInput);
    const rootDomain = normalizeRootDomain(input.rootDomain);
    if (!rootDomain) {
      throw new Error(`Invalid domain for watchlist: ${input.rootDomain}`);
    }

    const [existing, account] = await Promise.all([
      this.runtime.db.getWatchlistItem(rootDomain),
      this.runtime.db.getAccount(rootDomain),
    ]);

    const now = new Date().toISOString();
    const watchUrls =
      input.watchUrls && input.watchUrls.length > 0
        ? Array.from(new Set(input.watchUrls))
        : existing?.watchUrls ?? buildDefaultWatchUrls(account?.websiteUrl ?? rootDomain, true);

    const nextCheckAt =
      existing?.nextCheckAt ??
      new Date(Date.now() + input.cadenceHours * 60 * 60 * 1000).toISOString();

    const item = RadarWatchlistItemSchema.parse({
      id: existing?.id ?? `wl_${rootDomain.replace(/[^a-z0-9]+/g, "_")}`,
      rootDomain,
      companyName: input.companyName ?? existing?.companyName ?? account?.companyName ?? rootDomain,
      targetType: input.targetType ?? existing?.targetType ?? "buyer",
      accountGrade: input.accountGrade ?? existing?.accountGrade ?? account?.grade,
      countryCode: input.countryCode ?? existing?.countryCode ?? account?.countryCode,
      watchUrls,
      searchQueries: input.searchQueries ?? existing?.searchQueries ?? [],
      enableSearchSignals: input.enableSearchSignals ?? existing?.enableSearchSignals ?? true,
      cadenceHours: input.cadenceHours ?? existing?.cadenceHours ?? 24,
      active: input.active ?? existing?.active ?? true,
      tags: Array.from(new Set([...(existing?.tags ?? []), ...(input.tags ?? [])])),
      notes: input.notes || existing?.notes || "",
      lastCheckedAt: existing?.lastCheckedAt,
      nextCheckAt,
      lastSignalAt: existing?.lastSignalAt,
      lastSignalType: existing?.lastSignalType,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });

    return this.runtime.db.upsertWatchlistItem(item);
  }

  async patchWatchlistTarget(
    domainOrId: string,
    rawPatch: PatchWatchlistInput,
  ): Promise<RadarWatchlistItem | null> {
    await this.runtime.ensureInitialized();
    const existing = await this.runtime.db.getWatchlistItem(domainOrId);
    if (!existing) return null;

    const patch = PatchWatchlistInputSchema.parse(rawPatch);
    const now = new Date().toISOString();
    const cadenceHours = patch.cadenceHours ?? existing.cadenceHours;
    const nextCheckAt =
      patch.cadenceHours !== undefined && existing.lastCheckedAt
        ? new Date(Date.parse(existing.lastCheckedAt) + cadenceHours * 60 * 60 * 1000).toISOString()
        : existing.nextCheckAt;

    const updated = RadarWatchlistItemSchema.parse({
      ...existing,
      ...patch,
      cadenceHours,
      nextCheckAt,
      updatedAt: now,
    });
    return this.runtime.db.upsertWatchlistItem(updated);
  }

  async removeWatchlistTarget(domainOrId: string): Promise<boolean> {
    await this.runtime.ensureInitialized();
    return this.runtime.db.removeWatchlistItem(domainOrId);
  }

  /**
   * Imports A/B-grade buyers (or explicit domain list) from the unified CRM asset library into Watchlist.
   */
  async importFromCrm(rawInput?: Partial<ImportFromCrmInput>): Promise<{
    imported: RadarWatchlistItem[];
    skipped: Array<{ rootDomain: string; reason: string }>;
  }> {
    await this.runtime.ensureInitialized();
    const input = ImportFromCrmInputSchema.parse(rawInput ?? {});
    const allAccounts = await this.runtime.db.listAccounts();

    const targetDomains = input.domains
      ? new Set(input.domains.map((d) => normalizeRootDomain(d)).filter((x): x is string => Boolean(x)))
      : null;
    const gradeSet = new Set<AccountGrade>(input.grades);

    const selected = allAccounts
      .filter((acc) => {
        if (targetDomains) return targetDomains.has(acc.rootDomain);
        return gradeSet.has(acc.grade);
      })
      .slice(0, input.limit);

    const imported: RadarWatchlistItem[] = [];
    const skipped: Array<{ rootDomain: string; reason: string }> = [];

    for (const acc of selected) {
      try {
        const profile = await this.runtime.db.getAccount(acc.rootDomain);
        const item = await this.upsertWatchlistTarget({
          rootDomain: acc.rootDomain,
          companyName: acc.companyName,
          targetType: input.targetType,
          accountGrade: acc.grade,
          countryCode: acc.countryCode,
          watchUrls: buildDefaultWatchUrls(profile?.websiteUrl ?? acc.rootDomain, input.includeSubpaths),
          enableSearchSignals: true,
          cadenceHours: input.cadenceHours,
          active: true,
          tags: profile?.tags ?? [],
          notes: profile?.icebreakerReason ?? "",
        });
        imported.push(item);
      } catch (err) {
        skipped.push({ rootDomain: acc.rootDomain, reason: (err as Error).message });
      }
    }

    return { imported, skipped };
  }

  async getWatchlistOverview(filters?: {
    targetType?: RadarTargetType;
    activeOnly?: boolean;
    query?: string;
  }): Promise<RadarWatchlistOverview> {
    await this.runtime.ensureInitialized();
    const [allItems, allAlerts] = await Promise.all([
      this.runtime.db.listWatchlist(),
      this.listAlerts(),
    ]);

    const nowMs = Date.now();
    const unreadByDomain = new Map<string, number>();
    for (const alert of allAlerts) {
      if (alert.status === "unread") {
        unreadByDomain.set(alert.rootDomain, (unreadByDomain.get(alert.rootDomain) ?? 0) + 1);
      }
    }

    const enrichedAll = await Promise.all(
      allItems.map(async (item) => {
        const snaps = await this.runtime.db.listRadarSnapshots(item.rootDomain);
        return {
          ...item,
          snapshotCount: snaps.length,
          unreadAlertCount: unreadByDomain.get(item.rootDomain) ?? 0,
          latestSnapshotAt: snaps[0]?.capturedAt,
        };
      }),
    );

    const stats = {
      total: enrichedAll.length,
      active: enrichedAll.filter((i) => i.active).length,
      buyers: enrichedAll.filter((i) => i.targetType === "buyer").length,
      competitors: enrichedAll.filter((i) => i.targetType === "competitor").length,
      gradeA: enrichedAll.filter((i) => i.accountGrade === "A").length,
      gradeB: enrichedAll.filter((i) => i.accountGrade === "B").length,
      dueNow: enrichedAll.filter((i) => isWatchlistItemDue(i, nowMs)).length,
      totalAlerts: allAlerts.length,
      unreadAlerts: allAlerts.filter((a) => a.status === "unread").length,
    };

    let filtered = enrichedAll;
    if (filters?.targetType) {
      filtered = filtered.filter((i) => i.targetType === filters.targetType);
    }
    if (filters?.activeOnly) {
      filtered = filtered.filter((i) => i.active);
    }
    if (filters?.query?.trim()) {
      const q = filters.query.trim().toLowerCase();
      filtered = filtered.filter(
        (i) =>
          i.companyName.toLowerCase().includes(q) ||
          i.rootDomain.toLowerCase().includes(q) ||
          i.tags.some((t) => t.toLowerCase().includes(q)),
      );
    }

    filtered.sort(
      (a, b) =>
        b.unreadAlertCount - a.unreadAlertCount ||
        (b.lastSignalAt ?? "").localeCompare(a.lastSignalAt ?? "") ||
        b.updatedAt.localeCompare(a.updatedAt),
    );

    return { items: filtered, stats };
  }

  // ==================== Alerts Persistence ====================

  async saveAlert(alert: RadarAlertRecord): Promise<RadarAlertRecord> {
    return this.lock.run("radar:alerts", async () => {
      await ensureDir(path.dirname(this.alertsPath));
      const parsed = RadarAlertRecordSchema.parse(alert);
      await appendJsonl(this.alertsPath, parsed);
      return parsed;
    });
  }

  async listAlerts(filters?: {
    domain?: string;
    severity?: RadarSeverity;
    signalType?: RadarSignalType;
    targetType?: RadarTargetType;
    status?: RadarAlertRecord["status"];
    limit?: number;
  }): Promise<RadarAlertRecord[]> {
    const raw = await readJsonl(this.alertsPath, RadarAlertRecordSchema);
    // Deduplicate by alert.id keeping latest revision (since updates append or rewrite)
    const byId = new Map<string, RadarAlertRecord>();
    for (const row of raw) {
      byId.set(row.id, row);
    }
    let list = Array.from(byId.values());

    if (filters?.domain) {
      const norm = normalizeRootDomain(filters.domain) ?? filters.domain.toLowerCase();
      list = list.filter((a) => a.rootDomain === norm);
    }
    if (filters?.severity) {
      list = list.filter((a) => a.severity === filters.severity);
    }
    if (filters?.signalType) {
      list = list.filter((a) => a.primarySignalType === filters.signalType);
    }
    if (filters?.targetType) {
      list = list.filter((a) => a.targetType === filters.targetType);
    }
    if (filters?.status) {
      list = list.filter((a) => a.status === filters.status);
    }

    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return filters?.limit ? list.slice(0, filters.limit) : list;
  }

  async getAlert(alertId: string): Promise<RadarAlertRecord | null> {
    const all = await this.listAlerts();
    return all.find((a) => a.id === alertId) ?? null;
  }

  async updateAlert(
    alertId: string,
    patch: {
      status?: RadarAlertRecord["status"];
      appendDeliveries?: RadarCardDeliveryResult[];
    },
  ): Promise<RadarAlertRecord | null> {
    return this.lock.run("radar:alerts", async () => {
      const raw = await readJsonl(this.alertsPath, RadarAlertRecordSchema);
      const byId = new Map<string, RadarAlertRecord>();
      for (const row of raw) byId.set(row.id, row);

      const current = byId.get(alertId);
      if (!current) return null;

      const deliveries = patch.appendDeliveries
        ? [
            ...current.deliveries,
            ...patch.appendDeliveries.map((d) => RadarCardDeliveryResultSchema.parse(d)),
          ]
        : current.deliveries;

      const updated = RadarAlertRecordSchema.parse({
        ...current,
        status: patch.status ?? current.status,
        deliveries,
        updatedAt: new Date().toISOString(),
      });
      byId.set(alertId, updated);

      await ensureDir(path.dirname(this.alertsPath));
      const serialized =
        Array.from(byId.values())
          .map((item) => JSON.stringify(item))
          .join("\n") + "\n";
      await atomicWriteText(this.alertsPath, serialized);
      return updated;
    });
  }

  // ==================== Radar Outreach Drafts ====================

  async saveDraft(draft: RadarDraftRecord): Promise<RadarDraftRecord> {
    await ensureDir(this.draftsDir);
    const parsed = RadarDraftRecordSchema.parse(draft);
    await atomicWriteJson(path.join(this.draftsDir, `${parsed.id}.json`), parsed);
    return parsed;
  }

  async getDraft(draftId: string): Promise<RadarDraftRecord | null> {
    const safeId = draftId.replace(/[^a-zA-Z0-9_-]/g, "");
    if (!safeId) return null;
    return readJsonFile(path.join(this.draftsDir, `${safeId}.json`), RadarDraftRecordSchema);
  }

  async listDrafts(limit = 50): Promise<RadarDraftRecord[]> {
    if (!(await pathExists(this.draftsDir))) return [];
    const files = (await fs.readdir(this.draftsDir)).filter((f) => f.endsWith(".json"));
    const items = await Promise.all(
      files.map((f) => readJsonFile(path.join(this.draftsDir, f), RadarDraftRecordSchema)),
    );
    return items
      .filter((d): d is RadarDraftRecord => d !== null)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  // ==================== Radar Runs ====================

  async saveRun(run: RadarRunSummary): Promise<RadarRunSummary> {
    await ensureDir(this.runsDir);
    const parsed = RadarRunSummarySchema.parse(run);
    await atomicWriteJson(path.join(this.runsDir, `${parsed.runId}.json`), parsed);
    return parsed;
  }

  async getRun(runId: string): Promise<RadarRunSummary | null> {
    const safeId = runId.replace(/[^a-zA-Z0-9_-]/g, "");
    if (!safeId) return null;
    return readJsonFile(path.join(this.runsDir, `${safeId}.json`), RadarRunSummarySchema);
  }

  async listRuns(limit = 30): Promise<RadarRunSummary[]> {
    if (!(await pathExists(this.runsDir))) return [];
    const files = (await fs.readdir(this.runsDir)).filter((f) => f.endsWith(".json"));
    const items = await Promise.all(
      files.map((f) => readJsonFile(path.join(this.runsDir, f), RadarRunSummarySchema)),
    );
    return items
      .filter((r): r is RadarRunSummary => r !== null)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, limit);
  }

  // ==================== Helper: Snapshot Markdown Sidecar ====================

  async saveNormalizedSnapshotMarkdown(
    rootDomain: string,
    snapshotId: string,
    normalizedText: string,
  ): Promise<string> {
    const norm = normalizeRootDomain(rootDomain) ?? rootDomain.toLowerCase();
    const dir = path.join(this.runtime.dataDir, "companies", norm, "radar-snapshots");
    await ensureDir(dir);
    const fullPath = path.join(dir, `${snapshotId}.md`);
    await atomicWriteText(fullPath, normalizedText);
    return path.relative(this.runtime.dataDir, fullPath);
  }

  async readNormalizedSnapshotMarkdown(markdownRelPath?: string): Promise<string> {
    if (!markdownRelPath) return "";
    const resolved = path.resolve(this.runtime.dataDir, markdownRelPath);
    const root = path.resolve(this.runtime.dataDir);
    if (!resolved.startsWith(`${root}${path.sep}`)) return "";
    try {
      return await fs.readFile(resolved, "utf8");
    } catch {
      return "";
    }
  }
}

export function isWatchlistItemDue(item: RadarWatchlistItem, nowMs = Date.now()): boolean {
  if (!item.active) return false;
  if (!item.lastCheckedAt) return true;
  if (item.nextCheckAt) {
    const nextMs = Date.parse(item.nextCheckAt);
    if (Number.isFinite(nextMs)) return nextMs <= nowMs;
  }
  const lastMs = Date.parse(item.lastCheckedAt);
  if (!Number.isFinite(lastMs)) return true;
  return lastMs + item.cadenceHours * 60 * 60 * 1000 <= nowMs;
}

export function newRadarId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(5).toString("hex")}`;
}

export { RadarSignalTypeSchema };
