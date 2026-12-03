import * as XLSX from "xlsx";

export const LEAD_IMPORT_MAX_BYTES = 25 * 1024 * 1024;
export const LEAD_IMPORT_MAX_ROWS = 10_000;
export const LEAD_IMPORT_BATCH_SIZE = 200;
export const LEAD_IMPORT_BACKGROUND_THRESHOLD = 500;

type CellValue = string | number | boolean | Date | null | undefined;

export type ParsedLeadImportRow = {
  rowNumber: number;
  metaLeadgenId: string | null;
  name: string;
  email: string;
  phone: string;
  normalizedEmail: string;
  normalizedPhone: string;
  company: string | null;
  teamSize: number;
  workspace: string | null;
  notes: string | null;
  moveInPreference: string | null;
  metaStatus: string | null;
  metaCreatedAt: string | null;
  metaCampaignId: string | null;
  metaCampaignName: string | null;
  metaAdId: string | null;
  metaAdName: string | null;
  metaAdsetId: string | null;
  metaAdsetName: string | null;
  metaFormId: string | null;
  metaFormName: string | null;
  metaPlatform: string | null;
  metaIsOrganic: boolean | null;
  metaFormAnswers: Record<string, string>;
};

export type LeadImportIssue = {
  rowNumber: number;
  kind: "invalid" | "duplicate" | "member";
  reason: string;
};

export type LeadImportScan = {
  rows: ParsedLeadImportRow[];
  issues: LeadImportIssue[];
  headers: string[];
  totalRows: number;
  validRows: number;
  duplicateRows: number;
  memberRows: number;
  invalidRows: number;
};

function cellText(value: CellValue) {
  return String(value ?? "").replace(/\u0000/g, "").trim();
}

