import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import {
  CompanyProfileSchema,
  IcpProfileSchema,
  PdfAssetMetadataSchema,
  FeedbackRuleSchema,
  CompanyDiagnosticsSchema,
  type CompanyProfile,
  type IcpProfile,
  type PdfAssetMetadata,
  type FeedbackRule,
  type CompanyDiagnostics,
} from "./schemas.js";

// ============================================================================
// In-process per-path async write mutex + atomic tmp->rename writes
// ============================================================================

const pathLocks = new Map<string, Promise<unknown>>();

export async function withPathLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = pathLocks.get(lockKey) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => next);
  pathLocks.set(lockKey, chained);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (pathLocks.get(lockKey) === chained) {
      pathLocks.delete(lockKey);
    }
  }
}

export async function ensureDir(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true });
}

export async function atomicWriteFile(filePath: string, data: string | Buffer): Promise<void> {
  await ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(tmpPath, data);
  await fs.rename(tmpPath, filePath);
}

export async function atomicWriteJson(filePath: string, payload: unknown): Promise<void> {
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  await withPathLock(filePath, () => atomicWriteFile(filePath, serialized));
}

export async function readJsonIfExists<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

export async function appendJsonl(filePath: string, record: unknown): Promise<void> {
  await ensureDir(path.dirname(filePath));
  const line = `${JSON.stringify(record)}\n`;
  await withPathLock(filePath, () => fs.appendFile(filePath, line, "utf8"));
}

// ============================================================================
// AES-256-GCM Secret Helper (compatible with data/config/secrets.enc.json)
// ============================================================================

export function deriveMasterKey(rawKey?: string): Buffer {
  const secret = rawKey || process.env.FTA_MASTER_KEY || "fta-local-dev-master-key-change-me";
  return crypto.createHash("sha256").update(secret, "utf8").digest();
}

export function encryptJsonAesGcm(payload: unknown, rawKey?: string): {
  alg: "aes-256-gcm";
  iv: string;
  tag: string;
  ciphertext: string;
} {
  const key = deriveMasterKey(rawKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    alg: "aes-256-gcm",
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: encrypted.toString("base64"),
  };
}

export function decryptJsonAesGcm<T = Record<string, unknown>>(
  envelope: { iv: string; tag: string; ciphertext: string },
  rawKey?: string,
): T {
  const key = deriveMasterKey(rawKey);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64"));
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, "base64")),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString("utf8")) as T;
}

// ============================================================================
// S0 Local File-First Repository (data/company/, data/icp/, data/cache/, data/config/)
// ============================================================================

export interface CachedPageEntry {
  url: string;
  markdown: string;
  title: string;
  provider: string;
  fetchedAt: string;
  expiresAt: string;
}

export class S0FileStore {
  public readonly dataDir: string;

  constructor(dataDir?: string) {
    this.dataDir = path.resolve(
      dataDir || process.env.FTA_DATA_DIR || path.join(process.cwd(), "data"),
    );
  }

  get companyDir(): string {
    return path.join(this.dataDir, "company");
  }

  get companyProfilePath(): string {
    return path.join(this.companyDir, "profile.json");
  }

  get companyDiagnosticsPath(): string {
    return path.join(this.companyDir, "diagnostics.json");
  }

  get assetsDir(): string {
    return path.join(this.companyDir, "assets");
  }

  get assetsIndexPath(): string {
    return path.join(this.assetsDir, "index.json");
  }

  get icpDir(): string {
    return path.join(this.dataDir, "icp");
  }

  get icpProfilePath(): string {
    return path.join(this.icpDir, "icp.json");
  }

  get feedbackRulesPath(): string {
    return path.join(this.icpDir, "feedback-rules.json");
  }

  get reverseRunsDir(): string {
    return path.join(this.icpDir, "reverse-runs");
  }

  get pageCacheDir(): string {
    return path.join(this.dataDir, "cache", "pages");
  }

  get configDir(): string {
    return path.join(this.dataDir, "config");
  }

