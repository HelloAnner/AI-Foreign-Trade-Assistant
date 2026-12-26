import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import {
  PdfAssetMetadataSchema,
  PdfAssetUpdateSchema,
  type PdfAssetMetadata,
  type PdfAssetUpdate,
} from "./schemas.js";
import { atomicWriteFile, type S0FileStore } from "./store.js";

/**
 * Provides minimal browser geometry globals expected by pdfjs-dist in headless
 * Linux/Alpine containers where optional native @napi-rs/canvas is omitted.
 */
function ensurePdfJsDomPolyfills(): void {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.DOMMatrix === "undefined") {
    g.DOMMatrix = class DOMMatrixPolyfill {
      a = 1; b = 0; c = 0; d = 1; e = 0; f = 0;
      m11 = 1; m12 = 0; m21 = 0; m22 = 1; m41 = 0; m42 = 0;
      is2D = true;
      isIdentity = true;
      constructor(init?: number[] | string) {
        if (Array.isArray(init) && init.length >= 6) {
          [this.a, this.b, this.c, this.d, this.e, this.f] = init as [
            number, number, number, number, number, number,
          ];
          this.m11 = this.a; this.m12 = this.b;
          this.m21 = this.c; this.m22 = this.d;
          this.m41 = this.e; this.m42 = this.f;
        }
      }
      multiplySelf() { return this; }
      preMultiplySelf() { return this; }
      translateSelf() { return this; }
      scaleSelf() { return this; }
      invertSelf() { return this; }
    };
  }
  if (typeof g.ImageData === "undefined") {
    g.ImageData = class ImageDataPolyfill {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
        this.data = new Uint8ClampedArray(width * height * 4);
      }
    };
  }
  if (typeof g.Path2D === "undefined") {
    g.Path2D = class Path2DPolyfill {
      addPath() {}
    };
  }
}

export const MAX_PDF_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB per Architecture v4 §5.3

export class AssetValidationError extends Error {
  public readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "AssetValidationError";
    this.statusCode = statusCode;
  }
}

export interface UploadPdfAssetInput {
  buffer: Buffer;
  originalFileName: string;
  title?: string;
  language?: string;
  category?: PdfAssetMetadata["category"];
  skuTags?: string[];
  boundProductIds?: string[];
  description?: string;
}

export interface ParsedPdfPagesResult {
  pageCount: number;
  pages: Array<{ page: number; text: string }>;
  fullText: string;
}

export function sanitizeFileName(rawName: string): string {
  const base = path.basename(rawName || "catalog.pdf").replace(/[^\w.\-\u4e00-\u9fa5]/g, "_");
  return base.toLowerCase().endsWith(".pdf") ? base : `${base}.pdf`;
}

export function assertValidPdfBuffer(buffer: Buffer, maxSizeBytes = MAX_PDF_SIZE_BYTES): void {
  if (!buffer || buffer.length === 0) {
    throw new AssetValidationError("Uploaded PDF file is empty.", 400);
  }
  if (buffer.length > maxSizeBytes) {
    throw new AssetValidationError(
      `PDF exceeds maximum allowed size (${Math.round(maxSizeBytes / (1024 * 1024))} MB).`,
      413,
    );
  }
  const header = buffer.subarray(0, 5).toString("ascii");
  if (header !== "%PDF-") {
    throw new AssetValidationError(
      "Invalid PDF file: missing %PDF- header signature.",
      400,
    );
  }
}

/**
 * Extracts per-page text and page count from a PDF buffer using pdf-parse v2.
 * Falls back gracefully for scanned/image-only or minimal PDFs.
 */
export async function parsePdfBuffer(buffer: Buffer): Promise<ParsedPdfPagesResult> {
  let parser: { getText: () => Promise<{ text?: string; total?: number; pages?: Array<{ num: number; text?: string }> }>; destroy: () => Promise<void> } | null = null;
  try {
    ensurePdfJsDomPolyfills();
    const { PDFParse } = await import("pdf-parse");
    parser = new PDFParse({ data: buffer });
    const result = await parser.getText();
    const pages = (result.pages || []).map((p) => ({
      page: p.num,
      text: (p.text || "").trim(),
    }));
    const fullText = (result.text || pages.map((p) => p.text).join("\n\n")).trim();
    const pageCount = result.total || pages.length || 1;
    return { pageCount, pages, fullText };
  } catch {
    // Fallback: count /Type /Page tokens for synthetic/image-only PDFs
    const ascii = buffer.toString("latin1");
    const pageMatches = ascii.match(/\/Type\s*\/Page\b(?!s)/g);
    const pageCount = Math.max(1, pageMatches ? pageMatches.length : 1);
    return { pageCount, pages: [], fullText: "" };
  } finally {
    await parser?.destroy().catch(() => {});
  }
}

