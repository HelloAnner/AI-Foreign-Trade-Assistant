import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  HunterRunConfigSchema,
  mergeGradeMonotonic,
  normalizeRootDomain,
  type AccountGrade,
  type AccountProfile,
  type ScannedDomainVerdict,
  type TradeBloc,
} from "@fta/shared";
import {
  AsyncKeyLock,
  atomicWriteJson,
  appendJsonl,
  ensureDir,
  pathExists,
  readJsonFile,
  type FtaRuntime,
} from "@fta/core";
import {
  AsyncSemaphore,
  LayeredSiteFetcher,
  computeWeightedBuyerScore,
  expandMultilingualQueryPack,
  resolveHunterLlmEndpoint,
  runStage1FastFilter,
  runStage2DeepJudge,
  type CustomLlmCompleter,
  type QualificationContext,
  type SiteCrawlResult,
} from "@fta/hunter-engine";
import { ContactScoreEngine, EmailVerifierService } from "@fta/contact-score";
import {
  ColumnMappingEntrySchema,
  CompanyBatchesFileSchema,
  CompanySourceBatchRefSchema,
  CompanyTimelineEventSchema,
  CsvImportBatchSchema,
  CsvImportBatchSummarySchema,
  CsvImportCompanyRecordSchema,
  CustomsVolumeSignalSchema,
  ImportPreviewResultSchema,
  type ColumnMappingEntry,
  type CompanySourceBatchRef,
  type CompanyTimelineEvent,
  type CsvCanonicalField,
  type CsvImportBatch,
  type CsvImportBatchSummary,
  type CsvImportCompanyRecord,
  type CsvImportSourceKind,
  type CustomsVolumeSignal,
  type ImportPreviewResult,
} from "./schemas.js";
import {
  buildCleanCsvBuffer,
  buildXlsxBuffer,
  parseTabularBuffer,
  type WorksheetInput,
} from "./encoding-parser.js";
import { inferColumnMappings, resolveRowRootDomain } from "./column-mapper.js";

const COUNTRY_NAME_TO_ISO: Record<string, string> = {
  germany: "DE",
  deutschland: "DE",
  德国: "DE",
  austria: "AT",
  österreich: "AT",
  奥地利: "AT",
  switzerland: "CH",
  schweiz: "CH",
  瑞士: "CH",
  "united kingdom": "UK",
  uk: "UK",
  gb: "UK",
  britain: "UK",
  英国: "UK",
  france: "FR",
  法国: "FR",
  netherlands: "NL",
  holland: "NL",
  荷兰: "NL",
  italy: "IT",
  italia: "IT",
  意大利: "IT",
  spain: "ES",
  españa: "ES",
  西班牙: "ES",
  sweden: "SE",
  瑞典: "SE",
  poland: "PL",
  波兰: "PL",
  belgium: "BE",
  比利时: "BE",
  "united states": "US",
  usa: "US",
  美国: "US",
  canada: "CA",
  加拿大: "CA",
  mexico: "MX",
  墨西哥: "MX",
  uae: "AE",
  "united arab emirates": "AE",
  阿联酋: "AE",
  "saudi arabia": "SA",
  沙特: "SA",
  australia: "AU",
  澳大利亚: "AU",
  japan: "JP",
  日本: "JP",
  singapore: "SG",
  新加坡: "SG",
  brazil: "BR",
  巴西: "BR",
  china: "CN",
  中国: "CN",
};

export function normalizeCountryCode(raw?: string, fallback = "UN"): string {
  const clean = (raw ?? "").trim();
  if (!clean) return fallback;
  if (/^[A-Za-z]{2}$/.test(clean)) {
    const upper = clean.toUpperCase();
    return upper === "GB" ? "UK" : upper;
  }
  const byName = COUNTRY_NAME_TO_ISO[clean.toLowerCase()];
  if (byName) return byName;
  const isoMatch = clean.match(/\b([A-Z]{2})\b/);
  if (isoMatch?.[1]) return isoMatch[1] === "GB" ? "UK" : isoMatch[1];
  return fallback;
}

export function inferTradeBloc(countryCode: string): TradeBloc {
  const cc = countryCode.toUpperCase();
  if (["DE", "AT", "CH"].includes(cc)) return "DACH";
  if (["UK", "GB"].includes(cc)) return "UK";
  if (["US", "CA", "MX"].includes(cc)) return "USMCA";
  if (["AE", "SA", "QA", "KW", "OM", "BH"].includes(cc)) return "GCC";
  if (["SG", "MY", "TH", "VN", "ID", "PH"].includes(cc)) return "ASEAN";
  if (["BR", "CL", "CO", "AR", "PE"].includes(cc)) return "LATAM";
  if (["FR", "IT", "ES", "NL", "BE", "SE", "PL", "CZ", "DK", "FI", "IE", "PT", "LU", "NO"].includes(cc)) {
    return "EU-27";
  }
  return "OTHER";
}

function parseNumberLoose(raw?: string): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[^0-9.-]/g, "");
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export interface CsvRevivalAdapters {
  siteFetcher?: (domain: string, countryCode: string, signal?: AbortSignal) => Promise<SiteCrawlResult>;
  llmCompleter?: CustomLlmCompleter;
  emailVerifier?: EmailVerifierService;
  skipLiveDnsCheck?: boolean;
  concurrency?: number;
}

export interface StartImportBatchInput {
  buffer: Buffer;
  fileName: string;
  batchName?: string;
  preferredSheet?: string;
  sourceKind?: CsvImportSourceKind;
  columnMapping?: Record<string, CsvCanonicalField> | ColumnMappingEntry[];
  category?: string;
  targetCountries?: string[];
  verifyDmu?: boolean;
  useLlmMapping?: boolean;
  useLlmJudge?: boolean;
  runSync?: boolean;
}

/**
 * Entry ③ · Customs Data / Google Maps CSV & Excel Dead-List Revival Engine (PDF #3 §2.2)
 * - Auto-repairs dirty encodings (GBK/GB18030, UTF-8-BOM, UTF-16) & parses CSV/TSV/XLSX
 * - Smart column mapping over first 5 rows (heuristic + optional fast LLM)
 * - Aggregates multi-shipment BoL rows by normalized rootDomain with volumeSignal scoring
 * - Step 0 millisecond lookup against data/cache/scanned-domains.jsonl ($0 skip for known dead/peer)
 * - Async bounded-concurrency revival via A2 qualifier + A3 DMU email verification
 * - Monotonic merge into unified data/companies/<rootDomain>/ asset library + 3-sheet clean XLSX export
 */
export class CsvRevivalEngine {
  private readonly lock = new AsyncKeyLock();
  private readonly activeBatches = new Map<
    string,
    { controller: AbortController; promise: Promise<CsvImportBatch> }
  >();
  private readonly defaultFetcher: LayeredSiteFetcher;
  private readonly contactScoreEngine: ContactScoreEngine;
  private readonly emailVerifier: EmailVerifierService;

