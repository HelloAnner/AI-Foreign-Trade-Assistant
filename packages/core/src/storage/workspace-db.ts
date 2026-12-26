import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import {
  AccountIndexEntrySchema,
  AccountProfileSchema,
  AgentTraceEntrySchema,
  CompanyAssetsManifestSchema,
  CompanyProfileSchema,
  DmuContactSchema,
  DmuContactsFileSchema,
  EvidenceFileSchema,
  EvidenceItemSchema,
  ExpoBatchSchema,
  FeedbackRuleSchema,
  FeedbackRulesFileSchema,
  IcpProfileSchema,
  OutreachMessageSchema,
  OutreachSequenceSchema,
  RadarSnapshotSchema,
  RadarWatchlistFileSchema,
  RadarWatchlistItemSchema,
  TaskRecordSchema,
  classifyDmuTitle,
  computeEmailGateDecision,
  mergeGradeMonotonic,
  normalizeRootDomain,
  type AccountGrade,
  type AccountIndexEntry,
  type AccountProfile,
  type AccountSource,
  type AgentTraceEntry,
  type CompanyAsset,
  type CompanyAssetsManifest,
  type CompanyProfile,
  type DmuContact,
  type DmuContactsFile,
  type EvidenceFile,
  type EvidenceItem,
  type ExpoBatch,
  type FeedbackRule,
  type IcpProfile,
  type OutreachMessage,
  type OutreachSequence,
  type RadarSnapshot,
  type RadarWatchlistItem,
  type TaskRecord,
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
} from "./fs-utils.js";
import { MigrationRunner } from "./migrations.js";

export interface Company360Bundle {
  profile: AccountProfile;
  dmuContacts: DmuContactsFile;
  evidence: EvidenceFile;
  sequence: OutreachSequence | null;
  messages: OutreachMessage[];
  radarSnapshots: RadarSnapshot[];
  traces: AgentTraceEntry[];
  files: string[];
}

export interface AccountDistributionStats {
  total: number;
  byCountry: Record<string, number>;
  byTradeBloc: Record<string, number>;
  byGrade: Record<AccountGrade, number>;
  byChannelTier: Record<string, number>;
  bySource: Record<string, number>;
  totalDmuContacts: number;
  autoSendDmuContacts: number;
}

/**
 * Local File Workspace Database (PDF #1 Sec 5.1)
 * - One company per folder: data/companies/<root_domain>/
 * - Atomic temp-write + rename + per-domain async mutex lock
 * - Fast in-memory AccountIndex (<50ms rebuild, incrementally updated on write)
 * - Covers all 12 core business entities: accounts, contacts (DMU), evidence,
 *   expo_batches, radar, sequences, messages, icp, assets, tasks, cache, config.
 */
export class FileWorkspaceDb {
  readonly lock = new AsyncKeyLock();
  readonly migrations: MigrationRunner;
  private readonly accountIndex = new Map<string, AccountIndexEntry>();
  private indexReady = false;

  constructor(readonly dataDir: string) {
    this.migrations = new MigrationRunner(dataDir);
  }

  async init(): Promise<void> {
    await this.migrations.up();
    await this.rebuildIndex();
  }

  private resolveCompanyDir(domainOrUrl: string): { rootDomain: string; dir: string } {
    const rootDomain = normalizeRootDomain(domainOrUrl);
    if (!rootDomain) {
      throw new Error(`Invalid company domain: ${domainOrUrl}`);
    }
    const companiesRoot = path.resolve(this.dataDir, "companies");
    const dir = path.resolve(companiesRoot, rootDomain);
    if (!dir.startsWith(`${companiesRoot}${path.sep}`)) {
      throw new Error(`Unsafe company workspace path for domain: ${domainOrUrl}`);
    }
    return { rootDomain, dir };
  }

  private async ensureCompanySkeleton(dir: string): Promise<void> {
    await Promise.all([
      ensureDir(dir),
      ensureDir(path.join(dir, "pages")),
      ensureDir(path.join(dir, "expo")),
      ensureDir(path.join(dir, "radar-snapshots")),
      ensureDir(path.join(dir, "outreach")),
      ensureDir(path.join(dir, "agent-traces")),
    ]);
  }

  // ==================== In-Memory AccountIndex ====================

  async rebuildIndex(): Promise<number> {
    this.accountIndex.clear();
    const companiesRoot = path.join(this.dataDir, "companies");
    if (!(await pathExists(companiesRoot))) {
      this.indexReady = true;
      return 0;
    }

    const entries = await fs.readdir(companiesRoot, { withFileTypes: true });
    await Promise.all(
      entries
        .filter((d) => d.isDirectory() && !d.name.startsWith("_"))
        .map(async (d) => {
          await this.refreshIndexEntry(d.name);
        }),
    );

    this.indexReady = true;
    return this.accountIndex.size;
  }