  async ensureLayout(): Promise<void> {
    await Promise.all([
      ensureDir(this.companyDir),
      ensureDir(this.assetsDir),
      ensureDir(this.icpDir),
      ensureDir(this.reverseRunsDir),
      ensureDir(this.pageCacheDir),
      ensureDir(this.configDir),
    ]);
  }

  // ---- S0-A Company Profile ----

  async getCompanyProfile(): Promise<CompanyProfile> {
    const existing = await readJsonIfExists<unknown>(this.companyProfilePath);
    if (!existing) {
      return CompanyProfileSchema.parse({
        updatedAt: new Date().toISOString(),
      });
    }
    const parsed = CompanyProfileSchema.safeParse(existing);
    if (parsed.success) return parsed.data;
    return CompanyProfileSchema.parse({
      updatedAt: new Date().toISOString(),
    });
  }

  async saveCompanyProfile(profile: CompanyProfile): Promise<CompanyProfile> {
    const validated = CompanyProfileSchema.parse({
      ...profile,
      updatedAt: new Date().toISOString(),
    });
    await atomicWriteJson(this.companyProfilePath, validated);
    return validated;
  }

  async getCompanyDiagnostics(): Promise<CompanyDiagnostics | null> {
    const raw = await readJsonIfExists<unknown>(this.companyDiagnosticsPath);
    return raw ? CompanyDiagnosticsSchema.parse(raw) : null;
  }

  async saveCompanyDiagnostics(diag: CompanyDiagnostics): Promise<CompanyDiagnostics> {
    const validated = CompanyDiagnosticsSchema.parse(diag);
    await atomicWriteJson(this.companyDiagnosticsPath, validated);
    return validated;
  }

  // ---- S0-A PDF Weapon Bookshelf ----

  async listAssets(): Promise<PdfAssetMetadata[]> {
    const raw = await readJsonIfExists<unknown[]>(this.assetsIndexPath);
    if (!raw || !Array.isArray(raw)) return [];
    return raw.map((item) => PdfAssetMetadataSchema.parse(item));
  }

  async saveAssetsIndex(assets: PdfAssetMetadata[]): Promise<void> {
    const validated = assets.map((item) => PdfAssetMetadataSchema.parse(item));
    await atomicWriteJson(this.assetsIndexPath, validated);
  }

  getAssetFilePath(storedFileName: string): string {
    const safeName = path.basename(storedFileName);
    return path.join(this.assetsDir, safeName);
  }

  getAssetPagesPath(assetId: string): string {
    const safeId = assetId.replace(/[^a-zA-Z0-9_-]/g, "");
    return path.join(this.assetsDir, `${safeId}.pages.json`);
  }

  async saveAssetExtractedPages(
    assetId: string,
    pages: Array<{ page: number; text: string }>,
  ): Promise<void> {
    await atomicWriteJson(this.getAssetPagesPath(assetId), {
      assetId,
      pages,
      updatedAt: new Date().toISOString(),
    });
  }

  async getAssetExtractedPages(
    assetId: string,
  ): Promise<Array<{ page: number; text: string }> | null> {
    const raw = await readJsonIfExists<{ pages?: Array<{ page: number; text: string }> }>(
      this.getAssetPagesPath(assetId),
    );
    return raw?.pages ?? null;
  }

  // ---- S0-B ICP Profile & Feedback Rules ----

  async getIcpProfile(): Promise<IcpProfile> {
    const existing = await readJsonIfExists<unknown>(this.icpProfilePath);
    if (!existing) {
      return IcpProfileSchema.parse({
        updatedAt: new Date().toISOString(),
      });
    }
    const parsed = IcpProfileSchema.safeParse(existing);
    if (parsed.success) return parsed.data;
    return IcpProfileSchema.parse({
      updatedAt: new Date().toISOString(),
    });
  }

  async saveIcpProfile(profile: IcpProfile): Promise<IcpProfile> {
    const validated = IcpProfileSchema.parse({
      ...profile,
      updatedAt: new Date().toISOString(),
    });
    await atomicWriteJson(this.icpProfilePath, validated);
    return validated;
  }

