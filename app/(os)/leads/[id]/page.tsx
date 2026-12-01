"use client";

import { Fragment, use, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUpRight, BadgeCheck, X } from "lucide-react";
import { motion } from "motion/react";

import { AppSkeleton } from "@/components/ui/skeleton";
import { Dialog } from "@/components/ui/dialog";
import DynamicInvoiceTemplate, { invoiceFromRecord } from "@/components/invoices/invoice-template";
import { LeadFollowUpForm, LeadJourneyRecordingPlayer } from "@/components/os/lead-journey";
import { mergeLeadJourneyEntries, normalizeLeadJourney } from "@/lib/lead-journey";
import { normalizeLeadStage, transitionLead } from "@/lib/lead-stages";
import { useToast } from "@/components/ui/toast-provider";
import { DetailPageHeader } from "@/components/ui/detail-page-header";
import { queryKeys } from "@/lib/query-keys";
import { fetchLeadsSnapshot, type LeadsQuerySnapshot } from "@/lib/lead-query";
import { fetchQuotationsSnapshot } from "@/lib/quotation-query";
import { isSupabaseLeadsEnabled } from "@/lib/supabase/client";
import { updateSupabaseLead } from "@/lib/supabase/leads";
import { useHasPermission } from "@/lib/access-control";
import { scheduleLeadVisit } from "@/lib/visit-scheduling";
import { uploadSupabaseLeadRecording } from "@/lib/supabase/lead-recordings";