  private async ensureIndexReady(): Promise<void> {
    if (!this.indexReady) {
      await this.rebuildIndex();
    }
  }

  private async refreshIndexEntry(rootDomain: string): Promise<void> {
    const dir = path.join(this.dataDir, "companies", rootDomain);
    const profile = await readJsonFile(path.join(dir, "profile.json"), AccountProfileSchema);
    if (!profile) {
      this.accountIndex.delete(rootDomain);
      return;
    }

    const dmuFile = await readJsonFile(path.join(dir, "dmu-contacts.json"), DmuContactsFileSchema);
    const seq = await readJsonFile(path.join(dir, "outreach", "seq.json"), OutreachSequenceSchema);

    const contacts = dmuFile?.contacts ?? [];
    const verifiedDmuCount = contacts.filter((c) => c.verification.gateDecision === "auto_send").length;
    const topDmuConfidence = contacts.reduce(
      (max, c) => Math.max(max, c.verification.confidenceScore),
      0,
    );

    const entry = AccountIndexEntrySchema.parse({
      rootDomain: profile.rootDomain,
      companyName: profile.companyName,
      countryCode: profile.countryCode,
      tradeBloc: profile.tradeBloc,
      channelTier: profile.channelTier,
      grade: profile.grade,
      totalScore: profile.score.total,
      status: profile.status,
      sources: profile.sources,
      dmuCount: contacts.length,
      verifiedDmuCount,
      topDmuConfidence,
      outreachStatus: seq?.status ?? "none",
      updatedAt: profile.updatedAt,
    });
    this.accountIndex.set(profile.rootDomain, entry);
  }

  // ==================== 1. Accounts ====================

  async upsertAccount(
    input: Partial<AccountProfile> & { rootDomain: string; companyName?: string; websiteUrl?: string },
  ): Promise<AccountProfile> {
    const { rootDomain, dir } = this.resolveCompanyDir(input.rootDomain);
    return this.lock.run(`company:${rootDomain}`, async () => {
      await this.ensureCompanySkeleton(dir);
      const profilePath = path.join(dir, "profile.json");
      const existing = await readJsonFile(profilePath, AccountProfileSchema);
      const now = new Date().toISOString();

      const mergedSources = Array.from(
        new Set<AccountSource>([...(existing?.sources ?? []), ...(input.sources ?? [])]),
      );

      const mergedGrade = existing
        ? mergeGradeMonotonic(existing.grade, input.grade ?? existing.grade)
        : (input.grade ?? "C");

      const merged: AccountProfile = AccountProfileSchema.parse({
        ...(existing ?? {}),
        ...input,
        rootDomain,
        companyName: input.companyName ?? existing?.companyName ?? rootDomain,
        websiteUrl: input.websiteUrl ?? existing?.websiteUrl ?? `https://${rootDomain}`,
        grade: mergedGrade,
        sources: mergedSources,
        certifications: Array.from(
          new Set([...(existing?.certifications ?? []), ...(input.certifications ?? [])]),
        ),
        hsCodes: Array.from(new Set([...(existing?.hsCodes ?? []), ...(input.hsCodes ?? [])])),
        tags: Array.from(new Set([...(existing?.tags ?? []), ...(input.tags ?? [])])),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });

      await atomicWriteJson(profilePath, merged);
      await this.refreshIndexEntry(rootDomain);
      return merged;
    });
  }

  async getAccount(domainOrUrl: string): Promise<AccountProfile | null> {
    const { dir } = this.resolveCompanyDir(domainOrUrl);
    return readJsonFile(path.join(dir, "profile.json"), AccountProfileSchema);
  }

  async listAccounts(filters?: {
    countryCode?: string;
    tradeBloc?: string;
    grade?: AccountGrade;
    channelTier?: string;
    source?: AccountSource;
    query?: string;
  }): Promise<AccountIndexEntry[]> {
    await this.ensureIndexReady();
    let items = Array.from(this.accountIndex.values());
    if (filters?.countryCode) {
      const cc = filters.countryCode.toUpperCase();
      items = items.filter((a) => a.countryCode.toUpperCase() === cc);
    }
    if (filters?.tradeBloc) {
      items = items.filter((a) => a.tradeBloc === filters.tradeBloc);
    }
    if (filters?.grade) {
      items = items.filter((a) => a.grade === filters.grade);
    }
    if (filters?.channelTier) {
      items = items.filter((a) => a.channelTier === filters.channelTier);
    }
    if (filters?.source) {
      items = items.filter((a) => a.sources.includes(filters.source!));
    }
    if (filters?.query) {
      const q = filters.query.toLowerCase();
      items = items.filter(
        (a) => a.companyName.toLowerCase().includes(q) || a.rootDomain.toLowerCase().includes(q),
      );
    }
    return items.sort((a, b) => b.totalScore - a.totalScore || b.updatedAt.localeCompare(a.updatedAt));
  }