  async listFeedbackRules(): Promise<FeedbackRule[]> {
    const raw = await readJsonIfExists<unknown>(this.feedbackRulesPath);
    const list = Array.isArray(raw)
      ? raw
      : raw && typeof raw === "object" && Array.isArray((raw as { rules?: unknown[] }).rules)
        ? (raw as { rules: unknown[] }).rules
        : [];
    const out: FeedbackRule[] = [];
    for (const item of list) {
      const parsed = FeedbackRuleSchema.safeParse(item);
      if (parsed.success) out.push(parsed.data);
    }
    return out;
  }

  async saveFeedbackRules(rules: FeedbackRule[]): Promise<void> {
    const validated = rules.map((r) => FeedbackRuleSchema.parse(r));
    await atomicWriteJson(this.feedbackRulesPath, validated);
  }

  async saveReverseRun(runId: string, payload: unknown): Promise<string> {
    const safeId = runId.replace(/[^a-zA-Z0-9_-]/g, "");
    const filePath = path.join(this.reverseRunsDir, `${safeId}.json`);
    await atomicWriteJson(filePath, payload);
    return filePath;
  }

  // ---- Page Cache (data/cache/pages/<sha256>.md + .meta.json, TTL 14d) ----

  private pageCacheKey(url: string): string {
    return crypto.createHash("sha256").update(url.trim().toLowerCase()).digest("hex");
  }

  async getCachedPage(url: string): Promise<CachedPageEntry | null> {
    const key = this.pageCacheKey(url);
    const metaPath = path.join(this.pageCacheDir, `${key}.meta.json`);
    const mdPath = path.join(this.pageCacheDir, `${key}.md`);

    const meta = await readJsonIfExists<Omit<CachedPageEntry, "markdown">>(metaPath);
    if (!meta) return null;
    if (new Date(meta.expiresAt).getTime() < Date.now()) {
      return null;
    }
    try {
      const markdown = await fs.readFile(mdPath, "utf8");
      return { ...meta, markdown };
    } catch {
      return null;
    }
  }

  async setCachedPage(
    url: string,
    markdown: string,
    title: string,
    provider: string,
    ttlDays = 14,
  ): Promise<void> {
    const key = this.pageCacheKey(url);
    const metaPath = path.join(this.pageCacheDir, `${key}.meta.json`);
    const mdPath = path.join(this.pageCacheDir, `${key}.md`);
    const now = new Date();
    const expires = new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000);
    await Promise.all([
      withPathLock(mdPath, () => atomicWriteFile(mdPath, markdown)),
      atomicWriteJson(metaPath, {
        url,
        title,
        provider,
        fetchedAt: now.toISOString(),
        expiresAt: expires.toISOString(),
      }),
    ]);
  }

  async countCachedPages(): Promise<number> {
    try {
      const entries = await fs.readdir(this.pageCacheDir);
      return entries.filter((f) => f.endsWith(".md")).length;
    } catch {
      return 0;
    }
  }

  // ---- Config / Secrets Reader (interoperable with wt-infra data/config/secrets.enc.json) ----

  async readEncryptedSecrets(): Promise<Record<string, unknown>> {
    for (const fileName of ["secrets.enc.json", "s0-channels.enc.json"]) {
      const fullPath = path.join(this.configDir, fileName);
      const raw = await readJsonIfExists<Record<string, unknown>>(fullPath);
      if (!raw) continue;
      if (
        typeof raw.iv === "string" &&
        typeof raw.tag === "string" &&
        typeof raw.ciphertext === "string"
      ) {
        try {
          return decryptJsonAesGcm<Record<string, unknown>>({
            iv: raw.iv,
            tag: raw.tag,
            ciphertext: raw.ciphertext,
          });
        } catch {
          // Master key mismatch or different format — try next
        }
      }
    }
    return {};
  }

  async saveChannelSecrets(secrets: Record<string, unknown>): Promise<void> {
    const encrypted = encryptJsonAesGcm(secrets);
    await atomicWriteJson(path.join(this.configDir, "s0-channels.enc.json"), encrypted);
  }
}