const leadJourneyCss = [
  ".lead-journey-flow{position:relative;z-index:1;width:100%;max-width:980px;margin:clamp(42px,6vw,76px) 0 84px;padding:10px 0 36px}",
  ".lead-journey-flow-row{display:grid;grid-template-columns:minmax(0,1fr) clamp(32px,4vw,70px) minmax(0,1fr) clamp(32px,4vw,70px) minmax(0,1fr);align-items:center;width:100%}",
  ".lead-journey-flow-row.is-reverse{direction:rtl}",
  ".lead-journey-flow-row.is-reverse > *{direction:ltr}",
  ".lead-journey-flow-item{display:contents}",
  ".lead-journey-flow-step{position:relative;z-index:1;display:block;align-self:start;justify-self:stretch;width:100%;min-width:0;cursor:pointer;outline:none}",
  ".lead-journey-flow-card{position:relative;min-height:142px;padding:19px 18px 17px 54px;border:0;border-radius:22px;background:var(--surface);box-shadow:0 14px 32px color-mix(in srgb,var(--ink) 8%,transparent);transition:transform 1.25s cubic-bezier(.16,1,.3,1),box-shadow 1.25s ease,background 1.25s ease}",
  ".lead-journey-flow-step.is-accent .lead-journey-flow-card,.lead-journey-flow-step.is-converted .lead-journey-flow-card{background:var(--surface)}",
  ".lead-journey-flow-step:hover .lead-journey-flow-card,.lead-journey-flow-step:focus-visible .lead-journey-flow-card{transform:translateY(-4px);box-shadow:0 20px 38px color-mix(in srgb,var(--ink) 12%,transparent);outline:none}",
  ".lead-journey-flow-time-pill{position:absolute;z-index:2;top:16px;bottom:16px;left:15px;display:flex;align-items:center;justify-content:center;width:29px;border-radius:15px;color:#fff;background:#087a54;font-size:12px;font-weight:800;letter-spacing:.03em;line-height:1.1;writing-mode:vertical-rl;transform:rotate(180deg)}",
  ".lead-journey-flow-card-heading{display:flex;align-items:center;gap:8px;min-width:0}",
  ".lead-journey-flow-index{color:var(--muted);font-size:11px;font-weight:800}",
  ".lead-journey-flow-card h2{min-width:0;margin:0;overflow:hidden;color:var(--ink);font-size:clamp(17px,2vw,23px);font-weight:850;letter-spacing:-.045em;text-overflow:ellipsis;white-space:nowrap}",
  ".lead-journey-flow-card-date{display:block;margin:3px 0 0;color:var(--ink);font-size:15px;font-weight:700;line-height:1.35}",
  ".lead-journey-flow-card p{max-width:270px;margin:16px 0 0;color:var(--ink);font-size:11px;line-height:1.5}",
  ".lead-journey-converted-card{display:inline-flex;align-items:center;gap:7px;margin-top:15px;color:#087a54;font-size:11px;font-weight:800}",
  ".lead-journey-resource-link{display:inline-flex;align-items:center;gap:6px;margin-top:15px;padding:8px 11px;border:0;border-radius:11px;color:var(--brand);background:var(--brand-soft);font:inherit;font-size:10px;font-weight:800;text-decoration:none;cursor:pointer;transition:background .9s ease,transform .9s cubic-bezier(.16,1,.3,1)}",
  ".lead-journey-resource-link:hover{background:var(--brand-soft);transform:translateY(-2px)}",
  ".lead-journey-flow-inline-connector{position:relative;display:flex;align-items:center;height:34px;color:var(--brand);pointer-events:none;direction:ltr}",
  ".lead-journey-flow-inline-connector span{position:absolute;left:0;right:0;top:50%;height:1.5px;background:repeating-linear-gradient(90deg,color-mix(in srgb,var(--brand) 82%,var(--muted)) 0 5px,transparent 5px 10px)}",
  ".lead-journey-flow-inline-connector svg{position:relative;z-index:1;padding:0 2px;color:var(--brand);background:var(--background)}",
  ".lead-journey-flow-inline-connector.is-forward,.lead-journey-flow-inline-connector.is-reverse{justify-content:center}",
  ".lead-journey-flow-inline-connector.is-danger,.lead-journey-flow-wrap.is-danger{color:#ef476f}",
  ".lead-journey-flow-inline-connector.is-success,.lead-journey-flow-wrap.is-success{color:#00a86b}",
  ".lead-journey-flow-inline-connector.is-danger svg,.lead-journey-flow-wrap.is-danger svg{color:#ef476f}",
  ".lead-journey-flow-inline-connector.is-success svg,.lead-journey-flow-wrap.is-success svg{color:#00a86b}",
  ".lead-journey-flow-inline-connector.is-danger span{background:repeating-linear-gradient(90deg,#ef476f 0 5px,transparent 5px 10px)}",
  ".lead-journey-flow-inline-connector.is-success span{background:repeating-linear-gradient(90deg,#00a86b 0 5px,transparent 5px 10px)}",
  ".lead-journey-flow-wrap.is-danger span{background:repeating-linear-gradient(180deg,#ef476f 0 5px,transparent 5px 10px)}",
  ".lead-journey-flow-wrap.is-success span{background:repeating-linear-gradient(180deg,#00a86b 0 5px,transparent 5px 10px)}",
  ".lead-journey-flow-wrap{position:relative;height:clamp(56px,6vw,82px);margin:0;color:var(--brand);pointer-events:none}",
  ".lead-journey-flow-wrap span{position:absolute;top:0;width:1.5px;height:100%;background:repeating-linear-gradient(180deg,color-mix(in srgb,var(--brand) 82%,var(--muted)) 0 5px,transparent 5px 10px)}",
  ".lead-journey-flow-wrap.is-to-reverse span{right:0}",
  ".lead-journey-flow-wrap.is-to-forward span{left:0}",
  ".lead-journey-flow-wrap svg{position:absolute;z-index:1;bottom:-8px;padding:0 2px;color:var(--brand);background:var(--background)}",
  ".lead-journey-flow-wrap.is-to-reverse svg{right:-8px}",
  ".lead-journey-flow-wrap.is-to-forward svg{left:-8px}",
  ".lead-journey-flow-time-pill.journey-stage-neutral{background:#5b5cf6}",
  ".lead-journey-flow-time-pill.journey-stage-success{background:#00a86b}",
  ".lead-journey-flow-time-pill.journey-stage-accent{background:#ff9f1c}",
  ".lead-journey-flow-time-pill.journey-stage-danger{background:#ef476f}",
  "@media (max-width:760px){.lead-journey-flow{margin:30px 0 54px;padding:8px 0 12px}.lead-journey-flow-row{display:flex;flex-direction:column;align-items:stretch;width:100%;direction:ltr!important}.lead-journey-flow-row.is-reverse > *{direction:ltr}.lead-journey-flow-step{width:100%;max-width:none}.lead-journey-flow-card{min-height:0;padding:20px 18px 18px 55px;border-radius:22px}.lead-journey-flow-time-pill{left:13px;width:28px;top:13px;bottom:13px}.lead-journey-flow-card h2{font-size:20px}.lead-journey-flow-card p{font-size:11px}.lead-journey-flow-inline-connector{width:100%;height:46px;justify-content:center!important}.lead-journey-flow-inline-connector span{left:50%;right:auto;top:0;width:1.5px;height:100%;background:repeating-linear-gradient(180deg,color-mix(in srgb,var(--brand) 82%,var(--muted)) 0 5px,transparent 5px 10px)}.lead-journey-flow-inline-connector svg{position:absolute;left:calc(50% - 8px);top:calc(100% - 8px);transform:rotate(90deg)}.lead-journey-flow-wrap{height:46px}.lead-journey-flow-wrap span,.lead-journey-flow-wrap.is-to-reverse span,.lead-journey-flow-wrap.is-to-forward span{left:50%;right:auto;width:1.5px;height:100%;background:repeating-linear-gradient(180deg,color-mix(in srgb,var(--brand) 82%,var(--muted)) 0 5px,transparent 5px 10px)}.lead-journey-flow-wrap svg,.lead-journey-flow-wrap.is-to-reverse svg,.lead-journey-flow-wrap.is-to-forward svg{left:calc(50% - 8px);right:auto;bottom:-8px;transform:rotate(90deg)}}",
  "@media (prefers-reduced-motion:reduce){.lead-journey-flow-card,.lead-journey-resource-link{transition:none}.lead-journey-flow-connector svg{filter:none}}"
].join("\n");