  async deleteAccount(domainOrUrl: string): Promise<boolean> {
    const { rootDomain, dir } = this.resolveCompanyDir(domainOrUrl);
    return this.lock.run(`company:${rootDomain}`, async () => {
      const existed = await pathExists(dir);
      await fs.rm(dir, { recursive: true, force: true });
      this.accountIndex.delete(rootDomain);
      return existed;
    });
  }

  async getDistributionStats(): Promise<AccountDistributionStats> {
    await this.ensureIndexReady();
    const stats: AccountDistributionStats = {
      total: 0,
      byCountry: {},
      byTradeBloc: {},
      byGrade: { A: 0, B: 0, C: 0, D: 0 },
      byChannelTier: {},
      bySource: {},
      totalDmuContacts: 0,
      autoSendDmuContacts: 0,
    };

    for (const item of this.accountIndex.values()) {
      stats.total += 1;
      stats.byCountry[item.countryCode] = (stats.byCountry[item.countryCode] ?? 0) + 1;
      stats.byTradeBloc[item.tradeBloc] = (stats.byTradeBloc[item.tradeBloc] ?? 0) + 1;
      stats.byGrade[item.grade] += 1;
      stats.byChannelTier[item.channelTier] = (stats.byChannelTier[item.channelTier] ?? 0) + 1;
      for (const src of item.sources) {
        stats.bySource[src] = (stats.bySource[src] ?? 0) + 1;
      }
      stats.totalDmuContacts += item.dmuCount;
      stats.autoSendDmuContacts += item.verifiedDmuCount;
    }

    return stats;
  }

  // ==================== 2. Contacts — 采购决策人（DMU） ====================

  async upsertDmuContact(
    domainOrUrl: string,
    input: Partial<DmuContact> & { fullName: string },
    emailPattern?: string,
  ): Promise<DmuContact> {
    const { rootDomain, dir } = this.resolveCompanyDir(domainOrUrl);
    return this.lock.run(`company:${rootDomain}`, async () => {
      await this.ensureCompanySkeleton(dir);
      const filePath = path.join(dir, "dmu-contacts.json");
      const now = new Date().toISOString();
      const existingFile =
        (await readJsonFile(filePath, DmuContactsFileSchema)) ??
        DmuContactsFileSchema.parse({ rootDomain, contacts: [], updatedAt: now });

      const titleInfo = classifyDmuTitle(input.title ?? "");
      const emailNorm = input.email?.trim().toLowerCase();
      const verification = {
        ...(input.verification ?? {}),
        gateDecision: computeEmailGateDecision(
          input.verification?.confidenceScore ?? 0,
          input.verification?.isDisposable ?? false,
        ),
      };

      const existingIdx = existingFile.contacts.findIndex(
        (c) =>
          (input.id && c.id === input.id) ||
          (emailNorm && c.emailNormalized === emailNorm) ||
          c.fullName.toLowerCase() === input.fullName.toLowerCase(),
      );
      const prev = existingIdx >= 0 ? existingFile.contacts[existingIdx] : undefined;

      const contact = DmuContactSchema.parse({
        ...(prev ?? {}),
        ...input,
        id: input.id ?? prev?.id ?? `dmu_${crypto.randomBytes(6).toString("hex")}`,
        rootDomain,
        normalizedRole: input.normalizedRole ?? prev?.normalizedRole ?? titleInfo.normalizedRole,
        dmuPriority: input.dmuPriority ?? prev?.dmuPriority ?? titleInfo.dmuPriority,
        dmuScore: input.dmuScore ?? prev?.dmuScore ?? titleInfo.dmuScore,
        emailNormalized: emailNorm ?? prev?.emailNormalized,
        verification: { ...(prev?.verification ?? {}), ...verification },
        evidenceRefs: Array.from(new Set([...(prev?.evidenceRefs ?? []), ...(input.evidenceRefs ?? [])])),
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      });

      if (existingIdx >= 0) {
        existingFile.contacts[existingIdx] = contact;
      } else {
        existingFile.contacts.push(contact);
      }
      if (emailPattern) {
        existingFile.emailPattern = emailPattern;
      }
      existingFile.updatedAt = now;

      await atomicWriteJson(filePath, existingFile);
      await this.refreshIndexEntry(rootDomain);
      return contact;
    });
  }

