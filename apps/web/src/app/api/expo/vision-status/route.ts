import { getFtaRuntime } from "@fta/core";
import { resolveVisionLlmChain } from "@fta/expo-engine";
import { jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/expo/vision-status
 * Page 10 Multimodal Vision Slot Routing Guardrail pre-flight check for Page 05.
 */
export async function GET() {
  const runtime = await getFtaRuntime();
  const { slots, rejectedSlots } = await resolveVisionLlmChain(runtime.providers);
  return jsonOk({
    ok: true,
    ready: slots.length > 0,
    standaloneOcrDisabled: true,
    visionSlots: slots.map((s) => ({
      slotId: s.slotId,
      provider: s.provider,
      model: s.model,
    })),
    rejectedSlots,
    warning:
      slots.length === 0
        ? "当前未检测到可用多模态视觉模型槽位，请在「页面 10 · 供应商中心」绑定 GPT-4o / Claude / Gemini 至 boothLiveSlotId 或 deepReasoningSlotId。"
        : null,
  });
}
