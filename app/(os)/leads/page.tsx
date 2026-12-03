"use client";

import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { motion } from "motion/react";
import { CalendarClock, CheckCircle2, CirclePlus, CopyCheck, Download, Eye, FileSpreadsheet, FileText, History, LoaderCircle, Pencil, Search, SlidersHorizontal, TriangleAlert, Upload, UsersRound } from "lucide-react";

import { Button } from "@/components/ui/button";
import FileUpload from "@/components/ui/file-upload";
import { DataTable } from "@/components/ui/table";
import { TableActionMenu } from "@/components/ui/table-action-menu";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { DatePickerField, SelectField, TimePickerField } from "@/components/ui/primitives";
import { KpiCard } from "@/components/ui/kpi-card";
import { StatusBadge } from "@/components/ui/status-badge";
import { WorkspaceBadge } from "@/components/ui/workspace-badge";
import { LeadFollowUpForm } from "@/components/os/lead-journey";
import { useToast } from "@/components/ui/toast-provider";
import { getLocalDateInputValue, getLocalTimeInputValue, isDateBeforeToday, isTimeBeforeNow } from "@/lib/follow-up-time";
import { leadStages, normalizeLeadStage, transitionLead } from "@/lib/lead-stages";
import { mergeLeadJourneyEntries } from "@/lib/lead-journey";
import { LostReasonSelect } from "@/components/os/lost-reason-select";
import { isSupabaseLeadsEnabled } from "@/lib/supabase/client";
import { createSupabaseLead, mapSupabaseLeadToOsLead, parseTeamSize, updateSupabaseLead } from "@/lib/supabase/leads";
import { useHasPermission } from "@/lib/access-control";
import { queryKeys } from "@/lib/query-keys";
import { fetchLeadCompanyOptions, fetchLeadDetail, fetchLeadsSnapshot, fetchServerLeadsSnapshot, type LeadsQuerySnapshot } from "@/lib/lead-query";
import { fetchEmployeesSnapshot, isAssignableEmployee } from "@/lib/employee-query";
import { scheduleLeadVisit } from "@/lib/visit-scheduling";
import { uploadSupabaseLeadRecording } from "@/lib/supabase/lead-recordings";
import { z } from "zod";

const normalizeEmail = (value) => String(value || "").trim().toLowerCase();
const normalizeText = (value) => String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
const normalizePhone = (value) => { const digits = String(value || "").replace(/\D/g, ""); return digits.length > 10 ? digits.slice(-10) : digits; };
const leadWorkspaceOptions = ["Private office", "Dedicated desk", "Meeting room", "Event space"];
const leadShiftOptions = [
  { value: "morning", label: "Morning" },
  { value: "evening", label: "Evening" },
  { value: "night", label: "Night" },
];

function createStageChangeJourneyEntry(lead, previousStage, nextStage) {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  const occurredDate = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const occurredTime = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const actor = "Current user";
  return {
    id: `journey-stage-${lead.id}-${Date.now()}`,
    entryType: "stage-change",
    visitorIdentity: lead.name,
    occurredDate,
    occurredTime,
    previousStage,
    stage: nextStage,
    purpose: "Lead stage updated",
    companions: "",
    source: lead.source || "Website",
    mood: "",
    certainty: "Sure",
    objections: "",
    nextFollowUpDate: "",
    nextFollowUpTime: "",
    communicationMode: "System",
    communicationChannel: "System",
    followedUpBy: actor,
    conversationSummary: `Stage changed from ${previousStage} to ${nextStage}.`,
    outcome: nextStage,
    conversionProbability: "",
    conversionReason: "",
    notes: `Stage changed from ${previousStage} to ${nextStage}.`
  };
}
function normalizedPakistanNumber(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("92")) return digits;
  if (digits.startsWith("0")) return `92${digits.slice(1)}`;
  if (digits.startsWith("3")) return `92${digits}`;
  return digits;
}

function formatContactNumber(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (/^92\d{9,10}$/.test(digits)) return `+92 ${digits.slice(2, 5)} ${digits.slice(5)}`;
  if (/^0?3\d{8,9}$/.test(digits)) {
    const local = digits.startsWith("0") ? digits : `0${digits}`;
    return `${local.slice(0, 4)} ${local.slice(4)}`;
  }
  return String(value || "");
}

function whatsappHref(value) {
  const number = normalizedPakistanNumber(value);
  return number ? `https://wa.me/${number}` : "#";
}

function LeadsAccessDenied({ view }: { view: "all" | "follow-ups" | "activity" }) {
  const title = view === "follow-ups" ? "Follow-ups" : view === "activity" ? "Lead activity" : "Leads";
  return <motion.div className="module-content" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}><div className="module-header"><div><h1>{title}</h1><p className="muted-copy">This area is restricted for your account.</p></div></div><div className="table-empty-state">You do not have permission to view this section.</div></motion.div>;
}

const leadSchema = z.object({
  name: z.string().trim().min(1, "Enter the lead's name."),
  email: z.string().trim().email("Enter a valid email address, such as name@example.com."),
  phone: z.string().trim().min(1, "Enter the lead's phone number."),
  company: z.string().optional(),
  team: z.string().trim().min(1, "Enter the team size."),
  shift: z.string().trim().min(1, "Enter the preferred shift."),
  workspace: z.string().min(1, "Choose a workspace."),
  source: z.string().min(1, "Choose a lead source."),
  assignedTo: z.string().min(1, "Choose who this lead is assigned to.")
});

const leadDetailSchema = z.object({
  email: z.string().trim().email("Enter a valid email address, such as name@example.com."),
  phone: z.string().trim().min(1, "Enter the lead's phone number."),
  stage: z.string().min(1, "Choose a lead status."),
  workspace: z.string().min(1, "Choose a workspace."),
  lostReason: z.string().optional(),
  lostMonthlyValue: z.string().optional(),
  followUp: z.string().optional(),
  followUpTime: z.string().optional(),
  employee: z.string().min(1, "Choose an assigned employee.")
}).superRefine((values, context) => {
  if (isDateBeforeToday(values.followUp)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["followUp"], message: "Choose today or a future date." });
  } else if (isTimeBeforeNow(values.followUpTime, values.followUp)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["followUpTime"], message: "Choose the current time or a future time." });
  }
  if (values.stage === "Not interested" && !values.lostReason) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["lostReason"], message: "Choose a lost reason." });
  }
  if (values.stage === "Not interested") {
    const amount = Number(String(values.lostMonthlyValue || "").replace(/[^0-9.-]/g, ""));
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000_000) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["lostMonthlyValue"], message: "Enter the estimated monthly loss." });
    }
  }
});

const leadContactSchema = z.object({
  email: z.string().trim().email("Enter a valid email address, such as name@example.com."),
  phone: z.string().trim().min(1, "Enter the lead's contact number."),
});

