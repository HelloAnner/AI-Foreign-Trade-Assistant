import path from "node:path";
import {
  RadarCooldownEntrySchema,
  normalizeRootDomain,
  type RadarCooldownEntry,
  type RadarSignalType,
} from "@fta/shared";
import { AsyncKeyLock, appendJsonl, atomicWriteText, ensureDir, readJsonl } from "@fta/core";
import { computeCooldownDedupKey } from "./normalizer.js";

const DEFAULT_COOLDOWN_DAYS = 14;

/**
 * 14-Day Cooldown Deduplication Ledger (VDGS9D6Q §3.1)
 * Persisted as append-only JSONL at data/radar/cooldown-ledger.jsonl.
 * Prevents the same business signal (domain + signalType + normalizedEntity) from
 * re-alerting Feishu/WeCom within the 14-day window even if a webpage reorders announcements.
 */
export class CooldownLedger {
  private readonly ledgerPath: string;
  private readonly lock = new AsyncKeyLock();

  constructor(
    private readonly dataDir: string,
    private readonly defaultCooldownDays = DEFAULT_COOLDOWN_DAYS,
  ) {
    this.ledgerPath = path.join(dataDir, "radar", "cooldown-ledger.jsonl");
  }

  async isInCooldown(dedupKey: string, nowMs = Date.now()): Promise<RadarCooldownEntry | null> {
    const entries = await this.listAll();
    // Iterate newest-first so latest record wins
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i]!;
      if (entry.dedupKey !== dedupKey) continue;
      const expMs = Date.parse(entry.expiresAt);
      if (Number.isFinite(expMs) && expMs > nowMs) {
        return entry;
      }
    }
    return null;
  }

  async checkSignalCooldown(
    domainOrUrl: string,
    signalType: RadarSignalType,
    entity: string,
    nowMs = Date.now(),
  ): Promise<{
    dedupKey: string;
    normalizedEntity: string;
    suppressed: boolean;
    activeEntry: RadarCooldownEntry | null;
  }> {
    const { dedupKey, normalizedEntity } = computeCooldownDedupKey(domainOrUrl, signalType, entity);
    const activeEntry = await this.isInCooldown(dedupKey, nowMs);
    return {
      dedupKey,
      normalizedEntity,
      suppressed: activeEntry !== null,
      activeEntry,
    };
  }

  async record(params: {
    dedupKey: string;
    rootDomain: string;
    signalType: RadarSignalType;
    normalizedEntity: string;
    alertId: string;
    cooldownDays?: number;
    nowMs?: number;
  }): Promise<RadarCooldownEntry> {
    return this.lock.run("radar:cooldown", async () => {
      await ensureDir(path.dirname(this.ledgerPath));
      const now = params.nowMs ?? Date.now();
      const days = params.cooldownDays ?? this.defaultCooldownDays;
      const entry = RadarCooldownEntrySchema.parse({
        dedupKey: params.dedupKey,
        rootDomain: normalizeRootDomain(params.rootDomain) ?? params.rootDomain.toLowerCase(),
        signalType: params.signalType,
        normalizedEntity: params.normalizedEntity,
        alertId: params.alertId,
        pushedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + days * 24 * 60 * 60 * 1000).toISOString(),
      });
      await appendJsonl(this.ledgerPath, entry);
      return entry;
    });
  }

  async listAll(): Promise<RadarCooldownEntry[]> {
    return readJsonl(this.ledgerPath, RadarCooldownEntrySchema);
  }

  async listActive(nowMs = Date.now()): Promise<RadarCooldownEntry[]> {
    const entries = await this.listAll();
    const latestByKey = new Map<string, RadarCooldownEntry>();
    for (const entry of entries) {
      latestByKey.set(entry.dedupKey, entry);
    }
    return Array.from(latestByKey.values())
      .filter((e) => {
        const expMs = Date.parse(e.expiresAt);
        return Number.isFinite(expMs) && expMs > nowMs;
      })
      .sort((a, b) => b.pushedAt.localeCompare(a.pushedAt));
  }

  async clear(filter?: { dedupKey?: string; rootDomain?: string }): Promise<number> {
    return this.lock.run("radar:cooldown", async () => {
      const entries = await this.listAll();
      if (!filter || (!filter.dedupKey && !filter.rootDomain)) {
        await ensureDir(path.dirname(this.ledgerPath));
        await atomicWriteText(this.ledgerPath, "");
        return entries.length;
      }
      const normDomain = filter.rootDomain
        ? (normalizeRootDomain(filter.rootDomain) ?? filter.rootDomain.toLowerCase())
        : null;
      const kept = entries.filter((e) => {
        if (filter.dedupKey && e.dedupKey === filter.dedupKey) return false;
        if (normDomain && e.rootDomain === normDomain) return false;
        return true;
      });
      const removed = entries.length - kept.length;
      await ensureDir(path.dirname(this.ledgerPath));
      const payload = kept.map((e) => JSON.stringify(e)).join("\n") + (kept.length > 0 ? "\n" : "");
      await atomicWriteText(this.ledgerPath, payload);
      return removed;
    });
  }
}
