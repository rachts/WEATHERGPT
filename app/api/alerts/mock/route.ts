import { NextRequest, NextResponse } from "next/server";
import { injectJudgeSevereAlert } from "@/lib/services/alerts";
import { isProduction } from "@/lib/config/environment";
import { logger } from "@/lib/utils/logger";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (isProduction() && process.env.ENABLE_JUDGE_DEMO !== "true") {
    return NextResponse.json(
      {
        success: false,
        error: "Mock alert injection is disabled in production.",
      },
      { status: 403 }
    );
  }

  try {
    const body = await req.json().catch(() => ({}));
    const district = typeof body?.district === "string" ? body.district : "Raigad";
    const state = typeof body?.state === "string" ? body.state : "Maharashtra";

    const { alert, dissemination } = await injectJudgeSevereAlert(district, state);

    return NextResponse.json({
      success: true,
      data: {
        alert,
        dissemination,
      },
      message: `Injected mock Red Alert Severe Cyclonic Storm for ${district}. Dissemination routed via SMS/IVR gateways.`,
    });
  } catch (err: unknown) {
    logger.error("Failed to inject judge severe alert", {
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      {
        success: false,
        error: "Failed to inject mock alert",
      },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  if (isProduction() && process.env.ENABLE_JUDGE_DEMO !== "true") {
    return NextResponse.json(
      {
        success: false,
        error: "Mock alert injection is disabled in production.",
      },
      { status: 403 }
    );
  }

  const { searchParams } = new URL(req.url);
  const district = searchParams.get("district") || "Raigad";
  const state = searchParams.get("state") || "Maharashtra";

  try {
    const { alert, dissemination } = await injectJudgeSevereAlert(district, state);
    return NextResponse.json({
      success: true,
      data: {
        alert,
        dissemination,
      },
      message: `Injected mock Red Alert Severe Cyclonic Storm for ${district}. Dissemination routed via SMS/IVR gateways.`,
    });
  } catch (err: unknown) {
    logger.error("Failed to inject judge severe alert", {
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      {
        success: false,
        error: "Failed to inject mock alert",
      },
      { status: 500 }
    );
  }
}
