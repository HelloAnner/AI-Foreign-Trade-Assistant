import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  ExpoBatchSchema,
  ExpoCardItemSchema,
  ExpoCardQuickFixInputSchema,
  ExpoNoteRecordSchema,
  HunterRunConfigSchema,
  QueryPackSchema,
  normalizeRootDomain,
  type ExpoBatch,
  type ExpoCardItem,
  type ExpoCardQuickFixInput,
  type ExpoNoteRecord,
} from "@fta/shared";
import {
  AsyncKeyLock,
  ensureDir,
  pathExists,
  readJsonFile,
  type FtaRuntime,
} from "@fta/core";
import {
  AsyncSemaphore,
  LayeredSiteFetcher,
  resolveHunterLlmEndpoint,
  runStage1FastFilter,
  runStage2DeepJudge,
} from "@fta/hunter-engine";
import { buildBoothWhatsappScript, generateBoothProposalPdf } from "./booth-proposal-pdf.js";
import { ExpoDomainMergeEngine } from "./domain-merge.js";
import { ExpoDomainResolver } from "./domain-resolver.js";
import { ExhibitorDirectoryScraper } from "./exhibitor-scraper.js";
import { normalizeCardImage } from "./image-normalizer.js";
import { buildWhatsappLink, calibrateCardExtraction } from "./post-validator.js";
import { extractBusinessCardMultimodal } from "./vision-router.js";
import type {
  BoothLiveScanInput,
  BoothLiveScanResult,
  CreateCardBatchInput,
  ExhibitorImportInput,
  ExhibitorImportResult,
  ExpoEngineAdapters,
  RawCardImageInput,
  SiteBackcheckOutcome,
} from "./types.js";

const DEFAULT_BATCH_CONCURRENCY = 6; // Per PDF #3 VDGS9D6Q Table 1 & §2.1

/**
 * Scenario 2 Backend Orchestrator (Agent A4 · PDF #3 VDGS9D6Q §2):
 * 1. Concurrent 30+ skewed business cards multimodal direct recognition (concurrency = 6, zero standalone OCR)
 * 2. Two-level official website auto-completion (card URL -> corporate email domain -> company search)
 * 3. S2 official website backcheck + Atomic domain merge & monotonic grade upgrade (+15 face-to-face)
 * 4. 3-second in-place quick-fix endpoint for <80 yellow-box fields & booth notes
 * 5. Universal trade show exhibitor directory URL / Excel / CSV scraper -> S2 backcheck
 * 6. WeChat Booth QR 55-second live single-card -> tailored proposal PDF + native WhatsApp script
 */
export class ExpoOrchestrator {
  readonly domainResolver: ExpoDomainResolver;
  readonly mergeEngine: ExpoDomainMergeEngine;
  readonly exhibitorScraper: ExhibitorDirectoryScraper;
  private readonly batchLock = new AsyncKeyLock();
  private readonly activeBatches = new Map<string, Promise<ExpoBatch>>();

  constructor(
    readonly runtime: FtaRuntime,
    private readonly adapters: ExpoEngineAdapters = {},
  ) {
    this.domainResolver = new ExpoDomainResolver({
      fetchFn: adapters.fetchFn,
      dnsLookup: adapters.dnsLookup,
      searchFallback: adapters.domainSearchFallback,
      skipHttpProbe: Boolean(adapters.dnsLookup),
    });
    this.mergeEngine = new ExpoDomainMergeEngine(
      runtime.db,
      runtime.eventBus,
      runtime.cache,
    );
    this.exhibitorScraper = new ExhibitorDirectoryScraper({
      providers: runtime.providers,
      domainResolver: this.domainResolver,
      fetchFn: adapters.fetchFn,
      cloudAgentHook: adapters.exhibitorCloudAgent,
    });
  }

  private batchAssetsDir(batchId: string): string {
    return path.join(this.runtime.dataDir, "expo-batches", batchId);
  }

  private recomputeBatchCounters(batch: ExpoBatch): ExpoBatch {
    let processedCards = 0;
    let duplicateSkippedCount = 0;
    let needsQuickFixCount = 0;
    let unresolvedDomainCount = 0;
    let mergedExistingCount = 0;
    let upgradedToACount = 0;
    let aGradeCount = 0;
    let bGradeCount = 0;
    let cGradeCount = 0;
    let dGradeCount = 0;
    let failedCount = 0;

    for (const c of batch.cards) {
      if (c.status !== "pending") processedCards += 1;
      if (c.status === "duplicate_skipped") duplicateSkippedCount += 1;
      if (c.status === "failed") failedCount += 1;
      if (c.needsQuickFix && c.status !== "duplicate_skipped") needsQuickFixCount += 1;
      if (c.domainResolution === "unresolved" && c.status !== "duplicate_skipped" && c.status !== "failed") {
        unresolvedDomainCount += 1;
      }
      if (c.mergedExistingAccount) mergedExistingCount += 1;
      if (c.upgradedGrade && c.grade === "A") upgradedToACount += 1;
      if (c.grade === "A") aGradeCount += 1;
      else if (c.grade === "B") bGradeCount += 1;
      else if (c.grade === "C") cGradeCount += 1;
      else if (c.grade === "D") dGradeCount += 1;
    }

    return ExpoBatchSchema.parse({
      ...batch,
      totalCards: batch.cards.length,
      processedCards,
      duplicateSkippedCount,
      needsQuickFixCount,
      unresolvedDomainCount,
      mergedExistingCount,
      upgradedToACount,
      aGradeCount,
      bGradeCount,
      cGradeCount,
      dGradeCount,
      failedCount,
      updatedAt: new Date().toISOString(),
    });
  }

  private async persistBatch(batch: ExpoBatch): Promise<ExpoBatch> {
    return this.batchLock.run(`batch:${batch.id}`, async () => {
      const updated = this.recomputeBatchCounters(batch);
      return this.runtime.db.saveExpoBatch(updated);
    });
  }