function formatJourneyDate(date, time) {
  if (!date) return "—";
  const parsed = new Date(`${date}T${time || "00:00"}:00`);
  if (Number.isNaN(parsed.getTime())) return `${date}${time ? ` · ${time}` : ""}`;
  return parsed.toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });
}

function journeyEntryChannel(entry) {
  return entry.entryType === "visit" ? "In-person" : entry.communicationChannel || entry.communicationMode || "—";
}

function journeyEntryValue(entry, value, fallback = "—") {
  return entry.entryType === "follow-up" ? "—" : value || fallback;
}

function journeyStage(entry) {
  if (entry.entryType === "lead-added") return "Lead Added";
  if (entry.entryType === "stage-change") return entry.stage || entry.outcome || "Stage Updated";
  const outcome = String(entry.outcome || "").toLowerCase();
  const purpose = String(entry.purpose || "").toLowerCase();
  if (entry.entryType === "visit" && (outcome.includes("cancel") || purpose.includes("cancel"))) return "Visit Cancelled";
  if (entry.entryType === "visit" && outcome.includes("complete")) return "Visited";
  if (entry.entryType === "visit" && outcome.includes("follow-up scheduled")) return "Visited";
  if (entry.entryType === "visit") return "Visit Scheduled";
  if (entry.entryType === "follow-up" && outcome.includes("not interested")) return "Lead Lost";
  if (entry.entryType === "follow-up" && outcome.includes("schedule a visit")) return "Visit Scheduled";
  if (entry.entryType === "follow-up" && outcome.includes("requested quotation")) return "Quotation Required";
  if (entry.entryType === "follow-up" && outcome.includes("quotation approved")) return "Quotation Approved";
  if (entry.entryType === "follow-up" && outcome.includes("quotation sent")) return "Quotation Sent";
  if (entry.entryType === "follow-up" && outcome.includes("proposal")) return "Proposal Sent";
  if (entry.entryType === "follow-up" && outcome.includes("invoice")) return "Invoice Sent";
  if (entry.entryType === "follow-up") return "Followed Up";
  if (entry.entryType === "quotation" && outcome.includes("approved")) return "Quotation Approved";
  if (entry.entryType === "quotation" && outcome.includes("requested")) return "Quotation Required";
  if (entry.entryType === "quotation") return "Quotation Sent";
  return "Interaction Logged";
}

