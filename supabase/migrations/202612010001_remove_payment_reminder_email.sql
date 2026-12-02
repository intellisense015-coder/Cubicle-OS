-- Remove payment-reminder email delivery while preserving invitations,
-- standard invoice emails, proposals, and quotations.
begin;

-- Prevent any already-queued reminder jobs from being delivered by the queue
-- worker after the application change is deployed.
update public.invoice_email_queue
   set status = 'cancelled',
       next_attempt_at = null,
       updated_at = now()
 where delivery_kind <> 'initial'
   and status in ('queued', 'processing');

delete from public.os_email_templates
 where template_id = 'payment-reminder';

delete from public.os_email_sender_settings
 where purpose = 'payment_reminders';

alter table public.os_email_sender_settings
  drop constraint if exists os_email_sender_settings_purpose_check;

alter table public.os_email_sender_settings
  add constraint os_email_sender_settings_purpose_check
  check (purpose in ('invitations', 'invoices', 'proposals', 'quotations', 'notifications'));

alter table public.os_email_templates
  drop constraint if exists os_email_templates_template_id_check;

alter table public.os_email_templates
  add constraint os_email_templates_template_id_check
  check (template_id in ('employee-invitation', 'send-invoice', 'send-proposal', 'send-quotation'));

commit;
