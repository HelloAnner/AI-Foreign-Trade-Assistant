import { getFtaRuntime } from "@fta/core";
import { OutreachService } from "@fta/outreach-engine";

const globalForOutreach = globalThis as typeof globalThis & {
  __ftaOutreachService?: OutreachService;
  __ftaOutreachDataDir?: string;
};

export async function getOutreachService(): Promise<OutreachService> {
  const runtime = await getFtaRuntime();
  if (!globalForOutreach.__ftaOutreachService || globalForOutreach.__ftaOutreachDataDir !== runtime.dataDir) {
    globalForOutreach.__ftaOutreachService = new OutreachService(runtime);
    globalForOutreach.__ftaOutreachDataDir = runtime.dataDir;
  }
  return globalForOutreach.__ftaOutreachService;
}
