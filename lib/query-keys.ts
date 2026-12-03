export const queryKeys = {
  dashboard: {
    leads: ["dashboard", "leads"] as const,
  },
  leads: {
    all: ["leads"] as const,
    list: (params: Record<string, unknown>) => ["leads", "list", params] as const,
    detail: (id: string) => ["leads", "detail", id] as const,
    options: ["leads", "options"] as const,
  },
  visits: {
    all: ["visits"] as const,
  },
  workspaces: {
    all: ["workspaces"] as const,
  },
  members: {
    all: ["members"] as const,
  },
  companies: {
    all: ["companies"] as const,
  },
  employees: {
    all: ["employees"] as const,
    roles: ["employees", "roles"] as const,
    permissions: (userId: string) => ["employees", "permissions", userId] as const,
  },
  invoices: {
    all: ["invoices"] as const,
    automation: ["invoices", "automation"] as const,
  },
  memberLedgers: {
    all: ["member-ledgers"] as const,
  },
  proposals: {
    all: ["proposals"] as const,
  },
  quotations: {
    all: ["quotations"] as const,
  },
  companyProfile: {
    all: ["company-profile"] as const,
  },
  permissions: {
    all: ["permissions"] as const,
    byKey: (permissionKey: string) => ["permissions", permissionKey] as const,
    byUserAndKey: (userId: string, permissionKey: string) => ["permissions", userId, permissionKey] as const,
  },
  adminRole: {
    all: ["admin-role"] as const,
  },
  approvals: {
    all: ["approvals"] as const,
  },
  maintenance: {
    categories: ["maintenance", "categories"] as const,
    records: ["maintenance", "records"] as const,
    events: ["maintenance", "events"] as const,
  },
} as const;
