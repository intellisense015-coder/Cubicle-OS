"use client";

import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { createColumnHelper } from "@tanstack/react-table";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import html2canvas from "html2canvas";
import { jsPDF } from "jspdf";
import { FileText, LoaderCircle, Mail, MessageCircle, Pencil, PlusCircle, Printer, ReceiptText, Send, X } from "lucide-react";
import { motion } from "motion/react";

import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/table";
import { IllosEmailEmptyState } from "@/components/ui/illos-email-empty-state";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { DatePickerField, SelectField } from "@/components/ui/primitives";
import { KpiCard } from "@/components/ui/kpi-card";
import { StatusBadge } from "@/components/ui/status-badge";
import DynamicInvoiceTemplate, { invoiceFromRecord } from "@/components/invoices/invoice-template";
import { ChargeEditor, chargeAmount, chargesTotal, getEditableCharges } from "@/components/invoices/charge-editor";
import { useToast } from "@/components/ui/toast-provider";
import { normalizeLeadStage, transitionLead } from "@/lib/lead-stages";
import { mergeLeadJourneyEntries } from "@/lib/lead-journey";
import { numericField, numericString, sanitizeNumericInput } from "@/lib/number-input";
import { useHasPermission } from "@/lib/access-control";
import { calculateInvoiceTotals, parseAmount } from "@/lib/invoice-calculations";
import { getSupabaseBrowserClient, isSupabaseLeadsEnabled } from "@/lib/supabase/client";
import { createSupabaseQuotation, updateSupabaseQuotation, updateSupabaseQuotationStatus } from "@/lib/supabase/quotations";
import { updateSupabaseLead } from "@/lib/supabase/leads";
import { fetchLeadsSnapshot } from "@/lib/lead-query";
import { queryKeys } from "@/lib/query-keys";
import { fetchQuotationsSnapshot, type QuotationsQuerySnapshot } from "@/lib/quotation-query";
import { z } from "zod";

const amountValue = (value: unknown) => Number(String(value ?? 0).replace(/[^0-9.-]/g, "")) || 0;
const quotationSchema = z.object({
  leadId: z.string().trim().min(1, "Choose a lead."),
  date: z.string().min(1, "Choose a quotation date."),
  monthlyRentDescription: z.string().trim().min(1, "Enter a monthly rent description."),
  monthlyRent: z.string().regex(/^\d+(\.\d+)?$/, "Enter a valid monthly rent.").min(1, "Enter monthly rent."),
  itemDescription: z.string().trim().optional(),
  amount: z.string().regex(/^\d+(\.\d+)?$/, "Enter a valid numeric amount.").min(1, "Enter a subtotal."),
  netTotal: z.string().regex(/^\d+$/, "Enter a whole-number net total.").min(1, "Enter a net total."),
  taxEnabled: z.boolean().optional(),
  taxRate: z.string().optional().refine((value) => !value || /^\d+(\.\d+)?$/.test(value), "Enter a valid WHT rate."),
  salesTaxEnabled: z.boolean().optional(),
  salesTaxRate: z.string().optional().refine((value) => !value || /^\d+(\.\d+)?$/.test(value), "Enter a valid sales tax rate.").refine((value) => !value || Number(value) < 100, "Sales Tax must be below 100%.")
});

function getEligibleLeads(rows) {
  return rows.map((lead, index) => ({ ...lead, id: lead.id || `lead-${index}`, stage: normalizeLeadStage(lead.stage, lead) })).filter((lead) => lead.stage === "Quotation requested");
}

function isMonthlyRentLine(item) {
  return String(item?.description || item?.itemDescription || "").trim().toLowerCase() === "monthly rent";
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function whatsappPhone(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("0")) digits = `92${digits.slice(1)}`;
  if (digits.length === 10 && !digits.startsWith("92")) digits = `92${digits}`;
  return digits;
}