  async getDmuContacts(domainOrUrl: string): Promise<DmuContactsFile> {
    const { rootDomain, dir } = this.resolveCompanyDir(domainOrUrl);
    const existing = await readJsonFile(path.join(dir, "dmu-contacts.json"), DmuContactsFileSchema);
    return (
      existing ??
      DmuContactsFileSchema.parse({
        rootDomain,
        contacts: [],
        updatedAt: new Date().toISOString(),
      })
    );
  }

  // ==================== 3. Evidence & Cached Pages ====================

  async addEvidence(
    domainOrUrl: string,
    input: Omit<EvidenceItem, "id" | "rootDomain" | "capturedAt"> & { id?: string; capturedAt?: string },
  ): Promise<EvidenceItem> {
    const { rootDomain, dir } = this.resolveCompanyDir(domainOrUrl);
    return this.lock.run(`company:${rootDomain}`, async () => {
      await this.ensureCompanySkeleton(dir);
      const filePath = path.join(dir, "evidence.json");
      const now = new Date().toISOString();
      const existing =
        (await readJsonFile(filePath, EvidenceFileSchema)) ??
        EvidenceFileSchema.parse({ rootDomain, items: [], updatedAt: now });

      const item = EvidenceItemSchema.parse({
        ...input,
        id: input.id ?? `ev_${crypto.randomBytes(6).toString("hex")}`,
        rootDomain,
        capturedAt: input.capturedAt ?? now,
      });
      existing.items.push(item);
      existing.updatedAt = now;
      await atomicWriteJson(filePath, existing);
      return item;
    });
  }

  async getEvidence(domainOrUrl: string): Promise<EvidenceFile> {
    const { rootDomain, dir } = this.resolveCompanyDir(domainOrUrl);
    const existing = await readJsonFile(path.join(dir, "evidence.json"), EvidenceFileSchema);
    return (
      existing ??
      EvidenceFileSchema.parse({ rootDomain, items: [], updatedAt: new Date().toISOString() })
    );
  }

  async saveCompanyPageMarkdown(domainOrUrl: string, slug: string, markdown: string): Promise<string> {
    const { rootDomain, dir } = this.resolveCompanyDir(domainOrUrl);
    const safeSlug = slug.replace(/[^a-zA-Z0-9._-]/g, "_");
    return this.lock.run(`company:${rootDomain}`, async () => {
      await this.ensureCompanySkeleton(dir);
      const target = path.join(dir, "pages", safeSlug.endsWith(".md") ? safeSlug : `${safeSlug}.md`);
      await atomicWriteText(target, markdown);
      return path.relative(this.dataDir, target);
    });
  }

  // ==================== 4. Expo Batches ====================

  async saveExpoBatch(batch: ExpoBatch): Promise<ExpoBatch> {
    const parsed = ExpoBatchSchema.parse({ ...batch, updatedAt: new Date().toISOString() });
    const filePath = path.join(this.dataDir, "expo-batches", `${parsed.id}.json`);
    await atomicWriteJson(filePath, parsed);
    return parsed;
  }

  async getExpoBatch(id: string): Promise<ExpoBatch | null> {
    return readJsonFile(path.join(this.dataDir, "expo-batches", `${id}.json`), ExpoBatchSchema);
  }

