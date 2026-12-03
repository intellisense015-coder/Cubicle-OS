import { NextResponse } from "next/server";
import { getOsAuthContext } from "@/lib/server-os-auth";
import { mapSupabaseLeadToOsLead, leadColumns, type SupabaseLeadJourneyRow, type SupabaseLeadRow } from "@/lib/supabase/leads";
import { normalizeLeadStage } from "@/lib/lead-stages";

export const runtime = "nodejs";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

function errorResponse(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

function escapeSearch(value: string) {
  return value.replace(/[\\,%()]/g, (character) => `\\${character}`);
}

function isoDateStart(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00.000Z` : "";
}

function isoDateEnd(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString();
}

async function permissionDenied(context: any) {
  const { data, error } = await context.supabase.rpc("is_permission_granted", { p_permission_key: "leads.read" });
  return Boolean(error) || data !== true;
}

async function loadAssignments(client: any, leadIds: string[]) {
  if (!leadIds.length) return { rows: [], available: true };
  const { data, error } = await client.from("os_lead_assignments").select("lead_id,assigned_to").in("lead_id", leadIds);
  if (error?.code === "PGRST205") return { rows: [], available: false };
  if (error) throw error;
  return { rows: data || [], available: true };
}

async function loadLosses(client: any, leadIds: string[]) {
  if (!leadIds.length) return [];
  const { data, error } = await client.from("os_lead_opportunity_losses").select("lead_id,monthly_loss,lost_reason,lost_at").in("lead_id", leadIds);
  if (error?.code === "PGRST205") return [];
  if (error) throw error;
  return data || [];
}

export async function GET(request: Request) {
  const context = await getOsAuthContext();
  if (context.kind === "configuration_error") return errorResponse("Server configuration is incomplete.", 500);
  if (context.kind === "unauthenticated") return errorResponse("Authentication is required.", 401);
  if (context.kind === "mfa_required") return errorResponse("MFA verification is required.", 403);
  if (context.kind === "unauthorized" || await permissionDenied(context)) return errorResponse("You are not allowed to view leads.", 403);

  const url = new URL(request.url);
  const page = Math.max(1, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1);
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Number.parseInt(url.searchParams.get("pageSize") || String(DEFAULT_PAGE_SIZE), 10) || DEFAULT_PAGE_SIZE));
  const search = url.searchParams.get("search")?.trim() || "";
  const stage = url.searchParams.get("stage")?.trim() || "";
  const company = url.searchParams.get("company")?.trim() || "";
  const assignedTo = url.searchParams.get("assignedTo")?.trim() || "";
  const teamSize = url.searchParams.get("teamSize")?.trim() || "";
  const dateFrom = url.searchParams.get("dateFrom")?.trim() || "";
  const dateTo = url.searchParams.get("dateTo")?.trim() || "";
  const view = url.searchParams.get("view") === "follow-ups" ? "follow-ups" : "all";

  try {
    let query = context.serviceClient.from("leads").select(leadColumns, { count: "exact" }).order("created_at", { ascending: false }).order("id", { ascending: false });
    if (search) {
      const value = escapeSearch(search);
      query = query.or(`person_name.ilike.%${value}%,email.ilike.%${value}%,company_name.ilike.%${value}%,contact_number.ilike.%${value}%`);
    }
    if (stage) {
      const normalizedStage = normalizeLeadStage(stage);
      if (normalizedStage === "Not interested") {
        const { data: lossRows, error: lossError } = await context.serviceClient.from("os_lead_opportunity_losses").select("lead_id");
        if (lossError?.code === "PGRST205") return NextResponse.json({ leads: [], pagination: { page, pageSize, total: 0, pageCount: 0 }, dataSource: "supabase" });
        if (lossError) throw lossError;
        const lostLeadIds = [...new Set((lossRows || []).map((row: any) => row.lead_id).filter(Boolean))];
        if (!lostLeadIds.length) return NextResponse.json({ leads: [], pagination: { page, pageSize, total: 0, pageCount: 0 }, dataSource: "supabase" });
        query = query.in("id", lostLeadIds);
      } else {
        query = query.eq("os_stage", normalizedStage);
      }
    }
    if (company) query = query.eq("company_name", company);
    if (teamSize) {
      const numericTeamSize = teamSize === "20+" ? null : Number(teamSize);
      if (numericTeamSize) query = query.eq("team_size", numericTeamSize);
      if (teamSize === "20+") query = query.gte("team_size", 20);
    }
    if (dateFrom && isoDateStart(dateFrom)) query = query.gte("created_at", isoDateStart(dateFrom));
    if (dateTo && isoDateEnd(dateTo)) query = query.lt("created_at", isoDateEnd(dateTo));
    if (view === "follow-ups") query = query.or("visit_date.not.is.null,os_stage.eq.Follow-up due");

    if (assignedTo) {
      const assignmentsQuery = context.serviceClient.from("os_lead_assignments").select("lead_id,assigned_to");
      const { data: assignmentRows, error: assignmentError } = assignedTo === "Unassigned"
        ? await assignmentsQuery
        : await assignmentsQuery.eq("assigned_to", assignedTo);
      if (assignmentError?.code === "PGRST205") {
        if (assignedTo !== "Unassigned") return NextResponse.json({ leads: [], pagination: { page, pageSize, total: 0, pageCount: 0 }, dataSource: "supabase" });
      } else if (assignmentError) throw assignmentError;
      const assignedIds = new Set((assignmentRows || []).map((row: any) => row.lead_id));
      if (assignedTo === "Unassigned") {
        const { data: allRows, error: allRowsError } = await context.serviceClient.from("leads").select("id");
        if (allRowsError) throw allRowsError;
        for (const row of allRows || []) if (!assignedIds.has(row.id)) assignedIds.add(row.id);
      }
      if (!assignedIds.size) return NextResponse.json({ leads: [], pagination: { page, pageSize, total: 0, pageCount: 0 }, dataSource: "supabase" });
      query = query.in("id", [...assignedIds]);
    }

    const from = (page - 1) * pageSize;
    const { data, error, count } = await query.range(from, from + pageSize - 1);
    if (error) throw error;
    const rows = (data || []) as SupabaseLeadRow[];
    const leadIds = rows.map((row) => row.id);
    const [assignmentResult, lossRows] = await Promise.all([loadAssignments(context.serviceClient, leadIds), loadLosses(context.serviceClient, leadIds)]);
    const assignments = new Map<string, string | null>(assignmentResult.rows.map((row: any) => [row.lead_id, row.assigned_to] as [string, string | null]));
    const losses = new Map<string, any>(lossRows.map((row: any) => [row.lead_id, row] as [string, any]));
    const leads = rows.map((row) => {
      const lead = mapSupabaseLeadToOsLead(row, assignments.get(row.id) || null, assignmentResult.available, null);
      const loss = losses.get(row.id);
      return loss ? { ...lead, stage: "Not interested", lostReason: loss.lost_reason, lostMonthlyValue: Number(loss.monthly_loss) || 0, lostAt: loss.lost_at || "" } : lead;
    });
    const total = count || 0;
    return NextResponse.json({ leads, pagination: { page, pageSize, total, pageCount: Math.ceil(total / pageSize) }, dataSource: "supabase" });
  } catch (error: any) {
    return errorResponse(error?.message || "Unable to load leads.", 500);
  }
}