function formatQuotationDate(value) {
  const raw = String(value || "");
  const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T12:00:00` : raw);
  return Number.isNaN(parsed.getTime()) ? raw : parsed.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

function formatQuotationAmount(value) {
  const amount = amountValue(value);
  return `Rs. ${amount.toLocaleString("en-PK")}`;
}

const money = (value: number) => formatQuotationAmount(value);

function pdfToBase64(pdf) {
  const bytes = new Uint8Array(pdf.output("arraybuffer"));
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return window.btoa(binary);
}

function quotationEmailTemplate() {
  return undefined;
}

function getLocalDateTime() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return {
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}`
  };
}

function addQuotationJourneyEntry(lead, quotation, outcome) {
  const journey = Array.isArray(lead.journey) ? lead.journey : [];
  if (journey.some((entry) => entry.entryType === "quotation" && entry.quotationNumber === quotation.quotation && entry.outcome === outcome)) return lead;
  const occurred = getLocalDateTime();
  return {
    ...lead,
    journey: [{
      id: `journey-${quotation.quotation}-${outcome}-${Date.now()}`,
      entryType: "quotation",
      quotationNumber: quotation.quotation,
      visitorIdentity: lead.name,
      occurredDate: occurred.date,
      occurredTime: occurred.time,
      purpose: "Quotation workflow",
      companions: "",
      source: lead.source || "Website",
      mood: "",
      certainty: "",
      objections: "",
      nextFollowUpDate: "",
      nextFollowUpTime: "",
      communicationMode: "Email / WhatsApp",
      followedUpBy: "Current user",
      conversionProbability: "High",
      conversionReason: "",
      notes: `${quotation.quotation} ${outcome.toLowerCase()}.`,
      outcome
    }, ...journey]
  };
}

function createQuotationColumns(onOpen, onEdit, canEdit) {
  const columnHelper = createColumnHelper<any>();
  const quotationStatusDescription = (status) => ({
    Draft: "This quotation is still being prepared.",
    Sent: "The quotation has been shared with the client.",
    Accepted: "The client accepted this quotation.",
    Expired: "This quotation is no longer valid.",
  }[String(status || "Draft")] || "Quotation status");
  return [
    columnHelper.accessor("quotation", { header: "Quotation / account", cell: ({ row }) => <div className="table-primary"><strong>{row.original.quotation}</strong><span>{row.original.account}</span></div> }),
    columnHelper.accessor("date", { header: "Date", cell: ({ getValue }) => formatQuotationDate(getValue()) }),
    columnHelper.accessor("amount", { header: "Amount", cell: ({ getValue }) => <strong className="invoice-amount">{formatQuotationAmount(getValue())}</strong> }),
    columnHelper.accessor("status", { header: "Status", cell: ({ getValue }) => <StatusBadge title={quotationStatusDescription(getValue())} tone={getValue() === "Accepted" || getValue() === "Sent" ? "success" : getValue() === "Expired" ? "danger" : "accent"}>{getValue()}</StatusBadge> }),
    columnHelper.display({ id: "actions", header: "Action", cell: ({ row }) => <div className="lead-table-actions"><button className="action-icon-btn" type="button" onClick={() => onOpen(row.original)} aria-label={`Open ${row.original.quotation}`} title="Quotation"><FileText size={16} /></button>{canEdit ? <button className="action-icon-btn" type="button" onClick={() => onEdit(row.original)} aria-label={`Edit ${row.original.quotation}`} title="Edit quotation"><Pencil size={16} /></button> : <span className="read-only-label">View only</span>}</div> }),
  ];
}

