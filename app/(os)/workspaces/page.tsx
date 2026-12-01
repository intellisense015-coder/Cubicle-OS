"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { AlertTriangle, CheckCircle2, ChevronDown, Clock3, DoorOpen, Grid2X2, History, PlayCircle, RotateCcw, Settings2, SlidersHorizontal, Wrench, XCircle } from "lucide-react";
import { motion } from "motion/react";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { TablePagination } from "@/components/ui/table";
import { TableActionMenu } from "@/components/ui/table-action-menu";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/primitives";
import { StatusBadge } from "@/components/ui/status-badge";
import { WorkspaceBadge } from "@/components/ui/workspace-badge";
import { KpiCard } from "@/components/ui/kpi-card";
import { getDemoValue, saveDemoValue } from "@/lib/demo-session";
import { getWorkspaceRecords, isAssignableWorkspace, workspaceTypes } from "@/lib/workspace-records";
import { mapSupabaseWorkspaceToOsWorkspace, updateSupabaseWorkspace } from "@/lib/supabase/workspaces";
import { createSupabaseMaintenanceEvent, createSupabaseMaintenanceRecord, mapSupabaseMaintenanceEventToOsEvent, mapSupabaseMaintenanceRecordToOsRecord, updateSupabaseMaintenanceRecord } from "@/lib/supabase/maintenance";
import { useToast } from "@/components/ui/toast-provider";
import { getMaintenanceCategories, getActiveMaintenanceRecord, getMaintenanceHistory, getMaintenanceTimeline, getMaintenanceEvents, getMaintenanceRecords, MAINTENANCE_RECORD_STATUS_LABELS, MAINTENANCE_SEVERITY_LABELS, OPERATIONAL_STATUS_LABELS, reportMaintenance, resolveMaintenance, startMaintenance, cancelMaintenance, type MaintenanceCategory, type MaintenanceRecord, type MaintenanceSeverity, type WorkspaceOperationalStatus } from "@/lib/maintenance";
import { numericField, numericString } from "@/lib/number-input";
import { useHasPermission, useMaintenancePermissions } from "@/lib/access-control";
import { queryKeys } from "@/lib/query-keys";
import { fetchWorkspacesSnapshot, type WorkspacesQuerySnapshot } from "@/lib/workspace-query";
import { fetchMaintenanceCategoriesSnapshot, fetchMaintenanceEventsSnapshot, fetchMaintenanceRecordsSnapshot, type MaintenanceEventsQuerySnapshot, type MaintenanceRecordsQuerySnapshot } from "@/lib/maintenance-query";

const workspaceConfigSchema = z.object({
  label: z.string().trim().min(1, "Enter a workspace name.").max(80, "Workspace names must be 80 characters or fewer."),
  type: z.string().min(1, "Choose a workspace type."),
  capacity: z.string().refine((value) => value === "" || /^\d+$/.test(value), "Capacity must be a whole number.").refine((value) => value === "" || Number(value) >= 0, "Capacity cannot be negative."),
});

const maintenanceReportSchema = z.object({
  category: z.string().trim().min(1, "Choose an issue category."),
  severity: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]),
  title: z.string().trim().min(1, "Enter an issue title.").max(120, "Issue titles must be 120 characters or fewer."),
  description: z.string().trim().min(1, "Describe the issue.").max(1000, "Descriptions must be 1,000 characters or fewer."),
});

const resolutionSchema = z.object({
  resolutionSummary: z.string().trim().min(1, "Describe what was fixed.").max(1000, "Resolution summaries must be 1,000 characters or fewer."),
  partsUsed: z.string().max(500, "Parts details must be 500 characters or fewer.").optional(),
  resolutionNotes: z.string().max(1000, "Resolution notes must be 1,000 characters or fewer.").optional(),
  verifiedReadyForUse: z.boolean().refine(Boolean, "Confirm that the workspace is ready for use."),
});

const cancellationSchema = z.object({
  cancellationReason: z.string().trim().min(1, "Explain why this report is being withdrawn.").max(500, "Cancellation reasons must be 500 characters or fewer."),
});

function WorkspaceTypeSelect({ value, onChange }) {
  const [open, setOpen] = useState(false);
  return <div className="settings-label lead-source-field"><span>Workspace type</span><div className="lead-source-select-wrap"><button type="button" className="text-select lead-source-trigger" onClick={() => setOpen((current) => !current)} aria-expanded={open}><WorkspaceBadge value={value} /><ChevronDown size={14} /></button>{open && <div className="lead-source-menu">{workspaceTypes.map((option) => <button type="button" key={option} className={value === option ? "is-selected" : ""} onClick={() => { onChange(option); setOpen(false); }}><WorkspaceBadge value={option} /></button>)}</div>}</div></div>;
}

function WorkspaceFilterSelect({ label, value, options, emptyLabel, labels = {}, onChange }) {
  const [open, setOpen] = useState(false);
  const displayValue = (option) => label === "Workspace type" && option ? <WorkspaceBadge value={option} /> : labels[option] || option || emptyLabel;
  return <div className="settings-label lead-source-field"><span>{label}</span><div className="lead-source-select-wrap"><button type="button" className="text-select lead-source-trigger" onClick={() => setOpen((current) => !current)} aria-expanded={open}>{displayValue(value)}<ChevronDown size={14} /></button>{open && <div className="lead-source-menu">{["", ...options].map((option) => <button type="button" key={option || emptyLabel} className={value === option ? "is-selected" : ""} onClick={() => { onChange(option); setOpen(false); }}>{displayValue(option)}</button>)}</div>}</div></div>;
}

