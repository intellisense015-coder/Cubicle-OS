import { NextResponse } from "next/server";
import { getOsAuthContext } from "@/lib/server-os-auth";
import { mapSupabaseLeadToOsLead, leadColumns, type SupabaseLeadJourneyRow, type SupabaseLeadRow } from "@/lib/supabase/leads";

export const runtime = "nodejs";

function errorResponse(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const context = await getOsAuthContext();
  if (context.kind === "configuration_error") return errorResponse("Server configuration is incomplete.", 500);
  if (context.kind === "unauthenticated") return errorResponse("Authentication is required.", 401);
  if (context.kind === "mfa_required") return errorResponse("MFA verification is required.", 403);
  if (context.kind === "unauthorized") return errorResponse("You are not allowed to view leads.", 403);
  const { data: allowed, error: permissionError } = await context.supabase.rpc("is_permission_granted", { p_permission_key: "leads.read" });
  if (permissionError || allowed !== true) return errorResponse("You are not allowed to view leads.", 403);

  try {
    const { id } = await params;
    const { data: row, error: leadError } = await context.serviceClient.from("leads").select(leadColumns).eq("id", id).maybeSingle();
    if (leadError) throw leadError;
    if (!row) return errorResponse("Lead not found.", 404);
    const [assignmentResult, lossResult, journeyResult, recordingResult] = await Promise.all([
      context.serviceClient.from("os_lead_assignments").select("assigned_to").eq("lead_id", id).maybeSingle(),
      context.serviceClient.from("os_lead_opportunity_losses").select("monthly_loss,lost_reason,lost_at").eq("lead_id", id).maybeSingle(),
      context.serviceClient.from("os_lead_journey").select("id,lead_id,client_entry_id,entry_type,occurred_date,occurred_time,entry_data").eq("lead_id", id).order("occurred_date", { ascending: false }).order("occurred_time", { ascending: false }),
      context.serviceClient.from("os_lead_journey_recordings").select("id,lead_id,journey_client_entry_id,storage_path,file_name,mime_type,file_size,created_at").eq("lead_id", id).order("created_at", { ascending: false }),
    ]);
    if (assignmentResult.error && assignmentResult.error.code !== "PGRST205") throw assignmentResult.error;
    if (lossResult.error && lossResult.error.code !== "PGRST205") throw lossResult.error;
    if (journeyResult.error && journeyResult.error.code !== "PGRST205") throw journeyResult.error;
    if (recordingResult.error && recordingResult.error.code !== "PGRST205") throw recordingResult.error;
    const recordingsByEntry = new Map<string, any[]>();
    for (const recording of recordingResult.data || []) {
      const key = `${recording.lead_id}:${recording.journey_client_entry_id}`;
      recordingsByEntry.set(key, [...(recordingsByEntry.get(key) || []), recording]);
    }
    const journeyRows = ((journeyResult.data || []) as SupabaseLeadJourneyRow[]).map((journey) => ({ ...journey, recordings: recordingsByEntry.get(`${journey.lead_id}:${journey.client_entry_id}`) || [] }));
    const lead = mapSupabaseLeadToOsLead(row as SupabaseLeadRow, assignmentResult.data?.assigned_to || null, !assignmentResult.error, journeyResult.error?.code === "PGRST205" ? null : journeyRows);
    const loss = lossResult.data;
    return NextResponse.json({ lead: loss ? { ...lead, stage: "Not interested", lostReason: loss.lost_reason, lostMonthlyValue: Number(loss.monthly_loss) || 0, lostAt: loss.lost_at || "" } : lead });
  } catch (error: any) {
    return errorResponse(error?.message || "Unable to load lead details.", 500);
  }
}