function journeyStageTone(stage) {
  const normalized = String(stage || "").toLowerCase();
  if (normalized.includes("converted") || normalized.includes("approved")) return "success";
  if (normalized.includes("cancel") || normalized.includes("not interested") || normalized.includes("lost")) return "danger";
  if (normalized.includes("follow") || normalized.includes("quote") || normalized.includes("visit") || normalized.includes("quotation") || normalized.includes("proposal") || normalized.includes("invoice")) return "accent";
  return "neutral";
}

function journeyConnectorTone(entry) {
  if (!entry) return "";
  const stage = String(entry.journeyStage || journeyStage(entry)).toLowerCase();
  const outcome = String(entry.outcome || "").toLowerCase();
  if (stage.includes("converted") || stage.includes("approved") || outcome.includes("converted")) return "success";
  if (stage.includes("lost") || stage.includes("not interested") || outcome.includes("not interested")) return "danger";
  return "";
}

function journeyTimestamp(entry) {
  const date = String(entry.occurredDate || "");
  const time = String(entry.occurredTime || "00:00");
  const parsed = new Date(`${date}T${time}:00`);
  return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
}

function leadCreatedParts(value) {
  const parsed = new Date(value || "");
  if (Number.isNaN(parsed.getTime())) return { occurredDate: "", occurredTime: "" };
  const pad = (part) => String(part).padStart(2, "0");
  return {
    occurredDate: `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`,
    occurredTime: `${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`
  };
}

function getJourneySteps(lead) {
  const leadCreated = leadCreatedParts(lead.createdAt);
  const hasLeadAdded = lead.journey.some((entry) => entry.entryType === "lead-added");
  const entries = hasLeadAdded ? [...lead.journey] : [{
    id: `lead-added-${lead.id}`,
    entryType: "lead-added",
    visitorIdentity: lead.name,
    occurredDate: leadCreated.occurredDate,
    occurredTime: leadCreated.occurredTime,
    source: lead.source || "—",
    company: lead.company || "—",
    email: lead.email || "—",
    assignedTo: lead.assignedTo || "—"
  }, ...lead.journey];
  return entries
    .map((entry, index) => ({ ...entry, journeyStage: journeyStage(entry), journeyOrder: index }))
    .sort((left, right) => {
      if (left.entryType === "lead-added" && right.entryType !== "lead-added") return -1;
      if (right.entryType === "lead-added" && left.entryType !== "lead-added") return 1;
      return journeyTimestamp(left) - journeyTimestamp(right) || left.journeyOrder - right.journeyOrder;
    });
}

function cancellationDetail(entry) {
  if (entry.cancellationDetails) return entry.cancellationDetails;
  return entry.conversationSummary || entry.notes || "—";
}

function cancellationReason(entry) {
  if (entry.cancellationReason) return entry.cancellationReason;
  const summary = String(entry.conversationSummary || entry.notes || "");
  return summary.replace(/^Visit cancelled:\s*/i, "").split(" — ")[0] || "—";
}

