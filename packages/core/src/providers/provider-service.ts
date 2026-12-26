import net from "node:net";
import path from "node:path";
import {
  ProviderConfigFileSchema,
  ProviderHealthResultSchema,
  type LlmProviderSlot,
  type ProviderConfigFile,
  type ProviderHealthResult,
  type RoleModelRouting,
} from "@fta/shared";
import { SecretsVault, type MaskedSecretEntry } from "../crypto/secrets-vault.js";
import { AsyncKeyLock, atomicWriteJson, readJsonFile } from "../storage/fs-utils.js";

export interface MaskedProviderConfigResponse {
  config: ProviderConfigFile;
  secrets: Record<string, MaskedSecretEntry>;
}

/**
 * Page 10 · Multi-Provider Hub Service (PDF #1 Sec 4.1)
 * - Stores non-secret routing/budget config in data/config/providers.json
 * - Stores ALL API keys, SMTP/IMAP passwords & Webhook URLs encrypted in secrets.enc.json
 * - API responses ALWAYS return masked credentials; raw secrets only resolved server-side.
 */
export class ProviderService {
  private readonly configPath: string;
  private readonly lock = new AsyncKeyLock();

  constructor(
    dataDir: string,
    readonly vault: SecretsVault,
  ) {
    this.configPath = path.join(dataDir, "config", "providers.json");
  }

  async getRawConfig(): Promise<ProviderConfigFile> {
    const existing = await readJsonFile(this.configPath, ProviderConfigFileSchema);
    if (existing) return existing;
    return ProviderConfigFileSchema.parse({ updatedAt: new Date().toISOString() });
  }

  async getMaskedConfig(): Promise<MaskedProviderConfigResponse> {
    const [config, secrets] = await Promise.all([
      this.getRawConfig(),
      this.vault.listMaskedSecrets(),
    ]);
    return { config, secrets };
  }

  async updateConfig(
    patch: Partial<Omit<ProviderConfigFile, "schemaVersion" | "updatedAt">>,
    secretUpdates?: Record<string, string>,
  ): Promise<MaskedProviderConfigResponse> {
    return this.lock.run("providers", async () => {
      const current = await this.getRawConfig();
      const updated = ProviderConfigFileSchema.parse({
        ...current,
        ...patch,
        updatedAt: new Date().toISOString(),
      });
      await atomicWriteJson(this.configPath, updated);

      if (secretUpdates && Object.keys(secretUpdates).length > 0) {
        await this.vault.setSecretsBatch(secretUpdates);
      }

      const secrets = await this.vault.listMaskedSecrets();
      return { config: updated, secrets };
    });
  }

  /**
   * Resolves ordered LLM failover chain for a given agent role (supports 429 auto-failover).
   */
  async resolveLlmChain(role: keyof RoleModelRouting): Promise<LlmProviderSlot[]> {
    const config = await this.getRawConfig();
    const enabled = config.llmSlots
      .filter((s) => s.enabled)
      .sort((a, b) => a.priority - b.priority);

    const preferredId = config.roleRouting[role];
    if (!preferredId) return enabled;

    const preferred = enabled.find((s) => s.id === preferredId);
    if (!preferred) return enabled;
    return [preferred, ...enabled.filter((s) => s.id !== preferredId)];
  }