function FieldError({ error }) {
  return error ? <span className="lead-form-error">{String(error)}</span> : null;
}

function maintenanceSeverityTone(severity: string) {
  return severity === "LOW" ? "success" : severity === "MEDIUM" ? "accent" : "danger";
}

function formatDate(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

function displayActor(value?: string, fallback = "Demo user") {
  return value || fallback;
}

function operationalStatus(workspace: any): WorkspaceOperationalStatus {
  return workspace.operationalStatus === "UNDER_MAINTENANCE" || workspace.operationalStatus === "OUT_OF_SERVICE"
    ? workspace.operationalStatus
    : "ACTIVE";
}

function WorkspaceConfigForm({ workspace, workspaces, onCancel, onSave }) {
  const { showToast } = useToast();
  const formApi = useForm({ resolver: zodResolver(workspaceConfigSchema), defaultValues: { label: workspace.label, type: workspace.type, capacity: numericString(workspace.capacity, "") }, mode: "onBlur" });
  const { register, handleSubmit, setError, setValue, watch, formState } = formApi;
  const label = watch("label");
  const duplicateName = workspaces.some((item) => item.areaId !== workspace.areaId && item.label.trim().toLowerCase() === String(label || "").trim().toLowerCase());
  const submit = (values) => {
    if (duplicateName) {
      const message = "Workspace names must be unique.";
      setError("label", { message });
      showToast({ variant: "error", title: "Workspace was not saved", message });
      return;
    }
    onSave({ ...workspace, ...values, label: values.label.trim(), capacity: values.capacity === "" ? "" : Number(values.capacity) });
  };
  const error = (field) => formState.errors[field]?.message;
  return <div className="inline-form-card workspace-config-form"><div className="card-heading"><div><h2>Workspace configuration</h2><p className="muted-copy">Update the mapped area without changing its operational maintenance state.</p></div></div><form className="inline-form-grid" onSubmit={handleSubmit(submit)}><label className="settings-label">Workspace name<Input className={error("label") ? "has-error" : ""} {...register("label")} aria-invalid={Boolean(error("label"))} />{error("label") && <FieldError error={error("label")} />}</label><WorkspaceTypeSelect value={watch("type")} onChange={(value) => setValue("type", value, { shouldDirty: true })} /><label className="settings-label">Capacity<Input className={error("capacity") ? "has-error" : ""} type="text" {...numericField(register, "capacity", true)} />{error("capacity") && <FieldError error={error("capacity")} />}</label><div className="inline-form-actions"><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button><Button type="submit" loading={formState.isSubmitting}>Save configuration</Button></div></form></div>;
}

function ReportMaintenanceForm({ workspace, categories, onCancel, onSave }) {
  const formApi = useForm({ resolver: zodResolver(maintenanceReportSchema), defaultValues: { category: categories.find((category) => category.active)?.name || "", severity: "MEDIUM", title: "", description: "" }, mode: "onBlur" });
  const { register, handleSubmit, formState, setValue, watch } = formApi;
  const error = (field) => formState.errors[field]?.message;
  const severity = watch("severity");
  return <div className="inline-form-card maintenance-action-form"><div className="card-heading"><div><h2>{workspace.label}</h2><p className="muted-copy">{workspace.type} · {workspace.zone} · Capacity {workspace.capacity ?? "—"}</p></div></div><form className="inline-form-grid" onSubmit={handleSubmit(async (values) => onSave(values))}><SelectField label="Issue category" value={watch("category")} hint={error("category")} searchable searchPlaceholder="Search issue categories..." onChange={(event) => setValue("category", event.target.value, { shouldDirty: true, shouldValidate: true })}><option value="">Choose a category</option>{categories.filter((category) => category.active).map((category) => <option key={category.id} value={category.name}>{category.name}</option>)}</SelectField><SelectField label="Severity" value={severity} hint={error("severity")} renderOption={(option) => <StatusBadge tone={maintenanceSeverityTone(option.value)}>{option.label}</StatusBadge>} onChange={(event) => setValue("severity", event.target.value as MaintenanceSeverity, { shouldDirty: true, shouldValidate: true })}><option value="LOW">Low</option><option value="MEDIUM">Medium</option><option value="HIGH">High</option><option value="CRITICAL">Critical</option></SelectField><label className="settings-label">Issue title<Input className={error("title") ? "has-error" : ""} {...register("title")} placeholder="e.g. Air conditioner not cooling" />{error("title") && <FieldError error={error("title")} />}</label><label className="settings-label maintenance-textarea-field">Detailed description<textarea className={`text-input floating-input textarea-input${error("description") ? " has-error" : ""}`} {...register("description")} placeholder="Describe what the team observed and when it started." />{error("description") && <FieldError error={error("description")} />}</label><div className="inline-form-actions"><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button><Button type="submit" loading={formState.isSubmitting}>Log &amp; Flag Workspace</Button></div></form></div>;
}

function ResolutionForm({ maintenance, onCancel, onSave }) {
  const formApi = useForm({ resolver: zodResolver(resolutionSchema), defaultValues: { resolutionSummary: "", partsUsed: "", resolutionNotes: "", verifiedReadyForUse: false }, mode: "onChange" });
  const { register, handleSubmit, watch, formState } = formApi;
  const error = (field) => formState.errors[field]?.message;
  const verified = watch("verifiedReadyForUse");
  return <div className="inline-form-card maintenance-action-form"><div className="card-heading"><div><span className="seat-details-label">Maintenance resolution</span><h2>Restore Workspace</h2><p className="muted-copy">Document the repair and confirm the workspace is ready for use.</p></div><RotateCcw size={21} /></div><div className="maintenance-issue-summary"><strong>{maintenance.title}</strong><span>{maintenance.category} · {MAINTENANCE_SEVERITY_LABELS[maintenance.severity]} · Reported {formatDate(maintenance.reportedAt)}</span><p>{maintenance.description}</p></div><form className="inline-form-grid" onSubmit={handleSubmit(async (values) => onSave(values))}><label className="settings-label maintenance-textarea-field">What was fixed?<textarea className={`text-input textarea-input${error("resolutionSummary") ? " has-error" : ""}`} {...register("resolutionSummary")} placeholder="Summarize the repair or corrective action." />{error("resolutionSummary") && <FieldError error={error("resolutionSummary")} />}</label><label className="settings-label">Parts/materials used<input className="text-input floating-input" {...register("partsUsed")} placeholder="Optional" />{error("partsUsed") && <FieldError error={error("partsUsed")} />}</label><label className="settings-label maintenance-textarea-field">Resolution notes<textarea className="text-input textarea-input" {...register("resolutionNotes")} placeholder="Optional verification or handover notes." />{error("resolutionNotes") && <FieldError error={error("resolutionNotes")} />}</label><label className={`maintenance-ready-check${verified ? " is-checked" : ""}`}><input type="checkbox" {...register("verifiedReadyForUse")} /><span><strong>Workspace is ready for use</strong><small>Required before the workspace returns to Active.</small></span></label>{error("verifiedReadyForUse") && <FieldError error={error("verifiedReadyForUse")} />}<div className="inline-form-actions"><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button><Button type="submit" disabled={!formState.isValid || !verified || formState.isSubmitting} loading={formState.isSubmitting}><CheckCircle2 size={15} /> Issue fixed</Button></div></form></div>;
}

function CancellationForm({ maintenance, onCancel, onSave }) {
  const formApi = useForm({ resolver: zodResolver(cancellationSchema), defaultValues: { cancellationReason: "" }, mode: "onChange" });
  const { register, handleSubmit, formState } = formApi;
  const error = (field) => formState.errors[field]?.message;
  return <div className="inline-form-card maintenance-action-form"><div className="card-heading"><div><span className="seat-details-label">Maintenance report</span><h2>Withdraw report</h2><p className="muted-copy">Use this when the report was logged by mistake. A reason is required and will remain in the maintenance history.</p></div><XCircle size={21} /></div><div className="maintenance-issue-summary"><strong>{maintenance.title}</strong><span>{maintenance.category} · {MAINTENANCE_SEVERITY_LABELS[maintenance.severity]}</span><p>{maintenance.description}</p></div><form className="inline-form-grid" onSubmit={handleSubmit(async (values) => onSave(values))}><label className="settings-label maintenance-textarea-field">Why is this report being withdrawn?<textarea className={`text-input textarea-input${error("cancellationReason") ? " has-error" : ""}`} {...register("cancellationReason")} placeholder="For example: duplicate report or issue was logged against the wrong workspace." />{error("cancellationReason") && <FieldError error={error("cancellationReason")} />}</label><div className="inline-form-actions"><Button type="button" variant="ghost" onClick={onCancel}>Keep report</Button><Button type="submit" variant="soft" disabled={!formState.isValid || formState.isSubmitting} loading={formState.isSubmitting}><XCircle size={15} /> Withdraw report</Button></div></form></div>;
}

function MaintenanceDetail({ workspace, activeMaintenance, history, timeline, permissions, onStart, onResolve, onCancelReport, onClose }) {
  const status = activeMaintenance?.status || "RESOLVED";
  const statusLabel = activeMaintenance ? MAINTENANCE_RECORD_STATUS_LABELS[activeMaintenance.status] : "History";
  const previousHistory = history.filter((record) => record.id !== activeMaintenance?.id);
  const historySection = previousHistory.length ? <section className="maintenance-history-list"><h3>Previous maintenance</h3>{previousHistory.map((record) => <article className="maintenance-history-row" key={record.id}><div><strong>{record.title}</strong><span>{record.category} · {MAINTENANCE_SEVERITY_LABELS[record.severity]}</span>{record.cancellationReason ? <small>Reason: {record.cancellationReason}</small> : null}</div><span className="maintenance-history-status">{MAINTENANCE_RECORD_STATUS_LABELS[record.status]}</span></article>)}</section> : null;
  return <div className="inline-form-card maintenance-detail-card"><div className="card-heading"><div><span className="seat-details-label">Maintenance history</span><h2>{workspace.label}</h2><p className="muted-copy">{workspace.type} · {workspace.zone} · Capacity {workspace.capacity ?? "—"}</p></div><History size={21} /></div>{activeMaintenance ? <><div className={`maintenance-detail-status maintenance-detail-status-${status.toLowerCase()}`}><span className="maintenance-status-dot" />{OPERATIONAL_STATUS_LABELS[operationalStatus(workspace)]} · {statusLabel}</div><section className="maintenance-issue-summary"><div className="maintenance-issue-heading"><div><span>Active maintenance issue</span><strong>{activeMaintenance.title}</strong></div><span className={`maintenance-severity maintenance-severity-${activeMaintenance.severity.toLowerCase()}`}>{MAINTENANCE_SEVERITY_LABELS[activeMaintenance.severity]}</span></div><dl className="maintenance-detail-grid"><div><dt>Category</dt><dd>{activeMaintenance.category}</dd></div><div><dt>Reported by</dt><dd>{displayActor(activeMaintenance.reportedById)}</dd></div><div><dt>Reported on</dt><dd>{formatDate(activeMaintenance.reportedAt)}</dd></div><div><dt>Assigned to</dt><dd>{displayActor(activeMaintenance.assignedToId, "Not assigned")}</dd></div></dl><p>{activeMaintenance.description}</p></section><section className="maintenance-timeline"><h3>Maintenance timeline</h3>{timeline.length ? timeline.map((event) => <div className="maintenance-timeline-row" key={event.id}><span className="maintenance-timeline-marker" /><div><strong>{event.action}</strong><span>{formatDate(event.createdAt)} · {displayActor(event.actorId)}</span>{event.notes ? <small>{event.notes}</small> : null}</div></div>) : <p className="muted-copy">No timeline events recorded yet.</p>}</section>{historySection}</> : <section className="maintenance-history-list"><h3>Previous maintenance</h3>{history.length ? history.map((record) => <article className="maintenance-history-row" key={record.id}><div><strong>{record.title}</strong><span>{record.category} · {MAINTENANCE_SEVERITY_LABELS[record.severity]}</span>{record.cancellationReason ? <small>Reason: {record.cancellationReason}</small> : null}</div><span className="maintenance-history-status">{MAINTENANCE_RECORD_STATUS_LABELS[record.status]}</span></article>) : <p className="muted-copy">No maintenance history for this workspace.</p>}</section>}<div className="inline-form-actions maintenance-detail-actions"><Button type="button" variant="ghost" onClick={onClose}>Close</Button>{activeMaintenance?.status === "OPEN" && permissions.canStart ? <Button onClick={onStart}><PlayCircle size={15} /> Continue Maintenance</Button> : null}{activeMaintenance && permissions.canResolve ? <Button onClick={onResolve}><CheckCircle2 size={15} /> Issue fixed</Button> : null}{activeMaintenance && permissions.canCancel ? <Button type="button" variant="ghost" onClick={onCancelReport}><XCircle size={15} /> Report was a mistake</Button> : null}</div></div>;
}

export default function WorkspacesPage() {
  const { showToast } = useToast();
  const searchParams = useSearchParams();
  const router = useRouter();
  const queryClient = useQueryClient();
  const workspacesQuery = useQuery({
    queryKey: queryKeys.workspaces.all,
    queryFn: fetchWorkspacesSnapshot,
  });
  const maintenanceCategoriesQuery = useQuery({
    queryKey: queryKeys.maintenance.categories,
    queryFn: fetchMaintenanceCategoriesSnapshot,
  });
  const maintenanceRecordsQuery = useQuery({
    queryKey: queryKeys.maintenance.records,
    queryFn: fetchMaintenanceRecordsSnapshot,
  });
  const maintenanceEventsQuery = useQuery({
    queryKey: queryKeys.maintenance.events,
    queryFn: fetchMaintenanceEventsSnapshot,
  });
  const canEdit = useHasPermission("workspaces.write");
  const permissions = useMaintenancePermissions();
  const [workspaces, setWorkspaces] = useState<any[]>([]);
  const [maintenanceRecords, setMaintenanceRecords] = useState<MaintenanceRecord[]>([]);
  const [configuring, setConfiguring] = useState<any>(null);
  const [reportingWorkspace, setReportingWorkspace] = useState<any>(null);
  const [selectedWorkspace, setSelectedWorkspace] = useState<any>(null);
  const [resolvingMaintenance, setResolvingMaintenance] = useState<MaintenanceRecord | null>(null);
  const [cancellingMaintenance, setCancellingMaintenance] = useState<MaintenanceRecord | null>(null);
  const [maintenanceEvents, setMaintenanceEvents] = useState(() => getMaintenanceEvents());
  const [showFilters, setShowFilters] = useState(false);
  const [filters, setFilters] = useState({ status: "", type: "" });
  const [workspacePageIndex, setWorkspacePageIndex] = useState(0);
  const [maintenanceCategories, setMaintenanceCategories] = useState<MaintenanceCategory[]>(() => getMaintenanceCategories());
  const resolvingMutationInFlight = useRef(false);

  const setWorkspaceSnapshot = (nextWorkspaces: any[]) => {
    setWorkspaces(nextWorkspaces);
    saveDemoValue("workspaces", nextWorkspaces, { notify: false });
    queryClient.setQueryData<WorkspacesQuerySnapshot>(queryKeys.workspaces.all, (current) => ({
      workspaces: nextWorkspaces,
      dataSource: current?.dataSource || "error",
      errorMessage: "",
    }));
  };

  useEffect(() => {
    if (workspacesQuery.data) setWorkspaces(workspacesQuery.data.workspaces);
    if (workspacesQuery.data?.errorMessage) {
      showToast({ variant: "error", title: "Workspaces could not be refreshed", message: workspacesQuery.data.errorMessage });
    }
  }, [showToast, workspacesQuery.data]);

  useEffect(() => {
    if (!maintenanceCategoriesQuery.data) return;
    setMaintenanceCategories(maintenanceCategoriesQuery.data.categories);
    if (maintenanceCategoriesQuery.data.errorMessage) {
      showToast({ variant: "error", title: "Maintenance categories could not be loaded", message: "Showing the saved maintenance categories." });
    }
  }, [maintenanceCategoriesQuery.data, showToast]);

  useEffect(() => {
    if (!maintenanceRecordsQuery.data) return;
    setMaintenanceRecords(maintenanceRecordsQuery.data.records);
    if (maintenanceRecordsQuery.data.errorMessage) {
      showToast({ variant: "error", title: "Maintenance records could not be loaded", message: "Showing the saved maintenance records." });
    }
  }, [maintenanceRecordsQuery.data, showToast]);

  useEffect(() => {
    if (!maintenanceEventsQuery.data) return;
    setMaintenanceEvents(maintenanceEventsQuery.data.events);
    if (maintenanceEventsQuery.data.errorMessage) {
      showToast({ variant: "error", title: "Maintenance history could not be loaded", message: "Showing the saved maintenance history." });
    }
  }, [maintenanceEventsQuery.data, showToast]);

  useEffect(() => {
    const handleDemoChange = (event) => {
      const key = event.detail?.key || "";
      if (key === "workspaces" || key === "members" || key === "maintenance") {
        void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces.all, refetchType: "active" });
      }
      if (key === "maintenance" || key === "maintenanceRecords") {
        void queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.records, refetchType: "active" });
      }
      if (key === "maintenance" || key === "maintenanceEvents") {
        void queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.events, refetchType: "active" });
      }
      if (key === "maintenance" || key === "maintenanceCategories") {
        void queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.categories, refetchType: "active" });
      }
    };
    window.addEventListener("cubicle-demo-change", handleDemoChange);
    return () => window.removeEventListener("cubicle-demo-change", handleDemoChange);
  }, [queryClient]);

  useEffect(() => {
    const workspaceId = searchParams.get("workspaceId");
    if (workspaceId && workspaces.length) {
      const target = workspaces.find((workspace) => workspace.areaId === workspaceId || workspace.id === workspaceId);
      if (target) router.push("/maintenance");
    }
  }, [searchParams, workspaces]);

  const openMaintenance = (_workspace?: any) => router.push("/maintenance");
  const activeRecordFor = (workspace) => getActiveMaintenanceRecord(String(workspace.areaId || workspace.id), maintenanceRecords);
  const refreshAndSelect = (workspaceId: string) => {
    const nextWorkspaces = getWorkspaceRecords();
    const nextRecords = getMaintenanceRecords();
    const nextEvents = getMaintenanceEvents();
    setWorkspaceSnapshot(nextWorkspaces);
    setMaintenanceRecords(nextRecords);
    setMaintenanceEvents(nextEvents);
    queryClient.setQueryData<MaintenanceRecordsQuerySnapshot>(queryKeys.maintenance.records, (current) => ({
      records: nextRecords,
      dataSource: current?.dataSource || "error",
      errorMessage: "",
    }));
    queryClient.setQueryData<MaintenanceEventsQuerySnapshot>(queryKeys.maintenance.events, (current) => ({
      events: nextEvents,
      dataSource: current?.dataSource || "error",
      errorMessage: "",
    }));
    const nextWorkspace = nextWorkspaces.find((item) => String(item.areaId || item.id) === String(workspaceId));
    return nextWorkspace;
  };

  const refreshOperationalQueries = async () => {
    await Promise.allSettled([
      queryClient.invalidateQueries({ queryKey: queryKeys.workspaces.all, refetchType: "active" }),
      queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.records, refetchType: "active" }),
      queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.events, refetchType: "active" }),
    ]);
  };

  const updateWorkspace = async (workspace) => {
    if (!canEdit) { showToast({ variant: "error", title: "Admin access required", message: "Only an administrator can configure workspace details." }); return; }
    const workspaceId = workspace.areaId || workspace.id;
    const previous = workspaces.find((item) => String(item.areaId || item.id) === String(workspaceId));
    if (workspaces.some((item) => String(item.areaId || item.id) !== String(workspaceId) && item.label.trim().toLowerCase() === workspace.label.trim().toLowerCase())) {
      showToast({ variant: "error", title: "Workspace was not saved", message: "Workspace names must be unique. Choose a different name." });
      return;
    }
    try {
      // Configuration edits must not change the maintenance lifecycle. Only
      // the maintenance actions can restore a workspace to Active.
      const lifecycleFields = previous ? {
        operationalStatus: operationalStatus(previous),
        maintenanceStatus: previous.maintenanceStatus,
        maintenanceCategoryId: previous.maintenanceCategoryId,
        maintenanceReason: previous.maintenanceReason,
        activeMaintenanceId: previous.activeMaintenanceId,
      } : {};
      const row = await updateSupabaseWorkspace(workspaceId, { ...workspace, ...lifecycleFields, areaId: workspaceId, id: workspaceId });
      const persistedWorkspace = { ...workspace, ...mapSupabaseWorkspaceToOsWorkspace(row), id: row.id, areaId: row.id };
      const next = workspaces.map((item) => String(item.areaId || item.id) === String(workspaceId) ? persistedWorkspace : item);
      setWorkspaceSnapshot(next);
      const savedMembers = getDemoValue("members");
      if (Array.isArray(savedMembers)) saveDemoValue("members", savedMembers.map((member) => member.spaceId === workspaceId || member.space === previous?.label ? { ...member, spaceId: workspaceId, space: workspace.label } : member));
      setConfiguring(null);
      showToast({ variant: "success", title: "Workspace configuration updated", message: `${workspace.label} was updated successfully.` });
    } catch (error) {
      showToast({ variant: "error", title: "Workspace was not saved", message: "We couldn’t save this workspace. Please try again." });
    }
  };

  const submitReport = async (values) => {
    if (!reportingWorkspace) return;
    try {
      const result = reportMaintenance(reportingWorkspace.areaId || reportingWorkspace.id, values);
      const remoteRecord = await createSupabaseMaintenanceRecord(result.maintenance);
      const remoteEvent = await createSupabaseMaintenanceEvent(result.event, remoteRecord.id);
      const remoteWorkspace = await updateSupabaseWorkspace(reportingWorkspace.areaId || reportingWorkspace.id, { ...result.workspace, activeMaintenanceId: remoteRecord.id });
      const persistedRecord = mapSupabaseMaintenanceRecordToOsRecord(remoteRecord);
      const persistedEvent = mapSupabaseMaintenanceEventToOsEvent(remoteEvent);
      const localRecords = getMaintenanceRecords().map((record) => record.id === result.maintenance.id ? persistedRecord : record);
      const localEvents = [persistedEvent, ...getMaintenanceEvents().filter((event) => event.id !== result.event.id)];
      const persistedWorkspace = { ...result.workspace, ...mapSupabaseWorkspaceToOsWorkspace(remoteWorkspace), id: remoteWorkspace.id, areaId: remoteWorkspace.id, activeMaintenanceId: remoteRecord.id };
      const localWorkspaces = getWorkspaceRecords().map((workspace) => String(workspace.areaId || workspace.id) === String(reportingWorkspace.areaId || reportingWorkspace.id) ? persistedWorkspace : workspace);
      saveDemoValue("maintenanceRecords", localRecords, { notify: false });
      saveDemoValue("maintenanceEvents", localEvents, { notify: false });
      setWorkspaceSnapshot(localWorkspaces);
      setMaintenanceRecords(localRecords);
      setReportingWorkspace(null);
      refreshAndSelect(reportingWorkspace.areaId || reportingWorkspace.id);
      await refreshOperationalQueries();
      if (result.existing) {
        showToast({ variant: "info", title: "Active maintenance already exists", message: `${reportingWorkspace.label} already has an active maintenance issue.` });
      } else {
        showToast({ variant: "success", title: "Maintenance successfully logged", message: `${reportingWorkspace.label} is now under maintenance.` });
      }
    } catch (error) {
      showToast({ variant: "error", title: "Maintenance was not logged", message: error?.message || "Unable to save this maintenance issue." });
      throw error;
    }
  };

  const beginMaintenance = async () => {
    const record = selectedWorkspace && activeRecordFor(selectedWorkspace);
    if (!record) return;
    try {
      const result = startMaintenance(record.id);
      if (result.event) {
        const remoteRecord = await updateSupabaseMaintenanceRecord(result.maintenance.id, result.maintenance);
        await createSupabaseMaintenanceEvent(result.event, remoteRecord.id);
      }
      refreshAndSelect(selectedWorkspace.areaId || selectedWorkspace.id);
      showToast({ variant: "success", title: "Maintenance started", message: `${selectedWorkspace.label} is now in progress.` });
    } catch (error) { showToast({ variant: "error", title: "Maintenance could not start", message: error?.message || "Unable to start this issue." }); }
  };

  const submitResolution = async (values) => {
    if (!resolvingMaintenance || !selectedWorkspace || resolvingMutationInFlight.current) return;
    resolvingMutationInFlight.current = true;
    try {
      const result = resolveMaintenance(resolvingMaintenance.id, values);
      const remoteRecord = await updateSupabaseMaintenanceRecord(result.maintenance.id, result.maintenance);
      const remoteEvent = result.event ? await createSupabaseMaintenanceEvent(result.event, remoteRecord.id) : null;
      const remoteWorkspace = result.workspace ? await updateSupabaseWorkspace(result.workspace.areaId || result.workspace.id, result.workspace) : null;
      const workspaceName = selectedWorkspace.label;
      const workspaceId = String(selectedWorkspace.areaId || selectedWorkspace.id);
      const resolvedRecord = mapSupabaseMaintenanceRecordToOsRecord(remoteRecord);
      const resolvedEvent = remoteEvent ? mapSupabaseMaintenanceEventToOsEvent(remoteEvent) : null;
      const resolvedRecordIds = new Set([resolvingMaintenance.id, resolvedRecord.id]);
      const nextRecords = maintenanceRecords.map((record) => resolvedRecordIds.has(record.id) ? resolvedRecord : record);
      const resolvedMaintenanceIds = new Set([resolvingMaintenance.id, resolvedRecord.id]);
      const nextEvents = resolvedEvent
        ? [resolvedEvent, ...maintenanceEvents.filter((event) => event.id !== resolvedEvent.id && !resolvedMaintenanceIds.has(event.maintenanceId))]
        : maintenanceEvents;
      const nextWorkspace = {
        ...(remoteWorkspace ? mapSupabaseWorkspaceToOsWorkspace(remoteWorkspace) : {}),
        ...result.workspace,
        id: workspaceId,
        areaId: workspaceId,
        operationalStatus: "ACTIVE",
        activeMaintenanceId: "",
        status: result.workspace?.status === "maintenance" ? "available" : result.workspace?.status,
      };
      const nextWorkspaces = workspaces.map((workspace) => String(workspace.areaId || workspace.id) === workspaceId ? { ...workspace, ...nextWorkspace } : workspace);
      saveDemoValue("maintenanceRecords", nextRecords, { notify: false });
      saveDemoValue("maintenanceEvents", nextEvents, { notify: false });
      saveDemoValue("workspaces", nextWorkspaces, { notify: false });
      setWorkspaces(nextWorkspaces);
      setMaintenanceRecords(nextRecords);
      setMaintenanceEvents(nextEvents);
      queryClient.setQueryData<WorkspacesQuerySnapshot>(queryKeys.workspaces.all, (current) => ({ workspaces: nextWorkspaces, dataSource: current?.dataSource || "supabase", errorMessage: "" }));
      queryClient.setQueryData<MaintenanceRecordsQuerySnapshot>(queryKeys.maintenance.records, (current) => ({ records: nextRecords, dataSource: current?.dataSource || "supabase", errorMessage: "" }));
      queryClient.setQueryData<MaintenanceEventsQuerySnapshot>(queryKeys.maintenance.events, (current) => ({ events: nextEvents, dataSource: current?.dataSource || "supabase", errorMessage: "" }));
      setResolvingMaintenance(null);
      void refreshOperationalQueries();
      showToast({ variant: "success", title: "Workspace restored successfully", message: `${workspaceName} is available again.` });
    } catch (error) {
      showToast({ variant: "error", title: "Workspace was not restored", message: error?.message || "Unable to resolve this maintenance issue." });
      throw error;
    } finally {
      resolvingMutationInFlight.current = false;
    }
  };

  const submitCancellation = async (values) => {
    if (!cancellingMaintenance || !selectedWorkspace) return;
    try {
      const result = cancelMaintenance(cancellingMaintenance.id, values.cancellationReason);
      const remoteRecord = await updateSupabaseMaintenanceRecord(result.maintenance.id, result.maintenance);
      if (result.event) await createSupabaseMaintenanceEvent(result.event, remoteRecord.id);
      if (result.workspace) await updateSupabaseWorkspace(result.workspace.areaId || result.workspace.id, result.workspace);
      const workspaceName = selectedWorkspace.label;
      setCancellingMaintenance(null);
      refreshAndSelect(selectedWorkspace.areaId || selectedWorkspace.id);
      showToast({ variant: "info", title: "Maintenance report withdrawn", message: `${workspaceName} is active again. The reason was saved in its history.` });
    } catch (error) {
      showToast({ variant: "error", title: "Report could not be withdrawn", message: error?.message || "Unable to withdraw this report." });
      throw error;
    }
  };

  const openCancellation = () => {
    const record = selectedWorkspace && activeRecordFor(selectedWorkspace);
    if (record) setCancellingMaintenance(record);
  };

  const assignableWorkspaces = workspaces.filter(isAssignableWorkspace);
  const availableAssignable = assignableWorkspaces.filter((workspace) => operationalStatus(workspace) === "ACTIVE" && workspace.status === "available").length;
  const underMaintenance = assignableWorkspaces.filter((workspace) => operationalStatus(workspace) === "UNDER_MAINTENANCE").length;
  const outOfService = assignableWorkspaces.filter((workspace) => operationalStatus(workspace) === "OUT_OF_SERVICE").length;
  const visibleWorkspaces = [...assignableWorkspaces]
    .filter((workspace) => (!filters.status || operationalStatus(workspace) === filters.status) && (!filters.type || workspace.type === filters.type))
    .sort((a, b) => Number(operationalStatus(a) === "ACTIVE") - Number(operationalStatus(b) === "ACTIVE"));
  const workspacePageSize = 20;
  const pagedWorkspaces = visibleWorkspaces.slice(workspacePageIndex * workspacePageSize, (workspacePageIndex + 1) * workspacePageSize);
  useEffect(() => {
    setWorkspacePageIndex((current) => Math.min(current, Math.max(0, Math.ceil(visibleWorkspaces.length / workspacePageSize) - 1)));
  }, [visibleWorkspaces.length]);
  const statusOptions: WorkspaceOperationalStatus[] = ["ACTIVE", "UNDER_MAINTENANCE", "OUT_OF_SERVICE"];
  const statusLabels = OPERATIONAL_STATUS_LABELS;
  const selectedRecord = selectedWorkspace ? activeRecordFor(selectedWorkspace) : null;
  const selectedHistory = selectedWorkspace ? getMaintenanceHistory(String(selectedWorkspace.areaId || selectedWorkspace.id), maintenanceRecords) : [];
  const selectedTimeline = selectedRecord ? getMaintenanceTimeline(selectedRecord.id, maintenanceEvents) : [];

  return <motion.div className="module-content workspace-page" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}><div className="module-header"><div><h1>Workspaces</h1><p className="muted-copy">Manage mapped spaces and move maintenance issues from report to restoration.</p></div><Button variant="ghost" onClick={() => setShowFilters(true)}><SlidersHorizontal size={14} /> Filter</Button></div><section className="stat-grid module-stats workspace-stats workspace-lifecycle-stats"><KpiCard icon={<Grid2X2 size={18} />} label="Total workspaces" value={assignableWorkspaces.length} detail="Mapped offices and seats" /><KpiCard icon={<DoorOpen size={18} />} label="Available spaces" value={availableAssignable} detail="Active and ready for assignment" /><KpiCard icon={<Clock3 size={18} />} label="Under maintenance" value={underMaintenance} detail="Active issues in progress" /><KpiCard icon={<AlertTriangle size={18} />} label="Out of service" value={outOfService} detail="Unavailable for assignment" /></section><section className="table-card workspace-directory-card app-table-with-title"><div className="card-heading app-table-card-heading"><div><h2>Workspace directory</h2><p className="muted-copy">Operational state is controlled by maintenance actions. Workspace configuration is separate.</p></div></div><div className="table-scroll"><table className="data-table"><thead><tr><th>Workspace</th><th>Type</th><th>Zone</th><th>Capacity</th><th>Occupant</th><th>Status</th><th>Maintenance</th><th>Action</th></tr></thead><tbody>{pagedWorkspaces.map((workspace) => { const currentStatus = operationalStatus(workspace); const activeMaintenance = activeRecordFor(workspace); const actionLabel = currentStatus === "ACTIVE" ? "Report Issue" : "View Maintenance"; return <tr key={workspace.id}><td className="table-primary"><strong>{workspace.label}</strong></td><td><WorkspaceBadge value={workspace.type} /></td><td>{workspace.zone}</td><td>{workspace.capacity ?? "—"}</td><td>{workspace.occupant || "Available"}</td><td><span className={`status-tag workspace-operational-status status-${currentStatus.toLowerCase().replaceAll("_", "-")}`}>{currentStatus === "ACTIVE" ? <CheckCircle2 size={13} /> : currentStatus === "UNDER_MAINTENANCE" ? <Wrench size={13} /> : <AlertTriangle size={13} />}{OPERATIONAL_STATUS_LABELS[currentStatus]}</span></td><td>{activeMaintenance ? <button type="button" className={`maintenance-badge maintenance-record-${activeMaintenance.status.toLowerCase()}`} onClick={() => openMaintenance(workspace)}><strong>{activeMaintenance.title}</strong><small>{activeMaintenance.category} · {MAINTENANCE_SEVERITY_LABELS[activeMaintenance.severity]}</small></button> : <span className="muted-copy">No active issue</span>}</td><td><div className="workspace-action-stack">{(currentStatus === "ACTIVE" ? permissions.canReport : true) ? <button type="button" className="action-icon-btn" onClick={() => currentStatus === "ACTIVE" ? setReportingWorkspace(workspace) : openMaintenance(workspace)} aria-label={`${actionLabel} for ${workspace.label}`} title={actionLabel}>{currentStatus === "ACTIVE" ? <Wrench size={16} /> : <History size={16} />}</button> : <span className="read-only-label">View only</span>}{canEdit ? <button type="button" className="action-icon-btn" onClick={() => setConfiguring(workspace)} aria-label={`Configure ${workspace.label}`} title="Configure workspace"><Settings2 size={16} /></button> : null}</div></td></tr>; })}</tbody></table></div><TablePagination pageIndex={workspacePageIndex} pageSize={workspacePageSize} total={visibleWorkspaces.length} onPageChange={setWorkspacePageIndex} /></section><Dialog open={showFilters} onClose={() => setShowFilters(false)} ariaLabel="Filter workspaces"><div className="inline-form-card lead-filter-panel"><div className="card-heading"><div><h2>Filter workspaces</h2><p className="muted-copy">Filter mapped spaces by operational state or workspace type.</p></div></div><div className="inline-form-grid"><WorkspaceFilterSelect label="Status" value={filters.status} options={statusOptions} labels={statusLabels} emptyLabel="All statuses" onChange={(status) => setFilters((current) => ({ ...current, status }))} /><WorkspaceFilterSelect label="Workspace type" value={filters.type} options={[...new Set(assignableWorkspaces.map((workspace) => workspace.type))]} emptyLabel="All types" onChange={(type) => setFilters((current) => ({ ...current, type }))} /></div><div className="inline-form-actions"><Button variant="ghost" onClick={() => { setFilters({ status: "", type: "" }); setShowFilters(false); showToast({ variant: "success", title: "Workspace filters cleared", message: "All workspaces are visible again." }); }}>Clear</Button><Button onClick={() => { setShowFilters(false); showToast({ variant: "success", title: "Workspace filters applied", message: "The workspace directory was updated." }); }}>Apply</Button></div></div></Dialog><Dialog open={Boolean(configuring)} onClose={() => setConfiguring(null)} ariaLabel="Workspace configuration">{configuring ? <WorkspaceConfigForm workspace={configuring} workspaces={workspaces} onCancel={() => setConfiguring(null)} onSave={updateWorkspace} /> : null}</Dialog><Dialog open={Boolean(reportingWorkspace)} onClose={() => setReportingWorkspace(null)} ariaLabel="Report maintenance issue">{reportingWorkspace ? <ReportMaintenanceForm workspace={reportingWorkspace} categories={maintenanceCategories} onCancel={() => setReportingWorkspace(null)} onSave={submitReport} /> : null}</Dialog><Dialog open={Boolean(selectedWorkspace)} onClose={() => setSelectedWorkspace(null)} ariaLabel="Maintenance detail">{selectedWorkspace ? <MaintenanceDetail workspace={selectedWorkspace} activeMaintenance={selectedRecord} history={selectedHistory} timeline={selectedTimeline} permissions={permissions} onStart={beginMaintenance} onResolve={() => selectedRecord && setResolvingMaintenance(selectedRecord)} onCancelReport={openCancellation} onClose={() => setSelectedWorkspace(null)} /> : null}</Dialog><Dialog open={Boolean(resolvingMaintenance)} onClose={() => setResolvingMaintenance(null)} ariaLabel="Restore workspace">{resolvingMaintenance ? <ResolutionForm maintenance={resolvingMaintenance} onCancel={() => setResolvingMaintenance(null)} onSave={submitResolution} /> : null}</Dialog><Dialog open={Boolean(cancellingMaintenance)} onClose={() => setCancellingMaintenance(null)} ariaLabel="Withdraw maintenance report">{cancellingMaintenance ? <CancellationForm maintenance={cancellingMaintenance} onCancel={() => setCancellingMaintenance(null)} onSave={submitCancellation} /> : null}</Dialog></motion.div>;
}