  async listExpoBatches(): Promise<ExpoBatch[]> {
    const dir = path.join(this.dataDir, "expo-batches");
    if (!(await pathExists(dir))) return [];
    const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".json"));
    const batches = await Promise.all(files.map((f) => readJsonFile(path.join(dir, f), ExpoBatchSchema)));
    return batches
      .filter((b): b is ExpoBatch => b !== null)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  // ==================== 5. Radar Watchlist & Snapshots ====================

  async upsertWatchlistItem(item: RadarWatchlistItem): Promise<RadarWatchlistItem> {
    return this.lock.run("radar:watchlist", async () => {
      const filePath = path.join(this.dataDir, "radar", "watchlist.json");
      const now = new Date().toISOString();
      const file =
        (await readJsonFile(filePath, RadarWatchlistFileSchema)) ??
        RadarWatchlistFileSchema.parse({ items: [], updatedAt: now });

      const rootDomain = normalizeRootDomain(item.rootDomain);
      if (!rootDomain) throw new Error(`Invalid watchlist domain: ${item.rootDomain}`);

      const parsed = RadarWatchlistItemSchema.parse({ ...item, rootDomain, updatedAt: now });
      const idx = file.items.findIndex((i) => i.id === parsed.id || i.rootDomain === parsed.rootDomain);
      if (idx >= 0) file.items[idx] = parsed;
      else file.items.push(parsed);
      file.updatedAt = now;
      await atomicWriteJson(filePath, file);
      return parsed;
    });
  }

  async listWatchlist(): Promise<RadarWatchlistItem[]> {
    const file = await readJsonFile(
      path.join(this.dataDir, "radar", "watchlist.json"),
      RadarWatchlistFileSchema,
    );
    return file?.items ?? [];
  }

  async getWatchlistItem(domainOrId: string): Promise<RadarWatchlistItem | null> {
    const items = await this.listWatchlist();
    const norm = normalizeRootDomain(domainOrId);
    return (
      items.find(
        (item) =>
          item.id === domainOrId ||
          item.rootDomain === domainOrId.toLowerCase() ||
          (norm && item.rootDomain === norm),
      ) ?? null
    );
  }

  async removeWatchlistItem(domainOrId: string): Promise<boolean> {
    return this.lock.run("radar:watchlist", async () => {
      const filePath = path.join(this.dataDir, "radar", "watchlist.json");
      const now = new Date().toISOString();
      const file =
        (await readJsonFile(filePath, RadarWatchlistFileSchema)) ??
        RadarWatchlistFileSchema.parse({ items: [], updatedAt: now });
      const norm = normalizeRootDomain(domainOrId);
      const before = file.items.length;
      file.items = file.items.filter(
        (item) =>
          item.id !== domainOrId &&
          item.rootDomain !== domainOrId.toLowerCase() &&
          (!norm || item.rootDomain !== norm),
      );
      if (file.items.length === before) return false;
      file.updatedAt = now;
      await atomicWriteJson(filePath, file);
      return true;
    });
  }

  async saveRadarSnapshot(snapshot: RadarSnapshot): Promise<RadarSnapshot> {
    const { rootDomain, dir } = this.resolveCompanyDir(snapshot.rootDomain);
    return this.lock.run(`company:${rootDomain}`, async () => {
      await this.ensureCompanySkeleton(dir);
      const parsed = RadarSnapshotSchema.parse({ ...snapshot, rootDomain });
      const filePath = path.join(dir, "radar-snapshots", `${parsed.id}.json`);
      await atomicWriteJson(filePath, parsed);
      return parsed;
    });
  }

  async listRadarSnapshots(domainOrUrl: string): Promise<RadarSnapshot[]> {
    const { dir } = this.resolveCompanyDir(domainOrUrl);
    const snapDir = path.join(dir, "radar-snapshots");
    if (!(await pathExists(snapDir))) return [];
    const files = (await fs.readdir(snapDir)).filter((f) => f.endsWith(".json"));
    const items = await Promise.all(files.map((f) => readJsonFile(path.join(snapDir, f), RadarSnapshotSchema)));
    return items
      .filter((s): s is RadarSnapshot => s !== null)
      .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt));
  }

  // ==================== 6 & 7. Outreach Sequences & Messages (with Atomic IMAP Circuit Breaker) ====================

  async saveSequence(sequence: OutreachSequence): Promise<OutreachSequence> {
    const { rootDomain, dir } = this.resolveCompanyDir(sequence.rootDomain);
    return this.lock.run(`company:${rootDomain}`, async () => {
      await this.ensureCompanySkeleton(dir);
      const parsed = OutreachSequenceSchema.parse({
        ...sequence,
        rootDomain,
        updatedAt: new Date().toISOString(),
      });
      await atomicWriteJson(path.join(dir, "outreach", "seq.json"), parsed);
      await this.refreshIndexEntry(rootDomain);
      return parsed;
    });
  }

  async getSequence(domainOrUrl: string): Promise<OutreachSequence | null> {
    const { dir } = this.resolveCompanyDir(domainOrUrl);
    return readJsonFile(path.join(dir, "outreach", "seq.json"), OutreachSequenceSchema);
  }

  /**
   * Hard IMAP reply circuit breaker (PDF #1 Sec 5.2 & PDF #3 Sec 5.2):
   * Acquires per-domain lock and atomically cancels ALL pending/scheduled follow-up steps (D3/D7/D14).
   */
  async circuitBreakSequenceByReply(
    domainOrUrl: string,
    inboundMessageId: string,
    replyIntent: OutreachSequence["replyIntent"] = "positive_rfq",
    options?: {
      targetStatus?: "replied_circuit_broken" | "unsubscribed" | "paused";
      repliedByEmail?: string;
      matchMethod?: OutreachSequence["matchMethod"];
      pausedReason?: string;
      accountStatus?: AccountProfile["status"];
    },
  ): Promise<OutreachSequence | null> {
    const { rootDomain, dir } = this.resolveCompanyDir(domainOrUrl);
    return this.lock.run(`company:${rootDomain}`, async () => {
      const seqPath = path.join(dir, "outreach", "seq.json");
      const seq = await readJsonFile(seqPath, OutreachSequenceSchema);
      if (!seq) return null;

      const now = new Date().toISOString();
      const updatedSteps = seq.steps.map((step) =>
        step.status === "pending" || step.status === "scheduled"
          ? { ...step, status: "cancelled_by_reply" as const }
          : step,
      );

      const resolvedStatus =
        options?.targetStatus ??
        (replyIntent === "unsubscribe"
          ? "unsubscribed"
          : replyIntent === "not_now"
            ? "paused"
            : "replied_circuit_broken");

      const updated = OutreachSequenceSchema.parse({
        ...seq,
        status: resolvedStatus,
        steps: updatedSteps,
        circuitBrokenAt: now,
        circuitBrokenByMessageId: inboundMessageId,
        repliedByEmail: options?.repliedByEmail ?? seq.repliedByEmail,
        matchMethod: options?.matchMethod ?? seq.matchMethod,
        pausedReason: options?.pausedReason ?? seq.pausedReason,
        replyIntent,
        updatedAt: now,
      });

      await atomicWriteJson(seqPath, updated);

      // Update account status to replied (or caller-provided status)
      const profilePath = path.join(dir, "profile.json");
      const profile = await readJsonFile(profilePath, AccountProfileSchema);
      if (profile) {
        const nextAccountStatus =
          options?.accountStatus ?? (replyIntent === "unsubscribe" ? "archived" : "replied");
        await atomicWriteJson(profilePath, { ...profile, status: nextAccountStatus, updatedAt: now });
      }
      await this.refreshIndexEntry(rootDomain);
      return updated;
    });
  }

  /**
   * Postpones the next pending/scheduled follow-up step upon detecting an Auto-Submitted / OOO reply.
   * Never circuit-breaks or marks the buyer as replied.
   */
  async postponeNextSequenceStep(
    domainOrUrl: string,
    postponedUntilIso: string,
  ): Promise<OutreachSequence | null> {
    const { rootDomain, dir } = this.resolveCompanyDir(domainOrUrl);
    return this.lock.run(`company:${rootDomain}`, async () => {
      const seqPath = path.join(dir, "outreach", "seq.json");
      const seq = await readJsonFile(seqPath, OutreachSequenceSchema);
      if (!seq) return null;
      if (seq.status === "replied_circuit_broken" || seq.status === "unsubscribed" || seq.status === "completed") {
        return seq;
      }

      const now = new Date().toISOString();
      const targetMs = Date.parse(postponedUntilIso);
      let shiftedFirst = false;

      const updatedSteps = seq.steps.map((step) => {
        if (step.status !== "pending" && step.status !== "scheduled") return step;
        if (!shiftedFirst) {
          shiftedFirst = true;
          return {
            ...step,
            scheduledAt: postponedUntilIso,
          };
        }
        // Keep downstream steps ordered cleanly after the postponed step
        if (step.scheduledAt && Number.isFinite(targetMs) && Date.parse(step.scheduledAt) <= targetMs) {
          const offsetDays = Math.max(3, step.dayOffset);
          return {
            ...step,
            scheduledAt: new Date(targetMs + offsetDays * 86_400_000).toISOString(),
          };
        }
        return step;
      });

      const updated = OutreachSequenceSchema.parse({
        ...seq,
        steps: updatedSteps,
        oooPostponedUntil: postponedUntilIso,
        updatedAt: now,
      });

      await atomicWriteJson(seqPath, updated);
      await this.refreshIndexEntry(rootDomain);
      return updated;
    });
  }

  /**
   * Pauses an active sequence upon receiving a DSN/550 hard bounce and records the bounced email +
   * top ranked backup DMU contact suggestion for 1-click contact swap on Page 08.
   */
  async pauseSequenceForHardBounce(
    domainOrUrl: string,
    bouncedEmail: string,
    suggestedBackupContactId?: string,
    reason = "hard_bounce_550",
  ): Promise<OutreachSequence | null> {
    const { rootDomain, dir } = this.resolveCompanyDir(domainOrUrl);
    return this.lock.run(`company:${rootDomain}`, async () => {
      const seqPath = path.join(dir, "outreach", "seq.json");
      const seq = await readJsonFile(seqPath, OutreachSequenceSchema);
      if (!seq) return null;

      const now = new Date().toISOString();
      const updatedSteps = seq.steps.map((step) =>
        step.status === "scheduled"
          ? { ...step, status: "pending" as const, error: `Paused after hard bounce on ${bouncedEmail}` }
          : step,
      );

      const updated = OutreachSequenceSchema.parse({
        ...seq,
        status: "paused",
        pausedReason: reason,
        bouncedEmail: bouncedEmail.trim().toLowerCase(),
        suggestedBackupContactId,
        steps: updatedSteps,
        updatedAt: now,
      });

      await atomicWriteJson(seqPath, updated);
      await this.refreshIndexEntry(rootDomain);
      return updated;
    });
  }

  /**
   * Switches a paused/bounced sequence to a verified backup DMU contact and optionally resumes it.
   */
  async switchSequenceContact(
    domainOrUrl: string,
    newContactId: string,
    newContactEmail: string,
    options?: { resume?: boolean; nextScheduledAt?: string },
  ): Promise<OutreachSequence | null> {
    const { rootDomain, dir } = this.resolveCompanyDir(domainOrUrl);
    return this.lock.run(`company:${rootDomain}`, async () => {
      const seqPath = path.join(dir, "outreach", "seq.json");
      const seq = await readJsonFile(seqPath, OutreachSequenceSchema);
      if (!seq) return null;

      const now = new Date().toISOString();
      const resume = options?.resume ?? true;
      let rescheduledNext = false;

      const updatedSteps = seq.steps.map((step) => {
        if (step.status === "failed" || (step.status === "pending" && !rescheduledNext)) {
          rescheduledNext = true;
          return {
            ...step,
            status: "pending" as const,
            error: undefined,
            scheduledAt: options?.nextScheduledAt ?? step.scheduledAt ?? now,
          };
        }
        return step;
      });

      const updated = OutreachSequenceSchema.parse({
        ...seq,
        contactId: newContactId,
        contactEmail: newContactEmail.trim().toLowerCase(),
        status: resume ? "in_progress" : seq.status,
        pausedReason: resume ? undefined : seq.pausedReason,
        bouncedEmail: undefined,
        suggestedBackupContactId: undefined,
        steps: updatedSteps,
        updatedAt: now,
      });

      await atomicWriteJson(seqPath, updated);
      await this.refreshIndexEntry(rootDomain);
      return updated;
    });
  }

  async appendMessage(message: OutreachMessage): Promise<OutreachMessage> {
    const { rootDomain, dir } = this.resolveCompanyDir(message.rootDomain);
    return this.lock.run(`company:${rootDomain}`, async () => {
      await this.ensureCompanySkeleton(dir);
      const parsed = OutreachMessageSchema.parse({ ...message, rootDomain });
      await appendJsonl(path.join(dir, "outreach", "messages.jsonl"), parsed);
      return parsed;
    });
  }

  async listMessages(domainOrUrl: string): Promise<OutreachMessage[]> {
    const { dir } = this.resolveCompanyDir(domainOrUrl);
    return readJsonl(path.join(dir, "outreach", "messages.jsonl"), OutreachMessageSchema);
  }

  // ==================== 8. ICP Profile & Feedback Rules (S0-B) ====================

  async getIcpProfile(): Promise<IcpProfile> {
    const existing = await readJsonFile(path.join(this.dataDir, "icp", "icp.json"), IcpProfileSchema);
    return existing ?? IcpProfileSchema.parse({ updatedAt: new Date().toISOString() });
  }

  async saveIcpProfile(profile: Partial<IcpProfile>): Promise<IcpProfile> {
    return this.lock.run("global:icp", async () => {
      const current = await this.getIcpProfile();
      const updated = IcpProfileSchema.parse({
        ...current,
        ...profile,
        updatedAt: new Date().toISOString(),
      });
      await atomicWriteJson(path.join(this.dataDir, "icp", "icp.json"), updated);
      return updated;
    });
  }

  async addFeedbackRule(rule: Omit<FeedbackRule, "id" | "createdAt"> & { id?: string }): Promise<FeedbackRule> {
    return this.lock.run("global:icp-feedback", async () => {
      const filePath = path.join(this.dataDir, "icp", "feedback-rules.json");
      const now = new Date().toISOString();
      const file =
        (await readJsonFile(filePath, FeedbackRulesFileSchema)) ??
        FeedbackRulesFileSchema.parse({ rules: [], updatedAt: now });
      const created = FeedbackRuleSchema.parse({
        ...rule,
        id: rule.id ?? `fbr_${crypto.randomBytes(6).toString("hex")}`,
        createdAt: now,
      });
      file.rules.push(created);
      file.updatedAt = now;
      await atomicWriteJson(filePath, file);
      return created;
    });
  }

  async listFeedbackRules(): Promise<FeedbackRule[]> {
    const file = await readJsonFile(
      path.join(this.dataDir, "icp", "feedback-rules.json"),
      FeedbackRulesFileSchema,
    );
    return file?.rules ?? [];
  }

  // ==================== 9. Company Profile & PDF Assets (S0-A) ====================

  async getCompanyProfile(): Promise<CompanyProfile> {
    const existing = await readJsonFile(
      path.join(this.dataDir, "company", "profile.json"),
      CompanyProfileSchema,
    );
    return existing ?? CompanyProfileSchema.parse({ updatedAt: new Date().toISOString() });
  }

  async saveCompanyProfile(profile: Partial<CompanyProfile>): Promise<CompanyProfile> {
    return this.lock.run("global:company", async () => {
      const current = await this.getCompanyProfile();
      const updated = CompanyProfileSchema.parse({
        ...current,
        ...profile,
        updatedAt: new Date().toISOString(),
      });
      await atomicWriteJson(path.join(this.dataDir, "company", "profile.json"), updated);
      return updated;
    });
  }

  async registerCompanyAsset(asset: CompanyAsset): Promise<CompanyAssetsManifest> {
    return this.lock.run("global:company-assets", async () => {
      const filePath = path.join(this.dataDir, "company", "assets", "manifest.json");
      const now = new Date().toISOString();
      const manifest =
        (await readJsonFile(filePath, CompanyAssetsManifestSchema)) ??
        CompanyAssetsManifestSchema.parse({ assets: [], updatedAt: now });
      const idx = manifest.assets.findIndex((a) => a.id === asset.id);
      if (idx >= 0) manifest.assets[idx] = asset;
      else manifest.assets.push(asset);
      manifest.updatedAt = now;
      await atomicWriteJson(filePath, manifest);
      return manifest;
    });
  }

  async listCompanyAssets(): Promise<CompanyAsset[]> {
    const manifest = await readJsonFile(
      path.join(this.dataDir, "company", "assets", "manifest.json"),
      CompanyAssetsManifestSchema,
    );
    return manifest?.assets ?? [];
  }

  // ==================== 10. Tasks & Agent Traces ====================

  async saveTask(task: TaskRecord): Promise<TaskRecord> {
    const parsed = TaskRecordSchema.parse({ ...task, updatedAt: new Date().toISOString() });
    await atomicWriteJson(path.join(this.dataDir, "tasks", `${parsed.id}.json`), parsed);
    return parsed;
  }

  async getTask(taskId: string): Promise<TaskRecord | null> {
    return readJsonFile(path.join(this.dataDir, "tasks", `${taskId}.json`), TaskRecordSchema);
  }

  async listTasks(limit = 100): Promise<TaskRecord[]> {
    const dir = path.join(this.dataDir, "tasks");
    if (!(await pathExists(dir))) return [];
    const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".json"));
    const tasks = await Promise.all(files.map((f) => readJsonFile(path.join(dir, f), TaskRecordSchema)));
    return tasks
      .filter((t): t is TaskRecord => t !== null)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async appendAgentTrace(entry: AgentTraceEntry): Promise<AgentTraceEntry> {
    const parsed = AgentTraceEntrySchema.parse(entry);
    if (parsed.rootDomain) {
      const { dir } = this.resolveCompanyDir(parsed.rootDomain);
      await this.ensureCompanySkeleton(dir);
      await appendJsonl(path.join(dir, "agent-traces", `${parsed.taskId}.jsonl`), parsed);
    } else {
      await appendJsonl(path.join(this.dataDir, "tasks", `${parsed.taskId}.trace.jsonl`), parsed);
    }
    return parsed;
  }

  async listAgentTraces(domainOrUrl: string): Promise<AgentTraceEntry[]> {
    const { dir } = this.resolveCompanyDir(domainOrUrl);
    const traceDir = path.join(dir, "agent-traces");
    if (!(await pathExists(traceDir))) return [];
    const files = (await fs.readdir(traceDir)).filter((f) => f.endsWith(".jsonl"));
    const all: AgentTraceEntry[] = [];
    for (const file of files) {
      const rows = await readJsonl(path.join(traceDir, file), AgentTraceEntrySchema);
      all.push(...rows);
    }
    return all.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  }

  // ==================== 360-Degree Company Folder Bundle ====================

  async getCompany360(domainOrUrl: string): Promise<Company360Bundle | null> {
    const { rootDomain, dir } = this.resolveCompanyDir(domainOrUrl);
    const profile = await this.getAccount(rootDomain);
    if (!profile) return null;

    const [dmuContacts, evidence, sequence, messages, radarSnapshots, traces, files] = await Promise.all([
      this.getDmuContacts(rootDomain),
      this.getEvidence(rootDomain),
      this.getSequence(rootDomain),
      this.listMessages(rootDomain),
      this.listRadarSnapshots(rootDomain),
      this.listAgentTraces(rootDomain),
      this.listRelativeFiles(dir),
    ]);

    return {
      profile,
      dmuContacts,
      evidence,
      sequence,
      messages,
      radarSnapshots,
      traces,
      files,
    };
  }

  private async listRelativeFiles(rootDir: string, currentDir = rootDir): Promise<string[]> {
    if (!(await pathExists(currentDir))) return [];
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    const out: string[] = [];
    for (const entry of entries) {
      const full = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        out.push(...(await this.listRelativeFiles(rootDir, full)));
      } else {
        out.push(path.relative(rootDir, full));
      }
    }
    return out.sort();
  }
}
