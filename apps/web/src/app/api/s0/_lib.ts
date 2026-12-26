import path from "node:path";
import { createS0Handlers, S0PlaybookService, type S0Handlers } from "@fta/s0-playbook";

let cachedService: S0PlaybookService | null = null;
let cachedHandlers: S0Handlers | null = null;

export function resolveRepoDataDir(): string {
  if (process.env.FTA_DATA_DIR) {
    return path.resolve(process.env.FTA_DATA_DIR);
  }
  const cwd = process.cwd();
  return cwd.endsWith(`${path.sep}apps${path.sep}web`)
    ? path.resolve(cwd, "..", "..", "data")
    : path.resolve(cwd, "data");
}

export function getS0Service(): S0PlaybookService {
  if (!cachedService) {
    cachedService = new S0PlaybookService(resolveRepoDataDir());
  }
  return cachedService;
}

export function getS0Handlers(): S0Handlers {
  if (!cachedHandlers) {
    cachedHandlers = createS0Handlers(getS0Service());
  }
  return cachedHandlers;
}
