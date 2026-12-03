begin;

alter table public.lead_import_jobs
  add column if not exists processing_cursor integer not null default 0 check (processing_cursor >= 0);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'lead-imports',
  'lead-imports',
  false,
  26214400,
  array['text/csv', 'application/csv', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']::text[]
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

commit;
