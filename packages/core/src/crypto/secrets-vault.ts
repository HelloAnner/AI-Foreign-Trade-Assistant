import crypto from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { maskSecretValue, maskWebhookUrl } from "@fta/shared";
import { AsyncKeyLock, atomicWriteJson, readJsonFile } from "../storage/fs-utils.js";

const EncryptedVaultFileSchema = z.object({
  version: z.literal(1),
  algorithm: z.literal("aes-256-gcm"),
  kdf: z.literal("scrypt"),
  saltHex: z.string().min(16),
  ivHex: z.string().min(16),
  authTagHex: z.string().min(16),
  ciphertextBase64: z.string().min(1),
  updatedAt: z.string().datetime(),
});

const PlaintextSecretsMapSchema = z.record(z.string(), z.string());

export interface MaskedSecretEntry {
  secretRef: string;
  hasSecret: boolean;
  maskedValue: string;
}

/**
 * AES-256-GCM Secrets Vault persisted to data/config/secrets.enc.json.
 * - Master key injected via FTA_MASTER_KEY environment variable.
 * - Authenticated encryption (tamper detection via GCM auth tag).
 * - Never writes plaintext secrets to disk and provides masked summaries for APIs.
 */
export class SecretsVault {
  private readonly vaultPath: string;
  private readonly lock = new AsyncKeyLock();

  constructor(
    dataDir: string,
    private readonly masterKeyInput: string = process.env.FTA_MASTER_KEY ??
      "dev-only-change-me-32-byte-master-key-0001",
  ) {
    if (!this.masterKeyInput || this.masterKeyInput.length < 16) {
      throw new Error("FTA_MASTER_KEY must be at least 16 characters long.");
    }
    this.vaultPath = path.join(dataDir, "config", "secrets.enc.json");
  }

  private deriveKey(salt: Buffer): Buffer {
    return crypto.scryptSync(this.masterKeyInput, salt, 32);
  }

  private async readAllDecrypted(): Promise<Record<string, string>> {
    const file = await readJsonFile(this.vaultPath, EncryptedVaultFileSchema);
    if (!file) return {};

    const salt = Buffer.from(file.saltHex, "hex");
    const iv = Buffer.from(file.ivHex, "hex");
    const authTag = Buffer.from(file.authTagHex, "hex");
    const ciphertext = Buffer.from(file.ciphertextBase64, "base64");
    const key = this.deriveKey(salt);

    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);

    let plaintext: string;
    try {
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      plaintext = decrypted.toString("utf8");
    } catch {
      throw new Error("Failed to decrypt secrets.enc.json: invalid FTA_MASTER_KEY or tampered ciphertext.");
    }

    const parsed: unknown = JSON.parse(plaintext);
    return PlaintextSecretsMapSchema.parse(parsed);
  }

  private async writeAllEncrypted(map: Record<string, string>): Promise<void> {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = this.deriveKey(salt);

    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const payload = Buffer.from(JSON.stringify(map), "utf8");
    const encrypted = Buffer.concat([cipher.update(payload), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const envelope = EncryptedVaultFileSchema.parse({
      version: 1,
      algorithm: "aes-256-gcm",
      kdf: "scrypt",
      saltHex: salt.toString("hex"),
      ivHex: iv.toString("hex"),
      authTagHex: authTag.toString("hex"),
      ciphertextBase64: encrypted.toString("base64"),
      updatedAt: new Date().toISOString(),
    });

    await atomicWriteJson(this.vaultPath, envelope);
  }

  async setSecret(secretRef: string, value: string): Promise<MaskedSecretEntry> {
    return this.lock.run("vault", async () => {
      const current = await this.readAllDecrypted();
      current[secretRef] = value;
      await this.writeAllEncrypted(current);
      return this.formatMasked(secretRef, value);
    });
  }

  async setSecretsBatch(entries: Record<string, string>): Promise<MaskedSecretEntry[]> {
    return this.lock.run("vault", async () => {
      const current = await this.readAllDecrypted();
      for (const [ref, val] of Object.entries(entries)) {
        if (val.trim().length > 0) {
          current[ref] = val;
        }
      }
      await this.writeAllEncrypted(current);
      return Object.keys(entries).map((ref) => this.formatMasked(ref, current[ref]));
    });
  }

  async getSecret(secretRef: string): Promise<string | null> {
    return this.lock.run("vault", async () => {
      const current = await this.readAllDecrypted();
      return current[secretRef] ?? null;
    });
  }

  async hasSecret(secretRef: string): Promise<boolean> {
    const val = await this.getSecret(secretRef);
    return val !== null && val.length > 0;
  }

  async deleteSecret(secretRef: string): Promise<boolean> {
    return this.lock.run("vault", async () => {
      const current = await this.readAllDecrypted();
      const existed = secretRef in current;
      if (existed) {
        delete current[secretRef];
        await this.writeAllEncrypted(current);
      }
      return existed;
    });
  }

  async listMaskedSecrets(): Promise<Record<string, MaskedSecretEntry>> {
    return this.lock.run("vault", async () => {
      const current = await this.readAllDecrypted();
      const out: Record<string, MaskedSecretEntry> = {};
      for (const [ref, val] of Object.entries(current)) {
        out[ref] = this.formatMasked(ref, val);
      }
      return out;
    });
  }

  private formatMasked(secretRef: string, raw: string | undefined): MaskedSecretEntry {
    if (!raw) {
      return { secretRef, hasSecret: false, maskedValue: "" };
    }
    const isUrl = raw.startsWith("http://") || raw.startsWith("https://");
    return {
      secretRef,
      hasSecret: true,
      maskedValue: isUrl ? maskWebhookUrl(raw) : maskSecretValue(raw),
    };
  }
}