  constructor(
    readonly runtime: FtaRuntime,
    private readonly adapters: CsvRevivalAdapters = {},
  ) {
    this.defaultFetcher = new LayeredSiteFetcher({
      routingMode: "free_oss_first",
      cache: runtime.cache,
      db: runtime.db,
      providers: runtime.providers,
    });
    const stubDnsResolver = adapters.skipLiveDnsCheck
      ? async () => ({
          mxOk: true,
          mxHosts: ["mx.offline-stub.local"],
          hasSpf: true,
          hasDmarc: true,
        })
      : undefined;
    this.emailVerifier =
      adapters.emailVerifier ??
      new EmailVerifierService({
        cache: runtime.cache,
        dnsResolver: stubDnsResolver,
      });
    this.contactScoreEngine = new ContactScoreEngine({
      dataDir: runtime.dataDir,
      db: runtime.db,
      cache: runtime.cache,
      eventBus: runtime.eventBus,
      providerService: runtime.providers,
      verifier: this.emailVerifier,
    });
  }

  private get importsDir(): string {
    return path.join(this.runtime.dataDir, "imports");
  }

  private batchPath(batchId: string): string {
    return path.join(this.importsDir, `${batchId}.json`);
  }

  // ==================== Step 1: Preview & Smart Column Mapping ====================

  async previewImport(input: {
    buffer: Buffer;
    fileName: string;
    preferredSheet?: string;
    useLlmMapping?: boolean;
  }): Promise<ImportPreviewResult> {
    await this.runtime.ensureInitialized();
    const parsed = parseTabularBuffer(input.buffer, input.fileName, input.preferredSheet);
    const { mappings, sourceKind } = await inferColumnMappings({
      headers: parsed.headers,
      sampleRows: parsed.rows.slice(0, 5),
      providers: this.runtime.providers,
      useLlm: input.useLlmMapping ?? false,
      llmCompleter: this.adapters.llmCompleter,
    });

    const mappingMap = this.toFieldColumnMap(mappings);
    const uniqueDomains = new Set<string>();
    let rowsWithDomain = 0;
    let rowsWithoutDomain = 0;

    for (const row of parsed.rows) {
      const websiteVal = mappingMap.website ? row[mappingMap.website] : undefined;
      const emailVal = mappingMap.email ? row[mappingMap.email] : undefined;
      const resolved = resolveRowRootDomain(websiteVal, emailVal);
      if (resolved.rootDomain) {
        rowsWithDomain += 1;
        uniqueDomains.add(resolved.rootDomain);
      } else {
        rowsWithoutDomain += 1;
      }
    }

    const warnings: string[] = [];
    if (parsed.rows.length === 0) {
      warnings.push("文件未解析出有效数据行，请检查表头或工作表选择。");
    }
    if (!mappingMap.website && !mappingMap.email) {
      warnings.push("未自动识别到官网或企业邮箱列，请在确认映射弹窗中手动指定域名来源列。");
    }
    if (rowsWithoutDomain > 0 && parsed.rows.length > 0) {
      warnings.push(`有 ${rowsWithoutDomain} 行缺少有效官网/企业邮域（将标记为待补全域名）。`);
    }
    if (parsed.detectedEncoding === "gb18030" || parsed.detectedEncoding === "windows-1252") {
      warnings.push(`已自动修复源表 ${parsed.detectedEncoding.toUpperCase()} 编码为 UTF-8，无乱码。`);
    }

    return ImportPreviewResultSchema.parse({
      fileName: input.fileName,
      fileFormat: parsed.fileFormat,
      detectedEncoding: parsed.detectedEncoding,
      detectedDelimiter: parsed.detectedDelimiter,
      detectedSourceKind: sourceKind,
      sheetNames: parsed.sheetNames,
      selectedSheet: parsed.selectedSheet,
      headers: parsed.headers,
      totalRows: parsed.rows.length,
      sampleRows: parsed.rows.slice(0, 5),
      mappings,
      estimatedUniqueDomains: uniqueDomains.size,
      estimatedDuplicateRows: Math.max(0, rowsWithDomain - uniqueDomains.size),
      rowsWithoutDomain,
      warnings,
    });
  }

  // ==================== Step 2: Create & Run Async Revival Batch ====================

