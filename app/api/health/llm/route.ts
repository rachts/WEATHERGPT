import { NextResponse } from "next/server";
import { generateText } from "ai";
import { getLanguageModel } from "@/lib/ai/models";
import { logger } from "@/lib/utils/logger";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET() {
  const correlationId = crypto.randomUUID();
  const startTime = Date.now();
  const model = getLanguageModel();

  if (!model) {
    return NextResponse.json(
      {
        status: "offline_mode",
        model: null,
        message: "No LLM API key configured; deterministic fallback active.",
        latencyMs: Date.now() - startTime,
        requestId: correlationId,
      },
      { status: 200 }
    );
  }

  const modelId = model.modelId;

  try {
    const result = await generateText({
      model,
      prompt: "Reply with the single word: ok",
      maxOutputTokens: 8,
      abortSignal: AbortSignal.timeout(20_000),
    });

    return NextResponse.json(
      {
        status: "healthy",
        model: modelId,
        latencyMs: Date.now() - startTime,
        sample: result.text.trim(),
        requestId: correlationId,
      },
      { status: 200 }
    );
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.warn("LLM health check failed", {
      correlationId,
      model: modelId,
      error: errorMessage,
    });

    return NextResponse.json(
      {
        status: "unavailable",
        model: modelId,
        error: errorMessage,
        latencyMs: Date.now() - startTime,
        requestId: correlationId,
      },
      { status: 503 }
    );
  }
}
