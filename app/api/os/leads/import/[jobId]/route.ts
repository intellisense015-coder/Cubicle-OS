import { NextResponse } from "next/server";
import { getOsAuthContext } from "@/lib/server-os-auth";

export const runtime = "nodejs";

function errorResponse(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export async function GET(_request: Request, { params }: { params: Promise<{ jobId: string }> }) {
  const context = await getOsAuthContext();
  if (context.kind === "configuration_error") return errorResponse("Server configuration is incomplete.", 500);
  if (context.kind === "unauthenticated") return errorResponse("Authentication is required.", 401);
  if (context.kind === "mfa_required") return errorResponse("MFA verification is required.", 403);
  if (context.kind === "unauthorized") return errorResponse("You are not allowed to view import jobs.", 403);

  const { data: allowed, error: permissionError } = await context.supabase.rpc("is_permission_granted", { p_permission_key: "leads.read" });
  if (permissionError || allowed !== true) return errorResponse("You are not allowed to view import jobs.", 403);

  const { jobId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return errorResponse("The import job ID is invalid.", 400);
  const { data, error } = await context.serviceClient
    .from("lead_import_jobs")
    .select("id,status,original_filename,file_type,file_size_bytes,total_rows,valid_rows,duplicate_rows,member_rows,invalid_rows,imported_rows,skipped_rows,failed_rows,error_message,created_at,started_at,completed_at,expires_at")
    .eq("id", jobId)
    .eq("created_by", context.user.id)
    .maybeSingle();
  if (error) return errorResponse("The import job could not be loaded.", 502);
  if (!data) return errorResponse("The import job was not found.", 404);
  return NextResponse.json({ ok: true, job: data });
}
