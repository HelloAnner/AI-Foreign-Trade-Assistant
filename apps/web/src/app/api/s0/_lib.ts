import { createS0Handlers, S0PlaybookService, type S0Handlers } from "@fta/s0-playbook";

let cachedHandlers: S0Handlers | null = null;

export function getS0Handlers(): S0Handlers {
  if (!cachedHandlers) {
    const service = new S0PlaybookService(process.env.FTA_DATA_DIR);
    cachedHandlers = createS0Handlers(service);
  }
  return cachedHandlers;
}
