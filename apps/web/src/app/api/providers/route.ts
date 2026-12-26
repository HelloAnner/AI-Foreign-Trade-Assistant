import fs from "node:fs/promises";
import path from "node:path";
import { NextRequest } from "next/server";
import { z } from "zod";
import { getFtaRuntime } from "@fta/core";
import { ProviderConfigFileSchema, maskSecretValue } from "@fta/shared";
import { jsonError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

const UpdateProvidersBodySchema = z.object({
  config: ProviderConfigFileSchema.omit({ schemaVersion: true, updatedAt: true }).partial().optional(),
  secrets: z.record(z.string().min(1), z.string()).optional(),
});

const UiEndpointSchema = z.object({
  id: z.string().min(1),
  category: z.enum(["llm", "search", "fetch", "agent", "smtp", "imap", "webhook", "verifier"]),
  name: z.string(),
  providerKey: z.string(),
  roleAssignment: z.string().optional(),
  baseUrl: z.string(),
  apiKeyOrSecret: z.string().default(""),
  modelOrPort: z.string().default(""),
  encryption: z.enum(["SSL_465", "STARTTLS_587"]).optional(),
  enabled: z.boolean(),
  dailyBudgetUsd: z.number().optional(),
  dailyUsedUsd: z.number().optional(),
  status: z.enum(["untested", "testing", "connected", "degraded", "error"]).default("untested"),
  latencyMs: z.number().optional(),
  diagnostic: z.string().optional(),
  lastTestedAt: z.string().optional(),
});

const UiProviderHubSchema = z.object({
  providers: z.array(UiEndpointSchema),
  llmFallbackOn429: z.boolean().default(true),
  smtpDailyLimitPerBox: z.number().default(40),
  smtpJitterMinSec: z.number().default(180),
  smtpJitterMaxSec: z.number().default(480),
  imapPollIntervalSec: z.number().default(90),
  searchDailyBudgetCapUsd: z.number().default(12),
  updatedAt: z.string().optional(),
});

type UiProviderHub = z.infer<typeof UiProviderHubSchema>;

function isMaskedPlaceholder(val: string): boolean {
  return !val.trim() || val.includes("****") || val.includes("••••");
}

async function readUiHub(dataDir: string): Promise<UiProviderHub | null> {
  const filePath = path.join(dataDir, "config", "providers-ui.json");
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return UiProviderHubSchema.parse(JSON.parse(raw));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    return null;
  }
}

async function writeUiHub(dataDir: string, hub: UiProviderHub): Promise<void> {
  const filePath = path.join(dataDir, "config", "providers-ui.json");
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(hub, null, 2)}\n`, "utf8");
}

function hydrateHubWithMasks(
  hub: UiProviderHub,
  maskedSecrets: Record<string, { maskedValue: string }>,
): UiProviderHub {
  return {
    ...hub,
    providers: hub.providers.map((ep) => {
      const secretRef = `hub.${ep.id}`;
      const masked = maskedSecrets[secretRef]?.maskedValue;
      return {
        ...ep,
        apiKeyOrSecret: masked ?? (ep.apiKeyOrSecret ? maskSecretValue(ep.apiKeyOrSecret) : ""),
      };
    }),
  };
}

export async function GET() {
  const runtime = await getFtaRuntime();
  const masked = await runtime.providers.getMaskedConfig();
  const savedHub = await readUiHub(runtime.dataDir);
  const hub = savedHub ? hydrateHubWithMasks(savedHub, masked.secrets) : null;
  return jsonOk({ ok: true, ...masked, hub });
}

export async function PUT(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  const runtime = await getFtaRuntime();

  // Support Page 10 UI ProviderHubConfig payload (encrypts all secrets via AES-256-GCM vault)
  const uiParsed = UiProviderHubSchema.safeParse(body);
  if (uiParsed.success) {
    const hub = uiParsed.data;
    const secretsToEncrypt: Record<string, string> = {};
    const sanitizedProviders = hub.providers.map((ep) => {
      if (!isMaskedPlaceholder(ep.apiKeyOrSecret)) {
        secretsToEncrypt[`hub.${ep.id}`] = ep.apiKeyOrSecret.trim();
      }
      return {
        ...ep,
        apiKeyOrSecret: "", // NEVER store plaintext secrets in providers-ui.json
      };
    });

    if (Object.keys(secretsToEncrypt).length > 0) {
      await runtime.vault.setSecretsBatch(secretsToEncrypt);
    }

    const stamped: UiProviderHub = {
      ...hub,
      providers: sanitizedProviders,
      updatedAt: new Date().toISOString(),
    };
    await writeUiHub(runtime.dataDir, stamped);

    const masked = await runtime.providers.getMaskedConfig();
    const hydrated = hydrateHubWithMasks(stamped, masked.secrets);
    return jsonOk({ ok: true, data: hydrated, hub: hydrated, ...masked });
  }

  // Fallback to wt-infra { config, secrets } payload
  const parsed = UpdateProvidersBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("Validation failed", 400, parsed.error.flatten());
  }

  const updated = await runtime.providers.updateConfig(
    parsed.data.config ?? {},
    parsed.data.secrets,
  );
  return jsonOk({ ok: true, ...updated });
}