function QuotationForm({ initialQuotation, eligibleLeads, onCancel, onSave }) {
  const initialLeadId = initialQuotation?.leadId || eligibleLeads.find((lead) => lead.company === initialQuotation?.account)?.id || "";
  const leadOptions = initialQuotation && !eligibleLeads.some((lead) => lead.id === initialLeadId)
    ? [{ id: initialLeadId, name: initialQuotation.customerName, company: initialQuotation.account }, ...eligibleLeads]
    : eligibleLeads;
  const hasStoredLines = Boolean((Array.isArray(initialQuotation?.charges) && initialQuotation.charges.length) || (Array.isArray(initialQuotation?.items) && initialQuotation.items.length));
  const storedCharges = getEditableCharges(initialQuotation);
  const monthlyRentIndex = hasStoredLines ? Math.max(0, storedCharges.findIndex(isMonthlyRentLine)) : -1;
  const storedMonthlyRentLine = monthlyRentIndex >= 0 ? storedCharges[monthlyRentIndex] : null;
  const storedMonthlyRent = storedMonthlyRentLine?.amount || initialQuotation?.monthlyRent || "0";
  const storedMonthlyRentDescription = storedMonthlyRentLine?.description || initialQuotation?.monthlyRentDescription || "Monthly rent";
  const storedExtraCharges = monthlyRentIndex >= 0 ? storedCharges.filter((_, index) => index !== monthlyRentIndex) : storedCharges;
  const initialCharges = hasStoredLines && storedExtraCharges.length ? storedExtraCharges : [{ description: "", amount: "0" }];
  const defaultNetTotal = numericString(initialQuotation?.amount, numericString(amountValue(storedMonthlyRent) + chargesTotal(initialCharges), "0"));
  const formApi = useForm({ resolver: zodResolver(quotationSchema), defaultValues: { leadId: initialLeadId, date: initialQuotation?.date || "2026-10-05", monthlyRentDescription: storedMonthlyRentDescription, monthlyRent: numericString(storedMonthlyRent, "0"), itemDescription: initialCharges[0]?.description || "", amount: numericString(amountValue(storedMonthlyRent) + chargesTotal(initialCharges), "0"), netTotal: sanitizeNumericInput(defaultNetTotal, true) || "0", taxEnabled: Boolean(initialQuotation?.whtEnabled ?? initialQuotation?.taxEnabled), taxRate: numericString(initialQuotation?.whtRate ?? initialQuotation?.taxRate, "10"), salesTaxEnabled: Boolean(initialQuotation?.salesTaxEnabled), salesTaxRate: numericString(initialQuotation?.salesTaxRate, "0") }, mode: "onBlur" });
  const { register, handleSubmit, formState, setValue, setError, watch } = formApi;
  const monthlyRent = amountValue(watch("monthlyRent"));
  const [charges, setCharges] = useState(initialCharges);
  const netTotalEditedRef = useRef(Boolean(initialQuotation));
  const netTotalField = register("netTotal");
  const updateCharges = (nextCharges) => { setCharges(nextCharges); setValue("itemDescription", nextCharges[0]?.description || "", { shouldDirty: true }); };
  const error = (field) => formState.errors[field]?.message;
  const activeCharges = charges.filter((charge) => charge.description.trim());
  const subtotal = monthlyRent + chargesTotal(activeCharges);
  const totals = calculateInvoiceTotals({ subtotal, whtEnabled: watch("taxEnabled"), whtRate: watch("taxRate"), salesTaxEnabled: watch("salesTaxEnabled"), salesTaxRate: watch("salesTaxRate") });
  useEffect(() => { setValue("amount", String(subtotal), { shouldDirty: false }); }, [setValue, subtotal]);
  useEffect(() => { if (!netTotalEditedRef.current) setValue("netTotal", String(Math.round(totals.total)), { shouldDirty: false }); }, [setValue, totals.total]);
  const save = async (values) => { const normalizedCharges = activeCharges.map((charge) => ({ description: charge.description.trim(), amount: String(parseAmount(charge.amount)) })); const monthlyRentCharge = { description: values.monthlyRentDescription.trim(), amount: String(monthlyRent) }; const quotationLines = [monthlyRentCharge, ...normalizedCharges]; return onSave({ ...values, monthlyRentDescription: monthlyRentCharge.description, monthlyRent: monthlyRentCharge.amount, subtotal: String(totals.subtotal), taxAmount: String(totals.whtAmount), taxRate: values.taxEnabled ? String(totals.whtRate) : "0", whtEnabled: Boolean(values.taxEnabled), whtRate: values.taxEnabled ? String(totals.whtRate) : "0", whtAmount: String(totals.whtAmount), salesTaxEnabled: Boolean(values.salesTaxEnabled), salesTaxRate: values.salesTaxEnabled ? String(totals.salesTaxRate) : "0", salesTaxAmount: String(totals.salesTaxAmount), taxLabel: "WHT TAX", amount: String(Math.round(amountValue(values.netTotal))), itemDescription: monthlyRentCharge.description, charges: quotationLines, items: quotationLines.map((charge) => ({ description: charge.description, price: charge.amount, quantity: 1 })) }); };
  return <div className="dialog-content quotation-form lead-create-form"><div className="card-heading"><div><h2>{initialQuotation ? "Edit quotation" : "Create quotation"}</h2><p className="muted-copy">Sales Tax is included in the total; WHT is withheld from the subtotal when enabled.</p></div></div><form className="inline-form-grid" onSubmit={handleSubmit(save)}><div className="quotation-form-section-heading"><h3>Recipient</h3></div><SelectField className="quotation-to-select" label="To" aria-label="To" value={watch("leadId")} hint={error("leadId")} disabled={!leadOptions.length} onChange={(event) => setValue("leadId", event.target.value, { shouldDirty: true, shouldValidate: true })}><option value="">{leadOptions.length ? "Select a lead" : "No eligible leads"}</option>{leadOptions.map((lead) => <option value={lead.id} key={lead.id}>{lead.company} - {lead.name}</option>)}</SelectField><DatePickerField label="Date" value={watch("date")} hint={error("date")} onChange={(value) => setValue("date", value, { shouldDirty: true, shouldValidate: true })} /><input type="hidden" {...register("date")} /><div className="quotation-form-section-heading"><h3>Monthly rent</h3></div><div className="quotation-monthly-rent-fields"><label className="settings-label">Description<Input className={error("monthlyRentDescription") ? "has-error" : ""} {...register("monthlyRentDescription")} placeholder="Monthly workspace rent" />{error("monthlyRentDescription") && <span className="lead-form-error">{error("monthlyRentDescription")}</span>}</label><label className="settings-label">Amount (PKR)<Input className={error("monthlyRent") ? "has-error" : ""} {...numericField(register, "monthlyRent")} placeholder="0" />{error("monthlyRent") && <span className="lead-form-error">{error("monthlyRent")}</span>}</label></div><input type="hidden" {...register("itemDescription")} /><input type="hidden" {...register("amount")} /><ChargeEditor charges={charges} onChange={updateCharges} title="Extra charges" compact />{error("itemDescription") && <span className="lead-form-error charge-editor-error">{error("itemDescription")}</span>}{error("amount") && <span className="lead-form-error charge-editor-error">{error("amount")}</span>}<div className="quotation-form-section-heading"><h3>Taxation</h3></div><div className="quotation-tax-options"><div className="quotation-tax-option"><label className="quotation-tax-toggle"><input type="checkbox" {...register("salesTaxEnabled")} /><span>Include Sales Tax</span></label><label className="settings-label">Sales Tax rate (%)<Input className={error("salesTaxRate") ? "has-error" : ""} disabled={!watch("salesTaxEnabled")} {...numericField(register, "salesTaxRate")} placeholder="0" />{error("salesTaxRate") && <span className="lead-form-error">{error("salesTaxRate")}</span>}</label></div><div className="quotation-tax-option"><label className="quotation-tax-toggle"><input type="checkbox" {...register("taxEnabled")} /><span>Include WHT</span></label><label className="settings-label">WHT rate (%)<Input className={error("taxRate") ? "has-error" : ""} disabled={!watch("taxEnabled")} {...numericField(register, "taxRate")} placeholder="10" />{error("taxRate") && <span className="lead-form-error">{error("taxRate")}</span>}</label></div></div><div className="quotation-form-section-heading"><h3>Totals</h3></div><label className="settings-label">Net total<Input {...netTotalField} inputMode="numeric" onChange={(event) => { event.target.value = sanitizeNumericInput(event.target.value, true); netTotalEditedRef.current = true; netTotalField.onChange(event); }} placeholder="0" /></label><div className="dialog-actions"><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button><Button type="submit" loading={formState.isSubmitting} disabled={!leadOptions.length}><ReceiptText size={15} /> {initialQuotation ? "Save changes" : "Create quotation"}</Button></div></form></div>;
}