  /**
   * Starts a concurrent batch business-card pipeline asynchronously and returns the queued batch immediately.
   */
  async startCardBatch(input: CreateCardBatchInput): Promise<ExpoBatch> {
    await this.runtime.ensureInitialized();
    const batchId = `expo_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const now = new Date().toISOString();
    const concurrency = Math.min(12, Math.max(1, input.concurrency ?? DEFAULT_BATCH_CONCURRENCY));

    const initialCards: ExpoCardItem[] = input.cards.map((c, idx) =>
      ExpoCardItemSchema.parse({
        id: c.id || `card_${String(idx + 1).padStart(2, "0")}_${crypto.randomBytes(2).toString("hex")}`,
        rawImagePath: c.imagePath || c.fileName || `upload_${idx + 1}.jpg`,
        boothNotes: c.boothNotes ?? "",
        voiceNoteTranscript: c.voiceNoteTranscript,
        boothNo: c.boothNo,
        status: "pending",
      }),
    );

    const batch = await this.persistBatch(
      ExpoBatchSchema.parse({
        id: batchId,
        expoName: input.expoName,
        expoDate: input.expoDate || now.slice(0, 10),
        location: input.location,
        mode: input.mode ?? "post_expo_batch_ocr",
        sourceType: input.mode === "booth_qr_live" ? "booth_qr_live" : "business_cards",
        concurrency,
        totalCards: initialCards.length,
        status: "queued",
        cards: initialCards,
        createdAt: now,
        updatedAt: now,
      }),
    );

    this.runtime.eventBus.publish({
      type: "task.queued",
      topic: "expo",
      taskId: batchId,
      agentId: "A4",
      data: {
        batchId,
        expoName: batch.expoName,
        totalCards: batch.totalCards,
        concurrency,
      },
    });

    const jobPromise = this.executeCardBatch(batch, input.cards, input.runS2Backcheck ?? true).finally(
      () => {
        this.activeBatches.delete(batchId);
      },
    );
    this.activeBatches.set(batchId, jobPromise);

    return batch;
  }

  /**
   * Runs a concurrent batch business-card pipeline to completion and returns the finalized ExpoBatch.
   */
  async createAndRunCardBatch(input: CreateCardBatchInput): Promise<ExpoBatch> {
    const queued = await this.startCardBatch(input);
    return this.waitForBatch(queued.id);
  }

  async waitForBatch(batchId: string): Promise<ExpoBatch> {
    const active = this.activeBatches.get(batchId);
    if (active) return active;
    const saved = await this.runtime.db.getExpoBatch(batchId);
    if (!saved) throw new Error(`Expo batch not found: ${batchId}`);
    return saved;
  }

  private async executeCardBatch(
    batch: ExpoBatch,
    rawCards: RawCardImageInput[],
    runS2Backcheck: boolean,
  ): Promise<ExpoBatch> {
    const startedAt = Date.now();
    batch.status = "running";
    await this.persistBatch(batch);

    this.runtime.eventBus.publish({
      type: "task.started",
      topic: "expo",
      taskId: batch.id,
      agentId: "A4",
      data: {
        batchId: batch.id,
        expoName: batch.expoName,
        totalCards: batch.cards.length,
        concurrency: batch.concurrency,
      },
    });

    const batchDir = this.batchAssetsDir(batch.id);
    await ensureDir(batchDir);

    // Intra-batch SHA-256 deduplication map (rawSha256 -> first cardId)
    const seenHashes = new Map<string, string>();
    const hashLock = new AsyncKeyLock();
    const sem = new AsyncSemaphore(batch.concurrency);

    await Promise.all(
      rawCards.map((rawCard, idx) =>
        sem.run(async () => {
          const cardStartedAt = Date.now();
          const cardItem = batch.cards[idx];
          if (!cardItem) return;
          try {
            // 1. Lightweight local image normalization (EXIF rotate + <=1600px + <=800KB + SHA-256)
            const normFront = await normalizeCardImage(rawCard);

            // Check intra-batch duplicate photo by rawSha256
            const duplicateOf = await hashLock.run("sha256", async () => {
              const existingId = seenHashes.get(normFront.rawSha256);
              if (existingId) return existingId;
              seenHashes.set(normFront.rawSha256, cardItem.id);
              return null;
            });

            if (duplicateOf) {
              batch.cards[idx] = ExpoCardItemSchema.parse({
                ...cardItem,
                imageSha256: normFront.rawSha256,
                duplicateOfCardId: duplicateOf,
                status: "duplicate_skipped",
                warnings: [`与本批次名片 ${duplicateOf} 照片 SHA-256 完全一致，已自动去重跳过`],
                elapsedMs: Date.now() - cardStartedAt,
              });
              await this.persistBatch(batch);
              this.emitBatchProgress(batch, cardItem.id, "duplicate_skipped");
              return;
            }

            // Save normalized image inside batch folder
            const ext = normFront.mimeType === "image/png" ? "png" : normFront.mimeType === "image/webp" ? "webp" : "jpg";
            const savedImgAbs = path.join(batchDir, `${cardItem.id}.${ext}`);
            await fs.writeFile(savedImgAbs, normFront.buffer);
            const savedImgRel = path.relative(this.runtime.dataDir, savedImgAbs);

            const imageInputs: Array<{ data: string; mimeType: string }> = [
              { data: normFront.base64, mimeType: normFront.mimeType },
            ];

            let backRelPath: string | undefined;
            if (rawCard.backImageData || rawCard.backImagePath) {
              const normBack = await normalizeCardImage({
                imageData: rawCard.backImageData,
                imagePath: rawCard.backImagePath,
                mimeType: rawCard.backMimeType,
              });
              const backAbs = path.join(batchDir, `${cardItem.id}-back.jpg`);
              await fs.writeFile(backAbs, normBack.buffer);
              backRelPath = path.relative(this.runtime.dataDir, backAbs);
              imageInputs.push({ data: normBack.base64, mimeType: normBack.mimeType });
            }

            // 2. A4 Native Multimodal Direct Recognition (zero standalone OCR!)
            const extractedRaw = await extractBusinessCardMultimodal({
              taskId: batch.id,
              cardId: cardItem.id,
              expoName: batch.expoName,
              images: imageInputs,
              voiceNoteTranscript: rawCard.voiceNoteTranscript,
              boothNotes: rawCard.boothNotes,
              db: this.runtime.db,
              providers: this.runtime.providers,
              eventBus: this.runtime.eventBus,
              customExtractor: this.adapters.visionExtractor,
            });

            // 3. Deterministic Post-Validation & <80 Yellow-Box Quick-Fix Calibration
            const calibrated = calibrateCardExtraction({
              cardId: cardItem.id,
              imageSha256: normFront.rawSha256,
              visionSlotId: extractedRaw.visionSlotId,
              raw: extractedRaw.raw,
              boothNotesOverride: rawCard.boothNotes,
            });

            // 4. Two-Level Official Website Completion (card_url -> email_domain -> search_fallback -> unresolved)
            const domainRes = await this.domainResolver.resolve({
              website: calibrated.fields.website,
              email: calibrated.fields.email,
              companyName: calibrated.fields.company,
              countryCode: calibrated.fields.countryCode,
            });

            const finalNeedsQuickFix =
              calibrated.needsQuickFix || domainRes.method === "unresolved";
            const warnings = [...calibrated.warnings];
            if (domainRes.method === "email_domain" || domainRes.method === "search_fallback") {
              warnings.push(domainRes.notes);
            } else if (domainRes.method === "unresolved") {
              warnings.push(domainRes.notes);
            }

            const whatsappLink = buildWhatsappLink(calibrated.fields.whatsappE164);

            // Intermediate ocr_done state
            batch.cards[idx] = ExpoCardItemSchema.parse({
              ...cardItem,
              rawImagePath: savedImgRel,
              backImagePath: backRelPath,
              normalizedImagePath: savedImgRel,
              imageSha256: normFront.rawSha256,
              visionSlotId: calibrated.visionSlotId,
              boothNotes: calibrated.boothNotes,
              boothNo: calibrated.fields.boothNo || rawCard.boothNo,
              extractedName: calibrated.fields.fullName || undefined,
              extractedTitle: calibrated.fields.title || undefined,
              extractedCompany: calibrated.fields.company || undefined,
              extractedEmail: calibrated.fields.email,
              extractedPhone: calibrated.fields.phone,
              whatsappE164: calibrated.fields.whatsappE164,
              whatsappLink,
              extractedWebsite: domainRes.websiteUrl ?? calibrated.fields.website,
              countryCode: calibrated.fields.countryCode,
              language: calibrated.fields.language,
              confidence: calibrated.confidence,
              needsQuickFix: finalNeedsQuickFix,
              lowConfidenceFields: calibrated.lowConfidenceFields,
              domainResolution: domainRes.method,
              matchedRootDomain: domainRes.rootDomain ?? undefined,
              warnings,
              status: "ocr_done",
              elapsedMs: Date.now() - cardStartedAt,
            });
            await this.persistBatch(batch);

            // 5. If domain resolved -> S2 Official Site Backcheck + Atomic Domain Merge & Monotonic Upgrade
            if (domainRes.rootDomain) {
              const backcheck = runS2Backcheck
                ? await this.runSiteBackcheck({
                    rootDomain: domainRes.rootDomain,
                    websiteUrl: domainRes.websiteUrl ?? `https://${domainRes.rootDomain}`,
                    companyName: calibrated.fields.company || domainRes.rootDomain,
                    countryCode: calibrated.fields.countryCode,
                  })
                : undefined;

              const mergeRes = await this.mergeEngine.merge({
                batchId: batch.id,
                cardId: cardItem.id,
                rootDomain: domainRes.rootDomain,
                websiteUrl: domainRes.websiteUrl ?? `https://${domainRes.rootDomain}`,
                companyName: calibrated.fields.company || domainRes.rootDomain,
                countryCode: calibrated.fields.countryCode,
                language: calibrated.fields.language,
                source: batch.mode === "booth_qr_live" ? "expo_booth_qr" : "expo_batch_card",
                isExpoFaceToFace: true,
                expoName: batch.expoName,
                expoDate: batch.expoDate,
                boothNo: calibrated.fields.boothNo || rawCard.boothNo,
                boothNotes: calibrated.boothNotes,
                voiceNoteTranscript: rawCard.voiceNoteTranscript,
                domainResolution: domainRes.method,
                cardImageBuffer: normFront.buffer,
                cardImageMimeType: normFront.mimeType,
                contact: {
                  fullName: calibrated.fields.fullName || "Expo Contact",
                  title: calibrated.fields.title,
                  email: calibrated.fields.email,
                  phone: calibrated.fields.phone,
                  whatsappE164: calibrated.fields.whatsappE164,
                  emailConfidence: calibrated.confidence.email,
                },
                backcheck,
                skipEmailVerification: this.adapters.skipEmailVerification,
              });

              batch.cards[idx] = ExpoCardItemSchema.parse({
                ...batch.cards[idx]!,
                matchedRootDomain: mergeRes.rootDomain,
                mergedExistingAccount: mergeRes.mergedExistingAccount,
                upgradedGrade: mergeRes.upgradedGrade,
                previousGrade: mergeRes.previousGrade,
                grade: mergeRes.newGrade,
                totalScore: mergeRes.newScore,
                s2ChannelTier: mergeRes.account.channelTier,
                s2Summary: backcheck?.summary || mergeRes.account.summary,
                status: "enriched",
                elapsedMs: Date.now() - cardStartedAt,
              });
            }

            await this.persistBatch(batch);
            this.emitBatchProgress(batch, cardItem.id, batch.cards[idx]!.status);
          } catch (err) {
            batch.cards[idx] = ExpoCardItemSchema.parse({
              ...cardItem,
              status: "failed",
              error: (err as Error).message,
              elapsedMs: Date.now() - cardStartedAt,
            });
            await this.persistBatch(batch);
            this.emitBatchProgress(batch, cardItem.id, "failed");
          }
        }),
      ),
    );

    batch.status = "completed";
    batch.totalElapsedMs = Date.now() - startedAt;
    const finalized = await this.persistBatch(batch);

    this.runtime.eventBus.publish({
      type: "task.completed",
      topic: "expo",
      taskId: batch.id,
      agentId: "A4",
      data: {
        batchId: finalized.id,
        totalCards: finalized.totalCards,
        processedCards: finalized.processedCards,
        mergedExistingCount: finalized.mergedExistingCount,
        upgradedToACount: finalized.upgradedToACount,
        needsQuickFixCount: finalized.needsQuickFixCount,
        aGradeCount: finalized.aGradeCount,
        bGradeCount: finalized.bGradeCount,
        cGradeCount: finalized.cGradeCount,
        totalElapsedMs: finalized.totalElapsedMs,
      },
    });

    return finalized;
  }

  /**
   * 3-Second In-Place Quick-Fix (PDF #3 VDGS9D6Q §2.1):
   * Updates yellow-box low-confidence fields and/or booth notes, recalculates confidence,
   * resolves domain if missing, and immediately runs incremental merge + upgrade.
   */
  async quickFixCard(
    batchId: string,
    cardId: string,
    rawPatch: ExpoCardQuickFixInput,
  ): Promise<{ batch: ExpoBatch; card: ExpoCardItem; merged: boolean }> {
    await this.runtime.ensureInitialized();
    const patch = ExpoCardQuickFixInputSchema.parse(rawPatch);
    const batch = await this.runtime.db.getExpoBatch(batchId);
    if (!batch) throw new Error(`Expo batch not found: ${batchId}`);

    const idx = batch.cards.findIndex((c) => c.id === cardId);
    if (idx < 0) throw new Error(`Card ${cardId} not found in batch ${batchId}`);

    const prev = batch.cards[idx]!;
    const nextConf = {
      fullName: patch.extractedName !== undefined ? 100 : (prev.confidence?.fullName ?? 85),
      title: patch.extractedTitle !== undefined ? 100 : (prev.confidence?.title ?? 85),
      company: patch.extractedCompany !== undefined ? 100 : (prev.confidence?.company ?? 85),
      email: patch.extractedEmail !== undefined ? 100 : (prev.confidence?.email ?? 85),
      phoneOrWhatsapp:
        patch.whatsappE164 !== undefined || patch.extractedPhone !== undefined
          ? 100
          : (prev.confidence?.phoneOrWhatsapp ?? 85),
      website: patch.extractedWebsite !== undefined ? 100 : (prev.confidence?.website ?? 85),
    };

    const calibrated = calibrateCardExtraction({
      cardId: prev.id,
      imageSha256: prev.imageSha256 || "manual_fix",
      visionSlotId: prev.visionSlotId || "manual_quick_fix",
      raw: {
        fullName: patch.extractedName ?? prev.extractedName ?? "",
        title: patch.extractedTitle ?? prev.extractedTitle ?? "",
        company: patch.extractedCompany ?? prev.extractedCompany ?? "",
        email: patch.extractedEmail ?? prev.extractedEmail,
        phone: patch.extractedPhone ?? prev.extractedPhone,
        whatsapp: patch.whatsappE164 ?? prev.whatsappE164,
        website: patch.extractedWebsite ?? prev.extractedWebsite,
        countryCode: patch.countryCode ?? prev.countryCode,
        language: patch.language ?? prev.language,
        boothNo: patch.boothNo ?? prev.boothNo,
        boothNotes: patch.boothNotes ?? prev.boothNotes,
        confidence: nextConf,
      },
    });

    const domainRes = await this.domainResolver.resolve({
      website: calibrated.fields.website,
      email: calibrated.fields.email,
      companyName: calibrated.fields.company,
      countryCode: calibrated.fields.countryCode,
    });

    let updatedCard: ExpoCardItem = ExpoCardItemSchema.parse({
      ...prev,
      extractedName: calibrated.fields.fullName || undefined,
      extractedTitle: calibrated.fields.title || undefined,
      extractedCompany: calibrated.fields.company || undefined,
      extractedEmail: calibrated.fields.email,
      extractedPhone: calibrated.fields.phone,
      whatsappE164: calibrated.fields.whatsappE164,
      whatsappLink: buildWhatsappLink(calibrated.fields.whatsappE164),
      extractedWebsite: domainRes.websiteUrl ?? calibrated.fields.website,
      countryCode: calibrated.fields.countryCode,
      language: calibrated.fields.language,
      boothNo: calibrated.fields.boothNo,
      boothNotes: calibrated.boothNotes,
      confidence: calibrated.confidence,
      lowConfidenceFields: calibrated.lowConfidenceFields,
      needsQuickFix: calibrated.needsQuickFix || domainRes.method === "unresolved",
      domainResolution: domainRes.method,
      matchedRootDomain: domainRes.rootDomain ?? prev.matchedRootDomain,
      warnings: calibrated.warnings,
      status: prev.status === "failed" ? "ocr_done" : prev.status,
      error: undefined,
    });

    let merged = false;
    if (domainRes.rootDomain) {
      const backcheck = patch.rerunEnrichment
        ? await this.runSiteBackcheck({
            rootDomain: domainRes.rootDomain,
            websiteUrl: domainRes.websiteUrl ?? `https://${domainRes.rootDomain}`,
            companyName: calibrated.fields.company || domainRes.rootDomain,
            countryCode: calibrated.fields.countryCode,
          })
        : undefined;

      const mergeRes = await this.mergeEngine.merge({
        batchId: batch.id,
        cardId: prev.id,
        rootDomain: domainRes.rootDomain,
        websiteUrl: domainRes.websiteUrl ?? `https://${domainRes.rootDomain}`,
        companyName: calibrated.fields.company || domainRes.rootDomain,
        countryCode: calibrated.fields.countryCode,
        language: calibrated.fields.language,
        source: batch.mode === "booth_qr_live" ? "expo_booth_qr" : "expo_batch_card",
        isExpoFaceToFace: true,
        expoName: batch.expoName,
        expoDate: batch.expoDate,
        boothNo: calibrated.fields.boothNo,
        boothNotes: calibrated.boothNotes,
        voiceNoteTranscript: prev.voiceNoteTranscript,
        domainResolution: domainRes.method,
        contact: {
          fullName: calibrated.fields.fullName || "Expo Contact",
          title: calibrated.fields.title,
          email: calibrated.fields.email,
          phone: calibrated.fields.phone,
          whatsappE164: calibrated.fields.whatsappE164,
          emailConfidence: calibrated.confidence.email,
        },
        backcheck,
        skipEmailVerification: this.adapters.skipEmailVerification,
      });

      merged = true;
      updatedCard = ExpoCardItemSchema.parse({
        ...updatedCard,
        matchedRootDomain: mergeRes.rootDomain,
        mergedExistingAccount: mergeRes.mergedExistingAccount || prev.mergedExistingAccount,
        upgradedGrade: mergeRes.upgradedGrade || prev.upgradedGrade,
        previousGrade: prev.previousGrade ?? mergeRes.previousGrade,
        grade: mergeRes.newGrade,
        totalScore: mergeRes.newScore,
        s2ChannelTier: mergeRes.account.channelTier,
        s2Summary: backcheck?.summary || mergeRes.account.summary,
        status: "enriched",
      });
    }

    batch.cards[idx] = updatedCard;
    const savedBatch = await this.persistBatch(batch);
    return { batch: savedBatch, card: updatedCard, merged };
  }

  /**
   * Universal Exhibitor Directory URL / Excel / CSV Import -> S2 Backcheck & Domain Merge (VDGS9D6Q §2.2).
   */
  async scrapeAndEnrichExhibitors(input: ExhibitorImportInput): Promise<ExhibitorImportResult> {
    await this.runtime.ensureInitialized();
    const startedAt = Date.now();
    const now = new Date().toISOString();
    const batchId = `exhbatch_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;

    let scrapeRes;
    let sourceType: "exhibitor_url" | "exhibitor_file" = "exhibitor_url";

    if (input.fileBuffer || input.fileBase64) {
      sourceType = "exhibitor_file";
      const buf = input.fileBuffer ?? Buffer.from(input.fileBase64!, "base64");
      scrapeRes = await this.exhibitorScraper.parseFromFile({
        fileName: input.fileName || "exhibitors.csv",
        buffer: buf,
        expoName: input.expoName,
        maxExhibitors: input.maxExhibitors,
      });
    } else if (input.url) {
      sourceType = "exhibitor_url";
      scrapeRes = await this.exhibitorScraper.scrapeFromUrl({
        url: input.url,
        expoName: input.expoName,
        maxExhibitors: input.maxExhibitors,
        maxPages: input.maxPages,
      });
    } else {
      throw new Error("Exhibitor import requires either a directory URL or an Excel/CSV file.");
    }

    const cards: ExpoCardItem[] = scrapeRes.exhibitors.map((exh) =>
      ExpoCardItemSchema.parse({
        id: exh.id,
        rawImagePath: input.url || input.fileName || "exhibitor_directory",
        extractedCompany: exh.companyName,
        extractedName: exh.contactName,
        extractedEmail: exh.email,
        extractedPhone: exh.phone,
        extractedWebsite: exh.websiteUrl,
        boothNo: exh.boothNo,
        boothNotes: [exh.category ? `品类: ${exh.category}` : "", exh.description || ""]
          .filter(Boolean)
          .join(" | "),
        countryCode: exh.countryCode,
        domainResolution: exh.domainResolution,
        matchedRootDomain: exh.matchedRootDomain,
        needsQuickFix: !exh.matchedRootDomain,
        status: "pending",
      }),
    );

    const concurrency = Math.min(12, Math.max(1, input.concurrency ?? DEFAULT_BATCH_CONCURRENCY));
    const batch = await this.persistBatch(
      ExpoBatchSchema.parse({
        id: batchId,
        expoName: input.expoName,
        expoDate: input.expoDate || now.slice(0, 10),
        location: input.location,
        mode: "post_expo_batch_ocr",
        sourceType,
        exhibitorSourceUrl: input.url,
        concurrency,
        totalCards: cards.length,
        status: "running",
        cards,
        createdAt: now,
        updatedAt: now,
      }),
    );

    const sem = new AsyncSemaphore(concurrency);
    const runBackcheck = input.runS2Backcheck ?? true;

    await Promise.all(
      scrapeRes.exhibitors.map((exh, idx) =>
        sem.run(async () => {
          const itemStarted = Date.now();
          const existingCard = batch.cards[idx];
          if (!existingCard) return;
          try {
            if (!exh.matchedRootDomain) {
              batch.cards[idx] = ExpoCardItemSchema.parse({
                ...existingCard,
                status: "ocr_done",
                warnings: ["展商目录未提供官网且公司名检索未命中，待人工补录网址"],
                elapsedMs: Date.now() - itemStarted,
              });
              return;
            }

            const backcheck = runBackcheck
              ? await this.runSiteBackcheck({
                  rootDomain: exh.matchedRootDomain,
                  websiteUrl: exh.websiteUrl ?? `https://${exh.matchedRootDomain}`,
                  companyName: exh.companyName,
                  countryCode: exh.countryCode,
                })
              : undefined;

            const mergeRes = await this.mergeEngine.merge({
              batchId: batch.id,
              cardId: exh.id,
              rootDomain: exh.matchedRootDomain,
              websiteUrl: exh.websiteUrl ?? `https://${exh.matchedRootDomain}`,
              companyName: exh.companyName,
              countryCode: exh.countryCode,
              source: "expo_exhibitor",
              isExpoFaceToFace: false, // Directory listing does not apply +15 face-to-face boost
              expoName: input.expoName,
              expoDate: batch.expoDate,
              boothNo: exh.boothNo,
              boothNotes: existingCard.boothNotes,
              domainResolution: exh.domainResolution,
              contact: exh.contactName
                ? {
                    fullName: exh.contactName,
                    email: exh.email,
                    phone: exh.phone,
                  }
                : undefined,
              backcheck,
              skipEmailVerification: this.adapters.skipEmailVerification,
            });

            batch.cards[idx] = ExpoCardItemSchema.parse({
              ...existingCard,
              matchedRootDomain: mergeRes.rootDomain,
              mergedExistingAccount: mergeRes.mergedExistingAccount,
              upgradedGrade: mergeRes.upgradedGrade,
              previousGrade: mergeRes.previousGrade,
              grade: mergeRes.newGrade,
              totalScore: mergeRes.newScore,
              s2ChannelTier: mergeRes.account.channelTier,
              s2Summary: backcheck?.summary || mergeRes.account.summary,
              status: "enriched",
              elapsedMs: Date.now() - itemStarted,
            });
          } catch (err) {
            batch.cards[idx] = ExpoCardItemSchema.parse({
              ...existingCard,
              status: "failed",
              error: (err as Error).message,
              elapsedMs: Date.now() - itemStarted,
            });
          }
        }),
      ),
    );

    batch.status = "completed";
    batch.totalElapsedMs = Date.now() - startedAt;
    const finalized = await this.persistBatch(batch);

    return {
      batch: finalized,
      scrapeMode: scrapeRes.scrapeMode,
      escalatedToCloudAgent: scrapeRes.escalatedToCloudAgent,
      totalExtracted: scrapeRes.totalExtracted,
      resolvedDomainCount: scrapeRes.resolvedDomainCount,
      exhibitors: scrapeRes.exhibitors,
      warnings: scrapeRes.warnings,
      elapsedMs: Date.now() - startedAt,
    };
  }

  /**
   * WeChat Booth QR 55-Second Live Single-Card Pipeline (VDGS9D6Q §2.1):
   * Shared A4 multimodal extraction + parallel (S0 supplier asset match + fast site backcheck)
   * + atomic merge with +15 face-to-face boost + pure-TS personalized PDF + WhatsApp script.
   */
  async runBoothLiveScan(input: BoothLiveScanInput): Promise<BoothLiveScanResult> {
    await this.runtime.ensureInitialized();
    const startedAt = Date.now();
    const now = new Date().toISOString();
    const batchId = `booth_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const cardId = input.card.id || `boothcard_${crypto.randomBytes(3).toString("hex")}`;

    const norm = await normalizeCardImage(input.card);
    const images = [{ data: norm.base64, mimeType: norm.mimeType }];
    if (input.card.backImageData || input.card.backImagePath) {
      const backNorm = await normalizeCardImage({
        imageData: input.card.backImageData,
        imagePath: input.card.backImagePath,
        mimeType: input.card.backMimeType,
      });
      images.push({ data: backNorm.base64, mimeType: backNorm.mimeType });
    }

    const extractedRaw = await extractBusinessCardMultimodal({
      taskId: batchId,
      cardId,
      expoName: input.expoName,
      images,
      voiceNoteTranscript: input.voiceNoteTranscript ?? input.card.voiceNoteTranscript,
      boothNotes: input.boothNotes ?? input.card.boothNotes,
      db: this.runtime.db,
      providers: this.runtime.providers,
      eventBus: this.runtime.eventBus,
      customExtractor: this.adapters.visionExtractor,
      timeoutMs: 12_000, // 12s vision budget per VDGS9D6Q §2.1
    });

    const calibrated = calibrateCardExtraction({
      cardId,
      imageSha256: norm.rawSha256,
      visionSlotId: extractedRaw.visionSlotId,
      raw: extractedRaw.raw,
      boothNotesOverride: [input.boothNotes, input.voiceNoteTranscript].filter(Boolean).join("\n"),
    });

    const domainRes = await this.domainResolver.resolve({
      website: calibrated.fields.website,
      email: calibrated.fields.email,
      companyName: calibrated.fields.company,
      countryCode: calibrated.fields.countryCode,
    });

    // Parallel branch: (A) read S0 company profile & PDF assets, (B) fast website backcheck (15s hard cap)
    const [supplierProfile, supplierAssets, backcheck] = await Promise.all([
      this.runtime.db.getCompanyProfile(),
      this.runtime.db.listCompanyAssets(),
      domainRes.rootDomain && (input.runS2Backcheck ?? true)
        ? this.runSiteBackcheck({
            rootDomain: domainRes.rootDomain,
            websiteUrl: domainRes.websiteUrl ?? `https://${domainRes.rootDomain}`,
            companyName: calibrated.fields.company || domainRes.rootDomain,
            countryCode: calibrated.fields.countryCode,
            timeoutMs: 15_000,
          })
        : Promise.resolve(undefined),
    ]);

    const targetDir = domainRes.rootDomain
      ? path.join(this.runtime.dataDir, "companies", domainRes.rootDomain, "expo")
      : path.join(this.batchAssetsDir(batchId), "proposals");
    const proposalAbs = path.join(targetDir, `proposal-${cardId}.pdf`);

    const pdfRes = await generateBoothProposalPdf({
      outputPath: proposalAbs,
      expoName: input.expoName,
      expoDate: input.expoDate || now.slice(0, 10),
      buyerCompany: calibrated.fields.company || domainRes.rootDomain || "Valued Partner",
      buyerName: calibrated.fields.fullName || "Purchasing Team",
      buyerTitle: calibrated.fields.title,
      buyerDomain: domainRes.rootDomain ?? undefined,
      boothNotes: calibrated.boothNotes,
      supplier: supplierProfile,
      assets: supplierAssets,
    });
    const customPdfRel = path.relative(this.runtime.dataDir, pdfRes.filePath);

    const wa = buildBoothWhatsappScript({
      buyerName: calibrated.fields.fullName,
      buyerCompany: calibrated.fields.company || domainRes.rootDomain || "your team",
      expoName: input.expoName,
      language: calibrated.fields.language,
      supplierName:
        supplierProfile.factoryCapacity.englishName ||
        supplierProfile.factoryCapacity.companyName ||
        "Our Factory Team",
      topProduct: pdfRes.matchedProducts[0],
      whatsappE164: calibrated.fields.whatsappE164,
    });

    let mergeRes;
    if (domainRes.rootDomain) {
      mergeRes = await this.mergeEngine.merge({
        batchId,
        cardId,
        rootDomain: domainRes.rootDomain,
        websiteUrl: domainRes.websiteUrl ?? `https://${domainRes.rootDomain}`,
        companyName: calibrated.fields.company || domainRes.rootDomain,
        countryCode: calibrated.fields.countryCode,
        language: calibrated.fields.language,
        source: "expo_booth_qr",
        isExpoFaceToFace: true,
        expoName: input.expoName,
        expoDate: input.expoDate || now.slice(0, 10),
        boothNo: calibrated.fields.boothNo || input.card.boothNo,
        boothNotes: calibrated.boothNotes,
        voiceNoteTranscript: input.voiceNoteTranscript ?? input.card.voiceNoteTranscript,
        domainResolution: domainRes.method,
        cardImageBuffer: norm.buffer,
        cardImageMimeType: norm.mimeType,
        customPdfPath: customPdfRel,
        contact: {
          fullName: calibrated.fields.fullName || "Booth Visitor",
          title: calibrated.fields.title,
          email: calibrated.fields.email,
          phone: calibrated.fields.phone,
          whatsappE164: calibrated.fields.whatsappE164,
          emailConfidence: calibrated.confidence.email,
        },
        backcheck,
        skipEmailVerification: this.adapters.skipEmailVerification,
      });
    }

    const elapsedMs = Date.now() - startedAt;
    const cardItem = ExpoCardItemSchema.parse({
      id: cardId,
      rawImagePath: mergeRes?.savedCardImagePath || input.card.fileName || `${cardId}.jpg`,
      imageSha256: norm.rawSha256,
      visionSlotId: calibrated.visionSlotId,
      voiceNoteTranscript: input.voiceNoteTranscript ?? input.card.voiceNoteTranscript,
      boothNotes: calibrated.boothNotes,
      boothNo: calibrated.fields.boothNo || input.card.boothNo,
      extractedName: calibrated.fields.fullName || undefined,
      extractedTitle: calibrated.fields.title || undefined,
      extractedCompany: calibrated.fields.company || undefined,
      extractedEmail: calibrated.fields.email,
      extractedPhone: calibrated.fields.phone,
      whatsappE164: calibrated.fields.whatsappE164,
      whatsappLink: wa.whatsappLink,
      extractedWebsite: domainRes.websiteUrl ?? calibrated.fields.website,
      countryCode: calibrated.fields.countryCode,
      language: calibrated.fields.language,
      confidence: calibrated.confidence,
      needsQuickFix: calibrated.needsQuickFix || domainRes.method === "unresolved",
      lowConfidenceFields: calibrated.lowConfidenceFields,
      domainResolution: domainRes.method,
      matchedRootDomain: mergeRes?.rootDomain ?? domainRes.rootDomain ?? undefined,
      mergedExistingAccount: mergeRes?.mergedExistingAccount ?? false,
      upgradedGrade: mergeRes?.upgradedGrade ?? false,
      previousGrade: mergeRes?.previousGrade,
      grade: mergeRes?.newGrade,
      totalScore: mergeRes?.newScore,
      s2ChannelTier: mergeRes?.account.channelTier,
      s2Summary: backcheck?.summary,
      customPdfPath: customPdfRel,
      whatsappScript: wa.script,
      warnings: calibrated.warnings,
      elapsedMs,
      status: "pdf_ready",
    });

    const batch = await this.persistBatch(
      ExpoBatchSchema.parse({
        id: batchId,
        expoName: input.expoName,
        expoDate: input.expoDate || now.slice(0, 10),
        location: input.location,
        mode: "booth_qr_live",
        sourceType: "booth_qr_live",
        concurrency: 1,
        totalCards: 1,
        totalElapsedMs: elapsedMs,
        status: "completed",
        cards: [cardItem],
        createdAt: now,
        updatedAt: now,
      }),
    );

    return {
      batch,
      card: cardItem,
      extracted: calibrated,
      merge: mergeRes,
      customPdfPath: customPdfRel,
      customPdfBytes: pdfRes.byteLength,
      whatsappScript: wa.script,
      whatsappLink: wa.whatsappLink,
      matchedProducts: pdfRes.matchedProducts,
      elapsedMs,
    };
  }

  /**
   * Executes S2 Official Website Backcheck reusing @fta/hunter-engine LayeredSiteFetcher + Qualifier
   * (respecting 14d page cache & 5s dead-site guard).
   */
  private async runSiteBackcheck(params: {
    rootDomain: string;
    websiteUrl: string;
    companyName: string;
    countryCode: string;
    timeoutMs?: number;
  }): Promise<SiteBackcheckOutcome> {
    if (this.adapters.siteBackcheck) {
      return this.adapters.siteBackcheck({
        rootDomain: params.rootDomain,
        websiteUrl: params.websiteUrl,
        companyName: params.companyName,
        countryCode: params.countryCode,
      });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 18_000);

    try {
      const [icp, company, feedbackRules, fastLlm, deepLlm] = await Promise.all([
        this.runtime.db.getIcpProfile(),
        this.runtime.db.getCompanyProfile(),
        this.runtime.db.listFeedbackRules(),
        resolveHunterLlmEndpoint(this.runtime.providers, "fast"),
        resolveHunterLlmEndpoint(this.runtime.providers, "deep"),
      ]);

      const fetcher = new LayeredSiteFetcher({
        db: this.runtime.db,
        cache: this.runtime.cache,
        providers: this.runtime.providers,
        routingMode: "free_oss_first",
        fetchFn: this.adapters.fetchFn,
        dnsLookup: this.adapters.dnsLookup,
      });

      const crawl = await fetcher.crawlSite({
        rootDomain: params.rootDomain,
        countryCode: params.countryCode,
        signal: controller.signal,
        includeNewsAndCareers: false,
      });

      if (!crawl.alive || crawl.pages.length === 0) {
        return {
          alive: false,
          companyName: params.companyName,
          countryCode: params.countryCode,
          channelTier: "unknown",
          score: 58,
          grade: "C",
          summary: `官网暂不可达 (${crawl.deadReasonText || "fetch_failed"})，保留名片基础档案`,
        };
      }

      const category =
        company.categoriesAndProcess.coreCategories[0] ||
        company.categoriesAndProcess.flagshipModels[0] ||
        "industrial B2B buyer";

      const now = new Date().toISOString();
      const qualContext = {
        config: HunterRunConfigSchema.parse({
          category,
          countryCode: params.countryCode || "DE",
          targetCount: 1,
          routingMode: "free_oss_first",
        }),
        icp,
        company,
        feedbackRules,
        queryPack: QueryPackSchema.parse({
          categoryInput: category,
          countryCode: params.countryCode || "DE",
          countryName: params.countryCode || "DE",
          tradeBloc: "OTHER",
          primaryLanguage: "en",
          slots: [
            {
              slot: "category_core",
              language: "en",
              query: `${category} ${params.companyName}`.trim(),
            },
          ],
          generatedAt: now,
        }),
      };

      const s1 = await runStage1FastFilter({
        crawl,
        context: qualContext,
        fastLlmEndpoint: fastLlm,
        signal: controller.signal,
      });

      if (s1.decision === "reject") {
        return {
          alive: true,
          companyName: params.companyName,
          countryCode: params.countryCode,
          channelTier: "unknown",
          score: 48,
          grade: "D",
          summary: s1.reasonText,
        };
      }

      const s2 = await runStage2DeepJudge({
        crawl,
        context: qualContext,
        deepLlmEndpoint: deepLlm ?? fastLlm,
        signal: controller.signal,
      });

      return {
        alive: true,
        companyName: s2.companyName || params.companyName,
        countryCode: s2.countryCode || params.countryCode,
        channelTier: s2.channelTier,
        score: s2.scores.total,
        grade: s2.tier,
        summary: s2.summary,
        icebreakerReason: s2.icebreakerLine,
        productCategories: s2.productCategories,
        certifications: s2.certifications,
        evidenceExcerpts: s2.evidenceClaims.map((ev) => ({
          title: ev.field,
          sourceUrl: ev.sourceUrl,
          excerpt: ev.rawExcerpt,
        })),
        pages: crawl.pages.map((p) => ({
          url: p.finalUrl || p.url,
          slug: p.slug,
          content: p.markdown,
        })),
      };
    } catch (err) {
      return {
        alive: false,
        companyName: params.companyName,
        countryCode: params.countryCode,
        channelTier: "unknown",
        score: 60,
        grade: "C",
        summary: `S2 官网背调降级 (${(err as Error).message})，已先入库名片线索`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private emitBatchProgress(batch: ExpoBatch, cardId: string, cardStatus: string): void {
    const done = batch.cards.filter((c) => c.status !== "pending").length;
    const progress = batch.cards.length > 0 ? Math.round((done / batch.cards.length) * 100) : 100;
    this.runtime.eventBus.publish({
      type: "task.progress",
      topic: "expo",
      taskId: batch.id,
      agentId: "A4",
      data: {
        batchId: batch.id,
        cardId,
        cardStatus,
        processedCards: done,
        totalCards: batch.cards.length,
        progress,
      },
    });
  }

  async listBatches(): Promise<ExpoBatch[]> {
    await this.runtime.ensureInitialized();
    return this.runtime.db.listExpoBatches();
  }

  async getBatch(batchId: string): Promise<ExpoBatch | null> {
    await this.runtime.ensureInitialized();
    return this.runtime.db.getExpoBatch(batchId);
  }

  async listCompanyExpoNotes(domainOrUrl: string): Promise<ExpoNoteRecord[]> {
    await this.runtime.ensureInitialized();
    const rootDomain = normalizeRootDomain(domainOrUrl);
    if (!rootDomain) return [];
    const expoDir = path.join(this.runtime.dataDir, "companies", rootDomain, "expo");
    if (!(await pathExists(expoDir))) return [];
    const files = (await fs.readdir(expoDir)).filter((f) => f.startsWith("note_") && f.endsWith(".json"));
    const notes = await Promise.all(
      files.map((f) => readJsonFile(path.join(expoDir, f), ExpoNoteRecordSchema)),
    );
    return notes
      .filter((n): n is ExpoNoteRecord => n !== null)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}
