import { getFtaRuntime } from "@fta/core";
import { jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  const runtime = await getFtaRuntime();
  const [migrationStatus, cacheStats, accounts] = await Promise.all([
    runtime.db.migrations.getStatus(),
    runtime.cache.getStats(),
    runtime.db.listAccounts(),
  ]);

  return jsonOk({
    ok: true,
    service: "ai-foreign-trade-assistant",
    runtime: "pure-typescript-next15-pi-agent",
    storage: {
      engine: "local-file-workspace-db",
      dataDir: runtime.dataDir,
      schemaVersion: migrationStatus.currentVersion,
      latestVersion: migrationStatus.latestVersion,
      collections: migrationStatus.collections,
      indexedAccounts: accounts.length,
    },
    cache: cacheStats,
    queue: runtime.queue.getQueueMetrics(),
    sse: runtime.eventBus.getStats(),
    timestamp: new Date().toISOString(),
  });
}