function leadDateTimeParts(value) {
  if (!value) return null;
  const rawValue = String(value).trim();
  if (!rawValue || rawValue === "Not scheduled" || rawValue === "—") return null;
  const hasTime = /[T\s]\d{2}:\d{2}/.test(rawValue) || rawValue.includes(" · ");
  const [rawDate, rawTime] = rawValue.includes(" · ") ? rawValue.split(" · ") : [rawValue, ""];
  const parsed = new Date(hasTime ? (rawTime ? `${rawDate}T${rawTime}:00` : rawValue) : `${rawDate}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return { date: rawValue, time: "" };
  return {
    date: parsed.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }),
    time: hasTime ? parsed.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true }) : "",
  };
}

function LeadDateTime({ value, emptyLabel = "—" }) {
  const parts = leadDateTimeParts(value);
  if (!parts) return <span className="lead-date-time-empty">{emptyLabel}</span>;
  return <span className="lead-date-time"><span>{parts.date}</span>{parts.time ? <small>{parts.time}</small> : null}</span>;
}

function formatLeadFollowUp(value) {
  return <LeadDateTime value={value} emptyLabel="Unscheduled" />;
}

function formatLeadDateTime(value) {
  return <LeadDateTime value={value} />;
}

function exportLeadDateTime(value) {
  const parts = leadDateTimeParts(value);
  return parts ? `${parts.date}${parts.time ? ` ${parts.time}` : ""}` : "";
}

function csvCell(value) {
  const text = String(value ?? "");
  const safeText = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replace(/"/g, '""')}"`;
}

function leadsCsv(leads) {
  const header = ["Date & time", "Lead name", "Email", "Phone", "Workspace", "Team size", "Assigned to", "Lead stage", "Lost reason", "Next follow-up"];
  const rows = leads.map((lead) => [
    exportLeadDateTime(lead.createdAt || lead.createdDate),
    lead.name || "",
    lead.email || "",
    lead.phone || "",
    lead.workspace || "",
    lead.team || "",
    lead.assignedTo || "Unassigned",
    lead.stage || "",
    normalizeLeadStage(lead.stage, lead) === "Not interested" ? lead.lostReason || "Not categorized" : "",
    exportLeadDateTime(lead.nextFollowUp),
  ]);
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
}

function parseCsvRows(value) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const text = String(value || "").replace(/^\uFEFF/, "");
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    const nextCharacter = text[index + 1];
    if (character === '"' && quoted && nextCharacter === '"') {
      cell += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === "," && !quoted) {
      row.push(cell.trim());
      cell = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && nextCharacter === "\n") index += 1;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += character;
    }
  }
  if (cell || row.length) {
    row.push(cell.trim());
    if (row.some(Boolean)) rows.push(row);
  }
  return rows;
}

// TITLE: LEAD ASSIGNMENT OPTIONS
function getAssignableEmployeeNames(employees: any[] = []) {
  const assignableEmployees = (Array.isArray(employees) ? employees : [])
    .filter(isAssignableEmployee)
    .map((employee) => String(employee.name).trim())
    .filter(Boolean);
  return [...new Set(assignableEmployees)];
}

function getLeadAssignmentOptions(employees: any[] = []) {
  return ["Only me", ...getAssignableEmployeeNames(employees)];
}

// TITLE: LEAD FORM
function LeadForm({ onCancel, onSave, assignmentOptions = ["Only me"] }) {
  const sourceOptions = ["Manual", "Website", "Referral", "Instagram", "Walk-in", "Google Ads", "Social media"];
  const formApi = useForm({ resolver: zodResolver(leadSchema), defaultValues: { name: "", email: "", phone: "", company: "", team: "1 person", shift: "morning", workspace: "", source: "Manual", assignedTo: "Only me" }, mode: "onBlur" });
  const { register, handleSubmit, setError, setValue, watch, formState } = formApi;
  const onSubmit = async (form) => {
    if (!parseTeamSize(form.team)) {
      setError("team", { message: "Enter a positive team size, for example 6 people." });
      return;
    }
    await onSave({ ...form, id: `lead-${Date.now()}`, createdAt: new Date().toISOString(), stage: "New lead", nextFollowUp: "Not scheduled" });
  };

  const error = (field) => formState.errors[field]?.message;
  return <motion.form className="inline-form-card lead-create-form lead-add-form" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} onSubmit={handleSubmit(onSubmit)}><div className="card-heading"><div><h2>Add lead</h2><p className="muted-copy">Lead details are saved securely.</p></div></div><div className="inline-form-grid"><label className="settings-label">Name<Input className={error("name") ? "has-error" : ""} {...register("name")} placeholder="Lead name" />{error("name") && <span className="lead-form-error">{error("name")}</span>}</label><label className="settings-label">Email<Input className={error("email") ? "has-error" : ""} type="email" {...register("email")} placeholder="lead@example.com" />{error("email") && <span className="lead-form-error">{error("email")}</span>}</label><label className="settings-label">Phone<Input className={error("phone") ? "has-error" : ""} {...register("phone")} placeholder="+92" />{error("phone") && <span className="lead-form-error">{error("phone")}</span>}</label><label className="settings-label">Company<Input className={error("company") ? "has-error" : ""} {...register("company")} placeholder="Company (OS metadata)" />{error("company") && <span className="lead-form-error">{error("company")}</span>}</label><label className="settings-label">Team size<Input className={error("team") ? "has-error" : ""} {...register("team")} placeholder="e.g. 6 people" />{error("team") && <span className="lead-form-error">{error("team")}</span>}</label><SelectField label="Shift" value={watch("shift")} hint={error("shift")} onChange={(event) => setValue("shift", event.target.value, { shouldDirty: true, shouldValidate: true })}>{leadShiftOptions.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}</SelectField><SelectField label="Workspace" value={watch("workspace")} hint={error("workspace")} onChange={(event) => setValue("workspace", event.target.value, { shouldDirty: true, shouldValidate: true })}><option value="">Select a workspace</option>{leadWorkspaceOptions.map((type) => <option value={type} key={type}>{type}</option>)}</SelectField><SelectField label="Source" value={watch("source")} hint={error("source")} onChange={(event) => setValue("source", event.target.value, { shouldDirty: true, shouldValidate: true })}>{sourceOptions.map((option) => <option value={option} key={option}>{option}</option>)}</SelectField><SelectField label="Assign to" value={watch("assignedTo")} hint={error("assignedTo")} onChange={(event) => setValue("assignedTo", event.target.value, { shouldDirty: true, shouldValidate: true })}>{assignmentOptions.map((option) => <option value={option} key={option}>{option}</option>)}</SelectField></div><div className="inline-form-actions"><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button><Button type="submit" loading={formState.isSubmitting}>Save lead</Button></div></motion.form>;
}

function LeadFilterSelect({ label, value, options, emptyLabel, onChange }) {
  return <SelectField label={label} value={value} onChange={(event) => onChange(event.target.value)}><option value="">{emptyLabel}</option>{options.map((option) => <option value={option} key={option}>{option}</option>)}</SelectField>;
}

// TITLE: LEAD TABLE
function leadStageTone(stage) {
  return stage === "Converted" || stage === "Quotation Approved"
    ? "success"
    : stage === "Visit cancelled"
      ? "danger"
    : stage === "Follow-up due" || stage === "Quote Sent"
      ? "accent"
      : "neutral";
}

function LeadActionMenu({ lead, onOpen, onEdit, canEdit, onJourneyStart, journeyLoadingId }) {
  const normalizedStage = normalizeLeadStage(lead.stage);
  const isLost = normalizedStage === "Not interested";
  const items: any[] = [{ label: "Journey", icon: journeyLoadingId === lead.id ? <LoaderCircle size={15} className="animate-spin" /> : <History size={15} />, href: `/leads/${lead.id}`, onSelect: () => onJourneyStart(lead.id), keepOpen: true, disabled: journeyLoadingId === lead.id }];
  if (!isLost) {
    items.push({ label: ["Follow-up due", "Quote Sent", "Visit scheduled"].includes(normalizedStage) ? "Log follow-up" : "Open", icon: <Eye size={15} />, onSelect: () => onOpen(lead) });
    if (canEdit) items.push({ label: "Edit contact details", icon: <Pencil size={15} />, onSelect: () => onEdit(lead) });
  }
  return <TableActionMenu ariaLabel={`Actions for ${lead.name}`} items={items} />;
}

