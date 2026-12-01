begin;

-- Persist OS lead metadata that is collected by the manual lead form.
-- These fields are nullable so this migration remains safe for existing rows;
-- the application uses a Manual fallback when older rows have no source yet.
alter table public.leads
  add column if not exists company_name text,
  add column if not exists source text;

comment on column public.leads.company_name is
  'Company supplied with the OS lead record.';

comment on column public.leads.source is
  'Lead acquisition source recorded by the OS lead form or integration.';

commit;
