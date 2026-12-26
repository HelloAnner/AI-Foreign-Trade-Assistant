import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthService, ProviderService, SecretsVault } from "@fta/core";
import { maskEmailForDemo, maskPhoneForDemo, sanitizeForResponse } from "@fta/shared";

describe("AES-256-GCM Credentials Vault, Auth & Masked Provider Hub", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fta-sec-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("encrypts API Keys, SMTP/IMAP passwords & Webhooks at rest and detects tampering", async () => {
    const masterKey = "test-master-key-32-bytes-super-secret-001";
    const vault = new SecretsVault(tmpDir, masterKey);

    const apiKey = "sk-live-openai-998877665544332211";
    const smtpPass = "SmtpAppPassword!2026#Secret";
    const imapPass = "ImapAuthCode!9876#Secret";
    const feishuHook = "https://open.feishu.cn/open-apis/bot/v2/hook/abcdef1234567890";

    await vault.setSecretsBatch({
      "llm.openai": apiKey,
      "mail.primary.smtp": smtpPass,
      "mail.primary.imap": imapPass,
      "webhook.feishu": feishuHook,
    });

    // 1. Verify raw file on disk contains ZERO plaintext secrets
    const rawOnDisk = await fs.readFile(path.join(tmpDir, "config", "secrets.enc.json"), "utf8");
    expect(rawOnDisk).toContain('"algorithm": "aes-256-gcm"');
    expect(rawOnDisk).not.toContain(apiKey);
    expect(rawOnDisk).not.toContain(smtpPass);
    expect(rawOnDisk).not.toContain(imapPass);
    expect(rawOnDisk).not.toContain("abcdef1234567890");

    // 2. Verify accurate server-side decryption
    expect(await vault.getSecret("llm.openai")).toBe(apiKey);
    expect(await vault.getSecret("mail.primary.smtp")).toBe(smtpPass);
    expect(await vault.getSecret("mail.primary.imap")).toBe(imapPass);
    expect(await vault.getSecret("webhook.feishu")).toBe(feishuHook);

    // 3. Verify API masking never reveals plaintext
    const masked = await vault.listMaskedSecrets();
    expect(masked["llm.openai"]?.maskedValue).toBe("sk-li****2211");
    expect(masked["mail.primary.smtp"]?.maskedValue).not.toContain("SmtpAppPassword");
    expect(masked["webhook.feishu"]?.maskedValue).toContain("https://open.feishu.cn");
    expect(masked["webhook.feishu"]?.maskedValue).not.toContain("abcdef1234567890");

    // 4. Wrong master key fails authentication
    const wrongVault = new SecretsVault(tmpDir, "wrong-master-key-32-bytes-00000000000000");
    await expect(wrongVault.getSecret("llm.openai")).rejects.toThrow(/Failed to decrypt/);

    // 5. Tampered ciphertext fails GCM auth tag check
    const tampered = JSON.parse(rawOnDisk) as { ciphertextBase64: string };
    const buf = Buffer.from(tampered.ciphertextBase64, "base64");
    buf[0] = (buf[0] ?? 0) ^ 0xff;
    tampered.ciphertextBase64 = buf.toString("base64");
    await fs.writeFile(
      path.join(tmpDir, "config", "secrets.enc.json"),
      JSON.stringify(tampered),
      "utf8",
    );
    await expect(vault.getSecret("llm.openai")).rejects.toThrow(/Failed to decrypt/);
  });

  it("masks all provider responses, resolves LLM failover chain, and verifies connectivity dry-run", async () => {
    const vault = new SecretsVault(tmpDir, "provider-test-master-key-00000001");
    const providers = new ProviderService(tmpDir, vault);

    const updated = await providers.updateConfig(
      {
        llmSlots: [
          {
            id: "deepseek-fast",
            name: "DeepSeek Fast",
            kind: "deepseek",
            defaultModel: "deepseek-chat",
            enabled: true,
            priority: 1,
            dailyBudgetUsd: 5,
            secretRef: "llm.deepseek",
          },
          {
            id: "claude-deep",
            name: "Claude Sonnet",
            kind: "anthropic",
            defaultModel: "claude-sonnet-4-5",
            enabled: true,
            priority: 2,
            dailyBudgetUsd: 10,
            secretRef: "llm.anthropic",
          },
        ],
        roleRouting: {
          fastFilterSlotId: "deepseek-fast",
          deepReasoningSlotId: "claude-deep",
        },
        mailAccounts: [
          {
            id: "mail_1",
            label: "Primary Outreach",
            fromName: "Alex Chen",
            fromEmail: "alex@ningbovalve.com",
            smtpHost: "smtp.example.com",
            smtpPort: 465,
            smtpSecure: true,
            smtpUser: "alex@ningbovalve.com",
            smtpSecretRef: "mail.1.smtp",
            imapHost: "imap.example.com",
            imapPort: 993,
            imapSecure: true,
            imapUser: "alex@ningbovalve.com",
            imapSecretRef: "mail.1.imap",
            dailyLimit: 40,
            minIntervalSec: 180,
            maxIntervalSec: 480,
            enabled: true,
          },
        ],
      },
      {
        "llm.deepseek": "sk-deepseek-secret-999999",
        "llm.anthropic": "sk-ant-secret-888888",
        "mail.1.smtp": "smtp-pass-777777",
        "mail.1.imap": "imap-pass-666666",
      },
    );

    const serialized = JSON.stringify(updated);
    expect(serialized).not.toContain("sk-deepseek-secret-999999");
    expect(serialized).not.toContain("smtp-pass-777777");
    expect(serialized).not.toContain("imap-pass-666666");
    expect(updated.secrets["llm.deepseek"]?.hasSecret).toBe(true);

    const deepChain = await providers.resolveLlmChain("deepReasoningSlotId");
    expect(deepChain.map((s) => s.id)).toEqual(["claude-deep", "deepseek-fast"]);

    const llmCheck = await providers.testConnectivity({
      category: "llm",
      slotId: "deepseek-fast",
      dryRun: true,
    });
    expect(llmCheck.ok).toBe(true);

    const smtpCheck = await providers.testConnectivity({
      category: "smtp",
      slotId: "mail_1",
      dryRun: true,
    });
    expect(smtpCheck.ok).toBe(true);

    const imapCheck = await providers.testConnectivity({
      category: "imap",
      slotId: "mail_1",
      dryRun: true,
    });
    expect(imapCheck.ok).toBe(true);
  });

  it("authenticates admin JWT sessions and issues/revokes scoped Booth QR tokens", async () => {
    const auth = new AuthService(tmpDir, {
      jwtSecret: "test-jwt-secret-0001",
      adminUsername: "boss",
      adminPassword: "strong-password-123",
    });

    const bad = await auth.verifyLogin("boss", "wrong-password");
    expect(bad).toBeNull();

    const good = await auth.verifyLogin("boss", "strong-password-123");
    expect(good).not.toBeNull();
    const session = await auth.verifySessionToken(good!.token);
    expect(session?.username).toBe("boss");

    // Booth QR token lifecycle
    const issued = await auth.issueBoothToken({ expoName: "Canton Fair 2026", ttlHours: 12 });
    const verified = await auth.verifyBoothToken(issued.token);
    expect(verified?.expoName).toBe("Canton Fair 2026");

    const revoked = await auth.revokeBoothToken(issued.record.jti);
    expect(revoked).toBe(true);
    expect(await auth.verifyBoothToken(issued.token)).toBeNull();

    // Deep response sanitizer & demo mask
    const sanitized = sanitizeForResponse({
      apiKey: "sk-1234567890abcdef",
      smtpPassword: "my-secret-password",
      secretRef: "llm.openai",
    });
    expect(sanitized.apiKey).toBe("sk-12****cdef");
    expect(sanitized.smtpPassword).not.toBe("my-secret-password");
    expect(sanitized.secretRef).toBe("llm.openai");
    expect(maskEmailForDemo("klaus.weber@vortex-valves.de")).toBe("kl***r@vortex-valves.de");
    expect(maskPhoneForDemo("+49 711 9876543")).toContain("****");
  });
});