function createLeadColumns(onOpen, onEdit, canEdit, onJourneyStart, journeyLoadingId) {
  const columnHelper = createColumnHelper<any>();
  return [columnHelper.accessor("createdAt", { header: "Date & time", cell: ({ getValue }) => formatLeadDateTime(getValue()) }), columnHelper.accessor("name", { header: "Lead", cell: ({ row }) => <Link href={`/leads/${row.original.id}`} className="table-primary" onClick={(event) => event.stopPropagation()} aria-label={`Open journey for ${row.original.name}`}><strong>{row.original.name}</strong><span>{row.original.email}</span></Link> }), columnHelper.accessor("phone", { header: "Phone", cell: ({ getValue }) => { const phone = String(getValue() || "").trim(); return phone ? <a className="lead-phone-link" href={whatsappHref(phone)} target="_blank" rel="noopener noreferrer" onClick={(event) => event.stopPropagation()} aria-label={`Open WhatsApp for ${phone}`}>{formatContactNumber(phone)}</a> : "—"; } }), columnHelper.accessor("workspace", { header: "Workspace", cell: ({ getValue }) => <WorkspaceBadge value={getValue()} /> }), columnHelper.accessor("team", { header: "Team size" }), columnHelper.accessor("assignedTo", { header: "Assigned to", cell: ({ getValue }) => getValue() || "Unassigned" }), columnHelper.accessor("stage", { header: "Lead stage", cell: ({ getValue }) => <StatusBadge tone={leadStageTone(getValue())}>{getValue()}</StatusBadge> }), columnHelper.accessor("lostReason", { header: "Lost reason", cell: ({ row, getValue }) => normalizeLeadStage(row.original.stage, row.original) === "Not interested" ? getValue() || "Not categorized" : "—" }), columnHelper.accessor("nextFollowUp", { header: "Next follow-up", cell: ({ getValue }) => formatLeadFollowUp(getValue()) }), columnHelper.display({ id: "actions", header: "Action", cell: ({ row }) => <div className="lead-table-actions"><LeadActionMenu lead={row.original} onOpen={onOpen} onEdit={onEdit} canEdit={canEdit} onJourneyStart={onJourneyStart} journeyLoadingId={journeyLoadingId} /></div> })];
}

function LeadContactEdit({ lead, onCancel, onSave }) {
  const formApi = useForm({
    resolver: zodResolver(leadContactSchema),
    defaultValues: { email: lead.email || "", phone: lead.phone || "" },
    mode: "onBlur",
  });
  const { handleSubmit, formState } = formApi;
  const error = (field) => formState.errors[field]?.message;

  return <motion.form className="inline-form-card lead-create-form lead-contact-editor" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} onSubmit={handleSubmit((values) => onSave({ ...lead, email: values.email.trim().toLowerCase(), phone: values.phone.trim() }))}>
    <div className="card-heading"><div><h2>Edit lead</h2><p className="muted-copy">{lead.name}</p></div></div>
    <div className="inline-form-grid lead-contact-editor-grid">
      <label className="settings-label"><span>Email</span><Input className={error("email") ? "has-error" : ""} type="email" autoComplete="email" {...formApi.register("email")} />{error("email") && <span className="lead-form-error">{error("email")}</span>}</label>
      <label className="settings-label"><span>Contact</span><Input className={error("phone") ? "has-error" : ""} type="tel" autoComplete="tel" {...formApi.register("phone")} />{error("phone") && <span className="lead-form-error">{error("phone")}</span>}</label>
    </div>
    <div className="inline-form-actions"><Button type="button" variant="danger" onClick={onCancel}>Cancel</Button><Button type="submit" loading={formState.isSubmitting}>Save</Button></div>
  </motion.form>;
}

function hasScheduledFollowUp(lead) {
  const nextFollowUp = String(lead.nextFollowUp || "").trim();
  return normalizeLeadStage(lead.stage, lead) === "Follow-up due"
    || Boolean(nextFollowUp && nextFollowUp !== "Not scheduled" && nextFollowUp !== "—");
}

function activityTypeLabel(entry) {
  if (entry.entryType === "visit") return "Visit";
  if (entry.entryType === "follow-up") return "Follow-up";
  if (entry.entryType === "quotation") return "Quotation";
  if (entry.entryType === "proposal") return "Proposal";
  return "Interaction";
}

function createLeadActivityColumns() {
  const columnHelper = createColumnHelper<any>();
  return [columnHelper.accessor("occurredAt", { header: "Date & time", cell: ({ getValue }) => formatLeadDateTime(getValue()) }), columnHelper.accessor("leadName", { header: "Lead", cell: ({ row }) => <Link href={`/leads/${row.original.leadId}`} className="table-primary" aria-label={`Open journey for ${row.original.leadName}`}><strong>{row.original.leadName}</strong><span>{row.original.leadEmail || "—"}</span></Link> }), columnHelper.accessor("activityType", { header: "Activity" }), columnHelper.accessor("summary", { header: "Details", cell: ({ getValue }) => getValue() || "—" }), columnHelper.accessor("outcome", { header: "Outcome", cell: ({ getValue }) => getValue() || "—" }), columnHelper.accessor("nextFollowUp", { header: "Next follow-up", cell: ({ getValue }) => formatLeadFollowUp(getValue()) }), columnHelper.display({ id: "actions", header: "Action", cell: ({ row }) => <div className="lead-table-actions"><Link className="action-icon-btn" href={`/leads/${row.original.leadId}`} aria-label={`View journey for ${row.original.leadName}`} title="Journey"><History size={16} /></Link></div> })];
}

