import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  ExpoNoteRecordSchema,
  classifyDmuTitle,
  computeEmailGateDecision,
  computeMergedGrade,
  normalizeRootDomain,
  type AccountGrade,
  type AccountScore,
  type AccountSource,
  type ExpoNoteRecord,
  type TradeBloc,
} from "@fta/shared";
import {
  atomicWriteJson,
  ensureDir,
  type FileWorkspaceDb,
  type SseEventBus,
  type ThreeTierCacheService,
} from "@fta/core";
import { EmailVerifierService } from "@fta/contact-score";
import { isValidRfc5322Email } from "./post-validator.js";
import type { DomainMergeInput, DomainMergeResult } from "./types.js";

function inferTradeBlocFromCountry(countryCode: string): TradeBloc {
  const cc = countryCode.toUpperCase();
  if (["DE", "AT", "CH"].includes(cc)) return "DACH";
  if (["GB", "UK"].includes(cc)) return "UK";
  if (["US", "CA", "MX"].includes(cc)) return "USMCA";
  if (["AE", "SA", "QA", "KW", "BH", "OM"].includes(cc)) return "GCC";
  if (["BR", "CL", "CO", "AR", "PE"].includes(cc)) return "LATAM";
  if (["SG", "MY", "TH", "VN", "ID", "PH"].includes(cc)) return "ASEAN";
  if (["FR", "IT", "ES", "NL", "BE", "PL", "SE", "DK", "FI", "CZ", "PT", "IE", "HU", "RO"].includes(cc)) {
    return "EU-27";
  }
  return "OTHER";
}

function inferTimezoneFromCountry(countryCode: string): string {
  const map: Record<string, string> = {
    DE: "Europe/Berlin",
    AT: "Europe/Vienna",
    CH: "Europe/Zurich",
    FR: "Europe/Paris",
    IT: "Europe/Rome",
    ES: "Europe/Madrid",
    NL: "Europe/Amsterdam",
    BE: "Europe/Brussels",
    PL: "Europe/Warsaw",
    GB: "Europe/London",
    UK: "Europe/London",
    US: "America/New_York",
    CA: "America/Toronto",
    MX: "America/Mexico_City",
    BR: "America/Sao_Paulo",
    AE: "Asia/Dubai",
    SA: "Asia/Riyadh",
    JP: "Asia/Tokyo",
    KR: "Asia/Seoul",
    CN: "Asia/Shanghai",
    SG: "Asia/Singapore",
    AU: "Australia/Sydney",
  };
  return map[countryCode.toUpperCase()] ?? "UTC";
}

function defaultIncomingScore(input: DomainMergeInput): number {
  if (input.backcheck && typeof input.backcheck.score === "number") {
    return input.backcheck.score;
  }
  // Baseline heuristic score when S2 backcheck is skipped or website is offline
  let score = input.isExpoFaceToFace ? 66 : 58;
  if (input.contact?.email && isValidRfc5322Email(input.contact.email)) score += 6;
  if (input.contact?.whatsappE164) score += 4;
  if (input.boothNotes && input.boothNotes.trim().length > 8) score += 5;
  return Math.min(82, score);
}

/**
 * Atomic Domain Merge & Monotonic Grade Upgrade Engine (PDF #3 VDGS9D6Q §2.3):
 * - Uses normalized rootDomain as global unique primary key
 * - Acquires per-domain lock ("expo-merge:<rootDomain>") to serialize concurrent cards
 * - Append-only merge: NEVER overwrites historical evidence.json or outreach/ history
 * - Applies monotonic computeMergedGrade (D < C < B < A, +15 score boost for face-to-face expo cards)
 * - Upserts business card contact into dmu-contacts.json with discoveryLevel="expo_card" (base trust 94)
 * - Persists card image + expo note record under data/companies/<rootDomain>/expo/
 */
export class ExpoDomainMergeEngine {
  private readonly verifier?: EmailVerifierService;

  constructor(
    private readonly db: FileWorkspaceDb,
    private readonly eventBus: SseEventBus,
    cache?: ThreeTierCacheService,
  ) {
    if (cache) {
      this.verifier = new EmailVerifierService({
        cache,
        reacherEnabled: false,
      });
    }
  }

