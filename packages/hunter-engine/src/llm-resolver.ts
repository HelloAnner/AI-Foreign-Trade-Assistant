import type { LlmProviderSlot, RoleModelRouting } from "@fta/shared";
import type { ProviderService } from "@fta/core";
import type { ResolvedLlmEndpoint } from "./types.js";

function defaultBaseUrl(kind: LlmProviderSlot["kind"]): string {
  switch (kind) {
    case "openai":
      return "https://api.openai.com/v1";
    case "anthropic":
      return "https://api.anthropic.com";
    case "google":
      return "https://generativelanguage.googleapis.com/v1beta/openai";
    case "deepseek":
      return "https://api.deepseek.com/v1";
    case "openrouter":
      return "https://openrouter.ai/api/v1";
    default:
      return "https://api.openai.com/v1";
  }
}

/**
 * Resolves the active LLM endpoint for `fast` (S1 coarse filter / A1 expansion)
 * or `deep` (S2 deep judge) from ProviderService (encrypted vault) with env fallback.
 */
export async function resolveHunterLlmEndpoint(
  providers: ProviderService,
  role: "fast" | "deep",
): Promise<ResolvedLlmEndpoint | null> {
  const routingKey: keyof RoleModelRouting =
    role === "fast" ? "fastFilterSlotId" : "deepReasoningSlotId";

  try {
    const chain = await providers.resolveLlmChain(routingKey);
    for (const slot of chain) {
      const apiKey = await providers.vault.getSecret(slot.secretRef);
      if (apiKey && apiKey.trim()) {
        return {
          slotId: slot.id,
          provider: slot.kind,
          baseUrl: (slot.baseUrl ?? defaultBaseUrl(slot.kind)).replace(/\/+$/, ""),
          apiKey: apiKey.trim(),
          model: slot.defaultModel,
          apiStyle: slot.kind === "anthropic" ? "anthropic" : "openai-completions",
        };
      }
    }
  } catch {
    // Fall through to env variables
  }

  // Env fallbacks ordered by cost-efficiency for fast vs reasoning for deep
  if (role === "fast") {
    if (process.env.DEEPSEEK_API_KEY) {
      return {
        slotId: "env-deepseek",
        provider: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: process.env.DEEPSEEK_API_KEY.trim(),
        model: process.env.DEEPSEEK_MODEL_NAME || "deepseek-chat",
        apiStyle: "openai-completions",
      };
    }
    if (process.env.GEMINI_API_KEY) {
      return {
        slotId: "env-gemini",
        provider: "google",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        apiKey: process.env.GEMINI_API_KEY.trim(),
        model: "gemini-2.0-flash",
        apiStyle: "openai-completions",
      };
    }
  }

  if (process.env.ANTHROPIC_API_KEY && role === "deep") {
    return {
      slotId: "env-anthropic",
      provider: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiKey: process.env.ANTHROPIC_API_KEY.trim(),
      model: process.env.ANTHROPIC_MODEL || "claude-3-5-sonnet-latest",
      apiStyle: "anthropic",
    };
  }
  if (process.env.OPENAI_API_KEY) {
    return {
      slotId: "env-openai",
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: process.env.OPENAI_API_KEY.trim(),
      model: role === "fast" ? "gpt-4o-mini" : process.env.OPENAI_MODEL || "gpt-4o",
      apiStyle: "openai-completions",
    };
  }
  if (process.env.DEEPSEEK_API_KEY) {
    return {
      slotId: "env-deepseek",
      provider: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: process.env.DEEPSEEK_API_KEY.trim(),
      model: process.env.DEEPSEEK_MODEL_NAME || "deepseek-chat",
      apiStyle: "openai-completions",
    };
  }
  if (process.env.OPENROUTER_API_KEY) {
    return {
      slotId: "env-openrouter",
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: process.env.OPENROUTER_API_KEY.trim(),
      model: process.env.OPENROUTER_MODEL || (role === "fast" ? "openai/gpt-4o-mini" : "anthropic/claude-3.5-sonnet"),
      apiStyle: "openai-completions",
    };
  }

  return null;
}

export async function invokeLlmCompletion(params: {
  endpoint: ResolvedLlmEndpoint;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<{ text: string; inputTokens: number; outputTokens: number; costUsd: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 18_000);
  const onParent = () => controller.abort();
  params.signal?.addEventListener("abort", onParent, { once: true });

  const maxTokens = params.maxTokens ?? 1400;

  try {
    if (params.endpoint.apiStyle === "anthropic") {
      const res = await fetch(`${params.endpoint.baseUrl}/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": params.endpoint.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: params.endpoint.model,
          max_tokens: maxTokens,
          system: params.systemPrompt,
          messages: [{ role: "user", content: params.userPrompt }],
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Anthropic HTTP ${res.status}: ${(await res.text()).slice(0, 180)}`);
      }
      const data = (await res.json()) as {
        content?: Array<{ type: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const text = (data.content ?? [])
        .filter((b) => b.type === "text" && b.text)
        .map((b) => b.text)
        .join("\n");
      const inTok = data.usage?.input_tokens ?? Math.ceil(params.userPrompt.length / 4);
      const outTok = data.usage?.output_tokens ?? Math.ceil(text.length / 4);
      const costUsd = Number(((inTok * 3 + outTok * 15) / 1_000_000).toFixed(5));
      return { text, inputTokens: inTok, outputTokens: outTok, costUsd };
    }

    const url = params.endpoint.baseUrl.endsWith("/chat/completions")
      ? params.endpoint.baseUrl
      : `${params.endpoint.baseUrl}/chat/completions`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${params.endpoint.apiKey}`,
      },
      body: JSON.stringify({
        model: params.endpoint.model,
        temperature: 0.15,
        max_tokens: maxTokens,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: params.systemPrompt },
          { role: "user", content: params.userPrompt },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 180)}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = data.choices?.[0]?.message?.content ?? "";
    const inTok = data.usage?.prompt_tokens ?? Math.ceil(params.userPrompt.length / 4);
    const outTok = data.usage?.completion_tokens ?? Math.ceil(text.length / 4);
    const isCheap = /deepseek|flash|mini|haiku/i.test(params.endpoint.model);
    const rateIn = isCheap ? 0.14 : 2.5;
    const rateOut = isCheap ? 0.28 : 10.0;
    const costUsd = Number(((inTok * rateIn + outTok * rateOut) / 1_000_000).toFixed(5));
    return { text, inputTokens: inTok, outputTokens: outTok, costUsd };
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener("abort", onParent);
  }
}
