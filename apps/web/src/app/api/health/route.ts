import fs from "node:fs/promises";
import path from "node:path";
import { getFtaRuntime } from "@fta/core";
import { jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

const DEV_MASTER_DEFAULT = "dev-only-change-me-32-byte-master-key-0001";
const DEV_JWT_DEFAULT = "dev-only-change-me-jwt-signing-secret-0001";

async function readVaultMeta(dataDir: string): Promise<{
  exists: boolean;
  algorithm: string | null;
  updatedAt: string | null;
}> {
  try {
    const raw = await fs.readFile(path.join(dataDir, "config", "secrets.enc.json"), "utf8");
    const parsed = JSON.parse(raw) as { algorithm?: string; updatedAt?: string };
    return {
      exists: true,
      algorithm: parsed.algorithm ?? "aes-256-gcm",
      updatedAt: parsed.updatedAt ?? null,
    };
  } catch {
    return { exists: false, algorithm: null, updatedAt: null };
  }
}

async function readLastBackupMeta(dataDir: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await fs.readFile(path.join(dataDir, "_meta", "last-backup.json"), "utf8");
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function GET() {
  const runtime = await getFtaRuntime();
  const [migrationStatus, cacheStats, accounts, vaultMeta, lastBackup] = await Promise.all([
    runtime.db.migrations.getStatus(),
    runtime.cache.getStats(),
    runtime.db.listAccounts(),
    readVaultMeta(runtime.dataDir),
    readLastBackupMeta(runtime.dataDir),
  ]);

  const mem = process.memoryUsage();
  const rssMb = Math.round((mem.rss / (1024 * 1024)) * 10) / 10;
  const heapUsedMb = Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10;
  const heapTotalMb = Math.round((mem.heapTotal / (1024 * 1024)) * 10) / 10;
  const externalMb = Math.round((mem.external / (1024 * 1024)) * 10) / 10;
  const memoryBudgetMb = Number(process.env.FTA_MEMORY_BUDGET_MB ?? 512);
  const authRequired = process.env.FTA_REQUIRE_AUTH === "true";

  const masterKey = process.env.FTA_MASTER_KEY ?? "";
  const jwtSecret = process.env.FTA_JWT_SECRET ?? "";

  return jsonOk({
    ok: true,
    service: "ai-foreign-trade-assistant",
    runtime: "pure-typescript-next15-pi-agent",
    process: {
      pid: process.pid,
      uptimeSec: Math.round(process.uptime()),
      nodeVersion: process.version,
      rssMb,
      heapUsedMb,
      heapTotalMb,
      externalMb,
      memoryBudgetMb,
      withinBudget: rssMb < memoryBudgetMb,
      playwrightProcesses: 0,
    },
    security: {
      authRequired,
      boothAuthRequired: process.env.FTA_REQUIRE_BOOTH_AUTH === "true",
      masterKeyHardened: masterKey.length >= 32 && masterKey !== DEV_MASTER_DEFAULT,
      jwtSecretHardened: jwtSecret.length >= 32 && jwtSecret !== DEV_JWT_DEFAULT,
      vaultEncrypted: vaultMeta.exists,
      vaultAlgorithm: vaultMeta.algorithm ?? "aes-256-gcm",
      vaultUpdatedAt: vaultMeta.updatedAt,
    },
    storage: {
      engine: "local-file-workspace-db",
      ...(authRequired ? {} : { dataDir: runtime.dataDir }),
      schemaVersion: migrationStatus.currentVersion,
      latestVersion: migrationStatus.latestVersion,
      collections: migrationStatus.collections,
      indexedAccounts: accounts.length,
    },
    backup: lastBackup,
    cache: cacheStats,
    queue: runtime.queue.getQueueMetrics(),
    sse: runtime.eventBus.getStats(),
    timestamp: new Date().toISOString(),
  });
}