function JourneyEntryDetails({ entry, onClose }) {
  const stage = entry.journeyStage || journeyStage(entry);
  const isLeadAdded = entry.entryType === "lead-added";
  const isVisit = entry.entryType === "visit";
  const isCancelled = stage === "Visit Cancelled";
  return <div className="inline-form-card journey-entry-details"><div className="card-heading"><div><h2>{stage}</h2><p className="muted-copy">{formatJourneyDate(entry.occurredDate, entry.occurredTime)}</p></div><button type="button" className="icon-button" onClick={onClose} aria-label="Close journey step details"><X size={17} /></button></div><div className="journey-entry-details-grid"><div><span>Stage</span><strong>{stage}</strong></div><div><span>Date and time</span><strong>{formatJourneyDate(entry.occurredDate, entry.occurredTime)}</strong></div>{isLeadAdded ? <><div><span>Lead</span><strong>{entry.visitorIdentity || "—"}</strong></div><div><span>Email</span><strong>{entry.email || "—"}</strong></div><div><span>Company</span><strong>{entry.company || "—"}</strong></div><div><span>Source</span><strong>{entry.source || "—"}</strong></div><div><span>Assigned to</span><strong>{entry.assignedTo || "—"}</strong></div></> : <><div><span>{isVisit ? "Assigned to" : "Followed up by"}</span><strong>{entry.followedUpBy || entry.assignedTo || "—"}</strong></div><div><span>Communication channel</span><strong>{journeyEntryChannel(entry)}</strong></div>{isCancelled ? <><div><span>Cancellation reason</span><strong>{cancellationReason(entry)}</strong></div><div className="journey-entry-detail-wide"><span>Cancellation details</span><strong>{cancellationDetail(entry)}</strong></div></> : <><div><span>Purpose</span><strong>{journeyEntryValue(entry, entry.purpose)}</strong></div><div><span>Outcome</span><strong>{entry.outcome || "—"}</strong></div><div><span>Next follow-up</span><strong>{formatJourneyDate(entry.nextFollowUpDate, entry.nextFollowUpTime)}</strong></div><div><span>Conversation summary</span><strong>{entry.conversationSummary || entry.notes || entry.purpose || "—"}</strong></div><div><span>Companions</span><strong>{journeyEntryValue(entry, entry.companions)}</strong></div><div><span>Mood</span><strong>{journeyEntryValue(entry, entry.mood)}</strong></div></>}</>}</div><LeadJourneyRecordingPlayer recordings={entry.recordings || []} /></div>;
}

function journeyHoverSummary(entry) {
  if (entry.entryType === "lead-added") return `${entry.company || "No company"} · ${entry.source || "Source not recorded"}`;
  if (entry.journeyStage === "Visit Cancelled") return `${cancellationReason(entry)}${entry.cancellationDetails ? ` · ${entry.cancellationDetails}` : ""}`;
  return entry.conversationSummary || entry.notes || entry.purpose || entry.outcome || "Click to view details";
}

function journeyEntryKind(entry) {
  const stage = String(entry.journeyStage || journeyStage(entry)).toLowerCase();
  const outcome = String(entry.outcome || "").toLowerCase();
  const type = String(entry.entryType || "").toLowerCase();
  if (type.includes("invoice") || stage.includes("invoice") || outcome.includes("invoice")) return "invoice";
  if (type.includes("proposal") || stage.includes("proposal") || outcome.includes("proposal")) return "proposal";
  if (type.includes("quotation") || stage.includes("quotation") || outcome.includes("quotation") || outcome.includes("quote")) return "quotation";
  if (stage.includes("converted") || outcome.includes("converted")) return "converted";
  return type === "lead-added" ? "lead" : "follow-up";
}

function journeyEntryDescription(entry, kind) {
  if (kind === "converted") return entry.conversationSummary || entry.notes || "This lead was converted successfully.";
  if (kind === "quotation") return entry.conversationSummary || entry.notes || "A quotation was sent to this lead.";
  if (kind === "proposal") return entry.conversationSummary || entry.notes || "A proposal was sent to this lead.";
  if (kind === "invoice") return entry.conversationSummary || entry.notes || "An invoice was created for this lead.";
  if (entry.entryType === "lead-added") return "New lead captured and added to the pipeline.";
  return entry.conversationSummary || entry.notes || entry.purpose || entry.outcome || "Interaction recorded.";
}

