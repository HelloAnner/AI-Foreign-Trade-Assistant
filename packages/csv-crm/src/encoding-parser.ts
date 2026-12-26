import zlib from "node:zlib";

export interface ParsedTabularData {
  fileFormat: "csv" | "tsv" | "xlsx";
  detectedEncoding: string;
  detectedDelimiter?: string;
  sheetNames: string[];
  selectedSheet?: string;
  headers: string[];
  rows: Array<Record<string, string>>;
}

export interface WorksheetInput {
  name: string;
  headers: string[];
  rows: Array<Array<string | number | boolean | null | undefined>>;
}

// ============================================================================
// 1. Dirty Encoding Detection & UTF-8 Repair (UTF-8 / BOM / UTF-16 / GB18030 / Win-1252)
// ============================================================================

export function decodeTextBuffer(buffer: Buffer): { text: string; encoding: string } {
  if (buffer.length === 0) {
    return { text: "", encoding: "utf-8" };
  }

  // UTF-8 BOM
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return {
      text: new TextDecoder("utf-8").decode(buffer.subarray(3)),
      encoding: "utf-8-bom",
    };
  }

  // UTF-16LE BOM
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return {
      text: new TextDecoder("utf-16le").decode(buffer.subarray(2)),
      encoding: "utf-16le",
    };
  }

  // UTF-16BE BOM
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(buffer.length - 2);
    for (let i = 2; i + 1 < buffer.length; i += 2) {
      swapped[i - 2] = buffer[i + 1]!;
      swapped[i - 1] = buffer[i]!;
    }
    return {
      text: new TextDecoder("utf-16le").decode(swapped),
      encoding: "utf-16be",
    };
  }

  // Strict UTF-8 check first (zero replacement chars)
  try {
    const strictUtf8 = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    return { text: strictUtf8, encoding: "utf-8" };
  } catch {
    // Not valid UTF-8 -> likely GBK/GB18030 (Chinese Customs Excel exports) or Windows-1252 (European exports)
  }

  // Compare GB18030 vs Windows-1252 by CJK/printable heuristic
  let gbText = "";
  let gbScore = -1;
  try {
    gbText = new TextDecoder("gb18030").decode(buffer);
    gbScore = scoreDecodedText(gbText);
  } catch {
    gbScore = -1;
  }

  let latinText = "";
  let latinScore = -1;
  try {
    latinText = new TextDecoder("windows-1252").decode(buffer);
    latinScore = scoreDecodedText(latinText);
  } catch {
    latinText = buffer.toString("latin1");
    latinScore = scoreDecodedText(latinText);
  }

  if (gbScore >= latinScore && gbScore >= 0) {
    return { text: gbText, encoding: "gb18030" };
  }
  return { text: latinText, encoding: "windows-1252" };
}

function scoreDecodedText(text: string): number {
  const sample = text.slice(0, 8000);
  let cjkCount = 0;
  let euroAccentCount = 0;
  let replacementCount = 0;
  let controlCount = 0;

  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i);
    if (code === 0xfffd) {
      replacementCount += 1;
    } else if (code >= 0x4e00 && code <= 0x9fff) {
      cjkCount += 1;
    } else if (
      (code >= 0x00c0 && code <= 0x00ff) ||
      code === 0x20ac // €
    ) {
      euroAccentCount += 1;
    } else if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
      controlCount += 1;
    }
  }

  return cjkCount * 4 + euroAccentCount * 2 - replacementCount * 10 - controlCount * 5;
}

// ============================================================================
// 2. RFC 4180 CSV/TSV/Semicolon Parser with Delimiter Sniffing
// ============================================================================

