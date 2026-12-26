import path from "node:path";
import { FileWorkspaceDb } from "./storage/workspace-db.js";
import { ThreeTierCacheService } from "./cache/cache-service.js";
import { SecretsVault } from "./crypto/secrets-vault.js";
import { AuthService } from "./auth/auth-service.js";
import { ProviderService } from "./providers/provider-service.js";
import { SseEventBus } from "./sse/event-bus.js";
import { AsyncTaskQueue } from "./queue/task-queue.js";

export interface FtaRuntimeOptions {
  dataDir?: string;
  masterKey?: string;
  jwtSecret?: string;
  adminUsername?: string;
  adminPassword?: string;
  queueConcurrency?: number;
}

export class FtaRuntime {
  readonly dataDir: string;
  readonly db: FileWorkspaceDb;
  readonly cache: ThreeTierCacheService;
  readonly vault: SecretsVault;
  readonly auth: AuthService;
  readonly providers: ProviderService;
  readonly eventBus: SseEventBus;
  readonly queue: AsyncTaskQueue;
  private initPromise: Promise<void> | null = null;

  constructor(options: FtaRuntimeOptions = {}) {
    this.dataDir = path.resolve(
      options.dataDir ?? process.env.FTA_DATA_DIR ?? path.join(process.cwd(), "data"),
    );
    this.db = new FileWorkspaceDb(this.dataDir);
    this.cache = new ThreeTierCacheService(this.dataDir);
    this.vault = new SecretsVault(this.dataDir, options.masterKey);
    this.auth = new AuthService(this.dataDir, {
      jwtSecret: options.jwtSecret,
      adminUsername: options.adminUsername,
      adminPassword: options.adminPassword,
    });
    this.providers = new ProviderService(this.dataDir, this.vault);
    this.eventBus = new SseEventBus(500);
    this.queue = new AsyncTaskQueue(this.db, this.eventBus, options.queueConcurrency ?? 3);

    this.registerBuiltinHandlers();
  }

  async ensureInitialized(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = (async () => {
        await this.db.init();
        await this.auth.ensureBootstrapped();
      })();
    }
    return this.initPromise;
  }

  private registerBuiltinHandlers(): void {
    this.queue.registerHandler("provider_health_check", async (ctx) => {
      const category = String(ctx.task.payload.category ?? "llm") as Parameters<
        ProviderService["testConnectivity"]
      >[0]["category"];
      const slotId = String(ctx.task.payload.slotId ?? "");
      const dryRun = Boolean(ctx.task.payload.dryRun ?? false);
      await ctx.reportProgress(20, `Testing ${category}:${slotId}...`);
      const res = await this.providers.testConnectivity({ category, slotId, dryRun });
      await ctx.reportProgress(100, res.message);
      return res;
    });

    this.queue.registerHandler("generic", async (ctx) => {
      const steps = Number(ctx.task.payload.steps ?? 2);
      const delayMs = Number(ctx.task.payload.delayMs ?? 10);
      for (let i = 1; i <= steps; i++) {
        if (ctx.signal.aborted) {
          throw new Error("Aborted");
        }
        if (delayMs > 0) {
          await new Promise((r) => setTimeout(r, delayMs));
        }
        await ctx.reportProgress(Math.round((i / steps) * 100), `Step ${i}/${steps} completed`);
      }
      return { ok: true, echo: ctx.task.payload.echo ?? null };
    });
  }
}

const globalForFta = globalThis as typeof globalThis & { __ftaRuntime?: FtaRuntime };

export async function getFtaRuntime(): Promise<FtaRuntime> {
  if (!globalForFta.__ftaRuntime) {
    // When running inside apps/web via Next.js, resolve default data dir at repo root
    const cwd = process.cwd();
    const defaultDataDir = cwd.endsWith(`${path.sep}apps${path.sep}web`)
      ? path.resolve(cwd, "..", "..", "data")
      : path.resolve(cwd, "data");
    globalForFta.__ftaRuntime = new FtaRuntime({
      dataDir: process.env.FTA_DATA_DIR ? path.resolve(process.env.FTA_DATA_DIR) : defaultDataDir,
    });
  }
  await globalForFta.__ftaRuntime.ensureInitialized();
  return globalForFta.__ftaRuntime;
}