function journeyEntryResource(entry, kind) {
  const keyGroups = {
    quotation: ["quotationUrl", "quotation_url", "quotationHref", "quotationLink", "quoteUrl", "quote_url", "quoteId", "quotationId", "quotation_id"],
    proposal: ["proposalUrl", "proposal_url", "proposalHref", "proposalLink", "proposalId", "proposal_id"],
    invoice: ["invoiceUrl", "invoice_url", "invoiceHref", "invoiceLink", "invoiceId", "invoice_id"],
  };
  const value = keyGroups[kind]?.map((key) => entry[key]).find(Boolean);
  if (!value) return null;
  const raw = String(value);
  if (/^https?:\/\//i.test(raw) || raw.startsWith("/")) return { href: raw, external: /^https?:\/\//i.test(raw) };
  const routes = { quotation: "/quotations", proposal: "/proposals", invoice: "/invoices" };
  return { href: routes[kind] + "/" + encodeURIComponent(raw), external: false };
}

function journeyResourceLabel(kind) {
  return kind === "quotation" ? "View quotation" : kind === "proposal" ? "View proposal" : "View invoice";
}

function quotationNumberForEntry(entry) {
  return String(entry?.quotationNumber || entry?.quotation_number || entry?.quotationId || entry?.quotation_id || "").trim().toLowerCase();
}

function LeadJourneyTimeline({ lead, quotations, onSelect, onViewQuotation }) {
  const steps = getJourneySteps(lead);
  const rows = Array.from({ length: Math.ceil(steps.length / 3) }, (_, rowIndex) => steps.slice(rowIndex * 3, rowIndex * 3 + 3));
  return <div>
    <div className="lead-journey-flow" role="list" aria-label="Lead journey steps">
    {rows.map((row, rowIndex) => <Fragment key={`journey-row-${rowIndex}`}>
      <div className={`lead-journey-flow-row ${rowIndex % 2 === 1 ? "is-reverse" : ""}`} role="listitem">
        {row.map((entry, position) => {
          const index = rowIndex * 3 + position;
          const entryId = entry.id || String(entry.journeyStage || "step") + "-" + index;
          const kind = journeyEntryKind(entry);
          const stage = entry.journeyStage || journeyStage(entry);
          const stageTone = journeyStageTone(stage);
          const resource = journeyEntryResource(entry, kind);
          const quotation = kind === "quotation" && stage === "Quotation Sent"
            ? quotations.find((item) => {
              const reference = quotationNumberForEntry(entry);
              return reference && (String(item.quotation || "").trim().toLowerCase() === reference || String(item.id || "").trim().toLowerCase() === reference);
            })
            : null;
          const isConverted = kind === "converted";
          const connectorTone = journeyConnectorTone(row[position + 1]);
          const formattedDate = formatJourneyDate(entry.occurredDate, entry.occurredTime);
          const dateLabel = formattedDate.split(",")[0] || formattedDate;
          const timeLabel = formattedDate.split(",").slice(1).join(",").trim();
          return <Fragment key={entryId}>
            <motion.article
              className={`lead-journey-flow-step${index === 0 || isConverted ? " is-accent" : ""}${isConverted ? " is-converted" : ""}`}
              role="button"
              tabIndex={0}
              onClick={() => onSelect(entry)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(entry); }
              }}
              initial={{ opacity: 0 }}
              whileInView={{ opacity: 1 }}
              viewport={{ once: true, amount: 0.18 }}
              transition={{ duration: 2.2, delay: Math.min(index * 0.36, 3.6), ease: [0.16, 1, 0.3, 1] }}
            >
              <div className={`lead-journey-flow-time-pill journey-stage-${stageTone}`} aria-label={`Occurred ${formattedDate}`}>{dateLabel}</div>
              <div className="lead-journey-flow-card">
                <div className="lead-journey-flow-card-heading"><h2>{stage}</h2></div>
                {timeLabel ? <span className="lead-journey-flow-card-date">{timeLabel}</span> : null}
                <p>{journeyEntryDescription(entry, kind)}</p>
                {isConverted ? <div className="lead-journey-converted-card"><BadgeCheck size={18} /><span>Lead converted successfully</span></div> : null}
                {quotation ? <button type="button" className="lead-journey-resource-link" onClick={(event) => { event.stopPropagation(); onViewQuotation(quotation); }}>{journeyResourceLabel(kind)} <ArrowUpRight size={15} /></button> : resource ? <a className="lead-journey-resource-link" href={resource.href} target={resource.external ? "_blank" : undefined} rel={resource.external ? "noreferrer" : undefined} onClick={(event) => event.stopPropagation()}>{journeyResourceLabel(kind)} <ArrowUpRight size={15} /></a> : kind === "proposal" || kind === "invoice" ? <button type="button" className="lead-journey-resource-link" onClick={(event) => { event.stopPropagation(); onSelect(entry); }}>{journeyResourceLabel(kind)} <ArrowUpRight size={15} /></button> : null}
              </div>
            </motion.article>
            {position < row.length - 1 ? <motion.div className={`lead-journey-flow-inline-connector ${rowIndex % 2 === 1 ? "is-reverse" : "is-forward"}${connectorTone ? ` is-${connectorTone}` : ""}`} aria-hidden="true" initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} viewport={{ once: true, amount: 0.45 }} transition={{ duration: 1.8, delay: Math.min(index * 0.36 + 0.55, 3.8) }}>{rowIndex % 2 === 1 ? <><span /><ArrowLeft size={16} /></> : <><span /><ArrowRight size={16} /></>}</motion.div> : null}
          </Fragment>;
        })}
      </div>
      {rowIndex < rows.length - 1 ? <motion.div className={`lead-journey-flow-wrap ${rowIndex % 2 === 0 ? "is-to-reverse" : "is-to-forward"}${journeyConnectorTone(rows[rowIndex + 1]?.[0]) ? ` is-${journeyConnectorTone(rows[rowIndex + 1]?.[0])}` : ""}`} aria-hidden="true" initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} viewport={{ once: true, amount: 0.5 }} transition={{ duration: 2, delay: Math.min((rowIndex + 1) * 1.15, 3.8) }}><span /><ArrowDown size={16} /></motion.div> : null}
    </Fragment>)}
    </div>
    <style dangerouslySetInnerHTML={{ __html: leadJourneyCss }} />
  </div>;
}
export default function LeadJourneyPage({ params }) {
  const routeParams = use<any>(params);
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const canViewLeads = useHasPermission("leads.read");
  const canViewJourney = useHasPermission("leads.journey.read");
  const canWriteJourney = useHasPermission("leads.journey.write");
  const leadsQuery = useQuery({
    queryKey: queryKeys.leads.all,
    queryFn: fetchLeadsSnapshot,
    enabled: canViewLeads && canViewJourney,
  });
  const [lead, setLead] = useState<any>(null);
  const [selectedEntry, setSelectedEntry] = useState<any>(null);
  const [selectedQuotation, setSelectedQuotation] = useState<any>(null);
  const quotationsQuery = useQuery({ queryKey: queryKeys.quotations.all, queryFn: fetchQuotationsSnapshot, enabled: canViewLeads && canViewJourney });
  const quotations = quotationsQuery.data?.quotations || [];

  useEffect(() => {
    const rows = leadsQuery.data?.leads ?? [];
    const selectedIndex = rows.findIndex((item) => item.id === routeParams.id);
    const selected = selectedIndex >= 0 ? rows[selectedIndex] : null;
    if (!selected) return;
    const remoteJourney = Array.isArray(selected.journey) ? selected.journey : [];
    const journey = selected.journeyLoaded ? remoteJourney : normalizeLeadJourney(selected, selectedIndex);
    setLead({ ...selected, stage: normalizeLeadStage(selected.stage, selected), journey });
  }, [leadsQuery.data, routeParams.id]);

  const saveFollowUp = async ({ entry, recordingFile, outcome, lostReason, lostMonthlyValue, nextFollowUpDate, nextFollowUpTime, nextFollowUp, visitDate, visitTime, visitHost }) => {
    if (!lead || !canWriteJourney) {
      showToast({ variant: "error", title: "View-only access", message: "You can view this journey, but your account cannot edit it." });
      return;
    }
    if (!isSupabaseLeadsEnabled() || lead.backend !== "supabase") {
      showToast({ variant: "error", title: "Follow-up was not saved", message: "Supabase is required to update this lead journey." });
      return;
    }
    const currentSnapshot = queryClient.getQueryData<LeadsQuerySnapshot>(queryKeys.leads.all);
    const snapshotLead = currentSnapshot?.leads?.find((item) => item.id === lead.id);
    const existingJourney = mergeLeadJourneyEntries(lead.journey, snapshotLead?.journey);
    const leadWithJourney = { ...lead, journey: existingJourney };
    const transitioned = transitionLead(leadWithJourney, { type: "follow-up-logged", outcome, lostReason, nextFollowUpDate, nextFollowUpTime, nextFollowUp });
    const updated = {
      ...transitioned,
      lostReason: outcome === "Not interested" ? lostReason || "" : "",
      lostMonthlyValue: outcome === "Not interested" ? lostMonthlyValue : null,
      lostAt: outcome === "Not interested" ? new Date().toISOString() : "",
      journey: [entry, ...existingJourney],
    };
    let scheduledVisit = null;
    let leadToPersist = updated;

    try {
      if (outcome === "Schedule a visit") {
        scheduledVisit = await scheduleLeadVisit({ lead: updated, date: visitDate, time: visitTime, host: visitHost });
        leadToPersist = transitionLead(updated, { type: "visit-scheduled", nextFollowUp: "Not scheduled" });
      }
      await updateSupabaseLead(leadToPersist.id, {
        workspace: leadToPersist.workspace,
        stage: leadToPersist.stage,
        lostReason: leadToPersist.lostReason,
        lostMonthlyValue: leadToPersist.lostMonthlyValue,
        journeyEntry: entry,
        ...(scheduledVisit ? { visitDate: scheduledVisit.date, visitTime: scheduledVisit.time } : {}),
      }, "lead.journey.update");
      let recordingWarning = "";
      if (recordingFile) {
        try {
          const recording = await uploadSupabaseLeadRecording({ leadId: leadToPersist.id, journeyEntryId: entry.id, file: recordingFile });
          entry.recordings = [recording];
          leadToPersist = { ...leadToPersist, journey: [{ ...entry }, ...existingJourney] };
        } catch (recordingError) {
          recordingWarning = recordingError?.message || "The follow-up was saved, but the recording could not be uploaded.";
        }
      }
      queryClient.setQueryData<LeadsQuerySnapshot>(queryKeys.leads.all, (current) => current ? {
        ...current,
        leads: current.leads.map((item) => item.id === leadToPersist.id ? leadToPersist : item),
      } : current);
      setLead(leadToPersist);
      showToast({ variant: recordingWarning ? "warning" : "success", title: scheduledVisit ? "Visit scheduled" : "Follow-up logged", message: recordingWarning ? `${leadToPersist.name}'s journey was updated. ${recordingWarning}` : scheduledVisit ? `${scheduledVisit.visitor} was added to the visit schedule.` : `${leadToPersist.name}'s journey was updated successfully.` });
    } catch (error) {
      showToast({ variant: "error", title: scheduledVisit ? "Visit scheduled with a lead warning" : outcome === "Schedule a visit" ? "Visit was not scheduled" : "Follow-up was not saved", message: error?.message || (scheduledVisit ? "The visit was saved, but the lead could not be updated." : outcome === "Schedule a visit" ? "The visit could not be scheduled." : "The follow-up could not be saved.") });
    }
  };

  if (!canViewLeads || !canViewJourney) return <motion.div className="module-content" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}><div className="module-header"><div><h1>Lead journey</h1><p className="muted-copy">This area is restricted for your account.</p></div></div><div className="table-empty-state">You do not have permission to view lead journeys.</div></motion.div>;
  if (leadsQuery.isPending || !lead) return <AppSkeleton />;

  return <motion.div className="module-content lead-journey-detail-page" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}><DetailPageHeader backHref="/leads/journey" backLabel="Back to lead journey" iconOnlyBack title={`${lead.name} journey`} description={`${lead.stage} · ${lead.company || "No company linked"}`} /><LeadJourneyTimeline lead={lead} quotations={quotations} onSelect={setSelectedEntry} onViewQuotation={setSelectedQuotation} /><Dialog open={Boolean(selectedEntry)} onClose={() => setSelectedEntry(null)} ariaLabel="Journey step details">{selectedEntry ? <JourneyEntryDetails entry={selectedEntry} onClose={() => setSelectedEntry(null)} /> : null}</Dialog><Dialog open={Boolean(selectedQuotation)} onClose={() => setSelectedQuotation(null)} ariaLabel="Quotation preview" className="invoice-preview-dialog">{selectedQuotation ? <div className="dialog-content invoice-detail-only"><div className="invoice-preview-frame"><div className="invoice-preview-sheet"><DynamicInvoiceTemplate invoice={invoiceFromRecord({ ...selectedQuotation, invoice: selectedQuotation.quotation, issueDate: selectedQuotation.date })} documentTitle="QUOTATION" /></div></div></div> : null}</Dialog></motion.div>;
}





