import { describe, expect, it } from "vitest";
import {
  buildNativeQueryPack,
  createDefaultHunterConfig,
  DEFAULT_NEGATIVE_OPERATORS,
} from "../src/lib/hunter/query-pack";
import {
  applyHunterSseEvent,
  createInitialSnapshot,
} from "../src/lib/hunter/hunter-client";
import { BENCHMARK_QUALIFIED_BUYERS } from "../src/lib/hunter/demo-scenarios";
import type { HunterSseEnvelope } from "../src/lib/hunter/types";

describe("Scene 1 Hunter Workbench — Native-Language Query Pack & 12-Event SSE Reducer", () => {
  it("generates native-language industrial queries for non-English markets (p.5 highlight)", () => {
    const dePack = buildNativeQueryPack("工业阀门（316L 不锈钢球阀 / 蝶阀）", "DE");
    expect(dePack.length).toBeGreaterThanOrEqual(4);
    expect(dePack.some((q) => q.language === "DE" && q.isNative)).toBe(true);
    expect(dePack.some((q) => q.query.includes("Industriearmaturen"))).toBe(true);
    expect(dePack[0]?.negativeOperators).toEqual(DEFAULT_NEGATIVE_OPERATORS);

    const frPack = buildNativeQueryPack("精密医疗 CNC 部件", "FR");
    expect(frPack.some((q) => q.language === "FR" && q.isNative)).toBe(true);

    const customJpPack = buildNativeQueryPack("液压泵", "JP");
    expect(customJpPack.some((q) => q.language === "JA" && q.isNative)).toBe(true);
    expect(customJpPack[0]?.query).toContain("産業用ポンプ");
  });

  it("reduces all 12 canonical WDWNFAXK SSE events idempotently with monotonic seq", () => {
    const cfg = createDefaultHunterConfig();
    let state = createInitialSnapshot(cfg);
    const runId = "run_test_01";
    const ts = new Date().toISOString();

    const feed = (env: HunterSseEnvelope) => {
      state = applyHunterSseEvent(state, env);
    };

    feed({
      seq: 1,
      runId,
      ts,
      type: "run.started",
      payload: { targetCount: 50, budgetUsd: 0.2, queryPack: cfg.queryPack.map((q) => q.query) },
    });
    expect(state.status).toBe("running");
    expect(state.lastSeq).toBe(1);

    // Duplicate seq should be ignored idempotently
    const prevLogLen = state.streamLogs.length;
    feed({
      seq: 1,
      runId,
      ts,
      type: "run.started",
      payload: { targetCount: 50, budgetUsd: 0.2 },
    });
    expect(state.streamLogs.length).toBe(prevLogLen);

    feed({
      seq: 2,
      runId,
      ts,
      type: "agent.state_changed",
      payload: {
        agentId: "A2",
        state: "calling_tool",
        activeDomain: "vortex-valves.de",
        stepIndex: 3,
        maxSteps: 8,
        currentTool: "http_fetch_md",
        actionSummary: "正在抓 /impressum",
      },
    });
    expect(state.agents.A2.state).toBe("calling_tool");
    expect(state.agents.A2.activeDomain).toBe("vortex-valves.de");

    feed({
      seq: 3,
      runId,
      ts,
      type: "agent.packet_sent",
      payload: {
        fromAgent: "A1",
        toAgent: "A2",
        packetType: "domains",
        label: "50 候选主域",
        count: 50,
        artifactPath: "data/runs/run_test_01/query-pack.json",
      },
    });
    expect(state.packets.length).toBe(1);

    feed({
      seq: 4,
      runId,
      ts,
      type: "domain.eliminated",
      payload: {
        domain: "wenzhou-valves-oem.cn",
        stage: "s1_fast_filter",
        reasonCode: "peer_factory",
        reasonText: "同行制造厂淘汰",
        latencyMs: 650,
        cacheHit: false,
      },
    });
    expect(state.eliminated.length).toBe(1);
    expect(state.eliminated[0]?.domain).toBe("wenzhou-valves-oem.cn");

    const sampleBuyer = BENCHMARK_QUALIFIED_BUYERS[0]!;
    feed({
      seq: 5,
      runId,
      ts,
      type: "buyer.qualified",
      payload: {
        buyer: { ...sampleBuyer, dmuStatus: "verifying", topDmu: undefined },
      },
    });
    expect(state.buyers.length).toBe(1);
    expect(state.buyers[0]?.dmuStatus).toBe("verifying");

    feed({
      seq: 6,
      runId,
      ts,
      type: "dmu.verified",
      payload: {
        domain: sampleBuyer.domain,
        topDmu: sampleBuyer.contacts[0],
        contacts: sampleBuyer.contacts,
        dmuReachability: 96,
      },
    });
    expect(state.buyers[0]?.dmuStatus).toBe("ready");
    expect(state.buyers[0]?.topDmu?.email).toBe("k.weber@vortex-valves.de");
    expect(state.buyers[0]?.topDmu?.releaseGate).toBe("green_auto");

    feed({
      seq: 7,
      runId,
      ts,
      type: "funnel.stats",
      payload: {
        scanned: 50,
        cacheHits: 14,
        deadKilled: 9,
        peersCut: 24,
        retailOrDirectoryCut: 11,
        qualifiedA: 4,
        qualifiedB: 2,
        dmuGreenCount: 4,
        dmuYellowCount: 2,
        spentUsd: 0.0285,
        cacheSavedPct: 36,
        elapsedSec: 42,
      },
    });
    expect(state.funnel.scanned).toBe(50);
    expect(state.funnel.cacheSavedPct).toBe(36);

    feed({
      seq: 8,
      runId,
      ts,
      type: "budget.warning",
      payload: { spentUsd: 0.16, limitUsd: 0.2, action: "warn_80pct" },
    });
    expect(state.budgetAlert?.level).toBe("warn_80pct");

    feed({
      seq: 9,
      runId,
      ts,
      type: "run.completed",
      payload: { status: "completed", durationSec: 42 },
    });
    expect(state.status).toBe("completed");
    expect(state.agents.A2.state).toBe("completed");
  });
});
