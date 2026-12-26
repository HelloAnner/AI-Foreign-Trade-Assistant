import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  AccountProfileSchema,
  RadarWatchlistItemSchema,
  normalizeRootDomain,
  type AccountGrade,
  type AccountProfile,
  type ScannedDomainVerdict,
} from "@fta/shared";
import {
  appendJsonl,
  atomicWriteJson,
  ensureDir,
  pathExists,
  readJsonFile,
  readJsonl,
  type FtaRuntime,
} from "@fta/core";
import { S0FileStore, generateMultiLangQueries } from "@fta/s0-playbook";
import {
  AccountDistributionFullSchema,
  AccountFeedbackOverrideRequestSchema,
  AccountHubEntrySchema,
  AccountMultiFilterSchema,
  AccountPatchRequestSchema,
  AddCompanyNoteRequestSchema,
  BatchAccountActionRequestSchema,
  Company360ArchiveSchema,
  CompanyBatchesFileSchema,
  CompanyExpoNoteSchema,
  CompanyFileEntrySchema,
  CompanySourceBatchRefSchema,
  CompanyTimelineEventSchema,
  CsvImportBatchSchema,
  DmuVerificationSummarySchema,
  UnifiedFeedbackRuleViewSchema,
  type AccountDistributionFull,
  type AccountFeedbackOverrideRequest,
  type AccountHubEntry,
  type AccountMultiFilter,
  type AccountPatchRequest,
  type AddCompanyNoteRequest,
  type BatchAccountActionRequest,
  type Company360Archive,
  type CompanyExpoNote,
  type CompanyFileEntry,
  type CompanySourceBatchRef,
  type CompanyTimelineEvent,
  type UnifiedFeedbackRuleView,
} from "./schemas.js";
import { buildCleanCsvBuffer, buildXlsxBuffer, type WorksheetInput } from "./encoding-parser.js";

const GRADE_WEIGHT: Record<AccountGrade, number> = { A: 4, B: 3, C: 2, D: 1 };

type FeedbackPatchAction =
  | "add_exclusion_keyword"
  | "remove_exclusion_keyword"
  | "add_positive_keyword"
  | "add_boost_signal"
  | "add_dmu_title"
  | "blacklist_domain";

type SharedRuleCategory = "knockout" | "boost" | "exclude_keyword" | "dmu_title";

/**
 * Unified Customer Asset Library 360° Service (Page 07 Customer Hub)
 * - Multi-dimensional filtering, sorting, pagination & 4-strip distribution insights
 * - Single-customer 360° archive aggregating all source batches (Hunter/Expo/CSV),
 *   website evidence chain, DMU G1-G4 verification summary, expo notes, radar snapshots,
 *   outreach sequence/messages, agent traces, native folder file browser & unified timeline
 * - Manual grade override & one-click "误杀 / 误放" feedback loop directly updating
 *   data/icp/feedback-rules.json & data/icp/icp.json (dual-compatible with @fta/s0-playbook & @fta/core)
 */
export class CustomerHubService {
  private readonly s0Store: S0FileStore;

  constructor(readonly runtime: FtaRuntime) {
    this.s0Store = new S0FileStore(runtime.dataDir);
  }

  private resolveSafeCompanyDir(domainOrUrl: string): { rootDomain: string; dir: string } {
    const rootDomain = normalizeRootDomain(domainOrUrl);
    if (!rootDomain) {
      throw new Error(`Invalid company domain: ${domainOrUrl}`);
    }
    const companiesRoot = path.resolve(this.runtime.dataDir, "companies");
    const dir = path.resolve(companiesRoot, rootDomain);
    if (!dir.startsWith(`${companiesRoot}${path.sep}`)) {
      throw new Error(`Unsafe company path: ${domainOrUrl}`);
    }
    return { rootDomain, dir };
  }

  // ==================== 1. Multi-Dimensional Account Listing & Distribution ====================

  async listAccountsAdvanced(rawFilters?: Partial<AccountMultiFilter>): Promise<{
    accounts: AccountHubEntry[];
    total: number;
    filteredTotal: number;
    page: number;
    pageSize: number;
    distribution: AccountDistributionFull;
  }> {
    await this.runtime.ensureInitialized();
    const filters = AccountMultiFilterSchema.parse(rawFilters ?? {});

    // Refresh index so files written by sibling services (Hunter / Expo / CSV) are always reflected
    await this.runtime.db.rebuildIndex();
    const [baseEntries, watchlist, batchDomainFilterSet] = await Promise.all([
      this.runtime.db.listAccounts(),
      this.runtime.db.listWatchlist(),
      filters.batchId ? this.resolveDomainsForBatch(filters.batchId) : Promise.resolve(null),
    ]);

    const watchedSet = new Set(watchlist.filter((w) => w.active).map((w) => w.rootDomain));

    // Enrich each index entry with lightweight profile/batch/expo metadata
    const enriched: Array<{
      hub: AccountHubEntry;
      searchBlob: string;
    }> = await Promise.all(
      baseEntries.map(async (entry) => {
        const [profile, dmuFile, batchesFile, expoCount] = await Promise.all([
          this.runtime.db.getAccount(entry.rootDomain),
          this.runtime.db.getDmuContacts(entry.rootDomain),
          this.readCompanyBatchesFile(entry.rootDomain),
          this.countExpoNoteFiles(entry.rootDomain),
        ]);

        const multiSourceUpgraded =
          entry.sources.length >= 2 ||
          Boolean(profile?.tags.includes("multi-source-merged")) ||
          batchesFile.length >= 2;

        const hub = AccountHubEntrySchema.parse({
          ...entry,
          multiSourceUpgraded,
          tags: profile?.tags ?? [],
          summary: profile?.summary ?? "",
          icebreakerReason: profile?.icebreakerReason ?? "",
          batchCount: batchesFile.length || entry.sources.length,
          expoNotesCount: expoCount,
          watchedInRadar: watchedSet.has(entry.rootDomain),
        });

        const searchBlob = [
          entry.companyName,
          entry.rootDomain,
          profile?.legalName ?? "",
          profile?.summary ?? "",
          ...(profile?.tags ?? []),
          ...(profile?.hsCodes ?? []),
          ...(profile?.productCategories ?? []),
          ...dmuFile.contacts.map((c) => `${c.fullName} ${c.title} ${c.email ?? ""}`),
        ]
          .join(" ")
          .toLowerCase();

        return { hub, searchBlob };
      }),
    );

    const total = enriched.length;
    let filtered = enriched;

    if (filters.countryCodes && filters.countryCodes.length > 0) {
      const set = new Set(filters.countryCodes.map((c) => c.toUpperCase()));
      filtered = filtered.filter((x) => set.has(x.hub.countryCode.toUpperCase()));
    }
    if (filters.tradeBlocs && filters.tradeBlocs.length > 0) {
      const set = new Set(filters.tradeBlocs);
      filtered = filtered.filter((x) => set.has(x.hub.tradeBloc));
    }
    if (filters.grades && filters.grades.length > 0) {
      const set = new Set(filters.grades);
      filtered = filtered.filter((x) => set.has(x.hub.grade));
    }
    if (filters.channelTiers && filters.channelTiers.length > 0) {
      const set = new Set(filters.channelTiers);
      filtered = filtered.filter((x) => set.has(x.hub.channelTier));
    }
    if (filters.sources && filters.sources.length > 0) {
      const set = new Set(filters.sources);
      filtered = filtered.filter((x) => x.hub.sources.some((s) => set.has(s)));
    }
    if (filters.statuses && filters.statuses.length > 0) {
      const set = new Set(filters.statuses);
      filtered = filtered.filter((x) => set.has(x.hub.status));
    }
    if (filters.hasVerifiedDmu !== undefined) {
      filtered = filtered.filter((x) =>
        filters.hasVerifiedDmu ? x.hub.verifiedDmuCount > 0 : x.hub.verifiedDmuCount === 0,
      );
    }
    if (filters.multiSourceOnly) {
      filtered = filtered.filter((x) => x.hub.multiSourceUpgraded);
    }
    if (batchDomainFilterSet) {
      filtered = filtered.filter((x) => batchDomainFilterSet.has(x.hub.rootDomain));
    }
    if (filters.tag) {
      const tagLow = filters.tag.trim().toLowerCase();
      filtered = filtered.filter((x) => x.hub.tags.some((t) => t.toLowerCase() === tagLow));
    }
    if (filters.minScore !== undefined) {
      filtered = filtered.filter((x) => x.hub.totalScore >= filters.minScore!);
    }
    if (filters.maxScore !== undefined) {
      filtered = filtered.filter((x) => x.hub.totalScore <= filters.maxScore!);
    }
    if (filters.query && filters.query.trim()) {
      const tokens = filters.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      filtered = filtered.filter((x) => tokens.every((tok) => x.searchBlob.includes(tok)));
    }

    const dir = filters.sortOrder === "asc" ? 1 : -1;
    filtered.sort((a, b) => {
      switch (filters.sortBy) {
        case "grade":
          return (GRADE_WEIGHT[a.hub.grade] - GRADE_WEIGHT[b.hub.grade]) * dir || (b.hub.totalScore - a.hub.totalScore);
        case "updatedAt":
          return a.hub.updatedAt.localeCompare(b.hub.updatedAt) * dir;
        case "dmuConfidence":
          return (a.hub.topDmuConfidence - b.hub.topDmuConfidence) * dir;
        case "companyName":
          return a.hub.companyName.localeCompare(b.hub.companyName) * dir;
        case "score":
        default:
          return (a.hub.totalScore - b.hub.totalScore) * dir || b.hub.updatedAt.localeCompare(a.hub.updatedAt);
      }
    });

    // Build 4-strip distribution aggregates over the full dataset (for chart drilldown) + filteredTotal
    const distribution = this.computeDistributionStats(
      enriched.map((x) => x.hub),
      filtered.length,
    );

    const start = (filters.page - 1) * filters.pageSize;
    const paged = filtered.slice(start, start + filters.pageSize).map((x) => x.hub);

    return {
      accounts: paged,
      total,
      filteredTotal: filtered.length,
      page: filters.page,
      pageSize: filters.pageSize,
      distribution,
    };
  }