  async testConnectivity(params: {
    category: ProviderHealthResult["category"];
    slotId: string;
    dryRun?: boolean;
  }): Promise<ProviderHealthResult> {
    const started = Date.now();
    const config = await this.getRawConfig();
    const checkedAt = new Date().toISOString();

    const finish = (ok: boolean, message: string): ProviderHealthResult =>
      ProviderHealthResultSchema.parse({
        slotId: params.slotId,
        category: params.category,
        ok,
        latencyMs: Date.now() - started,
        message,
        checkedAt,
      });

    if (params.category === "llm") {
      const slot = config.llmSlots.find((s) => s.id === params.slotId);
      if (!slot) return finish(false, `LLM slot "${params.slotId}" not found.`);
      const key = await this.vault.getSecret(slot.secretRef);
      if (!key) return finish(false, `Missing encrypted secret for ref "${slot.secretRef}".`);
      if (params.dryRun) {
        return finish(true, `Dry-run OK: ${slot.kind} (${slot.defaultModel}) credentials verified in vault.`);
      }
      return this.probeHttpEndpoint(
        slot.baseUrl ?? this.defaultLlmBaseUrl(slot.kind),
        finish,
        `${slot.kind} (${slot.defaultModel})`,
      );
    }

    if (params.category === "search") {
      const slot = config.searchSlots.find((s) => s.id === params.slotId);
      if (!slot) return finish(false, `Search slot "${params.slotId}" not found.`);
      const key = await this.vault.getSecret(slot.secretRef);
      if (!key) return finish(false, `Missing encrypted secret for ref "${slot.secretRef}".`);
      if (params.dryRun) return finish(true, `Dry-run OK: ${slot.kind} credentials verified in vault.`);
      return this.probeHttpEndpoint(slot.baseUrl ?? "https://api.tinyfish.ai", finish, slot.kind);
    }

    if (params.category === "fetch") {
      const slot = config.fetchSlots.find((s) => s.id === params.slotId);
      if (!slot) return finish(false, `Fetch slot "${params.slotId}" not found.`);
      const key = await this.vault.getSecret(slot.secretRef);
      if (!key) return finish(false, `Missing encrypted secret for ref "${slot.secretRef}".`);
      if (params.dryRun) return finish(true, `Dry-run OK: ${slot.kind} credentials verified in vault.`);
      return this.probeHttpEndpoint(slot.baseUrl ?? "https://r.jina.ai", finish, slot.kind);
    }

    if (params.category === "cloudAgent") {
      const key = await this.vault.getSecret(config.cloudAgent.secretRef);
      if (!key) return finish(false, `Missing encrypted secret for TinyFish Cloud Agent.`);
      if (params.dryRun) return finish(true, "Dry-run OK: TinyFish Cloud Agent secret verified.");
      return this.probeHttpEndpoint(config.cloudAgent.baseUrl, finish, "TinyFish Cloud Agent");
    }

    if (params.category === "smtp" || params.category === "imap") {
      const acct = config.mailAccounts.find((a) => a.id === params.slotId);
      if (!acct) return finish(false, `Mail account "${params.slotId}" not found.`);
      const secretRef = params.category === "smtp" ? acct.smtpSecretRef : acct.imapSecretRef;
      if (!secretRef) return finish(false, `${params.category.toUpperCase()} secretRef not configured.`);
      const secret = await this.vault.getSecret(secretRef);
      if (!secret) return finish(false, `Missing encrypted credential for "${secretRef}".`);
      const host = params.category === "smtp" ? acct.smtpHost : acct.imapHost;
      const port = params.category === "smtp" ? acct.smtpPort : acct.imapPort;
      if (!host) return finish(false, `${params.category.toUpperCase()} host not configured.`);
      if (params.dryRun) {
        return finish(true, `Dry-run OK: ${params.category.toUpperCase()} ${host}:${port} credentials verified.`);
      }
      const tcpOk = await this.probeTcpPort(host, port, 4000);
      return finish(
        tcpOk,
        tcpOk
          ? `TCP handshake succeeded to ${host}:${port} (${params.category.toUpperCase()}).`
          : `Unable to reach ${host}:${port} within 4000ms.`,
      );
    }

    if (params.category === "webhook") {
      const wh = config.webhooks.find((w) => w.id === params.slotId);
      if (!wh) return finish(false, `Webhook "${params.slotId}" not found.`);
      const url = await this.vault.getSecret(wh.secretRef);
      if (!url) return finish(false, `Missing encrypted webhook URL for "${wh.secretRef}".`);
      try {
        new URL(url);
      } catch {
        return finish(false, "Decrypted webhook URL is malformed.");
      }
      return finish(true, `${wh.kind} webhook "${wh.label}" verified (encrypted URL valid).`);
    }

    if (params.category === "reacher") {
      if (!config.verifier.reacherEnabled) {
        return finish(true, "Reacher sidecar disabled; graceful G1+G2 fallback active.");
      }
      if (params.dryRun) {
        return finish(true, `Dry-run OK: Reacher configured at ${config.verifier.reacherUrl}.`);
      }
      return this.probeHttpEndpoint(config.verifier.reacherUrl, finish, "Reacher Sidecar");
    }

    return finish(false, `Unsupported category: ${String(params.category)}`);
  }

  private defaultLlmBaseUrl(kind: LlmProviderSlot["kind"]): string {
    switch (kind) {
      case "openai":
        return "https://api.openai.com/v1";
      case "anthropic":
        return "https://api.anthropic.com";
      case "google":
        return "https://generativelanguage.googleapis.com";
      case "deepseek":
        return "https://api.deepseek.com";
      case "openrouter":
        return "https://openrouter.ai/api/v1";
      default:
        return "https://api.openai.com/v1";
    }
  }

  private async probeHttpEndpoint(
    url: string,
    finish: (ok: boolean, msg: string) => ProviderHealthResult,
    label: string,
  ): Promise<ProviderHealthResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(url, { method: "HEAD", signal: controller.signal });
      return finish(true, `${label} endpoint reachable (HTTP ${res.status}).`);
    } catch (err) {
      return finish(false, `${label} unreachable: ${(err as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private probeTcpPort(host: string, port: number, timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = net.createConnection({ host, port });
      const done = (ok: boolean) => {
        socket.removeAllListeners();
        socket.destroy();
        resolve(ok);
      };
      socket.setTimeout(timeoutMs, () => done(false));
      socket.once("connect", () => done(true));
      socket.once("error", () => done(false));
    });
  }
}
