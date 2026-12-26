import { NextResponse } from "next/server";
import { buildOpenApiSpec } from "@fta/shared";

export async function GET() {
  return NextResponse.json(buildOpenApiSpec());
}