// TITLE: LEAD DETAIL AND JOURNEY
function LeadDetail({ lead, onUpdate, onLogFollowUp, availableEmployees = [], canEdit = true }) {
  const [employees, setEmployees] = useState<any[]>([]);
  const formApi = useForm({ resolver: zodResolver(leadDetailSchema), defaultValues: { stage: normalizeLeadStage(lead.stage, lead), workspace: lead.workspace || "", lostReason: lead.lostReason || "", lostMonthlyValue: lead.lostMonthlyValue ? String(lead.lostMonthlyValue) : "", followUp: lead.nextFollowUp && /^\d{4}-\d{2}-\d{2}/.test(lead.nextFollowUp) ? lead.nextFollowUp.slice(0, 10) : "", followUpTime: lead.nextFollowUp?.match(/ · (\d{2}:\d{2})$/)?.[1] || "", employee: lead.assignedTo || "" }, mode: "onBlur" });
  const { handleSubmit, setValue, watch, formState } = formApi;
  const today = getLocalDateInputValue();
  const currentTime = getLocalTimeInputValue();
  const hasPendingFollowUp = normalizeLeadStage(lead.stage, lead) === "Follow-up due";
  const isTerminal = ["Converted", "Not interested"].includes(normalizeLeadStage(lead.stage, lead));
  useEffect(() => {
    const activeEmployees = getAssignableEmployeeNames(availableEmployees);
    const currentAssignment = !lead.assignedTo || lead.assignedTo === "Only me" ? "Only me" : activeEmployees.includes(lead.assignedTo) ? lead.assignedTo : "Unassigned";
    const employeeOptions = ["Only me", ...activeEmployees];
    setEmployees(employeeOptions);
    setValue("employee", currentAssignment, { shouldValidate: true });
  }, [availableEmployees, lead.assignedTo, lead.id, setValue]);
  const error = (field) => formState.errors[field]?.message;
  const save = (values) => onUpdate({ ...lead, stage: values.stage, workspace: values.workspace, lostReason: values.stage === "Not interested" ? values.lostReason : "", lostMonthlyValue: values.stage === "Not interested" ? values.lostMonthlyValue : null, nextFollowUp: hasPendingFollowUp ? lead.nextFollowUp : (values.followUp ? (values.followUpTime ? `${values.followUp} · ${values.followUpTime}` : values.followUp) : "Not scheduled"), assignedTo: values.employee });
  const leadSubtitle = lead.company ? `${lead.company} · ${lead.email}` : lead.email;
  if (!canEdit) return <div className="inline-form-card lead-create-form lead-detail-editor"><div className="card-heading"><div><h2>{lead.name}</h2><p className="muted-copy">{leadSubtitle}</p></div></div><div className="ledger-summary"><div><span>Stage</span><strong>{lead.stage}</strong></div><div><span>Interactions</span><strong>{lead.journey.length}</strong></div><div><span>Next follow-up</span><strong>{lead.nextFollowUp || "Not scheduled"}</strong></div></div><div className="inline-form-actions"><span className="read-only-label">View only</span></div></div>;
  return <motion.form className="inline-form-card lead-create-form lead-detail-editor" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} onSubmit={handleSubmit(save)}><div className="card-heading"><div><h2>{lead.name}</h2><p className="muted-copy">{leadSubtitle}</p></div></div><div className="ledger-summary"><div><span>Stage</span><strong>{lead.stage}</strong></div><div><span>Interactions</span><strong>{lead.journey.length}</strong></div></div><div className="inline-form-grid"><SelectField label="Lead status" value={watch("stage")} hint={error("stage")} renderOption={(option) => <StatusBadge tone={leadStageTone(option.value)}>{option.label}</StatusBadge>} onChange={(event) => setValue("stage", event.target.value, { shouldDirty: true, shouldValidate: true })}>{leadStages.map((stage) => <option value={stage} key={stage}>{stage}</option>)}</SelectField><SelectField label="Workspace" value={watch("workspace")} hint={error("workspace")} onChange={(event) => setValue("workspace", event.target.value, { shouldDirty: true, shouldValidate: true })}><option value="">Select a workspace</option>{leadWorkspaceOptions.map((type) => <option value={type} key={type}>{type}</option>)}</SelectField>{watch("stage") === "Not interested" ? <><LostReasonSelect value={watch("lostReason")} hint={error("lostReason")} onChange={(value) => setValue("lostReason", value, { shouldDirty: true, shouldValidate: true })} /><label className="settings-label"><span>Estimated Loss</span><Input type="number" min="0.01" step="0.01" placeholder="e.g. 40000" {...formApi.register("lostMonthlyValue")} />{error("lostMonthlyValue") && <span className="lead-form-error">{error("lostMonthlyValue")}</span>}</label></> : null}<DatePickerField label="Next follow-up date" value={watch("followUp")} min={today} disabled={hasPendingFollowUp || isTerminal} hint={error("followUp")} onChange={(value) => setValue("followUp", value, { shouldDirty: true, shouldValidate: true })} /><TimePickerField label="Next follow-up time" value={watch("followUpTime")} min={watch("followUp") === today ? currentTime : undefined} disabled={hasPendingFollowUp || isTerminal} hint={error("followUpTime")} onChange={(value) => setValue("followUpTime", value, { shouldDirty: true, shouldValidate: true })} /><SelectField label="Assigned employee" value={watch("employee")} hint={error("employee")} onChange={(event) => setValue("employee", event.target.value, { shouldDirty: true, shouldValidate: true })}><option value="Unassigned">Unassigned</option>{employees.map((option) => <option value={option} key={option}>{option}</option>)}</SelectField></div>{hasPendingFollowUp ? <p className="lead-form-info">A follow-up is already scheduled. Log it before scheduling another.</p> : null}{isTerminal ? <p className="lead-form-info">This lead is closed and cannot receive another follow-up.</p> : null}<div className="inline-form-actions">{!isTerminal ? <Button type="button" variant="ghost" onClick={onLogFollowUp}><CalendarClock size={15} /> Log follow-up</Button> : null}<Button type="submit" variant="brand" loading={formState.isSubmitting}>Save lead update</Button></div></motion.form>;
}

