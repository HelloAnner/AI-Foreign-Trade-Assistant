import { getFtaRuntime } from "@fta/core";
import { HunterOrchestrator } from "@fta/hunter-engine";

const globalForHunter = globalThis as typeof globalThis & {
  __ftaHunterOrchestrator?: HunterOrchestrator;
};

export async function getHunterOrchestrator(): Promise<HunterOrchestrator> {
  const runtime = await getFtaRuntime();
  if (!globalForHunter.__ftaHunterOrchestrator) {
    globalForHunter.__ftaHunterOrchestrator = new HunterOrchestrator(runtime);
  }
  return globalForHunter.__ftaHunterOrchestrator;
}