function canonicalHeader(value: CellValue) {
  return cellText(value)
    .replace(/[?]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

function cleanText(value: CellValue, max: number) {
  const result = cellText(value).replace(/\s+/g, " ");
  return result.length > max ? result.slice(0, max) : result;
}

function requiredText(value: CellValue, max: number, label: string) {
  const result = cleanText(value, max);
  if (!result) throw new Error(`${label} is required.`);
  return result;
}

function normalizeEmail(value: CellValue) {
  const email = cleanText(value, 320).toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Email is invalid.");
  return email;
}

function normalizePhone(value: CellValue) {
  const original = cleanText(value, 64).replace(/^p:/i, "").trim();
  const phone = original.replace(/[\s().-]/g, "");
  if (!/^[+0-9]{7,30}$/.test(phone)) throw new Error("Phone number is invalid.");
  return phone;
}

const numberWords: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  just_me: 1, one_person: 1,
};

function parseTeamSize(value: CellValue) {
  const rawSource = cleanText(value, 80).toLowerCase();
  if (["just_me", "one_person", "one person"].includes(rawSource)) return 1;
  const source = rawSource.replace(/[_-]+/g, " ");
  if (!source) throw new Error("Team size is required.");
  if (Object.prototype.hasOwnProperty.call(numberWords, source)) return numberWords[source];
  const exactNumber = source.match(/^(\d{1,3})(?:\s+people|\s+person)?$/);
  if (exactNumber) {
    const number = Number(exactNumber[1]);
    if (number >= 1 && number <= 999) return number;
  }
  throw new Error("Team size must be a number, such as 4 or Four.");
}

const workspaceMap: Record<string, string> = {
  private_office: "private-office",
  "private office": "private-office",
  dedicated_desk: "dedicated-desk",
  "dedicated desk": "dedicated-desk",
  enterprise_solutions: "enterprise-solutions",
  "enterprise solutions": "enterprise-solutions",
  meeting_room: "meeting-room",
  "meeting room": "meeting-room",
  event_space: "event-space",
  "event space": "event-space",
};

function normalizeWorkspace(value: CellValue) {
  const source = cleanText(value, 80).toLowerCase();
  if (!source) return null;
  const result = workspaceMap[source] || workspaceMap[source.replace(/\s+/g, "_")] || null;
  if (!result) throw new Error("Workspace type is not supported.");
  return result;
}

function parseBoolean(value: CellValue) {
  const source = cleanText(value, 12).toLowerCase();
  if (!source) return null;
  if (["1", "true", "yes"].includes(source)) return true;
  if (["0", "false", "no"].includes(source)) return false;
  throw new Error("Organic flag must be 0 or 1.");
}

function parseDate(value: CellValue) {
  const source = cleanText(value, 80);
  if (!source) return null;
  const date = new Date(source);
  if (Number.isNaN(date.getTime())) throw new Error("Meta creation time is invalid.");
  return date.toISOString();
}

function findValue(row: CellValue[], headerIndex: Map<string, number>, aliases: string[]) {
  for (const alias of aliases) {
    const index = headerIndex.get(alias);
    if (index !== undefined) return row[index];
  }
  return null;
}

function isBlankRow(row: CellValue[]) {
  return row.every((value) => !cellText(value));
}

function findNonEmptySheets(workbook: XLSX.WorkBook) {
  return workbook.SheetNames.filter((name) => {
    const sheet = workbook.Sheets[name];
    const rows = XLSX.utils.sheet_to_json<CellValue[]>(sheet, { header: 1, blankrows: false, defval: "" });
    return rows.some((row) => Array.isArray(row) && !isBlankRow(row));
  });
}

export function parseLeadImportFile(bytes: ArrayBuffer, filename: string): { rawRows: CellValue[][]; headers: string[] } {
  const extension = filename.toLowerCase().split(".").pop();
  if (extension !== "xlsx" && extension !== "csv") throw new Error("Only .xlsx and .csv files are supported.");
  if (bytes.byteLength < 4) throw new Error("The file is empty or invalid.");
  const signature = new Uint8Array(bytes.slice(0, 4));
  if (extension === "xlsx" && !(signature[0] === 0x50 && signature[1] === 0x4b)) throw new Error("The XLSX file is invalid.");
  if (extension === "csv" && signature[0] === 0x50 && signature[1] === 0x4b) throw new Error("The file extension does not match its content.");

  const workbook = XLSX.read(bytes, { type: "array", cellFormula: true, cellHTML: false, cellStyles: false, cellNF: false, cellText: true, WTF: false });
  if (workbook.Workbook?.WBProps?.CodeName || (workbook as any).vbaraw) throw new Error("Macro-enabled files are not supported.");
  const sheets = findNonEmptySheets(workbook);
  if (sheets.length !== 1) throw new Error(sheets.length > 1 ? "The file must contain one non-empty worksheet." : "The file contains no data.");

  const sheet = workbook.Sheets[sheets[0]];
  for (const cell of Object.values(sheet)) {
    if (cell && typeof cell === "object" && "f" in cell && cell.f) throw new Error("Formula cells are not supported. Upload values only.");
  }

  const rawRows = XLSX.utils.sheet_to_json<CellValue[]>(sheet, { header: 1, blankrows: false, defval: "" });
  if (rawRows.length < 2) throw new Error("The file must contain a header row and at least one lead.");
  const headers = rawRows[0].map(canonicalHeader);
  const requiredHeaders: [string, string[]][] = [
    ["full name", ["full_name", "name", "lead_name"]],
    ["email", ["email", "email_address"]],
    ["phone number", ["phone_number", "phone", "contact_number"]],
    ["team size", ["how_many_people_will_use_the_space", "team_size", "team"]],
  ];
  for (const [label, aliases] of requiredHeaders) {
    if (!aliases.some((alias) => headers.includes(alias))) throw new Error(`Required column missing: ${label}.`);
  }
  const dataRows = rawRows.slice(1).filter((row) => !isBlankRow(row));
  if (dataRows.length > LEAD_IMPORT_MAX_ROWS) throw new Error(`The file contains too many rows. Maximum is ${LEAD_IMPORT_MAX_ROWS.toLocaleString()}.`);
  return { rawRows: dataRows, headers };
}

export function normalizeLeadImportRows(rawRows: CellValue[][], headers: string[]) {
  const headerIndex = new Map(headers.map((header, index) => [header, index]));
  const rows: ParsedLeadImportRow[] = [];
  const issues: LeadImportIssue[] = [];
  const metaIds = new Set<string>();
  const emails = new Set<string>();
  const phones = new Set<string>();

  rawRows.forEach((row, offset) => {
    const rowNumber = offset + 2;
    try {
      const metaLeadgenId = cleanText(findValue(row, headerIndex, ["id", "lead_id", "meta_leadgen_id"]), 128) || null;
      const name = requiredText(findValue(row, headerIndex, ["full_name", "name", "lead_name"]), 80, "Full name");
      const email = normalizeEmail(findValue(row, headerIndex, ["email", "email_address"]));
      const phone = normalizePhone(findValue(row, headerIndex, ["phone_number", "phone", "contact_number"]));
      const teamSize = parseTeamSize(findValue(row, headerIndex, ["how_many_people_will_use_the_space", "team_size", "team"]));
      const duplicateKey = metaLeadgenId ? `id:${metaLeadgenId}` : `email:${email}|phone:${phone}`;
      if ((metaLeadgenId && metaIds.has(metaLeadgenId)) || emails.has(email) || phones.has(phone)) {
        issues.push({ rowNumber, kind: "duplicate", reason: "Duplicate lead found inside this file." });
      }
      if (metaLeadgenId) metaIds.add(metaLeadgenId);
      emails.add(email);
      phones.add(phone);
      void duplicateKey;
      const moveInPreference = cleanText(findValue(row, headerIndex, ["when_do_you_want_to_move_in", "move_in_preference"]), 120) || null;
      const metaFormAnswers: Record<string, string> = {};
      if (moveInPreference) metaFormAnswers.move_in_preference = moveInPreference;
      rows.push({
        rowNumber,
        metaLeadgenId,
        name,
        email,
        phone,
        normalizedEmail: email,
        normalizedPhone: phone,
        company: cleanText(findValue(row, headerIndex, ["company_name", "company"]), 255) || null,
        teamSize,
        workspace: normalizeWorkspace(findValue(row, headerIndex, ["what_type_of_workspace_are_you_looking_for", "workspace", "workspace_option"])),
        notes: cleanText(findValue(row, headerIndex, ["notes", "message"]), 1000) || null,
        moveInPreference,
        metaStatus: cleanText(findValue(row, headerIndex, ["lead_status", "meta_status"]), 64) || null,
        metaCreatedAt: parseDate(findValue(row, headerIndex, ["created_time", "meta_created_at"])),
        metaCampaignId: cleanText(findValue(row, headerIndex, ["campaign_id", "meta_campaign_id"]), 128) || null,
        metaCampaignName: cleanText(findValue(row, headerIndex, ["campaign_name", "meta_campaign_name"]), 255) || null,
        metaAdId: cleanText(findValue(row, headerIndex, ["ad_id", "meta_ad_id"]), 128) || null,
        metaAdName: cleanText(findValue(row, headerIndex, ["ad_name", "meta_ad_name"]), 255) || null,
        metaAdsetId: cleanText(findValue(row, headerIndex, ["adset_id", "ad_set_id", "meta_adset_id"]), 128) || null,
        metaAdsetName: cleanText(findValue(row, headerIndex, ["adset_name", "ad_set_name", "meta_adset_name"]), 255) || null,
        metaFormId: cleanText(findValue(row, headerIndex, ["form_id", "meta_form_id"]), 128) || null,
        metaFormName: cleanText(findValue(row, headerIndex, ["form_name", "meta_form_name"]), 255) || null,
        metaPlatform: cleanText(findValue(row, headerIndex, ["platform", "meta_platform"]), 32) || null,
        metaIsOrganic: parseBoolean(findValue(row, headerIndex, ["is_organic", "meta_is_organic"])),
        metaFormAnswers,
      });
    } catch (error) {
      issues.push({ rowNumber, kind: "invalid", reason: error instanceof Error ? error.message : "The row is invalid." });
    }
  });

  const invalidRows = issues.filter((issue) => issue.kind === "invalid").length;
  const duplicateRows = issues.filter((issue) => issue.kind === "duplicate").length;
  return { rows, issues, headers, totalRows: rawRows.length, validRows: Math.max(rows.length - duplicateRows, 0), duplicateRows, memberRows: 0, invalidRows } satisfies LeadImportScan;
}