  async merge(input: DomainMergeInput): Promise<DomainMergeResult> {
    const rootDomain = normalizeRootDomain(input.rootDomain);
    if (!rootDomain) {
      throw new Error(`Invalid rootDomain for expo merge: ${input.rootDomain}`);
    }

    // Use a distinct outer lock namespace ("expo-merge:") because FileWorkspaceDb methods
    // acquire "company:<rootDomain>" internally and AsyncKeyLock is non-reentrant.
    return this.db.lock.run(`expo-merge:${rootDomain}`, async () => {
      const now = new Date().toISOString();
      const existing = await this.db.getAccount(rootDomain);
      const mergedExistingAccount = existing !== null;

      const incomingScore = defaultIncomingScore(input);
      const existingScore = existing?.score.total ?? 0;
      const existingGrade: AccountGrade = existing?.grade ?? "D";
      // Prevent stacking duplicate +15 boosts when multiple colleagues from the same company
      // hand over business cards at the exact same trade show (idempotent per expo).
      const alreadyBoostedAtThisExpo = Boolean(existing?.tags.includes(`expo:${input.expoName}`));
      const applyFaceToFaceBoost = input.isExpoFaceToFace && !alreadyBoostedAtThisExpo;

      const mergedGradeCalc = mergedExistingAccount
        ? computeMergedGrade(existingScore, existingGrade, incomingScore, applyFaceToFaceBoost)
        : computeMergedGrade(0, "D", incomingScore, applyFaceToFaceBoost);

      // Build sources to append (compatible with both D1 expo_batch_ocr and VDGS9D6Q expo_batch_card)
      const sourcesToAdd: AccountSource[] = [];
      if (input.source === "expo_batch_card" || input.source === "expo_batch_ocr") {
        sourcesToAdd.push("expo_batch_ocr", "expo_batch_card");
      } else {
        sourcesToAdd.push(input.source);
      }

      // Detect cross-source merge (e.g. cold keyword_search + expo card)
      const hadNonExpoSource = Boolean(
        existing?.sources.some(
          (s) => s !== "expo_batch_ocr" && s !== "expo_batch_card" && s !== "expo_booth_qr" && s !== "expo_exhibitor",
        ),
      );

      const newTags = new Set<string>(existing?.tags ?? []);
      newTags.add(`expo:${input.expoName}`);
      if (input.boothNo) newTags.add(`booth:${input.boothNo}`);
      if (mergedExistingAccount) {
        newTags.add("多来源合并");
        if (mergedGradeCalc.upgraded || hadNonExpoSource) {
          newTags.add("多来源合并跃升");
        }
      }

      // Preserve stronger score dimensions while elevating total to mergedGradeCalc.totalScore
      const incomingBreakdown: AccountScore = {
        total: mergedGradeCalc.totalScore,
        categoryFit: Math.max(existing?.score.categoryFit ?? 0, input.backcheck?.score ?? incomingScore),
        oemPotential: Math.max(existing?.score.oemPotential ?? 0, input.isExpoFaceToFace ? 82 : 65),
        volumeFit: Math.max(existing?.score.volumeFit ?? 0, 68),
        dmuReachability: Math.max(
          existing?.score.dmuReachability ?? 0,
          input.contact?.email ? 94 : input.contact?.whatsappE164 ? 80 : 60,
        ),
      };

      const countryCode =
        (existing?.countryCode && existing.countryCode !== "UN" ? existing.countryCode : undefined) ??
        (input.backcheck?.countryCode && input.backcheck.countryCode !== "UN"
          ? input.backcheck.countryCode
          : undefined) ??
        (input.countryCode && input.countryCode !== "UN" ? input.countryCode : "UN");

      const expoSummaryLine = [
        `[${input.expoName}${input.boothNo ? ` · 展位 ${input.boothNo}` : ""}]`,
        input.contact?.fullName ? `对接人 ${input.contact.fullName}${input.contact.title ? ` (${input.contact.title})` : ""}` : "",
        input.boothNotes ? `现场备注：${input.boothNotes}` : "",
      ]
        .filter(Boolean)
        .join(" ");

      // Append expo context without wiping historical summary or backcheck summary
      const summaryParts = new Set<string>();
      if (existing?.summary) summaryParts.add(existing.summary.trim());
      if (input.backcheck?.summary && (!existing?.summary || !existing.summary.includes(input.backcheck.summary.slice(0, 30)))) {
        summaryParts.add(input.backcheck.summary.trim());
      }
      if (expoSummaryLine) summaryParts.add(expoSummaryLine);

      const channelTier =
        existing?.channelTier && existing.channelTier !== "unknown"
          ? existing.channelTier
          : (input.backcheck?.channelTier ?? "unknown");

      const account = await this.db.upsertAccount({
        rootDomain,
        companyName:
          existing?.companyName ||
          input.backcheck?.companyName ||
          input.companyName ||
          rootDomain,
        websiteUrl: existing?.websiteUrl || input.websiteUrl || `https://${rootDomain}`,
        countryCode,
        tradeBloc:
          existing?.tradeBloc && existing.tradeBloc !== "OTHER"
            ? existing.tradeBloc
            : inferTradeBlocFromCountry(countryCode),
        preferredLanguage: existing?.preferredLanguage || input.language || "en",
        timezone:
          existing?.timezone && existing.timezone !== "UTC"
            ? existing.timezone
            : inferTimezoneFromCountry(countryCode),
        channelTier,
        grade: mergedGradeCalc.grade,
        score: incomingBreakdown,
        sources: sourcesToAdd,
        status:
          existing?.status && existing.status !== "discovered"
            ? existing.status
            : mergedGradeCalc.grade === "D"
              ? "disqualified"
              : "qualified",
        summary: Array.from(summaryParts).join("\n"),
        icebreakerReason:
          input.boothNotes ||
          existing?.icebreakerReason ||
          input.backcheck?.icebreakerReason ||
          expoSummaryLine,
        productCategories: Array.from(
          new Set([
            ...(existing?.productCategories ?? []),
            ...(input.backcheck?.productCategories ?? []),
          ]),
        ),
        certifications: Array.from(
          new Set([
            ...(existing?.certifications ?? []),
            ...(input.backcheck?.certifications ?? []),
          ]),
        ),
        tags: Array.from(newTags),
      });

      // Persist card image & structured expo note under data/companies/<rootDomain>/expo/
      const expoDir = path.join(this.db.dataDir, "companies", rootDomain, "expo");
      await ensureDir(expoDir);

      let savedCardImagePath: string | undefined;
      if (input.cardImageBuffer && input.cardImageBuffer.byteLength > 0) {
        const ext =
          input.cardImageMimeType === "image/png"
            ? "png"
            : input.cardImageMimeType === "image/webp"
              ? "webp"
              : "jpg";
        const cardImgAbs = path.join(expoDir, `card-${input.cardId}.${ext}`);
        await fs.writeFile(cardImgAbs, input.cardImageBuffer);
        savedCardImagePath = path.relative(this.db.dataDir, cardImgAbs);
      }

      const noteId = `note_${input.cardId}`;
      const noteRecord: ExpoNoteRecord = ExpoNoteRecordSchema.parse({
        id: noteId,
        batchId: input.batchId,
        cardId: input.cardId,
        rootDomain,
        expoName: input.expoName,
        expoDate: input.expoDate,
        source: input.source,
        boothNo: input.boothNo,
        contactName: input.contact?.fullName,
        contactTitle: input.contact?.title,
        contactEmail: input.contact?.email,
        whatsappE164: input.contact?.whatsappE164,
        boothNotes: input.boothNotes ?? "",
        voiceNoteTranscript: input.voiceNoteTranscript,
        cardImagePath: savedCardImagePath,
        customPdfPath: input.customPdfPath,
        domainResolution: input.domainResolution,
        mergedExistingAccount,
        upgradedGrade: mergedGradeCalc.upgraded,
        previousGrade: mergedExistingAccount ? existingGrade : undefined,
        newGrade: mergedGradeCalc.grade,
        createdAt: now,
      });
      await atomicWriteJson(path.join(expoDir, `${noteId}.json`), noteRecord);

      // Append evidence item (append-only, never overwrites historical evidence.json)
      await this.db.addEvidence(rootDomain, {
        kind: "expo_card_ocr",
        sourceUrl: input.websiteUrl || `https://${rootDomain}`,
        cachedPagePath: savedCardImagePath,
        title: `${input.expoName} · ${input.source === "expo_exhibitor" ? "参展商目录" : "展会名片直识"}`,
        excerpt:
          expoSummaryLine ||
          `来自 ${input.expoName} 的客户记录（域名补全方式：${input.domainResolution}）`,
        matchedDimensions: [
          input.source,
          `domain:${input.domainResolution}`,
          ...(mergedGradeCalc.upgraded ? [`upgrade:${existingGrade}->${mergedGradeCalc.grade}`] : []),
        ],
        capturedByAgent: "A4",
        sha256: input.cardImageBuffer
          ? crypto.createHash("sha256").update(input.cardImageBuffer).digest("hex")
          : undefined,
      });

      if (input.backcheck?.evidenceExcerpts) {
        for (const ev of input.backcheck.evidenceExcerpts.slice(0, 4)) {
          await this.db.addEvidence(rootDomain, {
            kind: "official_page",
            sourceUrl: ev.sourceUrl || `https://${rootDomain}`,
            title: ev.title,
            excerpt: ev.excerpt,
            matchedDimensions: ["expo_s2_backcheck"],
            capturedByAgent: "A2",
          });
        }
      }

      // Upsert DMU contact from business card (discoveryLevel: "expo_card", base trust 94)
      let upsertedContact = undefined;
      if (input.contact && input.contact.fullName.trim()) {
        const emailRaw = input.contact.email?.trim().toLowerCase();
        const emailSyntaxOk = isValidRfc5322Email(emailRaw);
        let confidenceScore = 0;
        let mxOk = false;
        let mxHosts: string[] = [];
        let hasSpf = false;
        let hasDmarc = false;
        let isDisposable = false;
        let isRoleBased = false;

        if (emailRaw && emailSyntaxOk) {
          // Per VDGS9D6Q §2.3: business card direct contact has base trust 94 (superior to web scrape)
          confidenceScore = input.isExpoFaceToFace ? 94 : 86;
          if ((input.contact.emailConfidence ?? 90) < 80) {
            confidenceScore = Math.min(confidenceScore, 76); // yellow manual_review until quick-fixed
          }

          if (this.verifier && !input.skipEmailVerification) {
            try {
              const verified = await this.verifier.verify({
                email: emailRaw,
                discoveryLevel: "expo_card",
                hasVerifiedEvidence: true,
                isNamedPerson: !/^(info|sales|contact|office|admin|hello|support)@/i.test(emailRaw),
                byokVerified: false,
                skipCache: false,
                skipSmtp: true,
              });
              mxOk = verified.g2MxOk;
              mxHosts = verified.mxHosts;
              hasSpf = verified.hasSpf;
              hasDmarc = verified.hasDmarc;
              isDisposable = verified.isDisposable;
              isRoleBased = verified.isRoleBased;
              if (verified.isDisposable) {
                confidenceScore = 15;
              } else if (verified.g2MxOk) {
                confidenceScore = Math.max(confidenceScore, verified.confidenceScore);
              }
            } catch {
              // Keep card-based confidence when offline/DNS timeout
            }
          }
        }

        const titleInfo = classifyDmuTitle(input.contact.title ?? "");
        const contactNotes = [
          `[${input.expoName}${input.boothNo ? ` · ${input.boothNo}` : ""}]`,
          input.boothNotes || "",
        ]
          .filter(Boolean)
          .join(" ");

        upsertedContact = await this.db.upsertDmuContact(rootDomain, {
          fullName: input.contact.fullName.trim(),
          title: input.contact.title?.trim() ?? "",
          normalizedRole: titleInfo.normalizedRole,
          dmuPriority: titleInfo.dmuPriority,
          dmuScore: Math.max(titleInfo.dmuScore, input.isExpoFaceToFace ? 88 : 70),
          email: emailSyntaxOk ? emailRaw : undefined,
          phone: input.contact.phone,
          whatsapp: input.contact.whatsappE164,
          discoveryLevel: "expo_card",
          language: input.language || "en",
          timezone: account.timezone,
          notes: contactNotes || undefined,
          evidenceRefs: [noteId],
          verification: {
            g1SyntaxOk: emailSyntaxOk,
            isDisposable,
            isRoleBased,
            g2MxOk: mxOk,
            mxHosts,
            hasSpf,
            hasDmarc,
            g3SmtpChecked: false,
            smtpDeliverable: "skipped",
            isCatchAll: false,
            confidenceScore,
            gateDecision: computeEmailGateDecision(confidenceScore, isDisposable),
            verifiedAt: now,
          },
        });

        this.eventBus.publish({
          type: "dmu.verified",
          topic: "expo",
          taskId: input.batchId,
          rootDomain,
          agentId: "A4",
          data: {
            cardId: input.cardId,
            contactId: upsertedContact.id,
            fullName: upsertedContact.fullName,
            email: upsertedContact.email,
            confidenceScore: upsertedContact.verification.confidenceScore,
            gateDecision: upsertedContact.verification.gateDecision,
          },
        });
      }

      this.eventBus.publish({
        type: "account.updated",
        topic: "expo",
        taskId: input.batchId,
        rootDomain,
        agentId: "A4",
        data: {
          cardId: input.cardId,
          rootDomain,
          companyName: account.companyName,
          mergedExistingAccount,
          upgradedGrade: mergedGradeCalc.upgraded,
          previousGrade: mergedExistingAccount ? existingGrade : undefined,
          grade: account.grade,
          totalScore: account.score.total,
          sources: account.sources,
          domainResolution: input.domainResolution,
        },
      });

      return {
        rootDomain,
        account,
        mergedExistingAccount,
        upgradedGrade: mergedGradeCalc.upgraded,
        previousGrade: mergedExistingAccount ? existingGrade : undefined,
        newGrade: account.grade,
        previousScore: mergedExistingAccount ? existingScore : undefined,
        newScore: account.score.total,
        contact: upsertedContact,
        noteRecord,
        savedCardImagePath,
        sourcesAdded: sourcesToAdd,
      };
    });
  }
}