async function renderQuotationPdf() {
  const invoiceElement = document.getElementById("printable-invoice");
  if (!invoiceElement) throw new Error("The quotation preview is not ready.");
  const previewSheet = invoiceElement.closest<HTMLElement>(".invoice-preview-sheet");
  const previewFrame = invoiceElement.closest<HTMLElement>(".invoice-preview-frame");
  const originalSheetTransform = previewSheet?.style.transform || "";
  const originalFrameWidth = previewFrame?.style.width || "";
  const originalFrameHeight = previewFrame?.style.height || "";
  const originalFrameOverflow = previewFrame?.style.overflow || "";
  invoiceElement.classList.add("pdf-exporting");
  try {
    if (previewSheet) previewSheet.style.transform = "none";
    if (previewFrame) {
      previewFrame.style.width = "210mm";
      previewFrame.style.height = "auto";
      previewFrame.style.overflow = "visible";
    }
    if (document.fonts?.ready) await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const canvas = await html2canvas(invoiceElement, {
      backgroundColor: "#ffffff",
      scale: 2,
      useCORS: true,
      logging: false,
      width: Math.ceil(invoiceElement.scrollWidth),
      height: Math.ceil(invoiceElement.scrollHeight),
      windowWidth: 1200,
      windowHeight: 1200,
    });
    const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const imageRatio = Math.min(pageWidth / canvas.width, pageHeight / canvas.height);
    const imageWidth = canvas.width * imageRatio;
    const imageHeight = canvas.height * imageRatio;
    pdf.addImage(canvas.toDataURL("image/png"), "PNG", (pageWidth - imageWidth) / 2, 0, imageWidth, imageHeight);
    return pdf;
  } finally {
    if (previewSheet) previewSheet.style.transform = originalSheetTransform;
    if (previewFrame) {
      previewFrame.style.width = originalFrameWidth;
      previewFrame.style.height = originalFrameHeight;
      previewFrame.style.overflow = originalFrameOverflow;
    }
    invoiceElement.classList.remove("pdf-exporting");
  }
}

