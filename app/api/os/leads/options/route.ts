import { NextResponse } from "next/server";
import { getOsAuthContext } from "@/lib/server-os-auth";

export const runtime = "nodejs";

export async function GET() {
  const context = await getOsAuthContext();
  if (context.kind === "configuration_error") return NextResponse.json({ error: "Server configuration is incomplete." }, { status: 500 });
  if (context.kind === "unauthenticated") return NextResponse.json({ error: "Authentication is required." }, { status: 401 });
  if (context.kind === "mfa_required" || context.kind === "unauthorized") return NextResponse.json({ error: "You are not allowed to view leads." }, { status: 403 });
  const { data: allowed, error: permissionError } = await context.supabase.rpc("is_permission_granted", { p_permission_key: "leads.read" });
  if (permissionError || allowed !== true) return NextResponse.json({ error: "You are not allowed to view leads." }, { status: 403 });
  const { data, error } = await context.serviceClient.from("leads").select("company_name").not("company_name", "is", null).order("company_name");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const companies = [...new Set((data || []).map((row: any) => String(row.company_name || "").trim()).filter(Boolean))];
  return NextResponse.json({ companies });
}
