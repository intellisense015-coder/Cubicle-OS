begin;

-- Lead Ads attribution and import-safe identity fields.
-- All fields are nullable so existing manual and website leads remain valid.
alter table public.leads
  add column if not exists meta_campaign_id text,
  add column if not exists meta_campaign_name text,
  add column if not exists meta_ad_id text,
  add column if not exists meta_ad_name text,
  add column if not exists meta_adset_id text,
  add column if not exists meta_adset_name text,
  add column if not exists meta_form_id text,
  add column if not exists meta_form_name text,
  add column if not exists meta_platform text,
  add column if not exists meta_original_status text,
  add column if not exists meta_created_at timestamptz,
  add column if not exists meta_is_organic boolean,
  add column if not exists meta_form_answers jsonb,
  add column if not exists normalized_email text,
  add column if not exists normalized_phone text;

alter table public.leads
  drop constraint if exists leads_meta_import_field_lengths_check;

alter table public.leads
  add constraint leads_meta_import_field_lengths_check check (
    (meta_campaign_id is null or char_length(meta_campaign_id) between 1 and 128)
    and (meta_campaign_name is null or char_length(meta_campaign_name) between 1 and 255)
    and (meta_ad_id is null or char_length(meta_ad_id) between 1 and 128)
    and (meta_ad_name is null or char_length(meta_ad_name) between 1 and 255)
    and (meta_adset_id is null or char_length(meta_adset_id) between 1 and 128)
    and (meta_adset_name is null or char_length(meta_adset_name) between 1 and 255)
    and (meta_form_id is null or char_length(meta_form_id) between 1 and 128)
    and (meta_form_name is null or char_length(meta_form_name) between 1 and 255)
    and (meta_platform is null or char_length(meta_platform) between 1 and 32)
    and (meta_original_status is null or char_length(meta_original_status) between 1 and 64)
    and (normalized_email is null or char_length(normalized_email) between 1 and 320)
    and (normalized_phone is null or char_length(normalized_phone) between 1 and 30)
    and (meta_form_answers is null or octet_length(meta_form_answers::text) <= 32768)
  );

comment on column public.leads.meta_campaign_id is 'Meta campaign identifier from the source export.';
comment on column public.leads.meta_campaign_name is 'Meta campaign name from the source export.';
comment on column public.leads.meta_ad_id is 'Meta ad identifier from the source export.';
comment on column public.leads.meta_ad_name is 'Meta ad name from the source export.';
comment on column public.leads.meta_adset_id is 'Meta ad set identifier from the source export.';
comment on column public.leads.meta_adset_name is 'Meta ad set name from the source export.';
comment on column public.leads.meta_form_id is 'Meta instant form identifier from the source export.';
comment on column public.leads.meta_form_name is 'Meta instant form name from the source export.';
comment on column public.leads.meta_platform is 'Original Meta platform value, such as fb or ig.';
comment on column public.leads.meta_original_status is 'Original status value from the Meta export; OS workflow uses os_stage.';
comment on column public.leads.meta_created_at is 'Original lead creation time reported by Meta.';
comment on column public.leads.meta_is_organic is 'Whether Meta marked the lead as organic.';
comment on column public.leads.meta_form_answers is 'Additional non-core Meta form answers; capped at 32 KB.';
comment on column public.leads.normalized_email is 'Server-normalized email used for duplicate matching.';
comment on column public.leads.normalized_phone is 'Server-normalized phone used for duplicate matching.';

-- Populate matching keys for existing leads without changing their user-facing data.
update public.leads
   set normalized_email = lower(btrim(email)),
       normalized_phone = regexp_replace(btrim(contact_number), '[^0-9+]', '', 'g')
 where normalized_email is null
    or normalized_phone is null;

create index if not exists leads_normalized_email_idx
  on public.leads (normalized_email)
  where normalized_email is not null;

create index if not exists leads_normalized_phone_idx
  on public.leads (normalized_phone)
  where normalized_phone is not null;

-- Server-owned import job metadata. The original file is not stored in this table.
create table if not exists public.lead_import_jobs (
  id uuid primary key default gen_random_uuid(),
  created_by uuid references auth.users(id) on delete set null,
  original_filename text not null check (char_length(btrim(original_filename)) between 1 and 255),
  file_type text not null check (file_type in ('xlsx', 'csv')),
  file_size_bytes bigint not null check (file_size_bytes between 1 and 26214400),
  status text not null default 'uploaded'
    check (status in ('uploaded', 'scanned', 'awaiting_confirmation', 'processing', 'completed', 'failed', 'cancelled', 'expired')),
  total_rows integer not null default 0 check (total_rows between 0 and 100000),
  valid_rows integer not null default 0 check (valid_rows >= 0),
  duplicate_rows integer not null default 0 check (duplicate_rows >= 0),
  member_rows integer not null default 0 check (member_rows >= 0),
  invalid_rows integer not null default 0 check (invalid_rows >= 0),
  imported_rows integer not null default 0 check (imported_rows >= 0),
  skipped_rows integer not null default 0 check (skipped_rows >= 0),
  failed_rows integer not null default 0 check (failed_rows >= 0),
  error_message text check (error_message is null or char_length(error_message) <= 1000),
  storage_path text check (storage_path is null or char_length(storage_path) <= 512),
  created_at timestamptz not null default timezone('utc', now()),
  started_at timestamptz,
  completed_at timestamptz,
  expires_at timestamptz
);

comment on table public.lead_import_jobs is
  'Private server-owned metadata and counters for lead import jobs.';

create index if not exists lead_import_jobs_created_by_created_at_idx
  on public.lead_import_jobs (created_by, created_at desc);

create index if not exists lead_import_jobs_status_created_at_idx
  on public.lead_import_jobs (status, created_at desc);

-- Per-row report data. It stores outcomes and reasons, not the complete source row.
create table if not exists public.lead_import_results (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.lead_import_jobs(id) on delete cascade,
  row_number integer not null check (row_number >= 2),
  meta_leadgen_id text check (meta_leadgen_id is null or char_length(meta_leadgen_id) between 1 and 128),
  lead_id uuid references public.leads(id) on delete set null,
  result text not null check (result in ('imported', 'duplicate', 'member', 'invalid', 'failed')),
  reason text check (reason is null or char_length(reason) <= 500),
  created_at timestamptz not null default timezone('utc', now()),
  unique (job_id, row_number)
);

comment on table public.lead_import_results is
  'Private per-row outcomes used to generate lead import reports.';

create index if not exists lead_import_results_job_id_row_number_idx
  on public.lead_import_results (job_id, row_number);

alter table public.lead_import_jobs enable row level security;
alter table public.lead_import_results enable row level security;
revoke all on table public.lead_import_jobs from public, anon, authenticated;
revoke all on table public.lead_import_results from public, anon, authenticated;

commit;