// TITLE: LEADS PAGE
export default function LeadsPage({ view = "all" }: { view?: "all" | "follow-ups" | "activity" } = {}) {
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const canViewLeads = useHasPermission("leads.read");
  const canViewFollowUps = useHasPermission("leads.followups.read");
  const canViewActivity = useHasPermission("leads.activity.read");
  const canWriteLeads = useHasPermission("leads.write");
  const canWriteFollowUps = useHasPermission("leads.followups.write");
  const canWriteVisits = useHasPermission("visits.write");
  const canView = view === "all" ? canViewLeads : canViewLeads && (view === "follow-ups" ? canViewFollowUps : canViewActivity);
  const canWrite = view === "follow-ups" ? canWriteFollowUps : canWriteLeads;
  const isFollowUpsView = view === "follow-ups";
  const isActivityView = view === "activity";
  const initialLeads = [];
  const [leads, setLeads] = useState(initialLeads);
  const [selected, setSelected] = useState(null);
  const [contactEditLead, setContactEditLead] = useState(null);
  const [followUpLead, setFollowUpLead] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [filters, setFilters] = useState({ stage: "", company: "", assignedTo: "", teamSize: "", dateFrom: "", dateTo: "" });
  const [appliedFilters, setAppliedFilters] = useState({ stage: "", company: "", assignedTo: "", teamSize: "", dateFrom: "", dateTo: "" });
  const [employees, setEmployees] = useState<any[]>([]);
  const [dataSource, setDataSource] = useState("loading");
  const [loadError, setLoadError] = useState("");
  const [journeyLoadingId, setJourneyLoadingId] = useState<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const pageSize = 20;
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [showImport, setShowImport] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importPreview, setImportPreview] = useState<any>(null);
  const [importResult, setImportResult] = useState<any>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importUploadKey, setImportUploadKey] = useState(0);
  const connectionErrorShown = useRef(false);
  const pendingImportPreviewRef = useRef<any>(null);
  const importSuccessTimerRef = useRef<number | null>(null);

  const listParams = {
    page: pageIndex + 1,
    pageSize,
    search: debouncedSearch.trim(),
    stage: appliedFilters.stage,
    company: appliedFilters.company,
    assignedTo: appliedFilters.assignedTo,
    teamSize: appliedFilters.teamSize,
    dateFrom: appliedFilters.dateFrom,
    dateTo: appliedFilters.dateTo,
    view: isFollowUpsView ? "follow-ups" as const : "all" as const,
  };
  const listQueryKey = isActivityView ? queryKeys.leads.all : queryKeys.leads.list(listParams);
  const leadsQuery = useQuery({
    queryKey: listQueryKey,
    queryFn: isActivityView ? fetchLeadsSnapshot : () => fetchServerLeadsSnapshot(listParams),
    enabled: canView,
    // Realtime handles normal changes. This is only a low-frequency recovery
    // check while Leads is open if a WebSocket event is missed.
    refetchInterval: 15 * 60_000,
  });

  const employeesQuery = useQuery({
    queryKey: queryKeys.employees.all,
    queryFn: fetchEmployeesSnapshot,
    enabled: canView,
    refetchInterval: 15 * 60_000,
  });

  const companyOptionsQuery = useQuery({
    queryKey: queryKeys.leads.options,
    queryFn: fetchLeadCompanyOptions,
    enabled: canView && !isActivityView,
    refetchInterval: 15 * 60_000,
  });

  useEffect(() => {
    if (employeesQuery.data) {
      setEmployees(employeesQuery.data.employees);
    }
  }, [employeesQuery.data]);

  useEffect(() => {
    const snapshot = leadsQuery.data;
    if (!snapshot) return;

    setLeads(snapshot.leads);
    setDataSource(snapshot.dataSource);
    setLoadError(snapshot.errorMessage);

    if (snapshot.errorMessage && !connectionErrorShown.current) {
      connectionErrorShown.current = true;
      showToast({
        variant: "error",
        title: "Could not load leads",
        message: "We couldn’t load the leads right now. Please refresh and try again.",
      });
    }
  }, [leadsQuery.data, showToast]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(searchQuery), 300);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    setPageIndex(0);
  }, [debouncedSearch, appliedFilters, view]);

  if (!canView) return <LeadsAccessDenied view={view} />;

  // TITLE: LEAD ACTIONS
  const persist = (nextLeads) => {
    setLeads(nextLeads);
    queryClient.setQueryData<LeadsQuerySnapshot>(listQueryKey, (current) => current ? { ...current, leads: nextLeads } : current);
  };
  const openLead = async (lead) => {
    let normalizedLead = { ...lead, stage: normalizeLeadStage(lead.stage, lead) };
    if (lead.backend === "supabase" && !lead.journeyLoaded) {
      try {
        const detail = await fetchLeadDetail(lead.id);
        normalizedLead = { ...normalizedLead, ...detail, stage: normalizeLeadStage(detail.stage, detail) };
      } catch (error) {
        showToast({ variant: "error", title: "Lead details could not be loaded", message: error?.message || "Please try opening the lead again." });
        return;
      }
    }
    if (normalizedLead.stage === "Not interested") {
      setSelected(null);
      setFollowUpLead(null);
      return;
    }
    if (["Follow-up due", "Quote Sent", "Visit scheduled"].includes(normalizedLead.stage)) {
      setSelected(null);
      if (canWrite) {
        setFollowUpLead(normalizedLead);
      } else {
        setFollowUpLead(null);
        showToast({
          variant: "error",
          title: "Follow-up access required",
          message: "You can view this lead, but you do not have permission to log a follow-up.",
        });
      }
      return;
    }
    setFollowUpLead(null);
    setSelected(normalizedLead);
  };
  const openLeadAction = openLead;
  const startJourneyNavigation = (leadId) => setJourneyLoadingId(leadId);
  const openLeadContactEdit = (lead) => {
    if (!canWrite) {
      showToast({ variant: "error", title: "View-only access", message: "You can view leads, but your account cannot edit them." });
      return;
    }
    setContactEditLead(lead);
  };
  const updateLead = async (nextLead) => {
    if (!canWrite) {
      showToast({ variant: "error", title: "View-only access", message: "You can view leads, but your account cannot edit them." });
      return;
    }
    const currentLead = leads.find((lead) => lead.id === nextLead.id);
    if (!currentLead) return;
    const normalizedCurrent = { ...currentLead, stage: normalizeLeadStage(currentLead.stage, currentLead) };
    const requestedStage = normalizeLeadStage(nextLead.stage, nextLead);
    const isTerminal = ["Converted", "Not interested"].includes(requestedStage);
    const hasNewFollowUp = !isTerminal && requestedStage === normalizedCurrent.stage && nextLead.nextFollowUp && nextLead.nextFollowUp !== "Not scheduled" && nextLead.nextFollowUp !== currentLead.nextFollowUp;
    const baseUpdated = hasNewFollowUp
      ? transitionLead({ ...normalizedCurrent, assignedTo: nextLead.assignedTo, workspace: nextLead.workspace }, { type: "follow-up-scheduled", nextFollowUp: nextLead.nextFollowUp })
      : { ...normalizedCurrent, assignedTo: nextLead.assignedTo, workspace: nextLead.workspace, nextFollowUp: isTerminal || requestedStage !== normalizedCurrent.stage ? "Not scheduled" : nextLead.nextFollowUp, stage: requestedStage };
    const stageEntry = requestedStage !== normalizedCurrent.stage
      ? createStageChangeJourneyEntry(normalizedCurrent, normalizedCurrent.stage, requestedStage)
      : null;
    const updated = {
      ...baseUpdated,
      stage: requestedStage,
      lostReason: requestedStage === "Not interested" ? nextLead.lostReason || "" : "",
      lostMonthlyValue: requestedStage === "Not interested" ? nextLead.lostMonthlyValue : null,
      lostAt: requestedStage === "Not interested" ? nextLead.lostAt || new Date().toISOString() : "",
      journey: stageEntry ? [stageEntry, ...(Array.isArray(normalizedCurrent.journey) ? normalizedCurrent.journey : [])] : normalizedCurrent.journey,
    };

    try {
      if (!isSupabaseLeadsEnabled() || currentLead.backend !== "supabase") throw new Error("Supabase is required to update lead records.");
      // `visited` describes the website/visit flag. It must not be derived
      // from the OS workflow stage, otherwise Quote Sent and other stages are
      // converted back to Visited after the next reload.
      const visited = Boolean(currentLead.visited);
      await updateSupabaseLead(updated.id, {
          email: updated.email,
          phone: updated.phone,
          workspace: updated.workspace,
          visited,
          stage: requestedStage,
          assignedTo: updated.assignedTo,
          lostReason: updated.lostReason,
          lostMonthlyValue: updated.lostMonthlyValue,
          ...(stageEntry ? { journeyEntry: stageEntry } : {}),
      }, view === "follow-ups" ? "lead.followup.update" : "lead.update");
      const next = leads.map((lead) => lead.id === updated.id ? { ...updated, visited } : lead);
      persist(next);
      setSelected(null);
      showToast({ variant: "success", title: "Lead updated", message: `${updated.name}'s details were saved successfully.` });
    } catch (error) {
      showToast({ variant: "error", title: "Lead was not updated", message: error?.message || "Lead could not be updated." });
    }
  };
  const updateLeadContacts = async (nextLead) => {
    if (!canWrite) {
      showToast({ variant: "error", title: "View-only access", message: "You can view leads, but your account cannot edit them." });
      return;
    }
    const currentLead = leads.find((lead) => lead.id === nextLead.id);
    if (!currentLead) return;
    const email = normalizeEmail(nextLead.email);
    const phone = String(nextLead.phone || "").trim();

    try {
      if (!isSupabaseLeadsEnabled() || currentLead.backend !== "supabase") throw new Error("Supabase is required to update lead records.");
      await updateSupabaseLead(currentLead.id, { email, phone }, "lead.update");
      const updated = { ...currentLead, email, phone };
      persist(leads.map((lead) => lead.id === updated.id ? updated : lead));
      setContactEditLead(null);
      if (selected?.id === updated.id) setSelected(updated);
      showToast({ variant: "success", title: "Lead contact updated", message: `${updated.name}'s email and contact were updated successfully.` });
    } catch (error) {
      showToast({ variant: "error", title: "Lead contact was not updated", message: error?.message || "The lead contact details could not be updated." });
    }
  };
  const saveFollowUp = async ({ entry, recordingFile, outcome, lostReason, lostMonthlyValue, nextFollowUpDate, nextFollowUpTime, nextFollowUp, visitDate, visitTime, visitHost }) => {
    if (!followUpLead || !canWrite) return;
    const currentSnapshot = queryClient.getQueryData<LeadsQuerySnapshot>(queryKeys.leads.all);
    const snapshotLead = currentSnapshot?.leads?.find((item) => item.id === followUpLead.id);
    const existingJourney = mergeLeadJourneyEntries(followUpLead.journey, snapshotLead?.journey);
    const transitioned = transitionLead({ ...followUpLead, journey: existingJourney }, { type: "follow-up-logged", outcome, lostReason, nextFollowUpDate, nextFollowUpTime, nextFollowUp });
    const updated = {
      ...transitioned,
      lostReason: outcome === "Not interested" ? lostReason || "" : "",
      lostMonthlyValue: outcome === "Not interested" ? lostMonthlyValue : null,
      lostAt: outcome === "Not interested" ? new Date().toISOString() : "",
    };
    const rows = currentSnapshot?.leads || leads;
    let scheduledVisit = null;
    let leadToPersist = { ...updated, journey: [entry, ...existingJourney] };

    try {
      if (!isSupabaseLeadsEnabled() || followUpLead.backend !== "supabase") throw new Error("Supabase is required to save lead activity.");
      if (outcome === "Schedule a visit") {
        scheduledVisit = await scheduleLeadVisit({ lead: updated, date: visitDate, time: visitTime, host: visitHost });
        leadToPersist = transitionLead(leadToPersist, { type: "visit-scheduled", nextFollowUp: "Not scheduled" });
      }
      await updateSupabaseLead(leadToPersist.id, {
          workspace: leadToPersist.workspace,
          visited: Boolean(followUpLead.visited),
          stage: leadToPersist.stage,
          lostReason: leadToPersist.lostReason,
          lostMonthlyValue: leadToPersist.lostMonthlyValue,
          journeyEntry: entry,
          ...(scheduledVisit ? { visitDate: scheduledVisit.date, visitTime: scheduledVisit.time } : {}),
      }, "lead.followup.update");
      let recordingWarning = "";
      if (recordingFile) {
        try {
          const recording = await uploadSupabaseLeadRecording({ leadId: leadToPersist.id, journeyEntryId: entry.id, file: recordingFile });
          entry.recordings = [recording];
        } catch (recordingError) {
          recordingWarning = recordingError?.message || "The follow-up was saved, but the recording could not be uploaded.";
        }
      }
      leadToPersist = { ...leadToPersist, journey: [{ ...entry }, ...existingJourney] };
      const next = rows.map((lead) => lead.id === leadToPersist.id ? leadToPersist : lead);
      if (!next.some((lead) => lead.id === leadToPersist.id)) next.push(leadToPersist);
      persist(next);
      if (scheduledVisit) {
        setFollowUpLead(null);
        setSelected(null);
        showToast({ variant: recordingWarning ? "warning" : "success", title: "Visit scheduled", message: recordingWarning ? `${scheduledVisit.visitor} was added. ${recordingWarning}` : `${scheduledVisit.visitor} was added to the visit schedule.` });
        return;
      }
      setFollowUpLead(null);
      setSelected(null);
      showToast({ variant: recordingWarning ? "warning" : "success", title: "Follow-up logged", message: recordingWarning ? `${leadToPersist.name}'s journey was updated. ${recordingWarning}` : `${leadToPersist.name}'s journey was updated successfully.` });
    } catch (error) {
      showToast({ variant: "error", title: scheduledVisit ? "Visit scheduled with a lead warning" : outcome === "Schedule a visit" ? "Visit was not scheduled" : "Follow-up was not saved", message: error?.message || (scheduledVisit ? "The visit was saved, but the lead could not be updated." : outcome === "Schedule a visit" ? "The visit could not be scheduled." : "The follow-up could not be saved.") });
    }
  };
  const addLead = async (lead) => { if (!canWrite) { showToast({ variant: "error", title: "View-only access", message: "Your account cannot add leads." }); return; } try { if (!isSupabaseLeadsEnabled()) throw new Error("Supabase is required to create lead records."); const row = await createSupabaseLead(lead); const nextLead = { ...mapSupabaseLeadToOsLead(row), ...lead, id: row.id, backend: "supabase", createdAt: row.created_at ? row.created_at.slice(0, 10) : new Date().toISOString().slice(0, 10), journey: [] }; persist([nextLead, ...leads]); setShowForm(false); showToast({ variant: "success", title: "Lead added", message: `${nextLead.name} was added successfully.` }); } catch (error) { showToast({ variant: "error", title: "Lead was not saved", message: error?.message || "Lead could not be saved." }); } };
  const applyFilters = () => { setAppliedFilters(filters); setPageIndex(0); setShowFilters(false); showToast({ variant: "success", title: "Filters applied", message: "The lead pipeline was updated." }); };
  const discardFilterChanges = () => { setFilters(appliedFilters); setShowFilters(false); };
  const companies = companyOptionsQuery.data || [...new Set(leads.map((lead) => lead.company).filter(Boolean))];
  const stages = leadStages;
  const teamSizes = [...Array.from({ length: 20 }, (_, index) => String(index + 1)), "20+"];
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const visibleLeads = isActivityView ? leads.filter((lead) => {
    const searchable = `${lead.name} ${lead.email} ${lead.company} ${lead.team}`.toLowerCase();
    const createdDate = String(lead.createdAt || lead.createdDate || "").slice(0, 10);
    const teamSize = Number(lead.teamSize) || parseTeamSize(lead.team) || 0;
    const matchesTeamSize = !appliedFilters.teamSize || (appliedFilters.teamSize === "20+" ? teamSize >= 20 : teamSize === Number(appliedFilters.teamSize));
    return (!normalizedQuery || searchable.includes(normalizedQuery)) && (!appliedFilters.stage || lead.stage === appliedFilters.stage) && (!appliedFilters.company || lead.company === appliedFilters.company) && (!appliedFilters.assignedTo || lead.assignedTo === appliedFilters.assignedTo) && matchesTeamSize && (!appliedFilters.dateFrom || createdDate >= appliedFilters.dateFrom) && (!appliedFilters.dateTo || createdDate <= appliedFilters.dateTo);
  }).sort((a, b) => {
    const aStage = normalizeLeadStage(a.stage, a);
    const bStage = normalizeLeadStage(b.stage, b);
    const stageRank = (stage) => stage === "Converted" ? 2 : stage === "Not interested" ? 1 : 0;
    const aRank = stageRank(aStage);
    const bRank = stageRank(bStage);

    if (aRank !== bRank) return aRank - bRank;
    return Number(bStage === "Follow-up due") - Number(aStage === "Follow-up due");
  }) : leads;

  const pageTitle = isFollowUpsView ? "Follow-ups" : isActivityView ? "Lead activity" : "Leads";
  const pageDescription = isFollowUpsView
    ? "Keep scheduled and due lead actions in one place."
    : isActivityView
      ? "Review the activity history across your leads."
      : "Keep every enquiry moving toward the right space.";
  const leadRowsForView = visibleLeads;
  const activityRows = visibleLeads.flatMap((lead) => {
    const journey = Array.isArray(lead.journey) ? lead.journey : [];
    return journey.map((entry, index) => ({
      id: `${lead.id}-${entry.id || index}`,
      leadId: lead.id,
      leadName: lead.name,
      leadEmail: lead.email,
      occurredAt: entry.occurredDate
        ? `${entry.occurredDate}${entry.occurredTime ? `T${entry.occurredTime}` : ""}`
        : lead.createdAt,
      activityType: activityTypeLabel(entry),
      summary: entry.conversationSummary || entry.notes || entry.purpose || "Activity recorded",
      outcome: entry.outcome || "—",
      nextFollowUp: entry.nextFollowUpDate
        ? `${entry.nextFollowUpDate}${entry.nextFollowUpTime ? ` · ${entry.nextFollowUpTime}` : ""}`
        : "Not scheduled"
    }));
  }).sort((left, right) => String(right.occurredAt || "").localeCompare(String(left.occurredAt || "")));
  const activityLeadCount = new Set(activityRows.map((row) => row.leadId)).size;
  const assignmentOptions = getLeadAssignmentOptions(employees);
  const exportLeads = () => {
    if (!leadRowsForView.length) {
      showToast({ variant: "error", title: "Nothing to export", message: "No leads match the current search and filters." });
      return;
    }
    const csv = `\uFEFF${leadsCsv(leadRowsForView)}`;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${isFollowUpsView ? "lead-follow-ups" : "leads"}-${getLocalDateInputValue()}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showToast({ variant: "success", title: "Leads exported", message: `${leadRowsForView.length} lead ${leadRowsForView.length === 1 ? "record" : "records"} downloaded as CSV.` });
  };
  const scanLeadImport = async (file: File, onProgress?: (percent: number) => void, signal?: AbortSignal) => {
    if (!canWrite) {
      showToast({ variant: "error", title: "View-only access", message: "Your account cannot import leads." });
      return;
    }
    setImportBusy(true);
    setImportResult(null);
    try {
      const result = await new Promise<any>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        let settled = false;
        const abortRequest = () => {
          xhr.abort();
          fail(new Error("The upload was cancelled."));
        };
        const cleanup = () => signal?.removeEventListener("abort", abortRequest);
        const fail = (error: Error) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        };

        if (signal?.aborted) {
          fail(new Error("The upload was cancelled."));
          return;
        }
        signal?.addEventListener("abort", abortRequest, { once: true });
        xhr.open("POST", "/api/os/leads/import/scan");
        xhr.withCredentials = true;
        xhr.upload.addEventListener("progress", (event) => {
          if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 90));
        });
        xhr.upload.addEventListener("load", () => onProgress?.(90));
        xhr.addEventListener("load", () => {
          if (settled) return;
          let payload: any;
          try {
            payload = JSON.parse(xhr.responseText || "{}");
          } catch {
            fail(new Error("The server returned an invalid scan response."));
            return;
          }
          if (xhr.status < 200 || xhr.status >= 300) {
            fail(new Error(payload.error || "The file could not be scanned."));
            return;
          }
          settled = true;
          cleanup();
          onProgress?.(100);
          resolve(payload);
        });
        xhr.addEventListener("error", () => fail(new Error("The file upload failed. Please try again.")));
        xhr.addEventListener("abort", () => fail(new Error("The upload was cancelled.")));
        const body = new FormData();
        body.append("file", file);
        xhr.send(body);
      });
      setImportFile(file);
      pendingImportPreviewRef.current = result;
    } catch (error) {
      setImportFile(null);
      setImportPreview(null);
      pendingImportPreviewRef.current = null;
      throw new Error(error?.message || "Choose a valid XLSX or CSV file.");
    } finally {
      setImportBusy(false);
    }
  };
  const confirmLeadImport = async () => {
    if (!importFile || !importPreview?.job?.id) return;
    setImportBusy(true);
    try {
      const body = new FormData();
      body.append("jobId", importPreview.job.id);
      body.append("file", importFile);
      const response = await fetch("/api/os/leads/import/confirm", { method: "POST", body });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "The leads could not be imported.");
      if (result.queued) {
        setImportResult(result);
        void processImportJob(result.job.id);
        return;
      }
      setImportResult(result);
      await queryClient.invalidateQueries({ queryKey: queryKeys.leads.all });
      await queryClient.invalidateQueries({ queryKey: queryKeys.leads.list(listParams) });
      showToast({ variant: "success", title: "Leads imported", message: `${result.job.imported_rows} lead records were imported.` });
    } catch (error) {
      showToast({ variant: "error", title: "Import failed", message: error?.message || "The leads could not be imported." });
    } finally {
      setImportBusy(false);
    }
  };
  const processImportJob = async (jobId: string) => {
    try {
      let completed = false;
      let importedRows = 0;
      for (let attempt = 0; attempt < 1000 && !completed; attempt += 1) {
        const response = await fetch(`/api/os/leads/import/${jobId}/process`, { method: "POST" });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "The import could not be completed.");
        completed = Boolean(result.complete || result.job?.status === "completed");
        importedRows = Number(result.job?.imported_rows || importedRows);
        setImportResult({ ok: true, queued: !completed, job: result.job });
        if (!completed) await new Promise((resolve) => window.setTimeout(resolve, 250));
      }
      if (!completed) throw new Error("The import is taking longer than expected. You can safely check the report again shortly.");
      await queryClient.invalidateQueries({ queryKey: queryKeys.leads.all });
      await queryClient.invalidateQueries({ queryKey: queryKeys.leads.list(listParams) });
      showToast({ variant: "success", title: "Leads imported", message: `${importedRows} lead records were imported.` });
    } catch (error) {
      showToast({ variant: "error", title: "Import failed", message: error?.message || "The leads could not be completed." });
    } finally {
      setImportBusy(false);
    }
  };
  const closeImport = () => {
    if (importBusy) return;
    if (importSuccessTimerRef.current) {
      window.clearTimeout(importSuccessTimerRef.current);
      importSuccessTimerRef.current = null;
    }
    setShowImport(false);
    setImportFile(null);
    setImportPreview(null);
    setImportResult(null);
    pendingImportPreviewRef.current = null;
    setImportUploadKey((current) => current + 1);
  };
  const resetImportSelection = () => {
    if (importBusy) return;
    if (importSuccessTimerRef.current) {
      window.clearTimeout(importSuccessTimerRef.current);
      importSuccessTimerRef.current = null;
    }
    setImportFile(null);
    setImportPreview(null);
    pendingImportPreviewRef.current = null;
    setImportUploadKey((current) => current + 1);
  };

  return (
    <motion.div className="module-content leads-page" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}>
      <div className="module-header">
        <div><h1>{pageTitle}</h1><p className="muted-copy">{pageDescription} {dataSource === "supabase" ? "Connected." : dataSource === "demo" ? "Showing cached demo data." : "Loading…"}</p>{loadError ? <p className="lead-form-error">{loadError}</p> : null}</div>
        <div className="leads-header-actions">
          <Button className="leads-action-button" variant="ghost" onClick={() => { setFilters(appliedFilters); setShowFilters(true); }}><SlidersHorizontal size={14} /> Filter</Button>
          {!isFollowUpsView && !isActivityView ? canWrite ? <><Button className="leads-action-button" onClick={() => setShowImport(true)}><Upload size={16} /> Import leads</Button><Button className="leads-action-button" onClick={() => setShowForm(true)}><CirclePlus size={16} /> Add lead</Button></> : <span className="read-only-label">View only</span> : null}
          {!isActivityView ? <Button className="leads-action-button" onClick={exportLeads} disabled={!leadRowsForView.length}><Download size={16} /> Export leads</Button> : null}
        </div>
      </div>
      <section className="stat-grid module-stats leads-kpi-grid"><KpiCard icon={<UsersRound size={18} />} label={isActivityView ? "Leads with activity" : isFollowUpsView ? "Open follow-ups" : "New leads"} value={isActivityView ? activityLeadCount : isFollowUpsView ? leadRowsForView.length : leads.filter((lead) => lead.stage === "New lead").length} detail={isActivityView ? "Leads with recorded activity" : isFollowUpsView ? "Scheduled or due actions" : dataSource === "supabase" ? "Live pipeline data" : "Cached pipeline"} /><KpiCard icon={<CalendarClock size={18} />} label={isActivityView ? "Activities" : isFollowUpsView ? "Due now" : "Follow-ups due"} value={isActivityView ? activityRows.length : isFollowUpsView ? leadRowsForView.filter((lead) => normalizeLeadStage(lead.stage, lead) === "Follow-up due").length : leads.filter((lead) => lead.stage === "Follow-up due").length} detail={isActivityView ? "Interactions and follow-ups" : isFollowUpsView ? "Needs attention" : "Review next actions"} /></section>
      <div className="leads-toolbar page-search-row"><div className="header-search-wrap page-search-wrap"><Search size={14} className="search-leading-icon" /><input type="text" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Search" aria-label={`Search ${isActivityView ? "lead activity" : "leads"}`} className="search-input" /><div className="search-kbd-pill"><span>Ctrl K</span></div></div></div>
      {isActivityView ? <DataTable title="Activity timeline" subtitle="Interactions and follow-ups will appear here." columns={createLeadActivityColumns()} data={activityRows} emptyMessage="No lead activity yet." emptySubtitle="Interactions and follow-ups will appear here." /> : <DataTable title={isFollowUpsView ? "Follow-up queue" : "Lead pipeline"} subtitle={isFollowUpsView ? "Scheduled lead actions will appear here." : "Leads will appear here when they are added."} columns={createLeadColumns(openLeadAction, openLeadContactEdit, canWrite, startJourneyNavigation, journeyLoadingId)} data={leadRowsForView} onRowClick={openLead} pageIndex={pageIndex} pageSize={pageSize} total={leadsQuery.data?.pagination?.total ?? leads.length} manualPagination onPageChange={setPageIndex} emptyMessage={isFollowUpsView ? "No follow-ups scheduled." : "No leads yet."} emptySubtitle={isFollowUpsView ? "Scheduled or due actions will appear here." : "Leads will appear here when they are added."} />}
      <Dialog open={showFilters} onClose={discardFilterChanges} ariaLabel="Filter leads"><div className="inline-form-card lead-filter-panel"><div className="card-heading"><div><h2>Filter leads</h2><p className="muted-copy">Filter the lead pipeline by stage, company, team size or assigned employee.</p></div></div><div className="inline-form-grid"><LeadFilterSelect label="Lead stage" value={filters.stage} options={stages} emptyLabel="All stages" onChange={(stage) => setFilters((current) => ({ ...current, stage }))} /><LeadFilterSelect label="Company" value={filters.company} options={companies} emptyLabel="All companies" onChange={(company) => setFilters((current) => ({ ...current, company }))} /><LeadFilterSelect label="Assigned to" value={filters.assignedTo} options={getAssignableEmployeeNames(employees)} emptyLabel="All employees" onChange={(assignedTo) => setFilters((current) => ({ ...current, assignedTo }))} /><LeadFilterSelect label="Team size" value={filters.teamSize} options={teamSizes} emptyLabel="All team sizes" onChange={(teamSize) => setFilters((current) => ({ ...current, teamSize }))} /><DatePickerField label="From date" value={filters.dateFrom} onChange={(dateFrom) => setFilters((current) => ({ ...current, dateFrom }))} /><DatePickerField label="To date" value={filters.dateTo} onChange={(dateTo) => setFilters((current) => ({ ...current, dateTo }))} /></div><div className="inline-form-actions"><Button variant="ghost" onClick={() => setFilters({ stage: "", company: "", assignedTo: "", teamSize: "", dateFrom: "", dateTo: "" })}>Clear</Button><Button onClick={applyFilters}>Apply filters</Button></div></div></Dialog>
      <Dialog open={showForm} onClose={() => setShowForm(false)} ariaLabel="Add lead"><LeadForm assignmentOptions={assignmentOptions} onCancel={() => setShowForm(false)} onSave={addLead} /></Dialog>
      <Dialog open={Boolean(selected)} onClose={() => setSelected(null)} ariaLabel="Lead details">{selected ? <LeadDetail availableEmployees={employees} canEdit={canWrite} lead={selected} onUpdate={updateLead} onLogFollowUp={() => setFollowUpLead(selected)} /> : null}</Dialog>
      <Dialog open={Boolean(contactEditLead)} onClose={() => setContactEditLead(null)} ariaLabel="Edit lead contact details">{contactEditLead ? <LeadContactEdit lead={contactEditLead} onCancel={() => setContactEditLead(null)} onSave={updateLeadContacts} /> : null}</Dialog>
      <Dialog open={Boolean(followUpLead) && canWrite} onClose={() => setFollowUpLead(null)} ariaLabel="Log follow-up">{followUpLead ? <LeadFollowUpForm lead={followUpLead} canScheduleVisit={canWriteVisits} onCancel={() => setFollowUpLead(null)} onSave={saveFollowUp} /> : null}</Dialog>
      <Dialog open={showImport} onClose={closeImport} ariaLabel="Import leads"><div className="inline-form-card lead-import-dialog"><div className="card-heading"><div><h2>Import leads</h2><p className="muted-copy">Upload a Meta XLSX or CSV file. Nothing is saved until you confirm.</p></div></div>{importResult ? <><div className="ledger-summary"><div><span>Imported</span><strong>{importResult.job.imported_rows}</strong></div><div><span>Skipped</span><strong>{importResult.job.skipped_rows}</strong></div><div><span>Invalid</span><strong>{importResult.job.invalid_rows}</strong></div></div>{importResult.queued ? <p className="muted-copy lead-import-ready-note">Importing in the background… You can keep this window open while the remaining batches are processed.</p> : null}<div className="inline-form-actions"><Button type="button" onClick={closeImport} disabled={importBusy}>Done</Button></div></> : !importPreview ? <FileUpload key={importUploadKey} className="lead-import-file-upload" acceptedFileTypes={[".xlsx", ".csv"]} maxFileSize={25 * 1024 * 1024} multiple={false} maxFiles={1} onUpload={async (file, helpers) => { await scanLeadImport(file, helpers.onProgress, helpers.signal); }} onUploadSuccess={() => { importSuccessTimerRef.current = window.setTimeout(() => { importSuccessTimerRef.current = null; const preview = pendingImportPreviewRef.current; if (!preview) return; pendingImportPreviewRef.current = null; setImportPreview(preview); }, 520); }} onUploadError={(uploadError) => { pendingImportPreviewRef.current = null; showToast({ variant: "error", title: "File could not be scanned", message: uploadError.message }); }} onFileRemove={() => { if (!importBusy) { pendingImportPreviewRef.current = null; setImportFile(null); setImportPreview(null); } }} /> : <><div className="lead-import-upload-preview" role="img" aria-label={importFile?.name.toLowerCase().endsWith(".csv") ? "CSV file uploaded" : "XLSX file uploaded"}><div className={"lead-import-file-type " + (importFile?.name.toLowerCase().endsWith(".csv") ? "is-csv" : "is-xlsx")}>{importFile?.name.toLowerCase().endsWith(".csv") ? <FileText size={42} /> : <FileSpreadsheet size={42} />}</div></div><div className="lead-import-result-list" aria-label="Import scan summary">{[{ label: "Total rows", value: importPreview.job.total_rows, tone: "is-total", icon: <FileSpreadsheet size={19} /> }, { label: "Ready", value: importPreview.job.valid_rows, tone: "is-positive", icon: <CheckCircle2 size={19} /> }, { label: "Duplicates", value: importPreview.job.duplicate_rows, tone: "is-duplicate", icon: <CopyCheck size={19} /> }, { label: "Members", value: importPreview.job.member_rows, tone: "is-member", icon: <UsersRound size={19} /> }, { label: "Invalid", value: importPreview.job.invalid_rows, tone: importPreview.job.invalid_rows ? "is-invalid" : "is-muted", icon: <TriangleAlert size={19} /> }].map((item) => <div className={"lead-import-result-row " + item.tone} key={item.label}><span className="lead-import-result-icon">{item.icon}</span><span className="lead-import-result-copy"><strong>{item.label}</strong></span><strong>{item.value}</strong></div>)}</div>{importPreview.issues?.length ? <div className="lead-import-issues"><strong>Rows needing attention</strong>{importPreview.issues.slice(0, 12).map((issue) => <p key={issue.rowNumber + "-" + issue.kind}>Row {issue.rowNumber}: {issue.reason}</p>)}</div> : <p className="muted-copy lead-import-ready-note">All rows are ready to import.</p>}<div className="inline-form-actions"><Button className="lead-import-secondary-action" type="button" variant="ghost" onClick={resetImportSelection} disabled={importBusy}>Choose another file</Button><Button className="lead-import-confirm-action" type="button" onClick={() => void confirmLeadImport()} loading={importBusy} disabled={!importPreview.job.valid_rows || importBusy}>Confirm import</Button></div></>}</div></Dialog>
    </motion.div>
  );
}
