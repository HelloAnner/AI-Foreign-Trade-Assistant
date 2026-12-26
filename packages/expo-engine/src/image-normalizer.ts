import crypto from "node:crypto";
import fs from "node:fs/promises";
import type { NormalizedImageResult, RawCardImageInput } from "./types.js";

const MAX_LONG_EDGE_PX = 1600;
const MAX_TARGET_BYTES = 800 * 1024; // 800 KB target per VDGS9D6Q §2.1

type SharpFactory = (input: Buffer, options?: { failOn?: string }) => {
  metadata: () => Promise<{ width?: number; height?: number; orientation?: number; format?: string }>;
  rotate: () => ReturnType<SharpFactory>;
  resize: (opts: {
    width?: number;
    height?: number;
    fit?: "inside";
    withoutEnlargement?: boolean;
  }) => ReturnType<SharpFactory>;
  jpeg: (opts: { quality: number; mozjpeg?: boolean }) => ReturnType<SharpFactory>;
  toBuffer: (opts: { resolveWithObject: true }) => Promise<{
    data: Buffer;
    info: { width: number; height: number; size: number; format: string };
  }>;
};

let cachedSharp: SharpFactory | null | undefined;

async function loadOptionalSharp(): Promise<SharpFactory | null> {
  if (cachedSharp !== undefined) return cachedSharp;
  try {
    const mod = (await import(/* webpackIgnore: true */ "sharp" as string)) as {
      default?: SharpFactory;
    };
    cachedSharp = mod.default ?? (mod as unknown as SharpFactory);
    return cachedSharp;
  } catch {
    cachedSharp = null;
    return null;
  }
}

export function detectImageMimeType(
  buf: Buffer,
  hint?: string,
): "image/jpeg" | "image/png" | "image/webp" {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return "image/png";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  const low = (hint ?? "").toLowerCase();
  if (low.includes("png")) return "image/png";
  if (low.includes("webp")) return "image/webp";
  return "image/jpeg";
}

/**
 * Pure-TS JPEG EXIF Orientation (tag 0x0112) reader.
 * Returns 1..8 when present in APP1/Exif segment, or undefined.
 */
export function readJpegExifOrientation(buf: Buffer): number | undefined {
  if (buf.length < 14 || buf[0] !== 0xff || buf[1] !== 0xd8) return undefined;
  let offset = 2;
  while (offset + 4 < buf.length) {
    if (buf[offset] !== 0xff) break;
    const marker = buf[offset + 1];
    offset += 2;
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) break;

    if (marker === 0xe1 && segLen >= 16) {
      const exifStart = offset + 2;
      if (buf.subarray(exifStart, exifStart + 6).toString("ascii") === "Exif\0\0") {
        const tiffStart = exifStart + 6;
        if (tiffStart + 8 > buf.length) return undefined;
        const endian = buf.subarray(tiffStart, tiffStart + 2).toString("ascii");
        const little = endian === "II";
        if (!little && endian !== "MM") return undefined;

        const readU16 = (pos: number) => (little ? buf.readUInt16LE(pos) : buf.readUInt16BE(pos));
        const readU32 = (pos: number) => (little ? buf.readUInt32LE(pos) : buf.readUInt32BE(pos));

        const ifdOffset = readU32(tiffStart + 4);
        const ifdStart = tiffStart + ifdOffset;
        if (ifdStart + 2 > buf.length) return undefined;
        const entryCount = readU16(ifdStart);
        for (let i = 0; i < entryCount; i++) {
          const entryPos = ifdStart + 2 + i * 12;
          if (entryPos + 12 > buf.length) break;
          const tag = readU16(entryPos);
          if (tag === 0x0112) {
            const val = readU16(entryPos + 8);
            if (val >= 1 && val <= 8) return val;
          }
        }
      }
    }
    offset += segLen;
  }
  return undefined;
}

export async function loadImageBuffer(
  imageData?: Buffer | string,
  imagePath?: string,
  mimeHint?: string,
): Promise<{ buffer: Buffer; mimeHint?: string }> {
  if (Buffer.isBuffer(imageData)) {
    return { buffer: imageData, mimeHint };
  }
  if (typeof imageData === "string" && imageData.trim().length > 0) {
    const trimmed = imageData.trim();
    const dataUriMatch = trimmed.match(/^data:([^;]+);base64,([\s\S]+)$/i);
    if (dataUriMatch && dataUriMatch[2]) {
      return {
        buffer: Buffer.from(dataUriMatch[2], "base64"),
        mimeHint: dataUriMatch[1],
      };
    }
    return {
      buffer: Buffer.from(trimmed, "base64"),
      mimeHint,
    };
  }
  if (imagePath) {
    const buf = await fs.readFile(imagePath);
    return { buffer: buf, mimeHint: mimeHint ?? imagePath };
  }
  throw new Error("Business card image requires either imageData (Buffer/base64) or imagePath.");
}

