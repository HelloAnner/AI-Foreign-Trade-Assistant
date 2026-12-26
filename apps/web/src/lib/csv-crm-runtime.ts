import { getFtaRuntime } from "@fta/core";
import { CsvRevivalEngine, CustomerHubService } from "@fta/csv-crm";

const globalForCsvCrm = globalThis as typeof globalThis & {
  __ftaCsvRevivalEngine?: CsvRevivalEngine;
  __ftaCustomerHubService?: CustomerHubService;
  __ftaCsvCrmDataDir?: string;
};

export async function getCsvRevivalEngine(): Promise<CsvRevivalEngine> {
  const runtime = await getFtaRuntime();
  if (
    !globalForCsvCrm.__ftaCsvRevivalEngine ||
    globalForCsvCrm.__ftaCsvCrmDataDir !== runtime.dataDir
  ) {
    globalForCsvCrm.__ftaCsvRevivalEngine = new CsvRevivalEngine(runtime);
    globalForCsvCrm.__ftaCustomerHubService = new CustomerHubService(runtime);
    globalForCsvCrm.__ftaCsvCrmDataDir = runtime.dataDir;
  }
  return globalForCsvCrm.__ftaCsvRevivalEngine;
}

export async function getCustomerHubService(): Promise<CustomerHubService> {
  const runtime = await getFtaRuntime();
  if (
    !globalForCsvCrm.__ftaCustomerHubService ||
    globalForCsvCrm.__ftaCsvCrmDataDir !== runtime.dataDir
  ) {
    globalForCsvCrm.__ftaCsvRevivalEngine = new CsvRevivalEngine(runtime);
    globalForCsvCrm.__ftaCustomerHubService = new CustomerHubService(runtime);
    globalForCsvCrm.__ftaCsvCrmDataDir = runtime.dataDir;
  }
  return globalForCsvCrm.__ftaCustomerHubService;
}