  private computeDistributionStats(
    items: AccountHubEntry[],
    filteredTotal: number,
  ): AccountDistributionFull {
    const byCountry: Record<string, number> = {};
    const byTradeBloc: Record<string, number> = {};
    const byGrade: Record<AccountGrade, number> = { A: 0, B: 0, C: 0, D: 0 };
    const byChannelTier: Record<string, number> = {};
    const bySource: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    let multiSourceUpgradedCount = 0;
    let verifiedDmuAccountsCount = 0;
    let totalDmuContacts = 0;
    let autoSendDmuContacts = 0;

    for (const item of items) {
      byCountry[item.countryCode] = (byCountry[item.countryCode] ?? 0) + 1;
      byTradeBloc[item.tradeBloc] = (byTradeBloc[item.tradeBloc] ?? 0) + 1;
      byGrade[item.grade] += 1;
      byChannelTier[item.channelTier] = (byChannelTier[item.channelTier] ?? 0) + 1;
      byStatus[item.status] = (byStatus[item.status] ?? 0) + 1;
      for (const src of item.sources) {
        bySource[src] = (bySource[src] ?? 0) + 1;
      }
      if (item.multiSourceUpgraded) multiSourceUpgradedCount += 1;
      if (item.verifiedDmuCount > 0) verifiedDmuAccountsCount += 1;
      totalDmuContacts += item.dmuCount;
      autoSendDmuContacts += item.verifiedDmuCount;
    }

    return AccountDistributionFullSchema.parse({
      total: items.length,
      filteredTotal,
      byCountry,
      byTradeBloc,
      byGrade,
      byChannelTier,
      bySource,
      byStatus,
      multiSourceUpgradedCount,
      verifiedDmuAccountsCount,
      totalDmuContacts,
      autoSendDmuContacts,
    });
  }

  // ==================== 2. Single-Customer 360° Panoramic Archive ====================

  async getCompany360Archive(domainOrUrl: string): Promise<Company360Archive | null> {
    await this.runtime.ensureInitialized();
    const { rootDomain, dir } = this.resolveSafeCompanyDir(domainOrUrl);
    const base = await this.runtime.db.getCompany360(rootDomain);
    if (!base) return null;

    const [
      sourceBatches,
      expoNotes,
      watchlist,
      feedbackRules,
      persistedTimeline,
      fileEntries,
    ] = await Promise.all([
      this.collectSourceBatches(rootDomain),
      this.collectExpoNotes(rootDomain, dir),
      this.runtime.db.listWatchlist(),
      this.listFeedbackRulesForDomain(rootDomain),
      this.readPersistedTimeline(dir),
      this.buildFileEntries(dir),
    ]);

    const watchlistItem = watchlist.find((w) => w.rootDomain === rootDomain) ?? null;

    const contacts = base.dmuContacts.contacts;
    const autoSendCount = contacts.filter((c) => c.verification.gateDecision === "auto_send").length;
    const manualReviewCount = contacts.filter((c) => c.verification.gateDecision === "manual_review").length;
    const hardBlockedCount = contacts.filter((c) => c.verification.gateDecision === "hard_blocked").length;
    const sortedContacts = [...contacts].sort(
      (a, b) =>
        b.verification.confidenceScore - a.verification.confidenceScore || b.dmuScore - a.dmuScore,
    );
    const primaryDmu = sortedContacts[0];
    const dmuVerificationSummary = DmuVerificationSummarySchema.parse({
      total: contacts.length,
      autoSendCount,
      manualReviewCount,
      hardBlockedCount,
      topConfidence: primaryDmu?.verification.confidenceScore ?? 0,
      primaryDmuId: primaryDmu?.id,
      primaryDmuName: primaryDmu?.fullName,
      primaryDmuEmail: primaryDmu?.email,
    });

    const timeline = this.synthesizeUnifiedTimeline({
      rootDomain,
      profile: base.profile,
      sourceBatches,
      evidenceItems: base.evidence.items,
      contacts,
      expoNotes,
      radarSnapshots: base.radarSnapshots,
      sequence: base.sequence,
      messages: base.messages,
      feedbackRules,
      persistedTimeline,
    });

    const multiSourceUpgraded =
      base.profile.sources.length >= 2 ||
      sourceBatches.length >= 2 ||
      base.profile.tags.includes("multi-source-merged") ||
      timeline.some((t) => t.kind === "grade_upgraded" || t.kind === "domain_merged");

    return Company360ArchiveSchema.parse({
      profile: base.profile,
      multiSourceUpgraded,
      sourceCount: Math.max(base.profile.sources.length, sourceBatches.length),
      sourceBatches,
      dmuContacts: base.dmuContacts,
      dmuVerificationSummary,
      evidence: base.evidence,
      expoNotes,
      radar: {
        watched: Boolean(watchlistItem?.active),
        watchlistItem,
        snapshots: base.radarSnapshots,
      },
      sequence: base.sequence,
      messages: base.messages,
      traces: base.traces,
      feedbackRules,
      timeline,
      files: base.files,
      fileEntries,
    });
  }

  // ==================== 3. Native Company Folder File Reader ====================