/**
 * Lightweight local image normalization (PDF #3 VDGS9D6Q §2.1):
 * - STRICTLY NOT an OCR engine; performs only EXIF auto-orientation, long-edge <= 1600px resize,
 *   <= 800KB JPEG compression, and SHA-256 deduplication fingerprint calculation.
 * - Gracefully falls back to passthrough for tiny/synthetic buffers or when sharp is absent.
 */
export async function normalizeCardImage(
  input: Pick<RawCardImageInput, "imageData" | "imagePath" | "mimeType" | "fileName">,
): Promise<NormalizedImageResult> {
  const { buffer: rawBuffer, mimeHint } = await loadImageBuffer(
    input.imageData,
    input.imagePath,
    input.mimeType ?? input.fileName,
  );
  if (rawBuffer.byteLength === 0) {
    throw new Error("Business card image buffer is empty.");
  }

  const rawSha256 = crypto.createHash("sha256").update(rawBuffer).digest("hex");
  const detectedMime = detectImageMimeType(rawBuffer, mimeHint);
  const exifOrientation =
    detectedMime === "image/jpeg" ? readJpegExifOrientation(rawBuffer) : undefined;

  const sharpFn = await loadOptionalSharp();
  if (sharpFn) {
    try {
      const meta = await sharpFn(rawBuffer, { failOn: "none" }).metadata();
      const orientation = meta.orientation ?? exifOrientation;
      const needsRotate = Boolean(orientation && orientation > 1);
      const longEdge = Math.max(meta.width ?? 0, meta.height ?? 0);
      const needsResize = longEdge > MAX_LONG_EDGE_PX;
      const needsCompress = rawBuffer.byteLength > MAX_TARGET_BYTES;

      if (needsRotate || needsResize || needsCompress || detectedMime !== "image/jpeg") {
        let bestData: Buffer | null = null;
        let bestInfo: { width: number; height: number } | undefined;

        for (const quality of [84, 72, 60, 48]) {
          let pipeline = sharpFn(rawBuffer, { failOn: "none" }).rotate();
          if (needsResize) {
            pipeline = pipeline.resize({
              width: MAX_LONG_EDGE_PX,
              height: MAX_LONG_EDGE_PX,
              fit: "inside",
              withoutEnlargement: true,
            });
          }
          const out = await pipeline.jpeg({ quality, mozjpeg: true }).toBuffer({
            resolveWithObject: true,
          });
          bestData = out.data;
          bestInfo = { width: out.info.width, height: out.info.height };
          if (out.data.byteLength <= MAX_TARGET_BYTES) {
            break;
          }
        }

        if (bestData && bestData.byteLength > 0) {
          return {
            buffer: bestData,
            base64: bestData.toString("base64"),
            mimeType: "image/jpeg",
            rawSha256,
            normalizedSha256: crypto.createHash("sha256").update(bestData).digest("hex"),
            originalBytes: rawBuffer.byteLength,
            normalizedBytes: bestData.byteLength,
            width: bestInfo?.width ?? meta.width,
            height: bestInfo?.height ?? meta.height,
            exifOrientation: orientation,
            autoRotated: needsRotate,
            compressed: bestData.byteLength < rawBuffer.byteLength,
          };
        }
      }

      return {
        buffer: rawBuffer,
        base64: rawBuffer.toString("base64"),
        mimeType: detectedMime,
        rawSha256,
        normalizedSha256: rawSha256,
        originalBytes: rawBuffer.byteLength,
        normalizedBytes: rawBuffer.byteLength,
        width: meta.width,
        height: meta.height,
        exifOrientation: orientation,
        autoRotated: false,
        compressed: false,
      };
    } catch {
      // Synthetic test buffers or non-standard payloads fall back safely to passthrough
    }
  }

  return {
    buffer: rawBuffer,
    base64: rawBuffer.toString("base64"),
    mimeType: detectedMime,
    rawSha256,
    normalizedSha256: rawSha256,
    originalBytes: rawBuffer.byteLength,
    normalizedBytes: rawBuffer.byteLength,
    exifOrientation,
    autoRotated: false,
    compressed: false,
  };
}
