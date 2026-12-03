import { NextResponse } from "next/server";
import { getOsAuthContext } from "@/lib/server-os-auth";
import { checkRateLimits, rateLimitResponse, recordSecurityAudit } from "@/lib/server-security";
import { LEAD_IMPORT_MAX_BYTES, normalizeLeadImportRows, parseLeadImportFile } from "@/lib/server-lead-import";

export const runtime = "nodejs";

function errorResponse(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

function importErrorMessage(error: unknown, fallback: string) {
  const code = String((error as { code?: string } | null)?.code || "");
  const message = String((error as { message?: string } | null)?.message || (error instanceof Error ? error.message : ""));
  if (code === "PGRST205" || /relation .* does not exist|could not find the table|schema cache/i.test(message)) {
    return "The import database migration is not available in the Supabase project used by this app.";
  }
  if (code === "42703" || /column .* does not exist/i.test(message)) {
    return "The import database columns are not available in the Supabase project used by this app.";
  }
  return message || fallback;
}

async function chunkedIn(client: any, table: string, column: string, values: string[]) {
  const result: any[] = [];
  for (let index = 0; index < values.length; index += 500) {
    const chunk = values.slice(index, index + 500);
    if (!chunk.length) continue;
    const { data, error } = await client.from(table).select("id,meta_leadgen_id,normalized_email,normalized_phone").in(column, chunk);
    if (error) throw error;
    result.push(...(data || []));
  }
  return result;
}

export async function POST(request: Request) {
  const context = await getOsAuthContext();
  if (context.kind === "configuration_error") return errorResponse("Server configuration is incomplete.", 500);
  if (context.kind === "unauthenticated") return errorResponse("Authentication is required.", 401);
  if (context.kind === "mfa_required") return errorResponse("MFA verification is required.", 403);
  if (context.kind === "unauthorized") return errorResponse("You are not allowed to import leads.", 403);

  const { data: allowed, error: permissionError } = await context.supabase.rpc("is_permission_granted", { p_permission_key: "leads.write" });
  if (permissionError || allowed !== true) return errorResponse("You are not allowed to import leads.", 403);

  const rateLimit = await checkRateLimits({
    client: context.serviceClient,
    request,
    scope: "os.lead_import.scan",
    userId: context.user.id,
    ipLimit: 6,
    userLimit: 4,
    windowSeconds: 10 * 60,
  });
  if (!rateLimit.allowed) return NextResponse.json({ error: "Too many import attempts. Please try again later." }, rateLimitResponse(rateLimit));

  try {
    const contentLength = Number(request.headers.get("content-length") || 0);
    if (Number.isFinite(contentLength) && contentLength > LEAD_IMPORT_MAX_BYTES + 1024 * 1024) return errorResponse("The file is too large. Maximum size is 25 MB.", 413);
    const formData = await request.formData();
    const value = formData.get("file");
    if (!(value instanceof File)) return errorResponse("Choose an Excel or CSV file.", 400);
    if (value.size > LEAD_IMPORT_MAX_BYTES) return errorResponse("The file is too large. Maximum size is 25 MB.", 413);

    const parsedFile = parseLeadImportFile(await value.arrayBuffer(), value.name);
    const scan = normalizeLeadImportRows(parsedFile.rawRows, parsedFile.headers);
    const validRows = scan.rows.filter((row) => !scan.issues.some((issue) => issue.rowNumber === row.rowNumber && issue.kind === "duplicate"));
    const metaIds = validRows.map((row) => row.metaLeadgenId).filter((value): value is string => Boolean(value));
    const emails = validRows.map((row) => row.normalizedEmail);
    const phones = validRows.map((row) => row.normalizedPhone);
    const [byMetaId, byEmail, byPhone] = await Promise.all([
      chunkedIn(context.serviceClient, "leads", "meta_leadgen_id", metaIds),
      chunkedIn(context.serviceClient, "leads", "normalized_email", emails),
      chunkedIn(context.serviceClient, "leads", "normalized_phone", phones),
    ]);
    const existing = [...byMetaId, ...byEmail, ...byPhone];
    const leadIds = [...new Set(existing.map((row) => row.id).filter(Boolean))];
    const memberLeadIds = new Set<string>();
    for (let index = 0; index < leadIds.length; index += 500) {
      const { data, error } = await context.serviceClient.from("members").select("lead_id").in("lead_id", leadIds.slice(index, index + 500));
      if (error) throw error;
      for (const member of data || []) if (member.lead_id) memberLeadIds.add(member.lead_id);
    }
    const existingByKey = new Map<string, { id: string; isMember: boolean }>();
    for (const row of existing) {
      if (row.meta_leadgen_id) existingByKey.set(`id:${row.meta_leadgen_id}`, { id: row.id, isMember: memberLeadIds.has(row.id) });
      if (row.normalized_email) existingByKey.set(`email:${row.normalized_email}`, { id: row.id, isMember: memberLeadIds.has(row.id) });
      if (row.normalized_phone) existingByKey.set(`phone:${row.normalized_phone}`, { id: row.id, isMember: memberLeadIds.has(row.id) });
    }
    const databaseIssues = validRows.flatMap((row) => {
      const match = (row.metaLeadgenId && existingByKey.get(`id:${row.metaLeadgenId}`)) || existingByKey.get(`email:${row.normalizedEmail}`) || existingByKey.get(`phone:${row.normalizedPhone}`);
      if (!match) return [];
      return [{ rowNumber: row.rowNumber, kind: match.isMember ? "member" as const : "duplicate" as const, reason: match.isMember ? "This lead is already connected to a member." : "A matching lead already exists." }];
    });
    const issues = [...scan.issues, ...databaseIssues];
    const duplicateRows = issues.filter((issue) => issue.kind === "duplicate").length;
    const memberRows = issues.filter((issue) => issue.kind === "member").length;
    const invalidRows = issues.filter((issue) => issue.kind === "invalid").length;
    const blockedRows = new Set(issues.map((issue) => issue.rowNumber));
    const finalValidRows = scan.rows.filter((row) => !blockedRows.has(row.rowNumber)).length;
    const { data: job, error: jobError } = await context.serviceClient.from("lead_import_jobs").insert({
      created_by: context.user.id,
      original_filename: value.name.slice(0, 255),
      file_type: value.name.toLowerCase().endsWith(".xlsx") ? "xlsx" : "csv",
      file_size_bytes: value.size,
      status: "awaiting_confirmation",
      total_rows: scan.totalRows,
      valid_rows: finalValidRows,
      duplicate_rows: duplicateRows,
      member_rows: memberRows,
      invalid_rows: invalidRows,
      skipped_rows: duplicateRows + memberRows,
    }).select("id,status,total_rows,valid_rows,duplicate_rows,member_rows,invalid_rows,imported_rows,skipped_rows,failed_rows").single();
    if (jobError) throw jobError;
    const storagePath = `${context.user.id}/${job.id}.${value.name.toLowerCase().endsWith(".xlsx") ? "xlsx" : "csv"}`;
    const { error: storageError } = await context.serviceClient.storage.from("lead-imports").upload(storagePath, await value.arrayBuffer(), {
      contentType: value.type || (value.name.toLowerCase().endsWith(".xlsx") ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv"),
      upsert: false,
    });
    if (storageError) {
      await context.serviceClient.from("lead_import_jobs").delete().eq("id", job.id);
      throw storageError;
    }
    const { error: storagePathError } = await context.serviceClient.from("lead_import_jobs").update({ storage_path: storagePath }).eq("id", job.id);
    if (storagePathError) {
      await context.serviceClient.storage.from("lead-imports").remove([storagePath]);
      await context.serviceClient.from("lead_import_jobs").delete().eq("id", job.id);
      throw storagePathError;
    }
    await recordSecurityAudit(context.serviceClient, { action: "lead.import.scan", outcome: "success", actorUserId: context.user.id, entityType: "lead_import_job", entityId: job.id, request, metadata: { total_rows: scan.totalRows, valid_rows: finalValidRows, duplicate_rows: duplicateRows, member_rows: memberRows, invalid_rows: invalidRows } });
    return NextResponse.json({ ok: true, job, headers: parsedFile.headers, issues: issues.slice(0, 500) });
  } catch (error) {
    await recordSecurityAudit(context.serviceClient, { action: "lead.import.scan", outcome: "failure", actorUserId: context.user.id, request, metadata: { reason: error instanceof Error ? error.message.slice(0, 160) : "scan_failed" } });
    return errorResponse(importErrorMessage(error, "The file could not be scanned."), 400);
  }
}