  async readCompanyFile(
    domainOrUrl: string,
    relativePath: string,
  ): Promise<{
    path: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    encoding: "utf-8" | "base64";
    content: string;
  } | null> {
    await this.runtime.ensureInitialized();
    const { dir } = this.resolveSafeCompanyDir(domainOrUrl);
    const cleanRel = relativePath.replace(/^\/+/, "").trim();
    if (!cleanRel || cleanRel.includes("\0")) {
      throw new Error("Invalid file path");
    }

    const resolved = path.resolve(dir, cleanRel);
    if (!resolved.startsWith(`${dir}${path.sep}`)) {
      throw new Error("Path traversal blocked");
    }

    try {
      const stat = await fs.stat(resolved);
      if (!stat.isFile()) return null;
      const mimeType = inferMimeType(resolved);
      const isText = isPreviewableTextMime(mimeType);
      const buf = await fs.readFile(resolved);
      return {
        path: path.relative(dir, resolved),
        name: path.basename(resolved),
        mimeType,
        sizeBytes: stat.size,
        encoding: isText ? "utf-8" : "base64",
        content: isText ? buf.toString("utf8") : buf.toString("base64"),
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
      throw err;
    }
  }

  // ==================== 4. Account Mutation, Manual Grade Override & Notes ====================

  async updateAccount(
    domainOrUrl: string,
    rawPatch: AccountPatchRequest,
  ): Promise<AccountProfile | null> {
    await this.runtime.ensureInitialized();
    const patch = AccountPatchRequestSchema.parse(rawPatch);
    const { rootDomain, dir } = this.resolveSafeCompanyDir(domainOrUrl);

    return this.runtime.db.lock.run(`company:${rootDomain}`, async () => {
      const profilePath = path.join(dir, "profile.json");
      const existing = await readJsonFile(profilePath, AccountProfileSchema);
      if (!existing) return null;

      const now = new Date().toISOString();
      let nextTags = patch.tags ? [...patch.tags] : [...existing.tags];
      if (patch.addTags && patch.addTags.length > 0) {
        nextTags = Array.from(new Set([...nextTags, ...patch.addTags]));
      }
      if (patch.removeTags && patch.removeTags.length > 0) {
        const removeSet = new Set(patch.removeTags);
        nextTags = nextTags.filter((t) => !removeSet.has(t));
      }

      const updated = AccountProfileSchema.parse({
        ...existing,
        companyName: patch.companyName ?? existing.companyName,
        grade: patch.grade ?? existing.grade,
        status: patch.status ?? existing.status,
        channelTier: patch.channelTier ?? existing.channelTier,
        countryCode: patch.countryCode ?? existing.countryCode,
        tradeBloc: patch.tradeBloc ?? existing.tradeBloc,
        summary: patch.summary ?? existing.summary,
        icebreakerReason: patch.icebreakerReason ?? existing.icebreakerReason,
        tags: nextTags,
        updatedAt: now,
      });

      await atomicWriteJson(profilePath, updated);
      await this.runtime.db.rebuildIndex();

      if (patch.grade && patch.grade !== existing.grade) {
        await this.appendTimelineEvent(dir, {
          rootDomain,
          kind: "grade_overridden",
          title: `人工改级：${existing.grade} 级 → ${patch.grade} 级`,
          detail: patch.gradeOverrideReason || "业务员在客户资产库手动调整评级",
          actor: patch.actor,
          metadata: { previousGrade: existing.grade, newGrade: patch.grade },
        });
      }

      if (patch.status && patch.status !== existing.status) {
        await this.appendTimelineEvent(dir, {
          rootDomain,
          kind: "status_changed",
          title: `客户状态变更：${existing.status} → ${patch.status}`,
          detail: `操作人：${patch.actor}`,
          actor: patch.actor,
          metadata: { previousStatus: existing.status, newStatus: patch.status },
        });
      }

      this.runtime.eventBus.publish({
        type: "account.updated",
        topic: "companies",
        rootDomain,
        data: {
          companyName: updated.companyName,
          grade: updated.grade,
          status: updated.status,
          tags: updated.tags,
        },
      });

      return updated;
    });
  }

  async addCompanyNote(
    domainOrUrl: string,
    rawInput: AddCompanyNoteRequest,
  ): Promise<CompanyExpoNote | null> {
    await this.runtime.ensureInitialized();
    const input = AddCompanyNoteRequestSchema.parse(rawInput);
    const { rootDomain, dir } = this.resolveSafeCompanyDir(domainOrUrl);
    const existing = await this.runtime.db.getAccount(rootDomain);
    if (!existing) return null;

    const now = new Date().toISOString();
    const note = CompanyExpoNoteSchema.parse({
      id: `note_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
      rootDomain,
      expoName: input.expoName || (input.kind === "expo" ? "展会沟通备注" : "客户跟进备注"),
      expoDate: input.expoDate || now.slice(0, 10),
      boothNo: input.boothNo,
      contactName: input.contactName,
      contactTitle: input.contactTitle,
      note: input.note,
      voiceTranscript: input.voiceTranscript,
      author: input.author,
      createdAt: now,
    });

    const expoDir = path.join(dir, "expo");
    await ensureDir(expoDir);
    await atomicWriteJson(path.join(expoDir, `${note.id}.json`), note);

    await this.appendTimelineEvent(dir, {
      rootDomain,
      kind: input.kind === "expo" ? "expo_note_added" : "note_added",
      title: `${note.expoName}${note.boothNo ? ` · 展位 ${note.boothNo}` : ""}`,
      detail: note.note,
      actor: note.author,
      metadata: { noteId: note.id, boothNo: note.boothNo, contactName: note.contactName },
    });

    this.runtime.eventBus.publish({
      type: "account.updated",
      topic: "companies",
      rootDomain,
      data: { noteAdded: true, noteId: note.id, expoName: note.expoName },
    });

    return note;
  }

  // ==================== 5. One-Click "误杀 / 误放 / 人工改级" -> ICP Rule Feedback ====================

  async submitAccountFeedback(
    domainOrUrl: string,
    rawReq: AccountFeedbackOverrideRequest,
  ): Promise<{
    account: AccountProfile;
    previousGrade: AccountGrade;
    rule: UnifiedFeedbackRuleView;
    icpUpdated: boolean;
    ledgerSynced: boolean;
  } | null> {
    await this.runtime.ensureInitialized();
    const req = AccountFeedbackOverrideRequestSchema.parse(rawReq);
    const { rootDomain, dir } = this.resolveSafeCompanyDir(domainOrUrl);
    const existing = await this.runtime.db.getAccount(rootDomain);
    if (!existing) return null;

    const previousGrade = existing.grade;
    const now = new Date().toISOString();

    // Determine effective binary feedback type for ICP learning
    const effectiveFeedbackType: "false_positive" | "false_negative" =
      req.feedbackType === "grade_override"
        ? req.newGrade === "D" || (req.newGrade && GRADE_WEIGHT[req.newGrade] < GRADE_WEIGHT[previousGrade])
          ? "false_positive"
          : "false_negative"
        : req.feedbackType;

    // Synthesize concrete ICP rule patch (or use user-specified action/value)
    const synthesized = this.synthesizeRulePatch({
      feedbackType: effectiveFeedbackType,
      rootDomain,
      companyName: existing.companyName,
      userReason: req.userReason,
      evidenceSnippet: req.evidenceSnippet ?? existing.summary,
      explicitAction: req.proposedAction,
      explicitValue: req.proposedValue,
    });

    const ruleId = `fb_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const accepted = req.autoAccept;
    const ruleCategory = this.mapActionToSharedCategory(synthesized.action);

    // Dual-compatible rule record: satisfies BOTH @fta/s0-playbook AND @fta/shared FeedbackRuleSchema!
    const dualRuleRecord = {
      // @fta/s0-playbook fields
      id: ruleId,
      feedbackType: effectiveFeedbackType,
      domain: rootDomain,
      companyName: existing.companyName,
      userReason: req.userReason.trim(),
      evidenceSnippet: (req.evidenceSnippet ?? existing.summary ?? "").slice(0, 300),
      proposedAction: synthesized.action,
      proposedValue: synthesized.value,
      rationale: synthesized.rationale,
      status: accepted ? ("accepted" as const) : ("pending" as const),
      createdAt: now,
      appliedAt: accepted ? now : null,
      // @fta/shared (@fta/core + @fta/hunter-engine) fields
      rootDomain,
      userNote: req.userReason.trim(),
      proposedRule: synthesized.value,
      ruleCategory,
      accepted,
      acceptedAt: accepted ? now : undefined,
    };

    // Persist into data/icp/feedback-rules.json using unified { schemaVersion, rules, updatedAt } envelope
    await this.persistDualFeedbackRule(dualRuleRecord);

    // Apply immediately to data/icp/icp.json when autoAccept=true (syncing BOTH s0-playbook & shared sections)
    let icpUpdated = false;
    if (accepted) {
      await this.applyRuleToDualIcpFile(dualRuleRecord);
      icpUpdated = true;
    }

    // Apply account grade/status update directly (manual override is authoritative)
    const targetGrade: AccountGrade =
      req.newGrade ??
      (effectiveFeedbackType === "false_positive"
        ? "D"
        : existing.grade === "D"
          ? "B"
          : existing.grade === "C"
            ? "B"
            : existing.grade);

    const targetStatus: AccountProfile["status"] =
      req.newStatus ??
      (effectiveFeedbackType === "false_positive"
        ? "disqualified"
        : existing.status === "disqualified" || existing.status === "discovered"
          ? "qualified"
          : existing.status);

    const updatedAccount = await this.runtime.db.lock.run(`company:${rootDomain}`, async () => {
      const profilePath = path.join(dir, "profile.json");
      const current = (await readJsonFile(profilePath, AccountProfileSchema)) ?? existing;
      const nextTags = Array.from(
        new Set([
          ...current.tags.filter((t) => t !== "marked-false-positive" && t !== "marked-false-negative"),
          effectiveFeedbackType === "false_positive" ? "marked-false-positive" : "marked-false-negative",
        ]),
      );

      const next = AccountProfileSchema.parse({
        ...current,
        grade: targetGrade,
        status: targetStatus,
        disqualifyReason:
          effectiveFeedbackType === "false_positive" ? req.userReason.trim() : undefined,
        tags: nextTags,
        updatedAt: now,
      });

      await atomicWriteJson(profilePath, next);
      await this.runtime.db.rebuildIndex();
      return next;
    });

    // Sync scanned-domains.jsonl so future Hunter & CSV batches honor the human verdict immediately
    let ledgerSynced = false;
    if (req.syncScannedLedger) {
      const verdict: ScannedDomainVerdict =
        effectiveFeedbackType === "false_positive"
          ? /(同行|工厂|factory|manufacturer|foundry)/i.test(req.userReason)
            ? "peer_factory"
            : /(零售|b2c|shop|retail)/i.test(req.userReason)
              ? "b2c_shop"
              : /(黄页|目录|directory|association)/i.test(req.userReason)
                ? "directory_noise"
                : "out_of_scope"
          : "qualified_buyer";

      await this.runtime.cache.recordScannedDomain(
        rootDomain,
        verdict,
        `[人工纠偏 ${effectiveFeedbackType}] ${req.userReason.trim()}`,
        "manual_feedback",
      );
      ledgerSynced = true;
    }

    // Record timeline audit event
    await this.appendTimelineEvent(dir, {
      rootDomain,
      kind: "icp_feedback_submitted",
      title:
        effectiveFeedbackType === "false_positive"
          ? `人工标记「误放」并沉淀 ICP 淘汰规则（${previousGrade} → ${targetGrade}）`
          : `人工标记「误杀」并沉淀 ICP 召回规则（${previousGrade} → ${targetGrade}）`,
      detail: `理由：${req.userReason.trim()}；规则补丁：[${synthesized.action}] ${synthesized.value}（${
        accepted ? "已自动生效写入 ICP 规则库" : "待审核"
      }）`,
      actor: req.actor,
      metadata: {
        ruleId,
        feedbackType: req.feedbackType,
        previousGrade,
        newGrade: targetGrade,
        proposedAction: synthesized.action,
        proposedValue: synthesized.value,
        icpUpdated,
      },
    });

    this.runtime.eventBus.publish({
      type: "account.updated",
      topic: "companies",
      rootDomain,
      data: {
        companyName: updatedAccount.companyName,
        grade: updatedAccount.grade,
        status: updatedAccount.status,
        feedbackRuleId: ruleId,
        feedbackType: req.feedbackType,
        icpUpdated,
      },
    });

    const ruleView = UnifiedFeedbackRuleViewSchema.parse({
      id: ruleId,
      rootDomain,
      feedbackType: effectiveFeedbackType,
      userReason: req.userReason.trim(),
      proposedAction: synthesized.action,
      proposedValue: synthesized.value,
      ruleCategory,
      rationale: synthesized.rationale,
      status: accepted ? "accepted" : "pending",
      createdAt: now,
      appliedAt: accepted ? now : null,
    });

    return {
      account: updatedAccount,
      previousGrade,
      rule: ruleView,
      icpUpdated,
      ledgerSynced,
    };
  }

  // ==================== 6. Batch CRM Actions & Filtered Account Export ====================

  async executeBatchAction(rawReq: BatchAccountActionRequest): Promise<{
    action: BatchAccountActionRequest["action"];
    succeeded: string[];
    failed: Array<{ domain: string; reason: string }>;
  }> {
    await this.runtime.ensureInitialized();
    const req = BatchAccountActionRequestSchema.parse(rawReq);
    const succeeded: string[] = [];
    const failed: Array<{ domain: string; reason: string }> = [];

    for (const rawDomain of req.domains) {
      const rootDomain = normalizeRootDomain(rawDomain);
      if (!rootDomain) {
        failed.push({ domain: rawDomain, reason: "Invalid domain" });
        continue;
      }

      const account = await this.runtime.db.getAccount(rootDomain);
      if (!account) {
        failed.push({ domain: rootDomain, reason: "Account not found" });
        continue;
      }

      try {
        if (req.action === "add_to_radar") {
          const now = new Date().toISOString();
          await this.runtime.db.upsertWatchlistItem(
            RadarWatchlistItemSchema.parse({
              id: `wl_${rootDomain.replace(/[^a-z0-9]+/g, "_")}`,
              rootDomain,
              companyName: account.companyName,
              watchUrls: [account.websiteUrl],
              cadenceHours: req.radarCheckIntervalHours,
              active: true,
              createdAt: now,
              updatedAt: now,
            }),
          );
          const { dir } = this.resolveSafeCompanyDir(rootDomain);
          await this.appendTimelineEvent(dir, {
            rootDomain,
            kind: "radar_signal",
            title: `加入大客户监控雷达（${req.radarCategory === "competitor" ? "同行监控" : "核心大买家"}）`,
            detail: `巡检频率：每 ${req.radarCheckIntervalHours} 小时`,
            actor: req.actor,
          });
          succeeded.push(rootDomain);
        } else if (req.action === "add_tags") {
          await this.updateAccount(rootDomain, {
            addTags: req.tags ?? [],
            actor: req.actor,
          });
          succeeded.push(rootDomain);
        } else if (req.action === "remove_tags") {
          await this.updateAccount(rootDomain, {
            removeTags: req.tags ?? [],
            actor: req.actor,
          });
          succeeded.push(rootDomain);
        } else if (req.action === "update_status") {
          if (!req.status) {
            failed.push({ domain: rootDomain, reason: "Missing target status" });
            continue;
          }
          await this.updateAccount(rootDomain, {
            status: req.status,
            actor: req.actor,
          });
          succeeded.push(rootDomain);
        }
      } catch (err) {
        failed.push({
          domain: rootDomain,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return { action: req.action, succeeded, failed };
  }

  async exportAccounts(options: {
    filters?: Partial<AccountMultiFilter>;
    domains?: string[];
    format?: "xlsx" | "csv";
  }): Promise<{ buffer: Buffer; fileName: string; contentType: string; count: number }> {
    await this.runtime.ensureInitialized();
    const listRes = await this.listAccountsAdvanced({
      ...(options.filters ?? {}),
      page: 1,
      pageSize: 200,
    });

    let targets = listRes.accounts;
    if (options.domains && options.domains.length > 0) {
      const wanted = new Set(
        options.domains.map((d) => normalizeRootDomain(d)).filter((d): d is string => Boolean(d)),
      );
      targets = targets.filter((a) => wanted.has(a.rootDomain));
    }

    const rows = await Promise.all(
      targets.map(async (item) => {
        const dmuFile = await this.runtime.db.getDmuContacts(item.rootDomain);
        const bestDmu = [...dmuFile.contacts].sort(
          (a, b) =>
            b.verification.confidenceScore - a.verification.confidenceScore ||
            b.dmuScore - a.dmuScore,
        )[0];

        return [
          item.grade,
          item.totalScore,
          item.companyName,
          item.rootDomain,
          item.countryCode,
          item.tradeBloc,
          item.channelTier,
          item.status,
          item.sources.join(" + "),
          item.multiSourceUpgraded ? "多来源跃升" : "单一入口",
          bestDmu?.fullName ?? "",
          bestDmu?.title ?? "",
          bestDmu?.email ?? "",
          bestDmu?.verification.confidenceScore ?? "",
          bestDmu?.verification.gateDecision ?? "none",
          item.tags.join(", "),
          item.icebreakerReason,
          item.updatedAt,
        ];
      }),
    );

    const sheet: WorksheetInput = {
      name: "统一客户资产库",
      headers: [
        "评级",
        "总分",
        "公司名称",
        "规范主域",
        "国家",
        "贸易区",
        "渠道角色",
        "状态",
        "来源渠道",
        "合并状态",
        "主采购决策人(DMU)",
        "职位",
        "验活邮箱",
        "置信分",
        "发信闸门",
        "标签",
        "破冰切入句",
        "更新时间",
      ],
      rows,
    };

    const ts = new Date().toISOString().slice(0, 10);
    if (options.format === "csv") {
      return {
        buffer: buildCleanCsvBuffer(sheet),
        fileName: `customer-asset-hub-${ts}.csv`,
        contentType: "text/csv; charset=utf-8",
        count: rows.length,
      };
    }

    return {
      buffer: buildXlsxBuffer([sheet]),
      fileName: `customer-asset-hub-${ts}.xlsx`,
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      count: rows.length,
    };
  }

  // ==================== Internal Helpers ====================

  private async readCompanyBatchesFile(rootDomain: string): Promise<CompanySourceBatchRef[]> {
    const filePath = path.join(this.runtime.dataDir, "companies", rootDomain, "batches.json");
    const parsed = await readJsonFile(filePath, CompanyBatchesFileSchema);
    return parsed?.batches ?? [];
  }

  private async countExpoNoteFiles(rootDomain: string): Promise<number> {
    const expoDir = path.join(this.runtime.dataDir, "companies", rootDomain, "expo");
    if (!(await pathExists(expoDir))) return 0;
    const files = await fs.readdir(expoDir);
    return files.filter((f) => f.endsWith(".json")).length;
  }

  private async resolveDomainsForBatch(batchId: string): Promise<Set<string>> {
    const domains = new Set<string>();

    // Check CSV import batch
    const importPath = path.join(this.runtime.dataDir, "imports", `${batchId}.json`);
    const imp = await readJsonFile(importPath, CsvImportBatchSchema);
    if (imp) {
      for (const r of imp.records) {
        if (r.rootDomain) domains.add(r.rootDomain);
      }
      return domains;
    }

    // Check Expo batch
    const expo = await this.runtime.db.getExpoBatch(batchId);
    if (expo) {
      for (const card of expo.cards) {
        if (card.matchedRootDomain) domains.add(card.matchedRootDomain);
      }
      return domains;
    }

    // Check Hunter run
    const runStatePath = path.join(this.runtime.dataDir, "runs", batchId, "state.json");
    if (await pathExists(runStatePath)) {
      try {
        const raw = JSON.parse(await fs.readFile(runStatePath, "utf8")) as {
          qualifiedDomains?: string[];
          qualified?: Array<{ rootDomain?: string }>;
        };
        for (const d of raw.qualifiedDomains ?? []) domains.add(d);
        for (const q of raw.qualified ?? []) {
          if (q.rootDomain) domains.add(q.rootDomain);
        }
      } catch {
        // Ignore malformed run file
      }
    }

    return domains;
  }

  private async collectSourceBatches(rootDomain: string): Promise<CompanySourceBatchRef[]> {
    const map = new Map<string, CompanySourceBatchRef>();
    const addRef = (ref: CompanySourceBatchRef) => {
      const key = `${ref.batchType}:${ref.batchId}`;
      if (!map.has(key)) map.set(key, ref);
    };

    // 1. Direct provenance recorded inside data/companies/<domain>/batches.json
    const stored = await this.readCompanyBatchesFile(rootDomain);
    for (const ref of stored) addRef(ref);

    // 2. Scan data/imports/*.json
    const importsDir = path.join(this.runtime.dataDir, "imports");
    if (await pathExists(importsDir)) {
      const files = (await fs.readdir(importsDir)).filter((f) => f.endsWith(".json"));
      for (const f of files) {
        const batch = await readJsonFile(path.join(importsDir, f), CsvImportBatchSchema);
        if (!batch) continue;
        const matched = batch.records.find((r) => r.rootDomain === rootDomain);
        if (matched) {
          addRef(
            CompanySourceBatchRefSchema.parse({
              id: `imp_ref_${batch.id}`,
              source: "csv_revival",
              batchType: "csv_import",
              batchId: batch.id,
              batchLabel: `${batch.batchName} (${batch.fileName})`,
              importedAt: matched.processedAt ?? batch.createdAt,
              meta: {
                sourceKind: batch.sourceKind,
                disposition: matched.disposition,
                volumeSignal: matched.volumeSignal.summary,
                rawRowsCount: matched.rawRowNumbers.length,
              },
            }),
          );
        }
      }
    }

    // 3. Scan data/expo-batches/*.json
    const expoBatches = await this.runtime.db.listExpoBatches();
    for (const batch of expoBatches) {
      const matchedCards = batch.cards.filter((c) => c.matchedRootDomain === rootDomain);
      if (matchedCards.length > 0) {
        addRef(
          CompanySourceBatchRefSchema.parse({
            id: `expo_ref_${batch.id}`,
            source: batch.mode === "booth_qr_live" ? "expo_booth_qr" : "expo_batch_ocr",
            batchType: "expo_batch",
            batchId: batch.id,
            batchLabel: `${batch.expoName} (${batch.expoDate})`,
            importedAt: batch.createdAt,
            meta: {
              mode: batch.mode,
              location: batch.location,
              matchedCardsCount: matchedCards.length,
              upgradedGrade: matchedCards.some((c) => c.upgradedGrade),
            },
          }),
        );
      }
    }

    // 4. Scan data/runs/*/state.json (Hunter keyword runs)
    const runsDir = path.join(this.runtime.dataDir, "runs");
    if (await pathExists(runsDir)) {
      const dirs = await fs.readdir(runsDir, { withFileTypes: true });
      for (const d of dirs) {
        if (!d.isDirectory()) continue;
        const statePath = path.join(runsDir, d.name, "state.json");
        if (!(await pathExists(statePath))) continue;
        try {
          const raw = JSON.parse(await fs.readFile(statePath, "utf8")) as {
            runId?: string;
            config?: { category?: string; countryCode?: string };
            qualifiedDomains?: string[];
            createdAt?: string;
          };
          if (Array.isArray(raw.qualifiedDomains) && raw.qualifiedDomains.includes(rootDomain)) {
            addRef(
              CompanySourceBatchRefSchema.parse({
                id: `run_ref_${raw.runId ?? d.name}`,
                source: "keyword_search",
                batchType: "hunter_run",
                batchId: raw.runId ?? d.name,
                batchLabel: `全网雷达拓客 · ${raw.config?.category ?? "关键词任务"} (${raw.config?.countryCode ?? ""})`,
                importedAt: raw.createdAt ?? new Date().toISOString(),
                meta: {
                  category: raw.config?.category,
                  countryCode: raw.config?.countryCode,
                },
              }),
            );
          }
        } catch {
          // Ignore unreadable run state
        }
      }
    }

    return Array.from(map.values()).sort((a, b) => b.importedAt.localeCompare(a.importedAt));
  }

  private async collectExpoNotes(rootDomain: string, companyDir: string): Promise<CompanyExpoNote[]> {
    const notes: CompanyExpoNote[] = [];
    const seenIds = new Set<string>();

    // 1. Read all JSON records in data/companies/<domain>/expo/ (supports both our notes and D3.1 expo OCR artifacts)
    const expoDir = path.join(companyDir, "expo");
    if (await pathExists(expoDir)) {
      const files = (await fs.readdir(expoDir)).filter((f) => f.endsWith(".json"));
      for (const file of files) {
        try {
          const raw = JSON.parse(await fs.readFile(path.join(expoDir, file), "utf8")) as Record<
            string,
            unknown
          >;
          const parsedStrict = CompanyExpoNoteSchema.safeParse(raw);
          if (parsedStrict.success) {
            if (!seenIds.has(parsedStrict.data.id)) {
              seenIds.add(parsedStrict.data.id);
              notes.push(parsedStrict.data);
            }
            continue;
          }

          // Adaptive parser for D3.1 expo card records stored in expo/*.json
          const noteText =
            (typeof raw.note === "string" && raw.note) ||
            (typeof raw.boothNotes === "string" && raw.boothNotes) ||
            (typeof raw.voiceNoteTranscript === "string" && raw.voiceNoteTranscript) ||
            (typeof raw.summary === "string" && raw.summary) ||
            "";
          if (!noteText) continue;

          const id = (typeof raw.id === "string" && raw.id) || (typeof raw.cardId === "string" && raw.cardId) || file;
          if (seenIds.has(id)) continue;
          seenIds.add(id);

          notes.push(
            CompanyExpoNoteSchema.parse({
              id,
              rootDomain,
              batchId: typeof raw.batchId === "string" ? raw.batchId : undefined,
              expoName: typeof raw.expoName === "string" ? raw.expoName : "展会名片/展位记录",
              expoDate: typeof raw.expoDate === "string" ? raw.expoDate : undefined,
              boothNo: typeof raw.boothNo === "string" ? raw.boothNo : undefined,
              contactName:
                (typeof raw.contactName === "string" && raw.contactName) ||
                (typeof raw.extractedName === "string" && raw.extractedName) ||
                undefined,
              contactTitle:
                (typeof raw.contactTitle === "string" && raw.contactTitle) ||
                (typeof raw.extractedTitle === "string" && raw.extractedTitle) ||
                undefined,
              note: noteText,
              voiceTranscript:
                typeof raw.voiceNoteTranscript === "string" ? raw.voiceNoteTranscript : undefined,
              cardImagePath:
                (typeof raw.cardImagePath === "string" && raw.cardImagePath) ||
                (typeof raw.rawImagePath === "string" && raw.rawImagePath) ||
                undefined,
              customPdfPath:
                typeof raw.customPdfPath === "string" ? raw.customPdfPath : undefined,
              author: typeof raw.author === "string" ? raw.author : "expo_agent",
              createdAt:
                typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
            }),
          );
        } catch {
          // Skip non-JSON or malformed entries
        }
      }
    }

    // 2. Also surface matching cards from data/expo-batches/*.json
    const expoBatches = await this.runtime.db.listExpoBatches();
    for (const batch of expoBatches) {
      for (const card of batch.cards) {
        if (card.matchedRootDomain !== rootDomain) continue;
        const cardNoteId = `batch_card_${batch.id}_${card.id}`;
        if (seenIds.has(cardNoteId) || seenIds.has(card.id)) continue;
        seenIds.add(cardNoteId);
        const noteText =
          card.voiceNoteTranscript ||
          `展会名片采集：${card.extractedName ?? "联系人"}${card.extractedTitle ? ` (${card.extractedTitle})` : ""}${
            card.upgradedGrade ? " · 触发老客合并跃升" : ""
          }`;
        notes.push(
          CompanyExpoNoteSchema.parse({
            id: cardNoteId,
            rootDomain,
            batchId: batch.id,
            expoName: batch.expoName,
            expoDate: batch.expoDate,
            contactName: card.extractedName,
            contactTitle: card.extractedTitle,
            note: noteText,
            voiceTranscript: card.voiceNoteTranscript,
            cardImagePath: card.rawImagePath || undefined,
            customPdfPath: card.customPdfPath,
            author: "A4_expo",
            createdAt: batch.createdAt,
          }),
        );
      }
    }

    return notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private async readPersistedTimeline(companyDir: string): Promise<CompanyTimelineEvent[]> {
    return readJsonl(path.join(companyDir, "timeline.jsonl"), CompanyTimelineEventSchema);
  }

  private async appendTimelineEvent(
    companyDir: string,
    input: {
      rootDomain: string;
      kind: CompanyTimelineEvent["kind"];
      title: string;
      detail?: string;
      actor?: string;
      source?: AccountProfile["sources"][number];
      batchId?: string;
      metadata?: Record<string, unknown>;
    },
  ): Promise<CompanyTimelineEvent> {
    const ev = CompanyTimelineEventSchema.parse({
      id: `tl_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
      rootDomain: input.rootDomain,
      kind: input.kind,
      title: input.title,
      detail: input.detail ?? "",
      actor: input.actor ?? "system",
      source: input.source,
      batchId: input.batchId,
      metadata: input.metadata ?? {},
      timestamp: new Date().toISOString(),
    });
    await appendJsonl(path.join(companyDir, "timeline.jsonl"), ev);
    return ev;
  }

  private synthesizeUnifiedTimeline(params: {
    rootDomain: string;
    profile: AccountProfile;
    sourceBatches: CompanySourceBatchRef[];
    evidenceItems: Company360Archive["evidence"]["items"];
    contacts: Company360Archive["dmuContacts"]["contacts"];
    expoNotes: CompanyExpoNote[];
    radarSnapshots: Company360Archive["radar"]["snapshots"];
    sequence: Company360Archive["sequence"];
    messages: Company360Archive["messages"];
    feedbackRules: UnifiedFeedbackRuleView[];
    persistedTimeline: CompanyTimelineEvent[];
  }): CompanyTimelineEvent[] {
    const events: CompanyTimelineEvent[] = [...params.persistedTimeline];
    const hasBatchInPersisted = new Set(
      params.persistedTimeline.map((e) => e.batchId).filter((x): x is string => Boolean(x)),
    );
    const hasNoteIdInPersisted = new Set(
      params.persistedTimeline
        .map((e) => (typeof e.metadata.noteId === "string" ? e.metadata.noteId : ""))
        .filter(Boolean),
    );
    const hasRuleIdInPersisted = new Set(
      params.persistedTimeline
        .map((e) => (typeof e.metadata.ruleId === "string" ? e.metadata.ruleId : ""))
        .filter(Boolean),
    );

    // Account created baseline
    events.push(
      CompanyTimelineEventSchema.parse({
        id: `derived_created_${params.rootDomain}`,
        rootDomain: params.rootDomain,
        kind: "account_discovered",
        title: `建档入库：${params.profile.companyName} (${params.profile.grade} 级)`,
        detail: `来源：${params.profile.sources.join(" + ") || "manual"}；国家：${params.profile.countryCode}`,
        actor: "system",
        source: params.profile.sources[0],
        timestamp: params.profile.createdAt,
      }),
    );

    // Source batches not yet in persisted timeline
    for (const batch of params.sourceBatches) {
      if (hasBatchInPersisted.has(batch.batchId)) continue;
      events.push(
        CompanyTimelineEventSchema.parse({
          id: `derived_batch_${batch.batchId}`,
          rootDomain: params.rootDomain,
          kind: "batch_imported",
          title: `来源批次合流：${batch.batchLabel}`,
          detail: `入口类型：${batch.batchType}`,
          actor: batch.source,
          source: batch.source,
          batchId: batch.batchId,
          metadata: batch.meta,
          timestamp: batch.importedAt,
        }),
      );
    }

    // Evidence captured milestones (group top items)
    for (const ev of params.evidenceItems.slice(-8)) {
      events.push(
        CompanyTimelineEventSchema.parse({
          id: `derived_ev_${ev.id}`,
          rootDomain: params.rootDomain,
          kind: "evidence_captured",
          title: `捕获实证：${ev.title || ev.kind}`,
          detail: ev.excerpt.slice(0, 180),
          actor: ev.capturedByAgent,
          metadata: { evidenceId: ev.id, kind: ev.kind, sourceUrl: ev.sourceUrl },
          timestamp: ev.capturedAt,
        }),
      );
    }

    // DMU verification milestones
    for (const c of params.contacts) {
      events.push(
        CompanyTimelineEventSchema.parse({
          id: `derived_dmu_${c.id}`,
          rootDomain: params.rootDomain,
          kind: "dmu_verified",
          title: `采购决策人验活：${c.fullName}${c.title ? ` (${c.title})` : ""}`,
          detail: `${c.email ?? "无邮箱"} · 置信分 ${c.verification.confidenceScore} · 闸门 ${c.verification.gateDecision}`,
          actor: "A3_dmu",
          metadata: {
            contactId: c.id,
            confidenceScore: c.verification.confidenceScore,
            gateDecision: c.verification.gateDecision,
          },
          timestamp: c.verification.verifiedAt ?? c.updatedAt,
        }),
      );
    }

    // Expo notes not already persisted in timeline
    for (const note of params.expoNotes) {
      if (hasNoteIdInPersisted.has(note.id)) continue;
      events.push(
        CompanyTimelineEventSchema.parse({
          id: `derived_expo_${note.id}`,
          rootDomain: params.rootDomain,
          kind: "expo_note_added",
          title: `展会备注：${note.expoName}${note.boothNo ? ` · ${note.boothNo}` : ""}`,
          detail: note.note,
          actor: note.author,
          batchId: note.batchId,
          metadata: { noteId: note.id },
          timestamp: note.createdAt,
        }),
      );
    }

    // Radar snapshots
    for (const snap of params.radarSnapshots) {
      events.push(
        CompanyTimelineEventSchema.parse({
          id: `derived_radar_${snap.id}`,
          rootDomain: params.rootDomain,
          kind: "radar_signal",
          title: snap.diffSummary ? `雷达监测动态：${snap.diffSummary.slice(0, 80)}` : `雷达快照更新 (${snap.watchUrl})`,
          detail: [snap.signalType, snap.severity, snap.suggestedOutreachAngle].filter(Boolean).join(" · "),
          actor: "A5_radar",
          metadata: { snapshotId: snap.id, watchUrl: snap.watchUrl, signalType: snap.signalType, severity: snap.severity },
          timestamp: snap.capturedAt,
        }),
      );
    }

    // Outreach messages & circuit breaker
    for (const msg of params.messages) {
      events.push(
        CompanyTimelineEventSchema.parse({
          id: `derived_msg_${msg.id}`,
          rootDomain: params.rootDomain,
          kind: msg.direction === "inbound" ? "outreach_replied" : "outreach_sent",
          title:
            msg.direction === "inbound"
              ? `收到客户回信：${msg.subject || "(无主题)"}`
              : `发出触达消息 (${msg.channel})：${msg.subject || "(无主题)"}`,
          detail: msg.bodyText.slice(0, 160),
          actor: msg.direction === "inbound" ? "buyer" : "A6_outreach",
          metadata: { messageId: msg.id, channel: msg.channel, deliveryStatus: msg.deliveryStatus },
          timestamp: msg.sentOrReceivedAt,
        }),
      );
    }

    if (params.sequence?.circuitBrokenAt) {
      events.push(
        CompanyTimelineEventSchema.parse({
          id: `derived_cb_${params.sequence.id}`,
          rootDomain: params.rootDomain,
          kind: "outreach_circuit_broken",
          title: "IMAP 回信原子熔断触发，已取消所有后续跟进步",
          detail: `回信意图：${params.sequence.replyIntent ?? "unknown"}`,
          actor: "A6_circuit_breaker",
          metadata: { sequenceId: params.sequence.id },
          timestamp: params.sequence.circuitBrokenAt,
        }),
      );
    }

    // Feedback rules not already in persisted timeline
    for (const fb of params.feedbackRules) {
      if (hasRuleIdInPersisted.has(fb.id)) continue;
      events.push(
        CompanyTimelineEventSchema.parse({
          id: `derived_fb_${fb.id}`,
          rootDomain: params.rootDomain,
          kind: "icp_feedback_submitted",
          title: `ICP 纠偏规则 (${fb.feedbackType === "false_positive" ? "误放" : "误杀"})`,
          detail: `[${fb.proposedAction}] ${fb.proposedValue} — ${fb.userReason}`,
          actor: "sales",
          metadata: { ruleId: fb.id },
          timestamp: fb.createdAt,
        }),
      );
    }

    return events.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  }

  private async buildFileEntries(companyDir: string, currentDir = companyDir): Promise<CompanyFileEntry[]> {
    if (!(await pathExists(currentDir))) return [];
    const dirItems = await fs.readdir(currentDir, { withFileTypes: true });
    const out: CompanyFileEntry[] = [];

    for (const item of dirItems) {
      const full = path.join(currentDir, item.name);
      if (item.isDirectory()) {
        out.push(...(await this.buildFileEntries(companyDir, full)));
      } else {
        const stat = await fs.stat(full);
        const rel = path.relative(companyDir, full);
        const mimeType = inferMimeType(full);
        out.push(
          CompanyFileEntrySchema.parse({
            path: rel,
            name: item.name,
            category: classifyCompanyFileCategory(rel),
            sizeBytes: stat.size,
            updatedAt: stat.mtime.toISOString(),
            previewable: isPreviewableTextMime(mimeType),
            mimeType,
          }),
        );
      }
    }

    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  private async listFeedbackRulesForDomain(rootDomain: string): Promise<UnifiedFeedbackRuleView[]> {
    const filePath = path.join(this.runtime.dataDir, "icp", "feedback-rules.json");
    if (!(await pathExists(filePath))) return [];
    try {
      const raw = JSON.parse(await fs.readFile(filePath, "utf8")) as unknown;
      const list = Array.isArray(raw)
        ? raw
        : raw && typeof raw === "object" && Array.isArray((raw as { rules?: unknown[] }).rules)
          ? (raw as { rules: unknown[] }).rules
          : [];

      const out: UnifiedFeedbackRuleView[] = [];
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const r = item as Record<string, unknown>;
        const dom = normalizeRootDomain(
          String(r.rootDomain ?? r.domain ?? ""),
        );
        if (dom !== rootDomain) continue;

        const feedbackType = r.feedbackType === "false_negative" ? "false_negative" : "false_positive";
        const proposedAction =
          typeof r.proposedAction === "string"
            ? r.proposedAction
            : r.ruleCategory === "boost"
              ? "add_boost_signal"
              : r.ruleCategory === "dmu_title"
                ? "add_dmu_title"
                : r.ruleCategory === "exclude_keyword"
                  ? "add_exclusion_keyword"
                  : "blacklist_domain";
        const proposedValue = String(r.proposedValue ?? r.proposedRule ?? dom);
        const ruleCategory =
          r.ruleCategory === "knockout" ||
          r.ruleCategory === "boost" ||
          r.ruleCategory === "exclude_keyword" ||
          r.ruleCategory === "dmu_title"
            ? r.ruleCategory
            : this.mapActionToSharedCategory(proposedAction as FeedbackPatchAction);
        const status =
          r.status === "accepted" || r.status === "rejected" || r.status === "pending"
            ? r.status
            : r.accepted === true
              ? "accepted"
              : "pending";

        out.push(
          UnifiedFeedbackRuleViewSchema.parse({
            id: String(r.id ?? `fb_${dom}`),
            rootDomain: dom,
            feedbackType,
            userReason: String(r.userReason ?? r.userNote ?? ""),
            proposedAction,
            proposedValue,
            ruleCategory,
            rationale: String(r.rationale ?? r.userNote ?? ""),
            status,
            createdAt: String(r.createdAt ?? new Date().toISOString()),
            appliedAt:
              typeof r.appliedAt === "string"
                ? r.appliedAt
                : typeof r.acceptedAt === "string"
                  ? r.acceptedAt
                  : null,
          }),
        );
      }
      return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch {
      return [];
    }
  }

  private synthesizeRulePatch(input: {
    feedbackType: "false_positive" | "false_negative";
    rootDomain: string;
    companyName: string;
    userReason: string;
    evidenceSnippet?: string;
    explicitAction?: FeedbackPatchAction;
    explicitValue?: string;
  }): { action: FeedbackPatchAction; value: string; rationale: string } {
    if (input.explicitAction && input.explicitValue?.trim()) {
      return {
        action: input.explicitAction,
        value: input.explicitValue.trim(),
        rationale: `业务员手动指定 ICP 规则补丁（${input.rootDomain}）：${input.userReason.trim()}`,
      };
    }

    const combined = `${input.userReason} ${input.evidenceSnippet ?? ""}`;
    const quoted = combined.match(/["'「“]([^"'」”]{2,48})["'」”]/);

    if (input.feedbackType === "false_positive") {
      if (quoted?.[1]) {
        return {
          action: "add_exclusion_keyword",
          value: quoted[1].trim(),
          rationale: `根据客户库「误放」纠偏（${input.rootDomain}），将特征词 "${quoted[1].trim()}" 写入排除词库，后续自动淘汰同类非买家。`,
        };
      }
      const noiseToken = combined.match(
        /(sanit[aä]r|badarmaturen|foundry|factory|manufacturer|freight\s+forwarder|logistics|retail\s+shop|dropshipping|directory|trading\s+company)/i,
      )?.[1];
      if (noiseToken) {
        return {
          action: "add_exclusion_keyword",
          value: noiseToken.toLowerCase(),
          rationale: `识别误放实体属于非目标噪音（${noiseToken}），自动补充至 ICP 排除词库。`,
        };
      }
      return {
        action: "blacklist_domain",
        value: input.rootDomain,
        rationale: `将误放域名 ${input.rootDomain}（${input.companyName}）写入 ICP 硬淘汰规则并封禁复发。`,
      };
    }

    // false_negative: wrongly killed genuine buyer
    if (
      /(dmu|头衔|职位|岗位|title|role|einkaufsleiter|head\s+of\s+procurement|purchasing\s+director|category\s+manager|vp\s+supply\s+chain)/i.test(
        combined,
      ) &&
      quoted?.[1]
    ) {
      return {
        action: "add_dmu_title",
        value: quoted[1].trim(),
        rationale: `根据「误杀」纠偏（${input.rootDomain}），将真买家采购决策人头衔 "${quoted[1].trim()}" 加入 DMU 目标角色池。`,
      };
    }
    if (quoted?.[1]) {
      return {
        action: "add_boost_signal",
        value: quoted[1].trim(),
        rationale: `根据「误杀」纠偏（${input.rootDomain}），将正向信号 "${quoted[1].trim()}" 纳入 ICP 软加分规则。`,
      };
    }
    const cleanToken = input.userReason
      .replace(/[^\w\u4e00-\u9fa5\s-]/g, " ")
      .trim()
      .slice(0, 36);
    return {
      action: "add_boost_signal",
      value: cleanToken || input.rootDomain,
      rationale: `根据「误杀」纠偏（${input.rootDomain}），沉淀真买家特征 "${cleanToken || input.rootDomain}" 至 ICP 加分与召回规则库。`,
    };
  }

  private mapActionToSharedCategory(action: FeedbackPatchAction): SharedRuleCategory {
    switch (action) {
      case "add_exclusion_keyword":
        return "exclude_keyword";
      case "add_boost_signal":
      case "add_positive_keyword":
      case "remove_exclusion_keyword":
        return "boost";
      case "add_dmu_title":
        return "dmu_title";
      case "blacklist_domain":
      default:
        return "knockout";
    }
  }

  private async persistDualFeedbackRule(dualRule: Record<string, unknown>): Promise<void> {
    const filePath = path.join(this.runtime.dataDir, "icp", "feedback-rules.json");
    await this.runtime.db.lock.run("global:icp-feedback", async () => {
      let existingRules: Record<string, unknown>[] = [];
      if (await pathExists(filePath)) {
        try {
          const raw = JSON.parse(await fs.readFile(filePath, "utf8")) as unknown;
          const list = Array.isArray(raw)
            ? raw
            : raw && typeof raw === "object" && Array.isArray((raw as { rules?: unknown[] }).rules)
              ? (raw as { rules: unknown[] }).rules
              : [];
          existingRules = list.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"));
        } catch {
          existingRules = [];
        }
      }

      // Normalize any legacy single-schema entries so BOTH FileWorkspaceDb & S0FileStore can read every rule
      const normalizedExisting = existingRules.map((r) => {
        const dom = String(r.rootDomain ?? r.domain ?? "unknown.com");
        const reason = String(r.userReason ?? r.userNote ?? "feedback");
        const val = String(r.proposedValue ?? r.proposedRule ?? dom);
        const accepted = r.accepted === true || r.status === "accepted";
        const status =
          r.status === "accepted" || r.status === "rejected" || r.status === "pending"
            ? r.status
            : accepted
              ? "accepted"
              : "pending";
        const action =
          typeof r.proposedAction === "string"
            ? r.proposedAction
            : r.ruleCategory === "boost"
              ? "add_boost_signal"
              : r.ruleCategory === "dmu_title"
                ? "add_dmu_title"
                : r.ruleCategory === "exclude_keyword"
                  ? "add_exclusion_keyword"
                  : "blacklist_domain";
        const ruleCategory =
          typeof r.ruleCategory === "string"
            ? r.ruleCategory
            : this.mapActionToSharedCategory(action as FeedbackPatchAction);
        const createdAt = String(r.createdAt ?? new Date().toISOString());

        return {
          ...r,
          id: String(r.id ?? `fb_${crypto.randomBytes(4).toString("hex")}`),
          feedbackType: r.feedbackType === "false_negative" ? "false_negative" : "false_positive",
          domain: dom,
          rootDomain: dom,
          companyName: String(r.companyName ?? ""),
          userReason: reason,
          userNote: reason,
          evidenceSnippet: String(r.evidenceSnippet ?? ""),
          proposedAction: action,
          proposedValue: val,
          proposedRule: val,
          ruleCategory,
          rationale: String(r.rationale ?? reason),
          status,
          accepted,
          createdAt,
          appliedAt: r.appliedAt ?? r.acceptedAt ?? (accepted ? createdAt : null),
          acceptedAt: accepted ? String(r.acceptedAt ?? r.appliedAt ?? createdAt) : undefined,
        };
      });

      const envelope = {
        schemaVersion: 1,
        rules: [dualRule, ...normalizedExisting],
        updatedAt: new Date().toISOString(),
      };
      await atomicWriteJson(filePath, envelope);
    });
  }

  private async applyRuleToDualIcpFile(rule: {
    id: string;
    rootDomain: string;
    proposedAction: FeedbackPatchAction;
    proposedValue: string;
  }): Promise<void> {
    const icpPath = path.join(this.runtime.dataDir, "icp", "icp.json");
    const val = rule.proposedValue.trim();
    if (!val) return;

    await this.runtime.db.lock.run("global:icp", async () => {
      // 1. Load & update @fta/s0-playbook ICP profile (preserves all 8-dim S0 fields)
      const s0Icp = await this.s0Store.getIcpProfile();
      // 2. Load @fta/shared ICP profile fields if already present
      const sharedIcp = await this.runtime.db.getIcpProfile();

      switch (rule.proposedAction) {
        case "add_exclusion_keyword":
          if (!s0Icp.channelTier.competitorExclusionKeywords.some((k) => k.toLowerCase() === val.toLowerCase())) {
            s0Icp.channelTier.competitorExclusionKeywords.push(val);
          }
          if (!sharedIcp.scoringAndRules.excludeKeywords.some((k) => k.toLowerCase() === val.toLowerCase())) {
            sharedIcp.scoringAndRules.excludeKeywords.push(val);
          }
          if (!sharedIcp.scoringAndRules.knockoutRules.some((k) => k.toLowerCase().includes(val.toLowerCase()))) {
            sharedIcp.scoringAndRules.knockoutRules.push(`Exclude keyword from CRM feedback: ${val}`);
          }
          break;

        case "remove_exclusion_keyword":
          s0Icp.channelTier.competitorExclusionKeywords =
            s0Icp.channelTier.competitorExclusionKeywords.filter((k) => k.toLowerCase() !== val.toLowerCase());
          sharedIcp.scoringAndRules.excludeKeywords =
            sharedIcp.scoringAndRules.excludeKeywords.filter((k) => k.toLowerCase() !== val.toLowerCase());
          break;

        case "add_positive_keyword":
          if (!s0Icp.channelTier.positiveBuyerKeywords.some((k) => k.toLowerCase() === val.toLowerCase())) {
            s0Icp.channelTier.positiveBuyerKeywords.push(val);
          }
          if (!sharedIcp.scoringAndRules.boostRules.some((k) => k.toLowerCase().includes(val.toLowerCase()))) {
            sharedIcp.scoringAndRules.boostRules.push(`Positive buyer cue: ${val}`);
          }
          break;

        case "add_boost_signal":
          if (!s0Icp.scoring.boostRules.some((b) => b.signal.toLowerCase() === val.toLowerCase())) {
            s0Icp.scoring.boostRules.push({
              id: `boost_${rule.id}`,
              label: `客户库纠偏加分信号: ${val}`,
              signal: val,
              points: 8,
              enabled: true,
              source: "feedback_patch",
            });
          }
          if (!sharedIcp.scoringAndRules.boostRules.some((k) => k.toLowerCase().includes(val.toLowerCase()))) {
            sharedIcp.scoringAndRules.boostRules.push(val);
          }
          break;

        case "add_dmu_title":
          if (!s0Icp.dmuAndSignals.targetDmuRoles.some((r) => r.titleEn.toLowerCase() === val.toLowerCase())) {
            s0Icp.dmuAndSignals.targetDmuRoles.push({
              titleEn: val,
              department: "Procurement / Sourcing",
              priorityWeight: 88,
              localizedTitles: {},
              outreachAngle: `Added from CRM feedback on ${rule.rootDomain}`,
            });
          }
          if (!sharedIcp.dmuAndSignals.targetDmuTitles.some((t) => t.toLowerCase() === val.toLowerCase())) {
            sharedIcp.dmuAndSignals.targetDmuTitles.push(val);
          }
          break;

        case "blacklist_domain":
          if (!s0Icp.scoring.knockoutRules.some((k) => k.pattern.toLowerCase() === val.toLowerCase())) {
            s0Icp.scoring.knockoutRules.push({
              id: `ko_${rule.id}`,
              type: "excluded_domain",
              label: `客户库误放域名黑名单: ${val}`,
              pattern: val,
              enabled: true,
              source: "feedback_patch",
            });
          }
          if (!sharedIcp.scoringAndRules.knockoutRules.some((k) => k.toLowerCase().includes(val.toLowerCase()))) {
            sharedIcp.scoringAndRules.knockoutRules.push(`Blacklisted domain: ${val}`);
          }
          break;
      }

      s0Icp.multiLangSearchQueries = generateMultiLangQueries(s0Icp);
      const now = new Date().toISOString();

      // Merge both representations into one clean JSON object so BOTH S0PlaybookService AND FileWorkspaceDb read their full updated schema!
      const mergedIcp = {
        ...sharedIcp,
        ...s0Icp,
        scoringAndRules: sharedIcp.scoringAndRules,
        dmuAndSignals: {
          ...sharedIcp.dmuAndSignals,
          ...s0Icp.dmuAndSignals,
          targetDmuTitles: sharedIcp.dmuAndSignals.targetDmuTitles,
        },
        updatedAt: now,
      };
      await atomicWriteJson(icpPath, mergedIcp);
    });
  }
}

function classifyCompanyFileCategory(relPath: string): CompanyFileEntry["category"] {
  const norm = relPath.replace(/\\/g, "/");
  if (norm === "profile.json") return "profile";
  if (norm === "dmu-contacts.json") return "contacts";
  if (norm === "evidence.json") return "evidence";
  if (norm.startsWith("pages/")) return "page_markdown";
  if (norm.startsWith("expo/")) return "expo";
  if (norm.startsWith("radar-snapshots/")) return "radar";
  if (norm.startsWith("outreach/")) return "outreach";
  if (norm.startsWith("agent-traces/")) return "trace";
  return "other";
}

function inferMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".json":
      return "application/json; charset=utf-8";
    case ".jsonl":
      return "application/x-ndjson; charset=utf-8";
    case ".md":
      return "text/markdown; charset=utf-8";
    case ".txt":
    case ".csv":
      return "text/plain; charset=utf-8";
    case ".pdf":
      return "application/pdf";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    default:
      return "application/octet-stream";
  }
}

function isPreviewableTextMime(mime: string): boolean {
  return (
    mime.startsWith("text/") ||
    mime.startsWith("application/json") ||
    mime.startsWith("application/x-ndjson")
  );
}
