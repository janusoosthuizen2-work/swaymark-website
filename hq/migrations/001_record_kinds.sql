-- Apply after app/database.sql to enable the HQ modules.
begin;

alter table public.swaymark_items
  drop constraint swaymark_items_kind_check,
  add constraint swaymark_items_kind_check check (kind in (
    'enquiries', 'clients', 'quotes', 'bookings', 'projects', 'tasks', 'finance',
    'websites', 'seo', 'maintenance', 'domains', 'content', 'campaigns', 'settings'
  ));

commit;
