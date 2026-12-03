import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getOsAuthContext } from "@/lib/server-os-auth";
import { checkRateLimits, rateLimitResponse, recordSecurityAudit } from "@/lib/server-security";
import { LEAD_IMPORT_BACKGROUND_THRESHOLD, LEAD_IMPORT_BATCH_SIZE, LEAD_IMPORT_MAX_BYTES, normalizeLeadImportRows, parseLeadImportFile, type ParsedLeadImportRow } from "@/lib/server-lead-import";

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

function rowIssue(row: ParsedLeadImportRow, found: any[], members: Set<string>) {
  const match = found.find((item) =>
    (row.metaLeadgenId && item.meta_leadgen_id === row.metaLeadgenId)
    || item.normalized_email === row.normalizedEmail
    || item.normalized_phone === row.normalizedPhone,
  );
  if (!match) return null;
  if (members.has(match.id)) return { kind: "member" as const, reason: "This lead is already connected to a member.", leadId: match.id };
  return { kind: "duplicate" as const, reason: "A matching lead already exists.", leadId: match.id };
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
    scope: "os.lead_import.confirm",
    userId: context.user.id,
    ipLimit: 3,
    userLimit: 3,
    windowSeconds: 10 * 60,
  });
  if (!rateLimit.allowed) return NextResponse.json({ error: "Too many import attempts. Please try again later." }, rateLimitResponse(rateLimit));

  let jobId = "";
  try {
    const contentLength = Number(request.headers.get("content-length") || 0);
    if (Number.isFinite(contentLength) && contentLength > LEAD_IMPORT_MAX_BYTES + 1024 * 1024) return errorResponse("The file is too large. Maximum size is 25 MB.", 413);
    const formData = await request.formData();
    jobId = String(formData.get("jobId") || "").trim();
    const file = formData.get("file");
    if (!/^[0-9a-f-]{36}$/i.test(jobId) || !(file instanceof File)) return errorResponse("The import confirmation is invalid.", 400);
    if (file.size > LEAD_IMPORT_MAX_BYTES) return errorResponse("The file is too large. Maximum size is 25 MB.", 413);

    const { data: job, error: jobError } = await context.serviceClient
      .from("lead_import_jobs")
      .select("id,status,created_by,storage_path")
      .eq("id", jobId)
      .eq("created_by", context.user.id)
      .maybeSingle();
    if (jobError) throw jobError;
    if (!job) return errorResponse("The import job was not found.", 404);
    if (job.status !== "awaiting_confirmation") return errorResponse("This import is no longer awaiting confirmation.", 409);

    const parsedFile = parseLeadImportFile(await file.arrayBuffer(), file.name);
    const scan = normalizeLeadImportRows(parsedFile.rawRows, parsedFile.headers);
    const found = await existingLeads(context.serviceClient, scan.rows);
    const members = await memberLeadIds(context.serviceClient, [...new Set(found.map((row) => row.id).filter(Boolean))]);
    const issueByRow = new Map<number, { kind: "invalid" | "duplicate" | "member"; reason: string; leadId?: string }>();
    for (const issue of scan.issues) issueByRow.set(issue.rowNumber, issue);
    for (const row of scan.rows) {
      const issue = rowIssue(row, found, members);
      if (issue && !issueByRow.has(row.rowNumber)) issueByRow.set(row.rowNumber, { kind: issue.kind, reason: issue.reason, leadId: issue.leadId });
    }

    const reportRows: any[] = [];
    for (const [rowNumber, issue] of issueByRow) {
      const row = scan.rows.find((candidate) => candidate.rowNumber === rowNumber);
      reportRows.push({ job_id: jobId, row_number: rowNumber, meta_leadgen_id: row?.metaLeadgenId || null, result: issue.kind, reason: issue.reason, lead_id: issue.leadId || null });
    }

    const rowsToImport = scan.rows.filter((row) => !issueByRow.has(row.rowNumber));
    if (rowsToImport.length >= LEAD_IMPORT_BACKGROUND_THRESHOLD) {
      if (reportRows.length) {
        const { error: reportError } = await context.serviceClient.from("lead_import_results").upsert(reportRows, { onConflict: "job_id,row_number" });
        if (reportError) throw reportError;
      }
      const duplicateRows = reportRows.filter((row) => row.result === "duplicate").length;
      const memberRows = reportRows.filter((row) => row.result === "member").length;
      const invalidRows = reportRows.filter((row) => row.result === "invalid").length;
      const { data: queuedJob, error: queueError } = await context.serviceClient.from("lead_import_jobs").update({
        status: "processing",
        processing_cursor: 0,
        imported_rows: 0,
        skipped_rows: duplicateRows + memberRows,
        duplicate_rows: duplicateRows,
        member_rows: memberRows,
        invalid_rows: invalidRows,
        started_at: new Date().toISOString(),
      }).eq("id", jobId).select("id,status,total_rows,valid_rows,imported_rows,skipped_rows,duplicate_rows,member_rows,invalid_rows,failed_rows,processing_cursor").single();
      if (queueError) throw queueError;
      await recordSecurityAudit(context.serviceClient, { action: "lead.import.confirm", outcome: "success", actorUserId: context.user.id, entityType: "lead_import_job", entityId: jobId, request, metadata: { total_rows: scan.totalRows, background: true, queued: true } });
      return NextResponse.json({ ok: true, queued: true, job: queuedJob });
    }

    await context.serviceClient.from("lead_import_jobs").update({ status: "processing", started_at: new Date().toISOString() }).eq("id", jobId);
    let importedRows = 0;
    for (let index = 0; index < rowsToImport.length; index += LEAD_IMPORT_BATCH_SIZE) {
      const batch = rowsToImport.slice(index, index + LEAD_IMPORT_BATCH_SIZE);
      const { data, error } = await context.serviceClient.from("leads").insert(batch.map(leadInsert)).select("id,meta_leadgen_id");
      if (error) throw error;
      importedRows += data?.length || batch.length;
      const insertedByRow = new Map(batch.map((row, batchIndex) => [row.rowNumber, data?.[batchIndex]?.id || null]));
      for (const row of batch) reportRows.push({ job_id: jobId, row_number: row.rowNumber, meta_leadgen_id: row.metaLeadgenId, lead_id: insertedByRow.get(row.rowNumber), result: "imported", reason: null });
    }

    if (reportRows.length) {
      const { error: reportError } = await context.serviceClient.from("lead_import_results").upsert(reportRows, { onConflict: "job_id,row_number" });
      if (reportError) throw reportError;
    }
    const duplicateRows = reportRows.filter((row) => row.result === "duplicate").length;
    const memberRows = reportRows.filter((row) => row.result === "member").length;
    const invalidRows = reportRows.filter((row) => row.result === "invalid").length;
    const { data: completedJob, error: completeError } = await context.serviceClient.from("lead_import_jobs").update({
      status: "completed",
      imported_rows: importedRows,
      skipped_rows: duplicateRows + memberRows,
      duplicate_rows: duplicateRows,
      member_rows: memberRows,
      invalid_rows: invalidRows,
      failed_rows: 0,
      completed_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    }).eq("id", jobId).select("id,status,total_rows,imported_rows,skipped_rows,duplicate_rows,member_rows,invalid_rows,failed_rows").single();
    if (completeError) throw completeError;
    if (job.storage_path) {
      await context.serviceClient.storage.from("lead-imports").remove([job.storage_path]);
      await context.serviceClient.from("lead_import_jobs").update({ storage_path: null }).eq("id", jobId);
    }
    await recordSecurityAudit(context.serviceClient, { action: "lead.import.confirm", outcome: "success", actorUserId: context.user.id, entityType: "lead_import_job", entityId: jobId, request, metadata: { imported_rows: importedRows, duplicate_rows: duplicateRows, member_rows: memberRows, invalid_rows: invalidRows } });
    return NextResponse.json({ ok: true, job: completedJob });
  } catch (error) {
    if (jobId) await context.serviceClient.from("lead_import_jobs").update({ status: "failed", error_message: error instanceof Error ? error.message.slice(0, 1000) : "Import failed." }).eq("id", jobId).eq("created_by", context.user.id);
    await recordSecurityAudit(context.serviceClient, { action: "lead.import.confirm", outcome: "failure", actorUserId: context.user.id, entityType: "lead_import_job", entityId: jobId || null, request, metadata: { reason: error instanceof Error ? error.message.slice(0, 160) : "import_failed" } });
    return errorResponse(importErrorMessage(error, "The leads could not be imported."), 400);
  }
}
