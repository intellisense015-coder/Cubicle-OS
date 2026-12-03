import { NextResponse } from "next/server";
import { getOsAuthContext } from "@/lib/server-os-auth";

export const runtime = "nodejs";

function errorResponse(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export async function GET(request: Request, { params }: { params: Promise<{ jobId: string }> }) {
  const context = await getOsAuthContext();
  if (context.kind === "configuration_error") return errorResponse("Server configuration is incomplete.", 500);
  if (context.kind === "unauthenticated") return errorResponse("Authentication is required.", 401);
  if (context.kind === "mfa_required") return errorResponse("MFA verification is required.", 403);
  if (context.kind === "unauthorized") return errorResponse("You are not allowed to view import reports.", 403);

  const { data: allowed, error: permissionError } = await context.supabase.rpc("is_permission_granted", { p_permission_key: "leads.read" });
  if (permissionError || allowed !== true) return errorResponse("You are not allowed to view import reports.", 403);

  const { jobId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return errorResponse("The import job ID is invalid.", 400);
  const searchParams = new URL(request.url).searchParams;
  const offset = Math.max(0, Math.min(Number(searchParams.get("offset") || 0) || 0, 100_000));
  const limit = Math.max(1, Math.min(Number(searchParams.get("limit") || 1000) || 1000, 1000));
  const { data: job, error: jobError } = await context.serviceClient.from("lead_import_jobs").select("id,status,total_rows,imported_rows,skipped_rows,duplicate_rows,member_rows,invalid_rows,failed_rows").eq("id", jobId).eq("created_by", context.user.id).maybeSingle();
  if (jobError) return errorResponse("The import report could not be loaded.", 502);
  if (!job) return errorResponse("The import job was not found.", 404);
  const { data: rows, error: rowsError, count } = await context.serviceClient
    .from("lead_import_results")
    .select("row_number,meta_leadgen_id,lead_id,result,reason,created_at", { count: "exact" })
    .eq("job_id", jobId)
    .order("row_number", { ascending: true })
    .range(offset, offset + limit - 1);
  if (rowsError) return errorResponse("The import report rows could not be loaded.", 502);
  return NextResponse.json({ ok: true, job, rows: rows || [], offset, limit, total: count || 0 });
}