export class PdfAssetManager {
  constructor(private readonly store: S0FileStore) {}

  async listAssets(filter?: {
    productId?: string;
    category?: string;
    language?: string;
    tag?: string;
  }): Promise<PdfAssetMetadata[]> {
    let assets = await this.store.listAssets();
    if (filter?.productId) {
      assets = assets.filter((a) => a.boundProductIds.includes(filter.productId!));
    }
    if (filter?.category) {
      assets = assets.filter((a) => a.category === filter.category);
    }
    if (filter?.language) {
      assets = assets.filter(
        (a) => a.language.toLowerCase() === filter.language!.toLowerCase(),
      );
    }
    if (filter?.tag) {
      const q = filter.tag.toLowerCase();
      assets = assets.filter((a) => a.skuTags.some((t) => t.toLowerCase().includes(q)));
    }
    return assets.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getAsset(assetId: string): Promise<PdfAssetMetadata | null> {
    const assets = await this.store.listAssets();
    return assets.find((a) => a.id === assetId) ?? null;
  }

  async uploadPdfAsset(input: UploadPdfAssetInput): Promise<{
    asset: PdfAssetMetadata;
    pages: Array<{ page: number; text: string }>;
  }> {
    assertValidPdfBuffer(input.buffer);
    await this.store.ensureLayout();

    const now = new Date().toISOString();
    const assetId = `pdf_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
    const safeOrig = sanitizeFileName(input.originalFileName);
    const storedFileName = `${assetId}-${safeOrig}`;
    const sha256 = crypto.createHash("sha256").update(input.buffer).digest("hex");

    const parsed = await parsePdfBuffer(input.buffer);

    const filePath = this.store.getAssetFilePath(storedFileName);
    await atomicWriteFile(filePath, input.buffer);

    if (parsed.pages.length > 0) {
      await this.store.saveAssetExtractedPages(assetId, parsed.pages);
    }

    const cleanBoundProductIds = Array.from(new Set(input.boundProductIds || []));
    const asset = PdfAssetMetadataSchema.parse({
      id: assetId,
      title: input.title?.trim() || safeOrig.replace(/\.pdf$/i, ""),
      originalFileName: safeOrig,
      storedFileName,
      mimeType: "application/pdf",
      sizeBytes: input.buffer.length,
      sha256,
      pageCount: parsed.pageCount,
      language: input.language || "en",
      category: input.category || "catalog",
      skuTags: Array.from(new Set((input.skuTags || []).map((t) => t.trim()).filter(Boolean))),
      boundProductIds: cleanBoundProductIds,
      description: input.description || "",
      extractedTextPreview: parsed.fullText.slice(0, 600),
      hasExtractedPages: parsed.pages.length > 0,
      createdAt: now,
      updatedAt: now,
    });

    const assets = await this.store.listAssets();
    assets.push(asset);
    await this.store.saveAssetsIndex(assets);

    if (cleanBoundProductIds.length > 0) {
      await this.syncBindingsToProducts(assetId, cleanBoundProductIds, "add");
    }

    return { asset, pages: parsed.pages };
  }

  async readAssetBuffer(
    assetId: string,
  ): Promise<{ asset: PdfAssetMetadata; buffer: Buffer } | null> {
    const asset = await this.getAsset(assetId);
    if (!asset) return null;
    const filePath = this.store.getAssetFilePath(asset.storedFileName);
    try {
      const buffer = await fs.readFile(filePath);
      return { asset, buffer };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw err;
    }
  }

  async updateAsset(assetId: string, patchInput: PdfAssetUpdate): Promise<PdfAssetMetadata | null> {
    const patch = PdfAssetUpdateSchema.parse(patchInput);
    const assets = await this.store.listAssets();
    const idx = assets.findIndex((a) => a.id === assetId);
    if (idx === -1) return null;

    const current = assets[idx]!;
    const updated: PdfAssetMetadata = PdfAssetMetadataSchema.parse({
      ...current,
      ...patch,
      skuTags: patch.skuTags
        ? Array.from(new Set(patch.skuTags.map((t) => t.trim()).filter(Boolean)))
        : current.skuTags,
      boundProductIds: patch.boundProductIds
        ? Array.from(new Set(patch.boundProductIds))
        : current.boundProductIds,
      updatedAt: new Date().toISOString(),
    });

    assets[idx] = updated;
    await this.store.saveAssetsIndex(assets);

    if (patch.boundProductIds) {
      await this.syncBindingsToProducts(assetId, updated.boundProductIds, "replace");
    }

    return updated;
  }

  async bindToProducts(assetId: string, productIds: string[]): Promise<PdfAssetMetadata | null> {
    const assets = await this.store.listAssets();
    const idx = assets.findIndex((a) => a.id === assetId);
    if (idx === -1) return null;

    const current = assets[idx]!;
    const merged = Array.from(new Set([...current.boundProductIds, ...productIds]));
    const updated: PdfAssetMetadata = {
      ...current,
      boundProductIds: merged,
      updatedAt: new Date().toISOString(),
    };
    assets[idx] = updated;
    await this.store.saveAssetsIndex(assets);
    await this.syncBindingsToProducts(assetId, productIds, "add");
    return updated;
  }

  async unbindFromProducts(assetId: string, productIds: string[]): Promise<PdfAssetMetadata | null> {
    const assets = await this.store.listAssets();
    const idx = assets.findIndex((a) => a.id === assetId);
    if (idx === -1) return null;

    const removeSet = new Set(productIds);
    const current = assets[idx]!;
    const updated: PdfAssetMetadata = {
      ...current,
      boundProductIds: current.boundProductIds.filter((id) => !removeSet.has(id)),
      updatedAt: new Date().toISOString(),
    };
    assets[idx] = updated;
    await this.store.saveAssetsIndex(assets);
    await this.syncBindingsToProducts(assetId, productIds, "remove");
    return updated;
  }

  async deleteAsset(assetId: string): Promise<boolean> {
    const assets = await this.store.listAssets();
    const idx = assets.findIndex((a) => a.id === assetId);
    if (idx === -1) return false;

    const [removed] = assets.splice(idx, 1);
    await this.store.saveAssetsIndex(assets);

    if (removed) {
      await fs.unlink(this.store.getAssetFilePath(removed.storedFileName)).catch(() => {});
      await fs.unlink(this.store.getAssetPagesPath(assetId)).catch(() => {});
      await this.syncBindingsToProducts(assetId, [], "replace");
    }
    return true;
  }

  private async syncBindingsToProducts(
    assetId: string,
    productIds: string[],
    mode: "add" | "remove" | "replace",
  ): Promise<void> {
    const profile = await this.store.getCompanyProfile();
    if (profile.products.length === 0) return;

    const targetSet = new Set(productIds);
    let changed = false;
    const now = new Date().toISOString();

    for (const product of profile.products) {
      const has = product.boundAssetIds.includes(assetId);
      if (mode === "add" && targetSet.has(product.id) && !has) {
        product.boundAssetIds.push(assetId);
        product.updatedAt = now;
        changed = true;
      } else if (mode === "remove" && targetSet.has(product.id) && has) {
        product.boundAssetIds = product.boundAssetIds.filter((id) => id !== assetId);
        product.updatedAt = now;
        changed = true;
      } else if (mode === "replace") {
        const shouldHave = targetSet.has(product.id);
        if (shouldHave && !has) {
          product.boundAssetIds.push(assetId);
          product.updatedAt = now;
          changed = true;
        } else if (!shouldHave && has) {
          product.boundAssetIds = product.boundAssetIds.filter((id) => id !== assetId);
          product.updatedAt = now;
          changed = true;
        }
      }
    }

    if (changed) {
      await this.store.saveCompanyProfile(profile);
    }
  }
}
