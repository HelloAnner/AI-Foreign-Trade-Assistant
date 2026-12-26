import { getFtaRuntime } from "@fta/core";
import { RadarOrchestrator } from "@fta/radar-engine";

const globalForRadar = globalThis as typeof globalThis & {
  __ftaRadarOrchestrator?: RadarOrchestrator;
};

export async function getRadarOrchestrator(): Promise<RadarOrchestrator> {
  const runtime = await getFtaRuntime();
  if (!globalForRadar.__ftaRadarOrchestrator) {
    globalForRadar.__ftaRadarOrchestrator = new RadarOrchestrator(runtime, {
      appBaseUrl: process.env.FTA_PUBLIC_BASE_URL ?? "http://localhost:3000",
    });
  }
  return globalForRadar.__ftaRadarOrchestrator;
}

export function resetRadarOrchestratorForTest(): void {
  globalForRadar.__ftaRadarOrchestrator?.scheduler.stop();
  delete globalForRadar.__ftaRadarOrchestrator;
}
