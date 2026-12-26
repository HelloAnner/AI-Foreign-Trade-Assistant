import fs from "node:fs/promises";
import path from "node:path";
import type { AccountProfile, RadarSnapshot } from "@fta/shared";
import { S0FileStore } from "@fta/s0-playbook";
import type { FileWorkspaceDb } from "@fta/core";
import {
  AttachmentCandidateSchema,
  type AttachmentCandidate,
  type OutreachLanguage,
  type OutreachScenario,
} from "./schemas.js";

export const MAX_SINGLE_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_TOTAL_ATTACHMENTS_BYTES = 10 * 1024 * 1024; // 10 MB combined

export interface VerifiedAttachmentFile {
  assetId: string;
  filename: string;
  absolutePath: string;
  sizeBytes: number;
}

/**
 * Validates that every requested PDF attachment exists on disk, begins with %PDF-,
 * and respects the 10 MB individual & combined size guardrail (PDF #3 §4.2 Gate 4).
 */
export async function verifyAttachmentFiles(
  filePaths: string[],
): Promise<{
  ok: boolean;
  files: VerifiedAttachmentFile[];
  totalBytes: number;
  errors: string[];
}> {
  const files: VerifiedAttachmentFile[] = [];
  const errors: string[] = [];
  let totalBytes = 0;

  for (const rawPath of filePaths) {
    const absPath = path.resolve(rawPath);
    const filename = path.basename(absPath);
    try {
      const stat = await fs.stat(absPath);
      if (!stat.isFile()) {
        errors.push(`Attachment "${filename}" is not a regular file.`);
        continue;
      }
      if (stat.size <= 0) {
        errors.push(`Attachment "${filename}" is empty (0 bytes).`);
        continue;
      }
      if (stat.size > MAX_SINGLE_ATTACHMENT_BYTES) {
        errors.push(
          `Attachment "${filename}" exceeds 10 MB limit (${(stat.size / (1024 * 1024)).toFixed(2)} MB).`,
        );
        continue;
      }

      // Check %PDF- magic bytes on first 5 bytes
      const fh = await fs.open(absPath, "r");
      try {
        const headerBuf = Buffer.alloc(5);
        await fh.read(headerBuf, 0, 5, 0);
        if (headerBuf.toString("ascii") !== "%PDF-") {
          errors.push(`Attachment "${filename}" is not a valid PDF (missing %PDF- header).`);
          continue;
        }
      } finally {
        await fh.close();
      }

      totalBytes += stat.size;
      files.push({
        assetId: filename,
        filename,
        absolutePath: absPath,
        sizeBytes: stat.size,
      });
    } catch (err) {
      errors.push(
        `Attachment "${filename}" unreadable: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`,
      );
    }
  }

  if (totalBytes > MAX_TOTAL_ATTACHMENTS_BYTES) {
    errors.push(
      `Combined PDF attachments size ${(totalBytes / (1024 * 1024)).toFixed(2)} MB exceeds 10 MB email limit.`,
    );
  }

  return {
    ok: errors.length === 0,
    files,
    totalBytes,
    errors,
  };
}

function tokenizeKeywords(values: string[]): Set<string> {
  const out = new Set<string>();
  for (const v of values) {
    for (const tok of v.toLowerCase().split(/[^a-z0-9\u4e00-\u9fa5]+/)) {
      if (tok.length >= 2) out.add(tok);
    }
  }
  return out;
}

/**
 * Discovers, scores, and auto-selects matching Product PDFs & Personalized Expo Proposals
 * across:
 *   1. S0 Playbook PDF Weapon Bookshelf (data/company/assets/index.json)
 *   2. Core Workspace Company Assets (data/company/assets/manifest.json)
 *   3. Company-specific Expo 55s Proposal PDFs (data/companies/<rootDomain>/expo/proposal-*.pdf)
 *
 * Strictly enforces PDF #3 Table 4 scenario attachment rules:
 *   - cold_outreach: selectedByDefault = false (no heavy attachment on first cold mail)
 *   - expo_followup: auto-selects personalized proposal PDF + best category catalog PDF (<= 10MB)
 *   - radar_strike:  auto-selects matching certification / test report / product comparison PDF
 */