  async startImportBatch(input: StartImportBatchInput): Promise<CsvImportBatch> {
    await this.runtime.ensureInitialized();
    await ensureDir(this.importsDir);

    const parsed = parseTabularBuffer(input.buffer, input.fileName, input.preferredSheet);
    if (parsed.rows.length === 0) {
      throw new Error("Uploaded CSV/Excel file contains no data rows.");
    }

    const inferred = await inferColumnMappings({
      headers: parsed.headers,
      sampleRows: parsed.rows.slice(0, 5),
      providers: this.runtime.providers,
      useLlm: input.useLlmMapping ?? false,
      llmCompleter: this.adapters.llmCompleter,
    });

    const finalMappings = this.applyUserMappingOverrides(inferred.mappings, input.columnMapping);
    const sourceKind = input.sourceKind ?? inferred.sourceKind;
    const aggregated = this.aggregateRowsByDomain(parsed.rows, finalMappings, sourceKind);

    const batchId = `imp_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const now = new Date().toISOString();
    const icp = await this.runtime.db.getIcpProfile();
    const defaultCategory =
      input.category?.trim() ||
      (await this.runtime.db.getCompanyProfile()).categoriesAndProcess.coreCategories[0] ||
      "industrial products";
    const targetCountries =
      input.targetCountries && input.targetCountries.length > 0
        ? input.targetCountries.map((c) => normalizeCountryCode(c, c.toUpperCase()))
        : icp.geoAndBlocs.targetCountries;

    const initialBatch = CsvImportBatchSchema.parse({
      id: batchId,
      batchName:
        input.batchName?.trim() ||
        `${path.basename(input.fileName, path.extname(input.fileName))} (${sourceKind})`,
      fileName: input.fileName,
      fileFormat: parsed.fileFormat,
      detectedEncoding: parsed.detectedEncoding,
      sourceKind,
      category: defaultCategory,
      targetCountries,
      verifyDmu: input.verifyDmu ?? true,
      status: "queued",
      progress: 0,
      mappings: finalMappings,
      stats: {
        rawRows: parsed.rows.length,
        aggregatedCompanies: aggregated.length,
        duplicateRowsCollapsed: Math.max(0, parsed.rows.length - aggregated.length),
      },
      records: aggregated,
      createdAt: now,
      updatedAt: now,
    });

    await this.saveBatch(initialBatch);

    this.runtime.eventBus.publish({
      type: "task.queued",
      topic: "imports",
      taskId: batchId,
      data: {
        batchId,
        batchName: initialBatch.batchName,
        rawRows: initialBatch.stats.rawRows,
        aggregatedCompanies: initialBatch.stats.aggregatedCompanies,
        duplicateRowsCollapsed: initialBatch.stats.duplicateRowsCollapsed,
      },
    });

    const controller = new AbortController();
    const promise = this.executeBatchInternal(batchId, controller.signal, input.useLlmJudge ?? false).finally(
      () => {
        this.activeBatches.delete(batchId);
      },
    );
    this.activeBatches.set(batchId, { controller, promise });

    if (input.runSync) {
      return promise;
    }

    return initialBatch;
  }

  async waitForBatch(batchId: string): Promise<CsvImportBatch | null> {
    const active = this.activeBatches.get(batchId);
    if (active) {
      return active.promise;
    }
    return this.getBatch(batchId);
  }

  async cancelBatch(batchId: string): Promise<CsvImportBatch | null> {
    const active = this.activeBatches.get(batchId);
    if (active) {
      active.controller.abort();
    }
    const batch = await this.getBatch(batchId);
    if (!batch) return null;
    if (batch.status === "queued" || batch.status === "running") {
      batch.status = "cancelled";
      batch.completedAt = new Date().toISOString();
      batch.updatedAt = batch.completedAt;
      await this.saveBatch(batch);
      this.runtime.eventBus.publish({
        type: "task.cancelled",
        topic: "imports",
        taskId: batchId,
        data: { batchId },
      });
    }
    return batch;
  }

  async getBatch(batchId: string): Promise<CsvImportBatch | null> {
    const safeId = batchId.replace(/[^a-zA-Z0-9_-]/g, "");
    return readJsonFile(this.batchPath(safeId), CsvImportBatchSchema);
  }

  async listBatches(): Promise<CsvImportBatchSummary[]> {
    if (!(await pathExists(this.importsDir))) return [];
    const files = (await fs.readdir(this.importsDir)).filter((f) => f.endsWith(".json"));
    const batches = await Promise.all(
      files.map((f) => readJsonFile(path.join(this.importsDir, f), CsvImportBatchSchema)),
    );
    return batches
      .filter((b): b is CsvImportBatch => b !== null)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((b) => {
        const { records: _omit, ...summary } = b;
        return CsvImportBatchSummarySchema.parse(summary);
      });
  }

  // ==================== Step 3: Clean Excel / CSV Export ====================

  async exportBatch(
    batchId: string,
    format: "xlsx" | "csv" = "xlsx",
  ): Promise<{ buffer: Buffer; fileName: string; contentType: string } | null> {
    const batch = await this.getBatch(batchId);
    if (!batch) return null;

    const revived = batch.records
      .filter((r) => r.disposition === "revived_new" || r.disposition === "revived_merged")
      .sort((a, b) => (b.finalScore ?? 0) - (a.finalScore ?? 0));

    const eliminated = batch.records.filter(
      (r) =>
        r.disposition === "cache_skipped" ||
        r.disposition === "eliminated_dead" ||
        r.disposition === "eliminated_noise" ||
        r.disposition === "unresolved_no_domain" ||
        r.disposition === "failed",
    );

    const revivedSheet: WorksheetInput = {
      name: "已复活真买家",
      headers: [
        "评级",
        "总分",
        "公司名称",
        "规范主域",
        "国家",
        "买方渠道角色",
        "处置状态",
        "合并跃升",
        "原行聚合数",
        "提单/货量信号",
        "主采购决策人(DMU)",
        "职位",
        "验活邮箱",
        "邮箱置信分",
        "发信闸门",
        "HS编码",
        "破冰切入句",
        "来源批次ID",
      ],
      rows: revived.map((r) => [
        r.finalGrade ?? "C",
        r.finalScore ?? 0,
        r.companyName,
        r.rootDomain ?? "",
        r.countryCode,
        r.channelTier ?? "unknown",
        r.disposition === "revived_merged" ? "合并老客档案" : "新复活建档",
        r.gradeUpgraded ? `${r.previousGrade ?? "-"}→${r.finalGrade ?? "-"}` : r.mergedExisting ? "保留原级" : "-",
        r.rawRowNumbers.length,
        r.volumeSignal.summary || `提单 ${r.volumeSignal.shipmentCount} 次`,
        r.topDmuName ?? "",
        r.topDmuTitle ?? "",
        r.topDmuEmail ?? "",
        r.topDmuConfidence ?? "",
        r.topDmuGate === "auto_send"
          ? "自动放行(>=85)"
          : r.topDmuGate === "manual_review"
            ? "人工复核(55-84)"
            : r.topDmuGate === "hard_blocked"
              ? "硬拦截(<55)"
              : "待补充",
        r.volumeSignal.hsCodes.join("; "),
        r.icebreakerLine ?? "",
        batch.id,
      ]),
    };

    const eliminatedSheet: WorksheetInput = {
      name: "淘汰与缓存跳过明细",
      headers: [
        "公司名称",
        "规范主域",
        "原始行号",
        "处置状态",
        "是否命中30天防空撞缓存",
        "淘汰原因码",
        "淘汰详细原因",
      ],
      rows: eliminated.map((r) => [
        r.companyName,
        r.rootDomain ?? "(无有效域名)",
        r.rawRowNumbers.join(","),
        r.disposition === "cache_skipped"
          ? "缓存零成本跳过"
          : r.disposition === "eliminated_dead"
            ? "死站/不可达淘汰"
            : r.disposition === "eliminated_noise"
              ? "非目标噪音淘汰"
              : r.disposition === "unresolved_no_domain"
                ? "缺少有效域名"
                : "处理异常",
        r.cacheHit ? "是 ($0)" : "否",
        r.eliminationCode ?? "",
        r.eliminationReason ?? "",
      ]),
    };

    const summarySheet: WorksheetInput = {
      name: "批次清洗报告",
      headers: ["指标项", "数值", "说明"],
      rows: [
        ["批次ID", batch.id, batch.batchName],
        ["源文件", batch.fileName, `${batch.fileFormat.toUpperCase()} / 编码: ${batch.detectedEncoding}`],
        ["识别来源类型", batch.sourceKind, `目标品类: ${batch.category}`],
        ["原始行数", batch.stats.rawRows, `去重合并重复提单行: ${batch.stats.duplicateRowsCollapsed}`],
        ["去重后企业数", batch.stats.aggregatedCompanies, `已处理: ${batch.stats.processedCompanies}`],
        ["新复活真买家", batch.stats.revivedNew, `合并老客: ${batch.stats.revivedMerged} / 评级跃升: ${batch.stats.gradeUpgradedCount}`],
        ["A / B / C 级分布", `A:${batch.stats.gradeCounts.A} / B:${batch.stats.gradeCounts.B} / C:${batch.stats.gradeCounts.C}`, `D级/淘汰: ${batch.stats.gradeCounts.D}`],
        ["30天台账防空撞跳过", batch.stats.cacheSkipped, `预计节省费用: $${batch.stats.estimatedSavedUsd.toFixed(4)}`],
        ["死站淘汰", batch.stats.eliminatedDead, `同行/黄页/B2C噪音淘汰: ${batch.stats.eliminatedNoise}`],
        ["无域名待补全", batch.stats.unresolvedNoDomain, "需人工补全官网或企业邮箱"],
        ["已验活 DMU 数量", batch.stats.verifiedDmuCount, `本批 LLM/抓取总花费: $${batch.stats.estimatedCostUsd.toFixed(4)}`],
        ["清洗完成时间", batch.completedAt ?? batch.updatedAt, ""],
      ],
    };

    const safeBase = batch.batchName.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, "_").slice(0, 48) || batch.id;
    if (format === "csv") {
      return {
        buffer: buildCleanCsvBuffer(revivedSheet),
        fileName: `${safeBase}_cleaned.csv`,
        contentType: "text/csv; charset=utf-8",
      };
    }

    return {
      buffer: buildXlsxBuffer([revivedSheet, eliminatedSheet, summarySheet]),
      fileName: `${safeBase}_cleaned.xlsx`,
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    };
  }

  // ==================== Internal Aggregation & Execution Pipeline ====================

  private toFieldColumnMap(mappings: ColumnMappingEntry[]): Partial<Record<CsvCanonicalField, string>> {
    const map: Partial<Record<CsvCanonicalField, string>> = {};
    for (const m of mappings) {
      if (m.canonicalField !== "ignore" && !map[m.canonicalField]) {
        map[m.canonicalField] = m.sourceColumn;
      }
    }
    return map;
  }

  private applyUserMappingOverrides(
    base: ColumnMappingEntry[],
    overrides?: Record<string, CsvCanonicalField> | ColumnMappingEntry[],
  ): ColumnMappingEntry[] {
    if (!overrides) return base;
    if (Array.isArray(overrides)) {
      return overrides.map((entry) => ColumnMappingEntrySchema.parse(entry));
    }
    return base.map((entry) => {
      const userField = overrides[entry.sourceColumn];
      if (!userField) return entry;
      return ColumnMappingEntrySchema.parse({
        ...entry,
        canonicalField: userField,
        confidence: 100,
        mappedBy: "user",
        reason: "业务员手动确认列映射",
      });
    });
  }

  private aggregateRowsByDomain(
    rows: Array<Record<string, string>>,
    mappings: ColumnMappingEntry[],
    sourceKind: CsvImportSourceKind,
  ): CsvImportCompanyRecord[] {
    const colMap = this.toFieldColumnMap(mappings);
    const groups = new Map<
      string,
      {
        rootDomain: string | null;
        domainSource: "website_col" | "email_col" | "unresolved";
        companyName: string;
        websiteUrl?: string;
        countryCode: string;
        city?: string;
        categoryHint?: string;
        productHints: Set<string>;
        notes: Set<string>;
        rawRowNumbers: number[];
        contactHints: Map<string, { fullName?: string; title?: string; email?: string; phone?: string }>;
        shipmentCount: number;
        totalFobUsd: number;
        totalWeightKg: number;
        teuCount: number;
        fclCount: number;
        lclCount: number;
        hsCodes: Set<string>;
        originPorts: Set<string>;
        destPorts: Set<string>;
        lastShipmentDate?: string;
        googleMapsRating?: number;
        googleMapsReviews?: number;
      }
    >();

    for (let idx = 0; idx < rows.length; idx++) {
      const row = rows[idx]!;
      const rowNum = idx + 2; // 1-indexed header + 1
      const getVal = (field: CsvCanonicalField): string => {
        const col = colMap[field];
        return col ? (row[col] ?? "").trim() : "";
      };

      const rawWebsite = getVal("website");
      const rawEmail = getVal("email");
      const domainInfo = resolveRowRootDomain(rawWebsite, rawEmail);

      const companyName =
        getVal("companyName") ||
        (domainInfo.rootDomain ? domainInfo.rootDomain : `Row-${rowNum}`);

      const aggregateKey =
        domainInfo.rootDomain ??
        `unresolved:${companyName.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "_").slice(0, 64)}`;

      let bucket = groups.get(aggregateKey);
      if (!bucket) {
        bucket = {
          rootDomain: domainInfo.rootDomain,
          domainSource: domainInfo.domainSource,
          companyName,
          websiteUrl: domainInfo.websiteUrl,
          countryCode: normalizeCountryCode(getVal("country"), "UN"),
          city: getVal("city") || undefined,
          categoryHint: getVal("category") || undefined,
          productHints: new Set<string>(),
          notes: new Set<string>(),
          rawRowNumbers: [],
          contactHints: new Map(),
          shipmentCount: 0,
          totalFobUsd: 0,
          totalWeightKg: 0,
          teuCount: 0,
          fclCount: 0,
          lclCount: 0,
          hsCodes: new Set<string>(),
          originPorts: new Set<string>(),
          destPorts: new Set<string>(),
        };
        groups.set(aggregateKey, bucket);
      }

      bucket.rawRowNumbers.push(rowNum);
      if (bucket.countryCode === "UN") {
        bucket.countryCode = normalizeCountryCode(getVal("country"), "UN");
      }
      if (!bucket.city && getVal("city")) bucket.city = getVal("city");
      if (!bucket.categoryHint && getVal("category")) bucket.categoryHint = getVal("category");

      const prod = getVal("productDescription");
      if (prod) bucket.productHints.add(prod.slice(0, 140));
      const note = getVal("notes");
      if (note) bucket.notes.add(note.slice(0, 240));

      // Contact aggregation
      const contactName = getVal("contactName");
      const contactTitle = getVal("contactTitle");
      const phone = getVal("phone");
      if (rawEmail || contactName || phone) {
        const cKey = (rawEmail || `${contactName}:${phone}`).toLowerCase();
        if (!bucket.contactHints.has(cKey)) {
          bucket.contactHints.set(cKey, {
            fullName: contactName || undefined,
            title: contactTitle || undefined,
            email: rawEmail || undefined,
            phone: phone || undefined,
          });
        }
      }

      // Customs / Volume aggregation
      const explicitShipments = parseNumberLoose(getVal("shipmentCount"));
      bucket.shipmentCount += explicitShipments > 0 ? Math.round(explicitShipments) : sourceKind === "customs_bol" ? 1 : 0;
      bucket.totalFobUsd += parseNumberLoose(getVal("fobUsd"));
      bucket.totalWeightKg += parseNumberLoose(getVal("weightKg"));
      bucket.teuCount += parseNumberLoose(getVal("teu"));

      const containerRaw = getVal("containerType").toUpperCase();
      if (/(FCL|40HQ|40GP|20GP|40HC|45HQ)/.test(containerRaw)) {
        bucket.fclCount += 1;
      } else if (/LCL/.test(containerRaw)) {
        bucket.lclCount += 1;
      }

      const hs = getVal("hsCode");
      if (hs) {
        for (const code of hs.split(/[;,/\s]+/).filter((x) => x.length >= 4)) {
          bucket.hsCodes.add(code.slice(0, 12));
        }
      }
      const pol = getVal("originPort");
      if (pol) bucket.originPorts.add(pol.slice(0, 40));
      const pod = getVal("destPort");
      if (pod) bucket.destPorts.add(pod.slice(0, 40));

      const shipDate = getVal("shipmentDate");
      if (shipDate && (!bucket.lastShipmentDate || shipDate > bucket.lastShipmentDate)) {
        bucket.lastShipmentDate = shipDate;
      }

      const rating = parseNumberLoose(getVal("rating"));
      if (rating > 0 && rating <= 5) {
        bucket.googleMapsRating = Math.max(bucket.googleMapsRating ?? 0, rating);
      }
      const reviews = parseNumberLoose(getVal("reviewCount"));
      if (reviews > 0) {
        bucket.googleMapsReviews = Math.max(bucket.googleMapsReviews ?? 0, Math.round(reviews));
      }
    }

    let seq = 0;
    const records: CsvImportCompanyRecord[] = [];
    for (const [aggregateKey, b] of groups.entries()) {
      seq += 1;
      const volumeSignal = this.computeVolumeSignal({
        shipmentCount: b.shipmentCount,
        totalFobUsd: Math.round(b.totalFobUsd * 100) / 100,
        totalWeightKg: Math.round(b.totalWeightKg * 100) / 100,
        teuCount: Math.round(b.teuCount * 100) / 100,
        fclCount: b.fclCount,
        lclCount: b.lclCount,
        hsCodes: Array.from(b.hsCodes).slice(0, 10),
        originPorts: Array.from(b.originPorts).slice(0, 6),
        destPorts: Array.from(b.destPorts).slice(0, 6),
        lastShipmentDate: b.lastShipmentDate,
        googleMapsRating: b.googleMapsRating,
        googleMapsReviews: b.googleMapsReviews,
      });

      records.push(
        CsvImportCompanyRecordSchema.parse({
          id: `row_${seq}`,
          aggregateKey,
          rootDomain: b.rootDomain,
          domainSource: b.domainSource,
          companyName: b.companyName,
          websiteUrl: b.websiteUrl,
          countryCode: b.countryCode,
          city: b.city,
          categoryHint: b.categoryHint,
          productHints: Array.from(b.productHints).slice(0, 6),
          notes: Array.from(b.notes).slice(0, 6),
          rawRowNumbers: b.rawRowNumbers,
          contactHints: Array.from(b.contactHints.values()).slice(0, 6),
          volumeSignal,
        }),
      );
    }

    return records;
  }

  private computeVolumeSignal(raw: Omit<CustomsVolumeSignal, "score" | "summary">): CustomsVolumeSignal {
    let score = 45;
    const parts: string[] = [];

    if (raw.shipmentCount > 0) {
      score += Math.min(24, raw.shipmentCount * 4);
      parts.push(`${raw.shipmentCount} 票提单`);
    }
    if (raw.fclCount > 0 || raw.lclCount > 0) {
      score += Math.min(18, raw.fclCount * 8 + raw.lclCount * 3);
      const modeStr = [
        raw.fclCount > 0 ? `${raw.fclCount}×FCL` : "",
        raw.lclCount > 0 ? `${raw.lclCount}×LCL` : "",
      ]
        .filter(Boolean)
        .join(" / ");
      parts.push(modeStr);
    }
    if (raw.teuCount > 0) {
      score += Math.min(12, Math.round(raw.teuCount * 2));
      parts.push(`${raw.teuCount} TEU`);
    }
    if (raw.totalFobUsd > 0) {
      if (raw.totalFobUsd >= 200_000) score += 16;
      else if (raw.totalFobUsd >= 50_000) score += 10;
      else score += 5;
      parts.push(`$${Math.round(raw.totalFobUsd).toLocaleString("en-US")}`);
    }
    if (raw.hsCodes.length > 0) {
      parts.push(`HS ${raw.hsCodes.slice(0, 2).join("/")}`);
    }
    if (raw.googleMapsRating !== undefined) {
      if (raw.googleMapsRating >= 4.2 && (raw.googleMapsReviews ?? 0) >= 20) score += 14;
      else if (raw.googleMapsRating >= 3.8) score += 8;
      parts.push(`Maps ${raw.googleMapsRating}★ (${raw.googleMapsReviews ?? 0}评)`);
    }

    const clamped = Math.max(0, Math.min(100, Math.round(score)));
    return CustomsVolumeSignalSchema.parse({
      ...raw,
      score: clamped,
      summary: parts.length > 0 ? parts.join(" · ") : "标准名单记录",
    });
  }

  private async executeBatchInternal(
    batchId: string,
    signal: AbortSignal,
    useLlmJudge: boolean,
  ): Promise<CsvImportBatch> {
    const batch = await this.getBatch(batchId);
    if (!batch) {
      throw new Error(`Import batch not found: ${batchId}`);
    }

    const startTime = new Date().toISOString();
    batch.status = "running";
    batch.startedAt = startTime;
    batch.updatedAt = startTime;
    await this.saveBatch(batch);

    this.runtime.eventBus.publish({
      type: "task.started",
      topic: "imports",
      taskId: batchId,
      data: {
        batchId,
        batchName: batch.batchName,
        totalCompanies: batch.records.length,
      },
    });

    try {
      const [company, icp, feedbackRules] = await Promise.all([
        this.runtime.db.getCompanyProfile(),
        this.runtime.db.getIcpProfile(),
        this.runtime.db.listFeedbackRules(),
      ]);

      const primaryCountry = batch.targetCountries[0] ?? "DE";
      const queryPack = await expandMultilingualQueryPack({
        category: batch.category,
        countryCode: primaryCountry,
        icp,
      });

      const fastLlmEndpoint =
        useLlmJudge && !this.adapters.llmCompleter
          ? await resolveHunterLlmEndpoint(this.runtime.providers, "fast")
          : null;
      const deepLlmEndpoint =
        useLlmJudge && !this.adapters.llmCompleter
          ? await resolveHunterLlmEndpoint(this.runtime.providers, "deep")
          : null;

      const semaphore = new AsyncSemaphore(this.adapters.concurrency ?? 4);
      let completed = 0;

      await Promise.all(
        batch.records.map((record) =>
          semaphore.run(async () => {
            if (signal.aborted) return;

            const t0 = Date.now();
            try {
              await this.processSingleRecord({
                batch,
                record,
                company,
                icp,
                feedbackRules,
                queryPack,
                fastLlmEndpoint,
                deepLlmEndpoint,
                signal,
              });
            } catch (err) {
              record.disposition = "failed";
              record.eliminationCode = "processing_error";
              record.eliminationReason = err instanceof Error ? err.message : String(err);
            } finally {
              record.elapsedMs = Date.now() - t0;
              record.processedAt = new Date().toISOString();
              completed += 1;
              await this.lock.run(`import:${batchId}`, async () => {
                batch.stats = this.recomputeStats(batch);
                batch.progress = Math.round((completed / Math.max(1, batch.records.length)) * 100);
                batch.updatedAt = new Date().toISOString();
                await this.saveBatch(batch);
              });

              this.runtime.eventBus.publish({
                type: "task.progress",
                topic: "imports",
                taskId: batchId,
                rootDomain: record.rootDomain ?? undefined,
                data: {
                  batchId,
                  progress: batch.progress,
                  processedCompanies: completed,
                  totalCompanies: batch.records.length,
                  companyName: record.companyName,
                  disposition: record.disposition,
                  finalGrade: record.finalGrade,
                  cacheHit: record.cacheHit,
                },
              });
            }
          }),
        ),
      );

      batch.stats = this.recomputeStats(batch);
      batch.status = signal.aborted ? "cancelled" : "completed";
      batch.progress = signal.aborted ? batch.progress : 100;
      batch.completedAt = new Date().toISOString();
      batch.updatedAt = batch.completedAt;
      await this.saveBatch(batch);

      this.runtime.eventBus.publish({
        type: signal.aborted ? "task.cancelled" : "task.completed",
        topic: "imports",
        taskId: batchId,
        data: {
          batchId,
          status: batch.status,
          stats: batch.stats,
        },
      });

      return batch;
    } catch (err) {
      batch.status = "failed";
      batch.error = err instanceof Error ? err.message : String(err);
      batch.completedAt = new Date().toISOString();
      batch.updatedAt = batch.completedAt;
      await this.saveBatch(batch);
      this.runtime.eventBus.publish({
        type: "task.failed",
        topic: "imports",
        taskId: batchId,
        data: { batchId, error: batch.error },
      });
      return batch;
    }
  }

  private async processSingleRecord(params: {
    batch: CsvImportBatch;
    record: CsvImportCompanyRecord;
    company: Awaited<ReturnType<FtaRuntime["db"]["getCompanyProfile"]>>;
    icp: Awaited<ReturnType<FtaRuntime["db"]["getIcpProfile"]>>;
    feedbackRules: Awaited<ReturnType<FtaRuntime["db"]["listFeedbackRules"]>>;
    queryPack: Awaited<ReturnType<typeof expandMultilingualQueryPack>>;
    fastLlmEndpoint: Awaited<ReturnType<typeof resolveHunterLlmEndpoint>>;
    deepLlmEndpoint: Awaited<ReturnType<typeof resolveHunterLlmEndpoint>>;
    signal: AbortSignal;
  }): Promise<void> {
    const { batch, record } = params;

    // 0. Missing domain check
    if (!record.rootDomain) {
      record.disposition = "unresolved_no_domain";
      record.eliminationCode = "missing_domain";
      record.eliminationReason = "缺少有效官网或企业邮箱域名，无法自动背调（待人工补全域名）";
      return;
    }

    const rootDomain = record.rootDomain;

    // 1. Step 0: Millisecond Anti-Collision Cache Check (data/cache/scanned-domains.jsonl)
    const scanned = await this.runtime.cache.checkScannedDomain(rootDomain);
    if (scanned && scanned.verdict !== "qualified_buyer") {
      record.disposition = "cache_skipped";
      record.cacheHit = true;
      record.eliminationCode = scanned.verdict;
      record.eliminationReason = `命中 30 天已扫防空撞台账 [${scanned.verdict}]：${scanned.reason || "历史已淘汰，零成本跳过"}`;
      record.costUsd = 0;

      this.runtime.eventBus.publish({
        type: "cache.hit",
        topic: "imports",
        taskId: batch.id,
        rootDomain,
        data: {
          batchId: batch.id,
          layer: "scanned_domains_ledger",
          verdict: scanned.verdict,
          reason: scanned.reason,
        },
      });
      return;
    }

    // 2. Crawl website (hits 14-day Page Cache automatically & enforces 5s dead-site circuit breaker)
    const countryCode = record.countryCode !== "UN" ? record.countryCode : (batch.targetCountries[0] ?? "DE");
    const crawl = this.adapters.siteFetcher
      ? await this.adapters.siteFetcher(rootDomain, countryCode, params.signal)
      : await this.defaultFetcher.crawlSite({
          rootDomain,
          countryCode,
          signal: params.signal,
        });

    const context: QualificationContext = {
      config: HunterRunConfigSchema.parse({
        category: batch.category,
        countryCode,
        targetCount: 50,
        routingMode: "free_oss_first",
        maxConcurrency: 4,
        enableEscalation: false,
        maxEscalationRatio: 0.15,
      }),
      company: params.company,
      icp: params.icp,
      feedbackRules: params.feedbackRules,
      queryPack: params.queryPack,
    };

    // 3. Stage 1 Fast Coarse Filter
    const s1 = await runStage1FastFilter({
      crawl,
      context,
      llmCompleter: this.adapters.llmCompleter,
      fastLlmEndpoint: params.fastLlmEndpoint,
      signal: params.signal,
    });
    record.costUsd += s1.costUsd;

    if (s1.decision === "reject") {
      const isDead = ["dead_or_blocked", "parked_domain", "dns_failed"].includes(s1.reasonCode);
      record.disposition = isDead ? "eliminated_dead" : "eliminated_noise";
      record.eliminationCode = s1.reasonCode;
      record.eliminationReason = s1.reasonText;
      record.finalGrade = "D";
      record.finalScore = 0;

      const ledgerVerdict: ScannedDomainVerdict = isDead
        ? "dead_site"
        : s1.reasonCode === "peer_factory"
          ? "peer_factory"
          : s1.reasonCode === "b2c_retail"
            ? "b2c_shop"
            : s1.reasonCode === "directory_noise"
              ? "directory_noise"
              : "out_of_scope";

      await this.runtime.cache.recordScannedDomain(
        rootDomain,
        ledgerVerdict,
        `[CSV复活 ${batch.id}] ${s1.reasonText}`,
        "csv_revival",
      );
      return;
    }

    // 4. Stage 2 Deep Qualification + Customs Volume Signal Boost
    const s2 = await runStage2DeepJudge({
      crawl,
      context,
      llmCompleter: this.adapters.llmCompleter,
      deepLlmEndpoint: params.deepLlmEndpoint,
      signal: params.signal,
    });
    record.costUsd += s2.costUsd;

    // Combine website volume signal with aggregated customs BoL / Google Maps volume signal
    const boostedVolume = Math.min(
      100,
      Math.max(s2.scores.volumeSignal, record.volumeSignal.score) +
        (record.volumeSignal.shipmentCount >= 3 ? 6 : 0),
    );

    const recomputed = computeWeightedBuyerScore(
      {
        categoryFit: s2.scores.categoryFit,
        oemPotential: s2.scores.oemPotential,
        volumeSignal: boostedVolume,
        dmuReachability: s2.scores.dmuReachability,
      },
      params.icp.scoringAndRules.weights,
    );

    const isBlacklisted =
      s2.tier === "D" || params.icp.channelTiers.blacklist.includes(s2.channelTier);

    if (isBlacklisted) {
      record.disposition = "eliminated_noise";
      record.channelTier = s2.channelTier;
      record.finalGrade = "D";
      record.finalScore = Math.min(35, recomputed.total);
      record.eliminationCode = s2.channelTier;
      record.eliminationReason = s2.disqualifyReason ?? `命中黑名单渠道层级 (${s2.channelTier})`;
      await this.runtime.cache.recordScannedDomain(
        rootDomain,
        s2.channelTier === "peer_factory"
          ? "peer_factory"
          : s2.channelTier === "b2c_shop"
            ? "b2c_shop"
            : "out_of_scope",
        `[CSV复活 ${batch.id}] ${record.eliminationReason}`,
        "csv_revival",
      );
      return;
    }

    // 5. Monotonic Merge into Unified Customer Asset Library (data/companies/<rootDomain>/)
    const existingAccount = await this.runtime.db.getAccount(rootDomain);
    const mergedGrade: AccountGrade = existingAccount
      ? mergeGradeMonotonic(existingAccount.grade, recomputed.tier)
      : recomputed.tier;
    const mergedScore = existingAccount
      ? Math.max(existingAccount.score.total, recomputed.total)
      : recomputed.total;
    const gradeUpgraded = Boolean(existingAccount && mergedGrade !== existingAccount.grade);

    const shippingMode: AccountProfile["shippingMode"] =
      record.volumeSignal.fclCount > 0 && record.volumeSignal.lclCount > 0
        ? "BOTH"
        : record.volumeSignal.fclCount > 0
          ? "FCL"
          : record.volumeSignal.lclCount > 0
            ? "LCL"
            : existingAccount?.shippingMode ?? "UNKNOWN";

    const finalCountry = s2.countryCode !== "UN" ? s2.countryCode : countryCode;
    const mergedTags = Array.from(
      new Set([
        ...(existingAccount?.tags ?? []),
        `import:${batch.sourceKind}`,
        ...(record.volumeSignal.shipmentCount >= 3 ? ["active-bol-importer"] : []),
        ...(existingAccount ? ["multi-source-merged"] : []),
      ]),
    );

    const account = await this.runtime.db.upsertAccount({
      rootDomain,
      companyName: existingAccount?.companyName || s2.companyName || record.companyName,
      legalName: s2.legalName ?? existingAccount?.legalName,
      websiteUrl: crawl.websiteUrl || record.websiteUrl || `https://${rootDomain}`,
      countryCode: existingAccount?.countryCode && existingAccount.countryCode !== "UN"
        ? existingAccount.countryCode
        : finalCountry,
      tradeBloc: inferTradeBloc(finalCountry),
      city: record.city ?? existingAccount?.city,
      channelTier:
        existingAccount && existingAccount.channelTier !== "unknown"
          ? existingAccount.channelTier
          : s2.channelTier,
      grade: mergedGrade,
      score: {
        total: mergedScore,
        categoryFit: Math.max(existingAccount?.score.categoryFit ?? 0, s2.scores.categoryFit),
        oemPotential: Math.max(existingAccount?.score.oemPotential ?? 0, s2.scores.oemPotential),
        volumeFit: Math.max(existingAccount?.score.volumeFit ?? 0, boostedVolume),
        dmuReachability: Math.max(existingAccount?.score.dmuReachability ?? 0, s2.scores.dmuReachability),
      },
      sources: ["csv_revival"],
      status:
        existingAccount &&
        ["active_outreach", "replied", "won"].includes(existingAccount.status)
          ? existingAccount.status
          : "qualified",
      summary: existingAccount?.summary || s2.summary,
      icebreakerReason: existingAccount?.icebreakerReason || s2.icebreakerLine,
      productCategories: Array.from(
        new Set([...(existingAccount?.productCategories ?? []), ...s2.productCategories, ...record.productHints.slice(0, 2)]),
      ).slice(0, 10),
      hsCodes: Array.from(new Set([...(existingAccount?.hsCodes ?? []), ...record.volumeSignal.hsCodes])),
      certifications: Array.from(new Set([...(existingAccount?.certifications ?? []), ...s2.certifications])),
      shippingMode,
      estimatedAnnualVolumeUsd:
        record.volumeSignal.totalFobUsd > 0
          ? `$${Math.round(record.volumeSignal.totalFobUsd).toLocaleString("en-US")} (CSV)`
          : existingAccount?.estimatedAnnualVolumeUsd,
      tags: mergedTags,
    });

    // Record qualified verdict in scanned-domains ledger
    await this.runtime.cache.recordScannedDomain(
      rootDomain,
      "qualified_buyer",
      `[CSV复活 ${batch.id}] ${mergedGrade}级 (${mergedScore}分)`,
      "csv_revival",
    );

    // 6. Persist Evidence (Website claims + Customs/Maps volume signal)
    for (const claim of s2.evidenceClaims.slice(0, 6)) {
      await this.runtime.db.addEvidence(rootDomain, {
        kind: "official_page",
        sourceUrl: claim.sourceUrl,
        cachedPagePath: claim.cachedPagePath,
        title: `CSV复活背调 · ${claim.field}`,
        excerpt: claim.rawExcerpt,
        matchedDimensions: [claim.field, "csv_revival"],
        capturedByAgent: "A2",
      });
    }

    await this.runtime.db.addEvidence(rootDomain, {
      kind: "buying_signal",
      title:
        batch.sourceKind === "customs_bol"
          ? `海关提单货量聚合 (${batch.batchName})`
          : `CSV 死名单导入线索 (${batch.batchName})`,
      excerpt: [
        record.volumeSignal.summary,
        record.rawRowNumbers.length > 1
          ? `原始表格合并 ${record.rawRowNumbers.length} 行（行号: ${record.rawRowNumbers.slice(0, 8).join(", ")}）`
          : `原始行号: ${record.rawRowNumbers[0] ?? 2}`,
        record.productHints.length > 0 ? `货品记录: ${record.productHints.slice(0, 2).join(" / ")}` : "",
        record.notes.length > 0 ? `原始备注: ${record.notes[0]}` : "",
      ]
        .filter(Boolean)
        .join(" | "),
      matchedDimensions: ["volume_signal", "csv_revival"],
      capturedByAgent: "A1",
    });

    // 7. Merge & Verify DMU Contacts (CSV-provided contacts + Website/Registry A3 discovery)
    if (batch.verifyDmu) {
      await this.enrichAndVerifyContacts(rootDomain, record, account, crawl, s2);
    }

    // 8. Record Source Batch Provenance & Company Timeline Events
    await this.appendCompanySourceBatch(rootDomain, {
      id: `src_${batch.id}`,
      source: "csv_revival",
      batchType: "csv_import",
      batchId: batch.id,
      batchLabel: `${batch.batchName} (${batch.fileName})`,
      importedAt: new Date().toISOString(),
      meta: {
        sourceKind: batch.sourceKind,
        rawRowsCount: record.rawRowNumbers.length,
        volumeSignal: record.volumeSignal.summary,
        mergedExisting: Boolean(existingAccount),
      },
    });

    await this.appendCompanyTimelineEvent(rootDomain, {
      kind: existingAccount ? "domain_merged" : "batch_imported",
      title: existingAccount
        ? `CSV 死名单复活并无损合并档案（${batch.batchName}）`
        : `CSV 死名单复活建档：${mergedGrade} 级 (${mergedScore} 分)`,
      detail: `${record.volumeSignal.summary}；合并原始行 ${record.rawRowNumbers.length} 条${
        gradeUpgraded ? `；评级单调跃升 ${existingAccount!.grade} → ${mergedGrade}` : ""
      }`,
      actor: "A2_csv_revival",
      source: "csv_revival",
      batchId: batch.id,
      metadata: {
        rawRowNumbers: record.rawRowNumbers,
        previousGrade: existingAccount?.grade,
        finalGrade: mergedGrade,
        finalScore: mergedScore,
      },
    });

    if (gradeUpgraded) {
      await this.appendCompanyTimelineEvent(rootDomain, {
        kind: "grade_upgraded",
        title: `跨入口合并评级单调跃升：${existingAccount!.grade} → ${mergedGrade}`,
        detail: `来源 [${account.sources.join(", ")}]，总分提升至 ${mergedScore} 分`,
        actor: "monotonic_merger",
        source: "csv_revival",
        batchId: batch.id,
      });
    }

    // Populate record output fields for clean Excel export & UI tracking
    const dmuFile = await this.runtime.db.getDmuContacts(rootDomain);
    const bestDmu = [...dmuFile.contacts].sort(
      (a, b) =>
        b.verification.confidenceScore - a.verification.confidenceScore || b.dmuScore - a.dmuScore,
    )[0];

    record.disposition = existingAccount ? "revived_merged" : "revived_new";
    record.mergedExisting = Boolean(existingAccount);
    record.previousGrade = existingAccount?.grade;
    record.finalGrade = mergedGrade;
    record.finalScore = mergedScore;
    record.gradeUpgraded = gradeUpgraded;
    record.channelTier = account.channelTier;
    record.icebreakerLine = account.icebreakerReason;
    if (bestDmu) {
      record.topDmuName = bestDmu.fullName;
      record.topDmuTitle = bestDmu.title;
      record.topDmuEmail = bestDmu.email;
      record.topDmuConfidence = bestDmu.verification.confidenceScore;
      record.topDmuGate = bestDmu.verification.gateDecision;
    }

    this.runtime.eventBus.publish({
      type: "account.updated",
      topic: "companies",
      taskId: batch.id,
      rootDomain,
      data: {
        companyName: account.companyName,
        grade: account.grade,
        totalScore: account.score.total,
        mergedExisting: Boolean(existingAccount),
        gradeUpgraded,
        source: "csv_revival",
      },
    });
  }

  private async enrichAndVerifyContacts(
    rootDomain: string,
    record: CsvImportCompanyRecord,
    account: AccountProfile,
    crawl: SiteCrawlResult,
    s2: Awaited<ReturnType<typeof runStage2DeepJudge>>,
  ): Promise<void> {
    // A) Verify any CSV-supplied contacts with G1-G4 verifier and upsert into dmu-contacts.json
    for (const hint of record.contactHints) {
      const email = hint.email?.trim().toLowerCase();
      let confidence = 62;
      let g1SyntaxOk = false;
      let g2MxOk = false;
      let isDisposable = false;
      let isRoleBased = false;
      let mxHosts: string[] = [];
      let hasSpf = false;
      let hasDmarc = false;
      let isCatchAll = false;
      let smtpDeliverable: "valid" | "invalid" | "catch_all" | "unknown" | "skipped" = "skipped";

      if (email) {
        const verified = await this.emailVerifier.verify({
          email,
          discoveryLevel: "L1_legal_page",
          isNamedPerson: Boolean(hint.fullName?.trim()),
          hasVerifiedEvidence: true,
          byokVerified: false,
          skipSmtp: true,
          skipCache: false,
        });
        confidence = verified.confidenceScore;
        g1SyntaxOk = verified.g1SyntaxOk;
        g2MxOk = verified.g2MxOk;
        isDisposable = verified.isDisposable;
        isRoleBased = verified.isRoleBased;
        mxHosts = verified.mxHosts;
        hasSpf = verified.hasSpf;
        hasDmarc = verified.hasDmarc;
        isCatchAll = verified.isCatchAll;
        smtpDeliverable = verified.smtpDeliverable;
      }

      const fullName =
        hint.fullName?.trim() ||
        (email ? email.split("@")[0]!.replace(/[._-]+/g, " ") : "Procurement Contact");

      await this.runtime.db.upsertDmuContact(rootDomain, {
        fullName,
        title: hint.title?.trim() || "Buyer / Sourcing Contact (CSV)",
        email,
        phone: hint.phone,
        discoveryLevel: "L1_legal_page",
        verification: {
          g1SyntaxOk,
          g2MxOk,
          hasSpf,
          hasDmarc,
          g3SmtpChecked: smtpDeliverable !== "skipped",
          smtpDeliverable,
          isCatchAll,
          isDisposable,
          isRoleBased,
          mxHosts,
          confidenceScore: confidence,
          gateDecision:
            isDisposable || confidence < 55
              ? "hard_blocked"
              : confidence >= 85
                ? "auto_send"
                : "manual_review",
          verifiedAt: new Date().toISOString(),
        },
      });
    }

    // B) Also run ContactScoreEngine L1 website DMU extraction on crawled pages (zero external cost)
    const pages = crawl.pages
      .filter((p) => p.markdown && p.markdown.trim().length > 0)
      .map((p) => ({
        url: p.finalUrl || p.url,
        slug: p.slug,
        content: p.markdown,
      }));

    if (pages.length > 0) {
      await this.contactScoreEngine.runContactAndScorePipeline({
        rootDomain,
        companyName: account.companyName,
        websiteUrl: account.websiteUrl,
        countryCode: account.countryCode,
        tradeBloc: account.tradeBloc,
        channelTier: account.channelTier,
        vatNumber: s2.vatNumber ?? undefined,
        pages,
        products: account.productCategories,
        certifications: account.certifications,
        evidenceClaims: s2.evidenceClaims.map((ec) => ({
          field: ec.field,
          claim: ec.claim,
          sourceUrl: ec.sourceUrl,
          rawExcerpt: ec.rawExcerpt,
          verifiedInCache: ec.verifiedInCache,
        })),
        enableL2Registry: false,
        enableL3PublicSearch: false,
        useLlmIcebreaker: false,
        persistToDb: true,
      });
    }
  }

  private async appendCompanySourceBatch(
    rootDomain: string,
    ref: CompanySourceBatchRef,
  ): Promise<void> {
    const cleanRoot = normalizeRootDomain(rootDomain);
    if (!cleanRoot) return;
    const filePath = path.join(this.runtime.dataDir, "companies", cleanRoot, "batches.json");
    await this.runtime.db.lock.run(`company-batches:${cleanRoot}`, async () => {
      const now = new Date().toISOString();
      const existing =
        (await readJsonFile(filePath, CompanyBatchesFileSchema)) ??
        CompanyBatchesFileSchema.parse({ rootDomain: cleanRoot, batches: [], updatedAt: now });
      const parsedRef = CompanySourceBatchRefSchema.parse(ref);
      const idx = existing.batches.findIndex(
        (b) => b.batchId === parsedRef.batchId && b.batchType === parsedRef.batchType,
      );
      if (idx >= 0) {
        existing.batches[idx] = parsedRef;
      } else {
        existing.batches.push(parsedRef);
      }
      existing.updatedAt = now;
      await atomicWriteJson(filePath, existing);
    });
  }

  private async appendCompanyTimelineEvent(
    rootDomain: string,
    input: {
      kind: CompanyTimelineEvent["kind"];
      title: string;
      detail?: string;
      actor?: string;
      source?: AccountProfile["sources"][number];
      batchId?: string;
      metadata?: Record<string, unknown>;
    },
  ): Promise<void> {
    const cleanRoot = normalizeRootDomain(rootDomain);
    if (!cleanRoot) return;
    const filePath = path.join(this.runtime.dataDir, "companies", cleanRoot, "timeline.jsonl");
    const event = CompanyTimelineEventSchema.parse({
      id: `tl_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
      rootDomain: cleanRoot,
      kind: input.kind,
      title: input.title,
      detail: input.detail ?? "",
      actor: input.actor ?? "system",
      source: input.source,
      batchId: input.batchId,
      metadata: input.metadata ?? {},
      timestamp: new Date().toISOString(),
    });
    await appendJsonl(filePath, event);
  }

  private recomputeStats(batch: CsvImportBatch): CsvImportBatch["stats"] {
    const stats: CsvImportBatch["stats"] = {
      rawRows: batch.stats.rawRows,
      aggregatedCompanies: batch.records.length,
      duplicateRowsCollapsed: Math.max(0, batch.stats.rawRows - batch.records.length),
      processedCompanies: 0,
      revivedNew: 0,
      revivedMerged: 0,
      gradeUpgradedCount: 0,
      cacheSkipped: 0,
      eliminatedDead: 0,
      eliminatedNoise: 0,
      unresolvedNoDomain: 0,
      failed: 0,
      gradeCounts: { A: 0, B: 0, C: 0, D: 0 },
      verifiedDmuCount: 0,
      estimatedCostUsd: 0,
      estimatedSavedUsd: 0,
    };

    for (const r of batch.records) {
      if (r.disposition !== "pending") stats.processedCompanies += 1;
      if (r.disposition === "revived_new") stats.revivedNew += 1;
      if (r.disposition === "revived_merged") stats.revivedMerged += 1;
      if (r.gradeUpgraded) stats.gradeUpgradedCount += 1;
      if (r.disposition === "cache_skipped") {
        stats.cacheSkipped += 1;
        stats.estimatedSavedUsd += 0.012; // saved fetch + S1/S2 token cost
      }
      if (r.disposition === "eliminated_dead") stats.eliminatedDead += 1;
      if (r.disposition === "eliminated_noise") stats.eliminatedNoise += 1;
      if (r.disposition === "unresolved_no_domain") stats.unresolvedNoDomain += 1;
      if (r.disposition === "failed") stats.failed += 1;
      if (r.finalGrade) stats.gradeCounts[r.finalGrade] += 1;
      if (r.topDmuGate === "auto_send" || r.topDmuGate === "manual_review") {
        stats.verifiedDmuCount += 1;
      }
      stats.estimatedCostUsd += r.costUsd;
    }

    stats.estimatedCostUsd = Number(stats.estimatedCostUsd.toFixed(5));
    stats.estimatedSavedUsd = Number(stats.estimatedSavedUsd.toFixed(4));
    return stats;
  }

  private async saveBatch(batch: CsvImportBatch): Promise<void> {
    await atomicWriteJson(this.batchPath(batch.id), batch);
  }
}