export default function QuotationsPage() {
  const { showToast } = useToast();
  const canView = useHasPermission("quotations.read");
  const canWrite = useHasPermission("quotations.write");
  const queryClient = useQueryClient();
  const leadsQuery = useQuery({ queryKey: queryKeys.leads.all, queryFn: fetchLeadsSnapshot, enabled: canView });
  const quotationsQuery = useQuery({ queryKey: queryKeys.quotations.all, queryFn: fetchQuotationsSnapshot, enabled: canView });
  const [quotations, setQuotations] = useState([]);
  const [allLeads, setAllLeads] = useState([]);
  const [eligibleLeads, setEligibleLeads] = useState([]);
  const [selected, setSelected] = useState(null);
  const [sendTarget, setSendTarget] = useState(null);
  const [editing, setEditing] = useState(null);
  const [creating, setCreating] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  const [sendingChannel, setSendingChannel] = useState<"whatsapp" | "email" | null>(null);
  const [loadError, setLoadError] = useState("");
  useEffect(() => {
    const viewport = document.querySelector<HTMLElement>(".invoice-preview-dialog .invoice-detail-only");
    if (!viewport) return undefined;
    const fitPreview = () => {
      const { width, height } = viewport.getBoundingClientRect();
      if (!width || !height) return;
      const widthZoom = (width * 1.02) / 794;
      const heightZoom = height / 1123;
      const fitZoom = Math.min(1, Math.max(0.25, Number(Math.min(widthZoom, heightZoom).toFixed(2))));
      const heightScale = Math.max(1, Number((heightZoom / fitZoom).toFixed(3)));
      const frame = viewport.querySelector<HTMLElement>(".invoice-preview-frame");
      const sheet = viewport.querySelector<HTMLElement>(".invoice-preview-sheet");
      if (frame) {
        frame.style.width = `${794 * fitZoom}px`;
        frame.style.height = `${1123 * fitZoom * heightScale}px`;
      }
      if (sheet) sheet.style.transform = `scale(${fitZoom}) scaleY(${heightScale})`;
    };
    const observer = new ResizeObserver(fitPreview);
    observer.observe(viewport);
    fitPreview();
    return () => observer.disconnect();
  }, [selected?.quotation]);
  useEffect(() => {
    if (!canView) {
      setQuotations([]);
      setEligibleLeads([]);
      return;
    }
    if (!quotationsQuery.data) return;
    setQuotations(quotationsQuery.data.quotations);
    setLoadError(quotationsQuery.data.errorMessage);
    if (quotationsQuery.data.errorMessage) {
      showToast({ variant: "error", title: "Quotations could not be refreshed", message: quotationsQuery.data.errorMessage });
    }
  }, [canView, quotationsQuery.data, showToast]);
  useEffect(() => {
    if (!leadsQuery.data) return;
    const leads = leadsQuery.data.leads;
    setAllLeads(leads);
    setEligibleLeads(getEligibleLeads(leads));
    if (leadsQuery.data.errorMessage) {
      showToast({ variant: "error", title: "Quotation leads could not be refreshed", message: leadsQuery.data.errorMessage });
    }
  }, [leadsQuery.data, showToast]);
  const updateQuotationCache = (next: any[]) => {
    setQuotations(next);
    queryClient.setQueryData<QuotationsQuerySnapshot>(queryKeys.quotations.all, (current) => ({
      ...(current || { quotations: [], dataSource: "supabase", errorMessage: "" }),
      quotations: next,
      dataSource: "supabase",
      errorMessage: "",
    }));
  };
  const saveQuotation = async (form) => {
    if (!canWrite) { showToast({ variant: "error", title: "View-only access", message: "Your account cannot create or edit quotations." }); return; }
    const lead = eligibleLeads.find((item) => item.id === form.leadId) || (editing ? allLeads.find((item) => item.id === form.leadId || item.id === editing.leadId) : null);
    if (!lead) { showToast({ variant: "error", title: "Quotation was not saved", message: "Choose a lead who requested a quotation." }); return; }
    const wasEditing = Boolean(editing);
    const quotationInput = { ...form, id: editing?.id, leadId: lead.id, account: lead.company || "Company", customerName: lead.name, customerPhone: lead.phone || "", customerEmail: lead.email || "", quotation: editing?.quotation, status: editing?.status || "Draft", validUntil: editing?.validUntil };
    try {
      if (!isSupabaseLeadsEnabled()) throw new Error("Supabase is required to save quotation records.");
      const savedQuotation = wasEditing && editing?.id
        ? await updateSupabaseQuotation(editing.id, quotationInput)
        : await createSupabaseQuotation(quotationInput);
      const next = wasEditing
        ? quotations.map((item) => item.id === savedQuotation.id ? savedQuotation : item)
        : [savedQuotation, ...quotations];
      updateQuotationCache(next);
      setCreating(false); setEditing(null); setSelected(savedQuotation);
      showToast({ variant: "success", title: wasEditing ? "Quotation updated" : "Quotation created", message: wasEditing ? `${savedQuotation.quotation} was updated successfully.` : `${savedQuotation.quotation} was created successfully.` });
    } catch (error) {
      showToast({ variant: "error", title: "Quotation was not saved", message: error?.message || "Quotation could not be saved." });
    }
  };
  const sendQuotation = async (channel) => {
    const quotationToSend = sendTarget || selected;
    if (!quotationToSend || sendingChannel) return;
    const currentLeads = allLeads.length ? allLeads : eligibleLeads;
    const selectedLead = currentLeads.find((lead) => lead.id === quotationToSend.leadId || (lead.company === quotationToSend.account && (!quotationToSend.customerName || lead.name === quotationToSend.customerName)));
    const recipientEmail = selectedLead?.email || quotationToSend.customerEmail || "";
    const recipientPhone = whatsappPhone(selectedLead?.phone || quotationToSend.customerPhone);
    if (channel === "email" && !recipientEmail) {
      showToast({ variant: "error", title: "Quotation was not sent", message: "This lead does not have an email address saved." });
      return;
    }
    if (channel === "whatsapp" && !recipientPhone) {
      showToast({ variant: "error", title: "WhatsApp was not opened", message: "This lead does not have a phone number saved." });
      return;
    }
    setSendingChannel(channel);
    const filename = `${quotationToSend.quotation}.pdf`;
    const message = `Hello ${quotationToSend.customerName || quotationToSend.account}, please find your quotation from The Cubicle attached.`;
    try {
      const pdf = await renderQuotationPdf();
      const blob = pdf.output("blob");
      if (!canWrite || !isSupabaseLeadsEnabled() || !quotationToSend.id) throw new Error("This quotation is not ready to use yet. Refresh the register and try again.");
      const sentQuotation = await updateSupabaseQuotationStatus(quotationToSend.id, "Sent");

      if (channel === "email") {
        const { data: sessionData } = await getSupabaseBrowserClient().auth.getSession();
        const token = sessionData.session?.access_token;
        if (!token) throw new Error("Your session has expired. Sign in again before sending a quotation.");
        const response = await fetch(`/api/quotations/${encodeURIComponent(quotationToSend.id)}/send`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ attachment: { filename, content: pdfToBase64(pdf) }, template: quotationEmailTemplate() }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "The quotation email could not be delivered.");
        await queryClient.invalidateQueries({ queryKey: queryKeys.leads.all });
        showToast({ variant: "success", title: "Quotation sent", message: `${quotationToSend.quotation} was delivered to ${result.delivery?.recipientEmail || recipientEmail} with a PDF attachment.` });
      } else {
        downloadBlob(blob, filename);
      }

      updateQuotationCache(quotations.map((quotation) => quotation.id === quotationToSend.id ? sentQuotation : quotation));
      const journeyLeads = currentLeads;
      if (selectedLead && Array.isArray(journeyLeads)) {
        const nextLeads = journeyLeads.map((lead) => {
          if (lead.id !== selectedLead.id) return lead;
          const existingJourney = mergeLeadJourneyEntries(
            lead.journey,
            selectedLead.journey,
          );
          return addQuotationJourneyEntry(
            transitionLead({ ...lead, journey: existingJourney }, { type: "quotation-sent" }),
            sentQuotation,
            "Quotation sent",
          );
        });
        queryClient.setQueryData(queryKeys.leads.all, (current: any) => ({ ...(current || { dataSource: "supabase", errorMessage: "" }), leads: nextLeads, errorMessage: "" }));
        setEligibleLeads(getEligibleLeads(nextLeads));
        const persistedLead = nextLeads.find((lead) => lead.id === selectedLead.id);
        const journeyEntry = persistedLead?.journey?.find((entry) => entry.entryType === "quotation" && entry.quotationNumber === sentQuotation.quotation && entry.outcome === "Quotation sent");
        if (selectedLead.backend === "supabase" && journeyEntry?.entryType === "quotation") {
          try {
            await updateSupabaseLead(selectedLead.id, { journeyEntry }, "lead.journey.update");
          } catch {
            showToast({ variant: "error", title: "Journey was not updated", message: "The quotation was sent, but its journey entry could not be saved." });
          }
        }
      }
      if (channel === "whatsapp") {
        window.open(`https://wa.me/${recipientPhone}?text=${encodeURIComponent(message)}`, "_blank", "noopener,noreferrer");
        showToast({ variant: "success", title: "WhatsApp opened", message: `${filename} was downloaded. Attach it to the chat before sending.` });
      }
      setSendOpen(false);
      setSendTarget(null);
      setSelected(null);
    } catch (error) {
      showToast({ variant: "error", title: channel === "email" ? "Quotation was not sent" : "Quotation was not prepared", message: error?.message || "The quotation could not be prepared. Please try again." });
    } finally {
      setSendingChannel(null);
    }
  };
  const openQuotationSend = () => {
    if (!selected) return;
    setSendTarget(selected);
    setSelected(null);
    setSendOpen(true);
  };
  const printQuotation = () => {
    window.addEventListener("afterprint", () => setSelected(null), { once: true });
    window.print();
  };
  const closeForm = () => { setCreating(false); setEditing(null); };
  if (!canView) return <motion.div className="module-content" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}><div className="module-header"><div><h1>Quotations</h1><p className="muted-copy">Quotation records are restricted for this account.</p></div><span className="read-only-label">No view access</span></div><div className="table-empty-state">Ask an owner or administrator to grant Quotations — View access.</div></motion.div>;
  return <motion.div className="module-content" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}><div className="module-header"><div><h1>Quotations</h1><p className="muted-copy">Prepare and share workspace quotations using the invoice template.</p>{loadError ? <p className="lead-form-error">{loadError}</p> : null}</div>{canWrite ? <Button className="quotation-create-button" onClick={() => setCreating(true)}><PlusCircle size={16} /> Create quotation</Button> : <span className="read-only-label">View only — print and send enabled</span>}</div><section className="stat-grid finance-stat-grid module-stats quotation-kpi-grid"><KpiCard icon={<FileText size={18} />} label="Total quotations" value={quotations.length} detail={isSupabaseLeadsEnabled() ? "Live data" : "Created in this session"} /></section><DataTable title="Quotation register" subtitle="Select a quotation to preview, print, or send it." columns={createQuotationColumns(setSelected, setEditing, canWrite)} data={quotations} onRowClick={setSelected} emptyMessage="No quotations created yet." emptyState={<IllosEmailEmptyState className="table-empty-illos" />} /><Dialog open={creating && canWrite || Boolean(editing) && canWrite} onClose={closeForm} ariaLabel={editing ? "Edit quotation" : "Create quotation"}><QuotationForm initialQuotation={editing} eligibleLeads={eligibleLeads} onCancel={closeForm} onSave={saveQuotation} /></Dialog><Dialog open={Boolean(selected)} onClose={() => { setSendTarget(null); setSelected(null); }} ariaLabel="Quotation preview" className="invoice-preview-dialog">{selected ? <div className="dialog-content invoice-detail-only"><div className="invoice-preview-frame"><div className="invoice-preview-sheet"><DynamicInvoiceTemplate invoice={invoiceFromRecord({ ...selected, invoice: selected.quotation, issueDate: selected.date })} documentTitle="QUOTATION" /></div></div><div className="dialog-actions invoice-preview-actions quotation-preview-actions"><Button className="quotation-preview-cancel" variant="ghost" aria-label="Close quotation" title="Close quotation" onClick={() => { setSendOpen(false); setSendTarget(null); setSelected(null); }}><X size={16} /></Button><Button className="quotation-preview-print" aria-label="Print quotation" title="Print quotation" onClick={printQuotation}><Printer size={16} /></Button><Button className="quotation-preview-send" aria-label="Send quotation" title="Send quotation" onClick={openQuotationSend}><Send size={16} /></Button></div></div> : null}</Dialog>{sendTarget ? <div className="quotation-export-staging" aria-hidden="true"><div className="invoice-preview-frame"><div className="invoice-preview-sheet"><DynamicInvoiceTemplate invoice={invoiceFromRecord({ ...sendTarget, invoice: sendTarget.quotation, issueDate: sendTarget.date })} documentTitle="QUOTATION" /></div></div></div> : null}<Dialog open={sendOpen} onClose={() => { setSendOpen(false); setSendTarget(null); }} ariaLabel="Send quotation"><div className="dialog-content quotation-send-dialog inline-form-card"><div className="card-heading"><div><h2>Send quotation</h2><p className="muted-copy">Choose how you want to share this quotation.</p></div></div><div className="quotation-send-options"><button type="button" className="quotation-send-option" onClick={() => sendQuotation("whatsapp")} disabled={Boolean(sendingChannel)}>{sendingChannel === "whatsapp" ? <LoaderCircle size={18} className="sign-in-spinner" /> : <MessageCircle size={18} />}<span><strong>WhatsApp</strong><small>Open the chat with a pre-filled message.</small></span></button><button type="button" className="quotation-send-option" onClick={() => sendQuotation("email")} disabled={Boolean(sendingChannel)}>{sendingChannel === "email" ? <LoaderCircle size={18} className="sign-in-spinner" /> : <Mail size={18} />}<span><strong>Email</strong><small>Open an email with a pre-filled message.</small></span></button></div><div className="dialog-actions quotation-send-actions"><Button variant="ghost" onClick={() => { setSendOpen(false); setSendTarget(null); }} disabled={Boolean(sendingChannel)}>Cancel</Button></div></div></Dialog></motion.div>;
}