export async function matchProductPdfAttachments(params: {
  dataDir: string;
  db: FileWorkspaceDb;
  rootDomain: string;
  profile: AccountProfile;
  scenario: OutreachScenario;
  language: OutreachLanguage;
  latestRadar?: RadarSnapshot | null;
  extraQueryTerms?: string[];
  explicitAssetIds?: string[];
}): Promise<{
  candidates: AttachmentCandidate[];
  selectedIds: string[];
  totalSelectedBytes: number;
}> {
  const rawCandidates: AttachmentCandidate[] = [];
  const seenPaths = new Set<string>();

  const buyerKeywords = tokenizeKeywords([
    ...params.profile.productCategories,
    ...params.profile.certifications,
    ...params.profile.hsCodes,
    ...params.profile.tags,
    params.profile.summary,
    params.latestRadar?.diffSummary ?? "",
    params.latestRadar?.signalType ?? "",
    ...(params.extraQueryTerms ?? []),
  ]);

  // 1) Personalized Expo Booth Proposal PDFs inside data/companies/<rootDomain>/expo/
  const expoDir = path.join(params.dataDir, "companies", params.rootDomain, "expo");
  try {
    const entries = await fs.readdir(expoDir);
    for (const fileName of entries.filter((f) => f.toLowerCase().endsWith(".pdf")).sort().reverse()) {
      const absPath = path.join(expoDir, fileName);
      if (seenPaths.has(absPath)) continue;
      const stat = await fs.stat(absPath).catch(() => null);
      if (!stat || !stat.isFile() || stat.size <= 0 || stat.size > MAX_SINGLE_ATTACHMENT_BYTES) continue;
      seenPaths.add(absPath);

      const isExpo = params.scenario === "expo_followup";
      rawCandidates.push(
        AttachmentCandidateSchema.parse({
          assetId: `expo:${fileName}`,
          filename: fileName,
          absolutePath: absPath,
          relativePath: path.relative(params.dataDir, absPath),
          sizeBytes: stat.size,
          source: "expo_proposal",
          kind: "custom_proposal",
          language: params.language,
          skuTags: ["expo", "proposal", params.rootDomain],
          score: isExpo ? 98 : 45,
          matchReasons: isExpo
            ? ["Personalized 55s Expo Booth Proposal PDF for this buyer"]
            : ["Previous personalized proposal PDF on file"],
          selectedByDefault: false,
        }),
      );
    }
  } catch {
    // No expo directory or no proposals yet
  }

  // 2) S0 Playbook PDF Weapon Bookshelf (data/company/assets/index.json)
  const s0Store = new S0FileStore(params.dataDir);
  const s0Assets = await s0Store.listAssets().catch(() => []);
  for (const asset of s0Assets) {
    const absPath = s0Store.getAssetFilePath(asset.storedFileName);
    if (seenPaths.has(absPath)) continue;
    const stat = await fs.stat(absPath).catch(() => null);
    if (!stat || !stat.isFile() || stat.size <= 0 || stat.size > MAX_SINGLE_ATTACHMENT_BYTES) continue;
    seenPaths.add(absPath);

    const { score, reasons } = scoreAssetFit({
      filename: asset.originalFileName,
      title: asset.title,
      kind: asset.category,
      language: asset.language,
      skuTags: asset.skuTags,
      extractedText: asset.extractedTextPreview,
      buyerKeywords,
      targetLanguage: params.language,
      scenario: params.scenario,
      latestRadar: params.latestRadar,
    });

    rawCandidates.push(
      AttachmentCandidateSchema.parse({
        assetId: asset.id,
        filename: asset.originalFileName,
        absolutePath: absPath,
        relativePath: path.relative(params.dataDir, absPath),
        sizeBytes: stat.size,
        source: "s0_asset",
        kind: asset.category,
        language: asset.language,
        skuTags: asset.skuTags,
        score,
        matchReasons: reasons,
        selectedByDefault: false,
      }),
    );
  }

  // 3) FileWorkspaceDb Company Assets Manifest (data/company/assets/manifest.json)
  const coreAssets = await params.db.listCompanyAssets().catch(() => []);
  for (const asset of coreAssets) {
    const absPath = path.isAbsolute(asset.storedPath)
      ? asset.storedPath
      : path.resolve(params.dataDir, asset.storedPath);
    if (seenPaths.has(absPath)) continue;
    const stat = await fs.stat(absPath).catch(() => null);
    if (!stat || !stat.isFile() || stat.size <= 0 || stat.size > MAX_SINGLE_ATTACHMENT_BYTES) continue;
    seenPaths.add(absPath);

    const { score, reasons } = scoreAssetFit({
      filename: asset.filename,
      title: asset.filename,
      kind: asset.kind,
      language: asset.language,
      skuTags: asset.skuTags,
      extractedText: asset.extractedSummary ?? "",
      buyerKeywords,
      targetLanguage: params.language,
      scenario: params.scenario,
      latestRadar: params.latestRadar,
    });

    rawCandidates.push(
      AttachmentCandidateSchema.parse({
        assetId: asset.id,
        filename: asset.filename,
        absolutePath: absPath,
        relativePath: path.relative(params.dataDir, absPath),
        sizeBytes: stat.size,
        source: "company_asset",
        kind: asset.kind,
        language: asset.language,
        skuTags: asset.skuTags,
        score,
        matchReasons: reasons,
        selectedByDefault: false,
      }),
    );
  }

  // Sort candidates by score descending
  const candidates = rawCandidates.sort((a, b) => b.score - a.score || a.sizeBytes - b.sizeBytes);

  // Determine default selection respecting scenario policy & <= 10 MB budget
  const selectedIds: string[] = [];
  let totalSelectedBytes = 0;

  if (params.explicitAssetIds !== undefined) {
    const requestedSet = new Set(params.explicitAssetIds);
    for (const c of candidates) {
      if (requestedSet.has(c.assetId) && totalSelectedBytes + c.sizeBytes <= MAX_TOTAL_ATTACHMENTS_BYTES) {
        c.selectedByDefault = true;
        selectedIds.push(c.assetId);
        totalSelectedBytes += c.sizeBytes;
      }
    }
  } else if (params.scenario === "cold_outreach") {
    // PDF #3 Table 4: Cold email defaults to NO heavy attachment to protect deliverability
  } else if (params.scenario === "expo_followup") {
    // Auto-select custom booth proposal (if any) + top matching product catalog (max 2 PDFs, <= 10MB)
    const expoProposal = candidates.find((c) => c.source === "expo_proposal");
    if (expoProposal && expoProposal.sizeBytes <= MAX_TOTAL_ATTACHMENTS_BYTES) {
      expoProposal.selectedByDefault = true;
      selectedIds.push(expoProposal.assetId);
      totalSelectedBytes += expoProposal.sizeBytes;
    }
    const topCatalog = candidates.find(
      (c) => c.source !== "expo_proposal" && totalSelectedBytes + c.sizeBytes <= MAX_TOTAL_ATTACHMENTS_BYTES,
    );
    if (topCatalog) {
      topCatalog.selectedByDefault = true;
      selectedIds.push(topCatalog.assetId);
      totalSelectedBytes += topCatalog.sizeBytes;
    }
  } else if (params.scenario === "radar_strike") {
    // Auto-select top 1 signal-matched certification / test report / spec catalog (<= 10MB)
    const topMatch = candidates.find((c) => c.sizeBytes <= MAX_TOTAL_ATTACHMENTS_BYTES);
    if (topMatch) {
      topMatch.selectedByDefault = true;
      selectedIds.push(topMatch.assetId);
      totalSelectedBytes += topMatch.sizeBytes;
    }
  }

  return { candidates, selectedIds, totalSelectedBytes };
}