export function sniffCsvDelimiter(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 6);

  if (lines.length === 0) return ",";

  const candidates = [",", ";", "\t", "|"];
  let bestDelim = ",";
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = lines.map((line) => countUnquotedDelimiter(line, delim));
    const min = Math.min(...counts);
    const max = Math.max(...counts);
    const avg = counts.reduce((a, b) => a + b, 0) / counts.length;
    if (avg < 0.5) continue;
    // Consistent column count across sample rows gets highest score
    const consistencyBonus = max - min <= 1 ? 10 : 0;
    const score = avg * 2 + consistencyBonus + (min > 0 ? 5 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }

  return bestDelim;
}

function countUnquotedDelimiter(line: string, delim: string): number {
  let inQuotes = false;
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && ch === delim) {
      count += 1;
    }
  }
  return count;
}

export function parseCsvMatrix(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(field.trim());
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") {
        i += 1;
      }
      currentRow.push(field.trim());
      field = "";
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || currentRow.length > 0) {
    currentRow.push(field.trim());
    if (currentRow.some((cell) => cell.length > 0)) {
      rows.push(currentRow);
    }
  }

  return rows;
}

function matrixToRecords(matrix: string[][]): {
  headers: string[];
  rows: Array<Record<string, string>>;
} {
  if (matrix.length === 0) {
    return { headers: [], rows: [] };
  }

  // Skip leading completely blank/banner single-cell title rows if row 0 has 1 cell and row 1 has >=3 cells
  let headerRowIdx = 0;
  if (
    matrix.length >= 2 &&
    matrix[0]!.filter(Boolean).length <= 1 &&
    matrix[1]!.filter(Boolean).length >= 3
  ) {
    headerRowIdx = 1;
  }

  const rawHeaders = matrix[headerRowIdx] ?? [];
  const seen = new Map<string, number>();
  const headers = rawHeaders.map((h, idx) => {
    const base = h.replace(/^\uFEFF/, "").trim() || `Column_${idx + 1}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });

  const rows: Array<Record<string, string>> = [];
  for (let r = headerRowIdx + 1; r < matrix.length; r++) {
    const cells = matrix[r]!;
    const record: Record<string, string> = {};
    let nonEmpty = false;
    for (let c = 0; c < headers.length; c++) {
      const val = (cells[c] ?? "").trim();
      if (val.length > 0) nonEmpty = true;
      record[headers[c]!] = val;
    }
    if (nonEmpty) {
      rows.push(record);
    }
  }

  return { headers, rows };
}

// ============================================================================
// 3. Pure-TS ZIP + OOXML (.xlsx) Reader (Zero External Dependencies)
// ============================================================================

function isZipSignature(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07)
  );
}

export function extractZipEntries(buffer: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();

  // Locate End of Central Directory (EOCD) signature 0x06054b50 from end
  const minPos = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minPos; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid XLSX/ZIP archive: End of Central Directory record not found");
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);

  let ptr = centralDirOffset;
  for (let idx = 0; idx < totalEntries; idx++) {
    if (ptr + 46 > buffer.length || buffer.readUInt32LE(ptr) !== 0x02014b50) {
      break;
    }
    const method = buffer.readUInt16LE(ptr + 10);
    const compressedSize = buffer.readUInt32LE(ptr + 20);
    const fileNameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = buffer.readUInt32LE(ptr + 42);

    const fileName = buffer.toString("utf8", ptr + 46, ptr + 46 + fileNameLen);
    ptr += 46 + fileNameLen + extraLen + commentLen;

    if (fileName.endsWith("/")) continue;
    if (localHeaderOffset + 30 > buffer.length) continue;
    if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = buffer.subarray(dataStart, dataStart + compressedSize);

    if (method === 0) {
      entries.set(fileName, Buffer.from(rawSlice));
    } else if (method === 8) {
      entries.set(fileName, zlib.inflateRawSync(rawSlice));
    }
  }

  return entries;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseSharedStrings(xml: string): string[] {
  const result: string[] = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRegex.exec(xml)) !== null) {
    const inner = m[1] ?? "";
    const parts: string[] = [];
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tm: RegExpExecArray | null;
    while ((tm = tRegex.exec(inner)) !== null) {
      parts.push(decodeXmlEntities(tm[1] ?? ""));
    }
    result.push(parts.join(""));
  }
  return result;
}

function parseWorksheetXml(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm: RegExpExecArray | null;

  while ((rm = rowRegex.exec(xml)) !== null) {
    const rowInner = rm[1] ?? "";
    const rowCells: string[] = [];
    let autoCol = 0;

    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRegex.exec(rowInner)) !== null) {
      const attrs = cm[1] ?? cm[3] ?? "";
      const body = cm[2] ?? "";

      const refMatch = attrs.match(/\br="([A-Z]+)\d+"/i);
      const colIdx = refMatch ? colLettersToIndex(refMatch[1]!.toUpperCase()) : autoCol;
      autoCol = colIdx + 1;

      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const cellType = typeMatch?.[1] ?? "";

      let val = "";
      if (cellType === "inlineStr") {
        const parts: string[] = [];
        const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm: RegExpExecArray | null;
        while ((tm = tRegex.exec(body)) !== null) {
          parts.push(decodeXmlEntities(tm[1] ?? ""));
        }
        val = parts.join("");
      } else {
        const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1] ?? "") : "";
        if (cellType === "s") {
          const idx = Number.parseInt(rawV, 10);
          val = Number.isFinite(idx) ? (sharedStrings[idx] ?? "") : "";
        } else if (cellType === "b") {
          val = rawV === "1" ? "TRUE" : "FALSE";
        } else {
          val = rawV;
        }
      }

      while (rowCells.length <= colIdx) {
        rowCells.push("");
      }
      rowCells[colIdx] = val.trim();
    }

    if (rowCells.some((c) => c.length > 0)) {
      rows.push(rowCells);
    }
  }

  return rows;
}

export function parseXlsxBuffer(buffer: Buffer, preferredSheet?: string): ParsedTabularData {
  const zip = extractZipEntries(buffer);

  const sharedStringsXml = zip.get("xl/sharedStrings.xml")?.toString("utf8") ?? "";
  const sharedStrings = sharedStringsXml ? parseSharedStrings(sharedStringsXml) : [];

  const workbookXml = zip.get("xl/workbook.xml")?.toString("utf8") ?? "";
  const relsXml = zip.get("xl/_rels/workbook.xml.rels")?.toString("utf8") ?? "";

  const relMap = new Map<string, string>();
  const relRegex = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"[^>]*\/?>/g;
  let relm: RegExpExecArray | null;
  while ((relm = relRegex.exec(relsXml)) !== null) {
    const id = relm[1]!;
    const target = relm[2]!.replace(/^\/+/, "");
    relMap.set(id, target.startsWith("xl/") ? target : `xl/${target}`);
  }

  const sheets: Array<{ name: string; path: string }> = [];
  const sheetRegex = /<sheet\b([^>]*)\/?>/g;
  let sm: RegExpExecArray | null;
  while ((sm = sheetRegex.exec(workbookXml)) !== null) {
    const attrs = sm[1] ?? "";
    const nameMatch = attrs.match(/\bname="([^"]+)"/);
    const ridMatch = attrs.match(/\br:id="([^"]+)"/);
    const name = nameMatch ? decodeXmlEntities(nameMatch[1]!) : `Sheet${sheets.length + 1}`;
    const targetPath = (ridMatch && relMap.get(ridMatch[1]!)) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
    sheets.push({ name, path: targetPath });
  }

  if (sheets.length === 0) {
    const fallbackPath = Array.from(zip.keys()).find((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k));
    if (!fallbackPath) {
      throw new Error("XLSX file contains no readable worksheets");
    }
    sheets.push({ name: "Sheet1", path: fallbackPath });
  }

  const chosen =
    (preferredSheet ? sheets.find((s) => s.name === preferredSheet) : undefined) ?? sheets[0]!;

  const sheetBuf = zip.get(chosen.path);
  if (!sheetBuf) {
    throw new Error(`Worksheet '${chosen.name}' (${chosen.path}) not found inside XLSX archive`);
  }

  const matrix = parseWorksheetXml(sheetBuf.toString("utf8"), sharedStrings);
  const { headers, rows } = matrixToRecords(matrix);

  return {
    fileFormat: "xlsx",
    detectedEncoding: "ooxml-utf8",
    sheetNames: sheets.map((s) => s.name),
    selectedSheet: chosen.name,
    headers,
    rows,
  };
}

/**
 * Unified CSV / TSV / XLSX parser with dirty-encoding auto-repair.
 */
export function parseTabularBuffer(
  buffer: Buffer,
  fileName = "upload.csv",
  preferredSheet?: string,
): ParsedTabularData {
  const lowerName = fileName.toLowerCase();
  if (lowerName.endsWith(".xlsx") || isZipSignature(buffer)) {
    return parseXlsxBuffer(buffer, preferredSheet);
  }

  const { text, encoding } = decodeTextBuffer(buffer);
  const delimiter = lowerName.endsWith(".tsv") ? "\t" : sniffCsvDelimiter(text);
  const matrix = parseCsvMatrix(text, delimiter);
  const { headers, rows } = matrixToRecords(matrix);

  return {
    fileFormat: delimiter === "\t" ? "tsv" : "csv",
    detectedEncoding: encoding,
    detectedDelimiter: delimiter,
    sheetNames: [],
    headers,
    rows,
  };
}

// ============================================================================
// 4. Pure-TS OOXML (.xlsx) & Clean UTF-8-BOM CSV Exporter
// ============================================================================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(files: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf8");
    const uncompressed = file.data;
    const compressed = zlib.deflateRawSync(uncompressed);
    const checksum = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header signature
    localHeader.writeUInt16LE(20, 4); // version needed to extract
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // DEFLATE
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x5421, 12); // mod date
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10); // DEFLATE
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function escapeXml(str: string): string {
  return str
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function indexToColLetters(index: number): string {
  let n = index + 1;
  let letters = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function sanitizeSheetName(raw: string, fallbackIdx: number): string {
  const cleaned = raw.replace(/[:\\/?*[\]]/g, "_").trim().slice(0, 31);
  return cleaned || `Sheet${fallbackIdx + 1}`;
}

function buildWorksheetXml(sheet: WorksheetInput): string {
  const colWidths = sheet.headers.map((h) => Math.max(12, Math.min(44, visualWidth(h) + 4)));
  for (const row of sheet.rows.slice(0, 200)) {
    for (let c = 0; c < sheet.headers.length; c++) {
      const val = row[c];
      const str = val === null || val === undefined ? "" : String(val);
      colWidths[c] = Math.max(colWidths[c]!, Math.min(50, visualWidth(str) + 3));
    }
  }

  const colsXml = colWidths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w.toFixed(1)}" customWidth="1"/>`)
    .join("");

  const rowXmls: string[] = [];
  // Header row (style 1: bold warm-stone header)
  const headerCells = sheet.headers
    .map((h, c) => {
      const ref = `${indexToColLetters(c)}1`;
      return `<c r="${ref}" t="inlineStr" s="1"><is><t xml:space="preserve">${escapeXml(h)}</t></is></c>`;
    })
    .join("");
  rowXmls.push(`<row r="1" ht="24" customHeight="1">${headerCells}</row>`);

  // Data rows
  for (let r = 0; r < sheet.rows.length; r++) {
    const rowNum = r + 2;
    const cells = sheet.rows[r]!;
    const cellXmls: string[] = [];
    for (let c = 0; c < sheet.headers.length; c++) {
      const val = cells[c];
      if (val === null || val === undefined || val === "") continue;
      const ref = `${indexToColLetters(c)}${rowNum}`;
      if (typeof val === "number" && Number.isFinite(val)) {
        cellXmls.push(`<c r="${ref}" s="2"><v>${val}</v></c>`);
      } else if (typeof val === "boolean") {
        cellXmls.push(`<c r="${ref}" t="b" s="2"><v>${val ? 1 : 0}</v></c>`);
      } else {
        cellXmls.push(
          `<c r="${ref}" t="inlineStr" s="2"><is><t xml:space="preserve">${escapeXml(String(val))}</t></is></c>`,
        );
      }
    }
    rowXmls.push(`<row r="${rowNum}">${cellXmls.join("")}</row>`);
  }

  const lastCol = indexToColLetters(Math.max(0, sheet.headers.length - 1));
  const lastRow = Math.max(1, sheet.rows.length + 1);
  const autoFilterXml =
    sheet.headers.length > 0 ? `<autoFilter ref="A1:${lastCol}${lastRow}"/>` : "";

  return [
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`,
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`,
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`,
    `<sheetFormatPr defaultRowHeight="19"/>`,
    colsXml ? `<cols>${colsXml}</cols>` : "",
    `<sheetData>${rowXmls.join("")}</sheetData>`,
    autoFilterXml,
    `</worksheet>`,
  ].join("");
}

function visualWidth(str: string): number {
  let w = 0;
  for (let i = 0; i < str.length; i++) {
    w += str.charCodeAt(i) > 0x2e80 ? 1.8 : 1;
  }
  return Math.ceil(w);
}

/**
 * Generates a genuine multi-sheet OOXML `.xlsx` binary workbook (readable by Excel, WPS, Numbers, LibreOffice, openpyxl).
 */
export function buildXlsxBuffer(sheets: WorksheetInput[]): Buffer {
  const safeSheets = sheets.map((s, idx) => ({
    ...s,
    name: sanitizeSheetName(s.name, idx),
  }));

  const contentTypeOverrides = safeSheets
    .map(
      (_s, idx) =>
        `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join("");

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${contentTypeOverrides}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookSheetsXml = safeSheets
    .map(
      (s, idx) =>
        `<sheet name="${escapeXml(s.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`,
    )
    .join("");

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${workbookSheetsXml}</sheets>
</workbook>`;

  const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${safeSheets
    .map(
      (_s, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`,
    )
    .join("\n  ")}
  <Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF141413"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE8E6DC"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFD5D1C4"/></left>
      <right style="thin"><color rgb="FFD5D1C4"/></right>
      <top style="thin"><color rgb="FFD5D1C4"/></top>
      <bottom style="thin"><color rgb="FFD5D1C4"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="3">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
  </cellXfs>
</styleSheet>`;

  const zipFiles: Array<{ name: string; data: Buffer }> = [
    { name: "[Content_Types].xml", data: Buffer.from(contentTypesXml, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(rootRelsXml, "utf8") },
    { name: "xl/workbook.xml", data: Buffer.from(workbookXml, "utf8") },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(wbRelsXml, "utf8") },
    { name: "xl/styles.xml", data: Buffer.from(stylesXml, "utf8") },
  ];

  safeSheets.forEach((s, idx) => {
    zipFiles.push({
      name: `xl/worksheets/sheet${idx + 1}.xml`,
      data: Buffer.from(buildWorksheetXml(s), "utf8"),
    });
  });

  return buildZipBuffer(zipFiles);
}

/**
 * Generates clean UTF-8-with-BOM CSV (opens cleanly in Excel on macOS/Windows with Chinese text).
 */
export function buildCleanCsvBuffer(sheet: WorksheetInput): Buffer {
  const escapeCell = (val: string | number | boolean | null | undefined): string => {
    if (val === null || val === undefined) return "";
    const str = String(val);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines: string[] = [sheet.headers.map(escapeCell).join(",")];
  for (const row of sheet.rows) {
    lines.push(sheet.headers.map((_h, idx) => escapeCell(row[idx])).join(","));
  }
  return Buffer.from(`\uFEFF${lines.join("\r\n")}\r\n`, "utf8");
}
