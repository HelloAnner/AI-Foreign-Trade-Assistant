import { getFtaRuntime } from "@fta/core";
import { ExpoOrchestrator } from "@fta/expo-engine";

const globalForExpo = globalThis as typeof globalThis & {
  __ftaExpoOrchestrator?: ExpoOrchestrator;
};

export async function getExpoOrchestrator(): Promise<ExpoOrchestrator> {
  const runtime = await getFtaRuntime();
  if (!globalForExpo.__ftaExpoOrchestrator) {
    globalForExpo.__ftaExpoOrchestrator = new ExpoOrchestrator(runtime);
  }
  return globalForExpo.__ftaExpoOrchestrator;
}
