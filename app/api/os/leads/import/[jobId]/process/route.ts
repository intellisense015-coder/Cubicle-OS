import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getOsAuthContext } from "@/lib/server-os-auth";
import { checkRateLimits, rateLimitResponse, recordSecurityAudit } from "@/lib/server-security";
import { LEAD_IMPORT_BATCH_SIZE, normalizeLeadImportRows, parseLeadImportFile, type ParsedLeadImportRow } from "@/lib/server-lead-import";

export const runtime = "nodejs";

function errorResponse(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

async function existingLeads(client: SupabaseClient, rows: ParsedLeadImportRow[]) {
  const values = {
    ids: rows.map((row) => row.metaLeadgenId).filter((value): value is string => Boolean(value)),
    emails: rows.map((row) => row.normalizedEmail),
    phones: rows.map((row) => row.normalizedPhone),
  };
  const found: any[] = [];
  const queries: Promise<void>[] = [];
  for (const [column, list] of [["meta_leadgen_id", values.ids], ["normalized_email", values.emails], ["normalized_phone", values.phones]] as const) {
    for (let index = 0; index < list.length; index += 500) {
      const chunk = list.slice(index, index + 500);
      if (!chunk.length) continue;
      queries.push((async () => {
        const { data, error } = await client.from("leads").select("id,meta_leadgen_id,normalized_email,normalized_phone").in(column, chunk);
        if (error) throw error;
        found.push(...(data || []));
      })());
    }
  }
  await Promise.all(queries);
  return found;
}

async function memberLeadIds(client: SupabaseClient, leadIds: string[]) {
  const result = new Set<string>();
  for (let index = 0; index < leadIds.length; index += 500) {
    const chunk = leadIds.slice(index, index + 500);
    if (!chunk.length) continue;
    const { data, error } = await client.from("members").select("lead_id").in("lead_id", chunk);
    if (error) throw error;
    for (const member of data || []) if (member.lead_id) result.add(member.lead_id);
  }
  return result;
}

function leadInsert(row: ParsedLeadImportRow) {
  return {
    person_name: row.name,
    contact_number: row.phone,
    email: row.email,
    company_name: row.company,
    source: "Meta Lead Ads",
    team_size: row.teamSize,
    shift: "morning",
    message: row.notes,
    workspace_option: row.workspace,
    os_stage: "New lead",
    meta_leadgen_id: row.metaLeadgenId,
    meta_campaign_id: row.metaCampaignId,
    meta_campaign_name: row.metaCampaignName,
    meta_ad_id: row.metaAdId,
    meta_ad_name: row.metaAdName,
    meta_adset_id: row.metaAdsetId,
    meta_adset_name: row.metaAdsetName,
    meta_form_id: row.metaFormId,
    meta_form_name: row.metaFormName,
    meta_platform: row.metaPlatform,
    meta_original_status: row.metaStatus,
    meta_created_at: row.metaCreatedAt,
    meta_is_organic: row.metaIsOrganic,
    meta_form_answers: Object.keys(row.metaFormAnswers).length ? row.metaFormAnswers : null,
    normalized_email: row.normalizedEmail,
    normalized_phone: row.normalizedPhone,
  };
}

function issueForRow(row: ParsedLeadImportRow, found: any[], members: Set<string>) {
  const match = found.find((item) => (row.metaLeadgenId && item.meta_leadgen_id === row.metaLeadgenId) || item.normalized_email === row.normalizedEmail || item.normalized_phone === row.normalizedPhone);
  if (!match) return null;
  return members.has(match.id)
    ? { kind: "member" as const, reason: "This lead is already connected to a member.", leadId: match.id }
    : { kind: "duplicate" as const, reason: "A matching lead already exists.", leadId: match.id };
}

export async function POST(request: Request, { params }: { params: Promise<{ jobId: string }> }) {
  const context = await getOsAuthContext();
  if (context.kind === "configuration_error") return errorResponse("Server configuration is incomplete.", 500);
  if (context.kind === "unauthenticated") return errorResponse("Authentication is required.", 401);
  if (context.kind === "mfa_required") return errorResponse("MFA verification is required.", 403);
  if (context.kind === "unauthorized") return errorResponse("You are not allowed to import leads.", 403);
  const { data: allowed, error: permissionError } = await context.supabase.rpc("is_permission_granted", { p_permission_key: "leads.write" });
  if (permissionError || allowed !== true) return errorResponse("You are not allowed to import leads.", 403);
  const rateLimit = await checkRateLimits({ client: context.serviceClient, request, scope: "os.lead_import.process", userId: context.user.id, ipLimit: 120, userLimit: 120, windowSeconds: 10 * 60 });
  if (!rateLimit.allowed) return NextResponse.json({ error: "Too many import processing requests. Please try again shortly." }, rateLimitResponse(rateLimit));

  const { jobId } = await params;
  try {
    const { data: job, error: jobError } = await context.serviceClient.from("lead_import_jobs").select("id,status,created_by,original_filename,storage_path,total_rows,imported_rows,skipped_rows,duplicate_rows,member_rows,invalid_rows,failed_rows,processing_cursor").eq("id", jobId).eq("created_by", context.user.id).maybeSingle();
    if (jobError) throw jobError;
    if (!job) return errorResponse("The import job was not found.", 404);
    if (job.status === "completed") return NextResponse.json({ ok: true, job });
    if (!["queued", "processing"].includes(job.status)) return errorResponse("This import is not ready to be processed.", 409);
    if (!job.storage_path) return errorResponse("The import source file is no longer available.", 410);

    const { data: source, error: downloadError } = await context.serviceClient.storage.from("lead-imports").download(job.storage_path);
    if (downloadError || !source) throw downloadError || new Error("The import source file could not be loaded.");
    const parsedFile = parseLeadImportFile(await source.arrayBuffer(), job.original_filename);
    const scan = normalizeLeadImportRows(parsedFile.rawRows, parsedFile.headers);
    const { data: storedReportRows, error: storedReportError } = await context.serviceClient.from("lead_import_results").select("row_number,result,reason,lead_id,meta_leadgen_id").eq("job_id", jobId);
    if (storedReportError) throw storedReportError;
    const blockedRows = new Set<number>((storedReportRows || []).filter((row: any) => row.result !== "imported").map((row: any) => row.row_number));
    const invalidRowsFromScan = new Set(scan.issues.map((issue) => issue.rowNumber));
    const rowsToImport = scan.rows.filter((row) => !invalidRowsFromScan.has(row.rowNumber) && !blockedRows.has(row.rowNumber));
    const cursor = Math.max(0, Number(job.processing_cursor) || 0);
    const batch = rowsToImport.slice(cursor, cursor + LEAD_IMPORT_BATCH_SIZE);
    const found = await existingLeads(context.serviceClient, batch);
    const members = await memberLeadIds(context.serviceClient, [...new Set(found.map((row) => row.id).filter(Boolean))]);
    const issueRows: any[] = [];
    const rowsReadyForInsert: ParsedLeadImportRow[] = [];
    for (const row of batch) {
      const issue = issueForRow(row, found, members);
      if (issue) {
        blockedRows.add(row.rowNumber);
        issueRows.push({ job_id: jobId, row_number: row.rowNumber, meta_leadgen_id: row.metaLeadgenId, result: issue.kind, reason: issue.reason, lead_id: issue.leadId || null });
      } else {
        rowsReadyForInsert.push(row);
      }
    }
    const importedReportRows: any[] = [];
    if (rowsReadyForInsert.length) {
      const { data, error } = await context.serviceClient.from("leads").insert(rowsReadyForInsert.map(leadInsert)).select("id");
      if (error) throw error;
      const insertedRows = data || [];
      rowsReadyForInsert.forEach((row, index) => importedReportRows.push({ job_id: jobId, row_number: row.rowNumber, meta_leadgen_id: row.metaLeadgenId, lead_id: insertedRows[index]?.id || null, result: "imported", reason: null }));
    }
    const reportRows = [...issueRows, ...importedReportRows];
    if (reportRows.length) {
      const { error: reportError } = await context.serviceClient.from("lead_import_results").upsert(reportRows, { onConflict: "job_id,row_number" });
      if (reportError) throw reportError;
    }
    const nextCursor = cursor + batch.length;
    const isComplete = nextCursor >= rowsToImport.length;
    const reportIssueRows = [...(storedReportRows || []), ...issueRows];
    const duplicateRows = reportIssueRows.filter((issue: any) => issue.result === "duplicate").length;
    const memberRows = reportIssueRows.filter((issue: any) => issue.result === "member").length;
    const invalidRows = reportIssueRows.filter((issue: any) => issue.result === "invalid").length;
    const importedRows = (Number(job.imported_rows) || 0) + importedReportRows.length;
    const update = {
      status: isComplete ? "completed" : "processing",
      processing_cursor: nextCursor,
      imported_rows: importedRows,
      skipped_rows: duplicateRows + memberRows,
      duplicate_rows: duplicateRows,
      member_rows: memberRows,
      invalid_rows: invalidRows,
      failed_rows: 0,
      ...(isComplete ? { completed_at: new Date().toISOString(), expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(), storage_path: null } : { started_at: job.status === "queued" ? new Date().toISOString() : undefined }),
    };
    const { data: updatedJob, error: updateError } = await context.serviceClient.from("lead_import_jobs").update(update).eq("id", jobId).select("id,status,total_rows,imported_rows,skipped_rows,duplicate_rows,member_rows,invalid_rows,failed_rows,processing_cursor").single();
    if (updateError) throw updateError;
    if (isComplete) await context.serviceClient.storage.from("lead-imports").remove([job.storage_path]);
    await recordSecurityAudit(context.serviceClient, { action: "lead.import.process", outcome: "success", actorUserId: context.user.id, entityType: "lead_import_job", entityId: jobId, request, metadata: { imported_rows: importedReportRows.length, status: updatedJob.status } });
    return NextResponse.json({ ok: true, job: updatedJob, complete: isComplete });
  } catch (error: any) {
    await context.serviceClient.from("lead_import_jobs").update({ status: "failed", error_message: error?.message?.slice(0, 1000) || "Import processing failed." }).eq("id", jobId).eq("created_by", context.user.id);
    await recordSecurityAudit(context.serviceClient, { action: "lead.import.process", outcome: "failure", actorUserId: context.user.id, entityType: "lead_import_job", entityId: jobId, request, metadata: { reason: error?.message?.slice(0, 160) || "processing_failed" } });
    return errorResponse(error?.message || "The import could not be completed.", 400);
  }
}