function scoreAssetFit(params: {
  filename: string;
  title: string;
  kind: string;
  language: string;
  skuTags: string[];
  extractedText: string;
  buyerKeywords: Set<string>;
  targetLanguage: OutreachLanguage;
  scenario: OutreachScenario;
  latestRadar?: RadarSnapshot | null;
}): { score: number; reasons: string[] } {
  let score = 40;
  const reasons: string[] = [];

  const assetLang = (params.language || "en").toLowerCase().slice(0, 2);
  if (assetLang === params.targetLanguage) {
    score += 22;
    reasons.push(`Matches target language (${params.targetLanguage.toUpperCase()})`);
  } else if (assetLang === "en") {
    score += 10;
    reasons.push("Universal English technical PDF");
  }

  const assetTokens = tokenizeKeywords([
    params.filename,
    params.title,
    ...params.skuTags,
    params.extractedText.slice(0, 300),
  ]);

  const overlap: string[] = [];
  for (const tok of assetTokens) {
    if (params.buyerKeywords.has(tok)) overlap.push(tok);
  }
  if (overlap.length > 0) {
    const bonus = Math.min(28, overlap.length * 9);
    score += bonus;
    reasons.push(`SKU/category match: ${overlap.slice(0, 4).join(", ")}`);
  }

  const kindNorm = params.kind.toLowerCase();
  if (params.scenario === "expo_followup" && /catalog|brochure/.test(kindNorm)) {
    score += 10;
    reasons.push("Product catalog prioritized for Expo follow-up");
  }
  if (params.scenario === "radar_strike") {
    const sig = params.latestRadar?.signalType ?? "";
    if (
      (sig === "rfq_tender" || sig === "dual_sourcing") &&
      /cert|test|audit|quality/.test(kindNorm)
    ) {
      score += 18;
      reasons.push(`Certification/test pack matches radar signal (${sig})`);
    } else if (
      (sig === "new_product_line" || sig === "factory_expansion") &&
      /catalog|spec|price/.test(kindNorm)
    ) {
      score += 16;
      reasons.push(`Product spec catalog matches radar signal (${sig})`);
    }
  }

  if (reasons.length === 0) {
    reasons.push("Available S0 PDF asset");
  }

  return { score: Math.min(100, score), reasons };
}
