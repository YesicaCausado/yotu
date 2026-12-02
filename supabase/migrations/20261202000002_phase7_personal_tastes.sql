create table public.personal_taste_widgets (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references public.couples (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  widget_type text not null check (widget_type in (
    'favorites', 'wishlist', 'couple_activities', 'surprise_guide', 'about_me', 'custom'
  )),
  category text not null check (char_length(btrim(category)) between 1 and 60),
  title text not null check (char_length(btrim(title)) between 1 and 80),
  description text check (description is null or char_length(description) <= 500),
  icon text not null default 'heart' check (icon in (
    'heart', 'gift', 'flower', 'music', 'film', 'book', 'coffee', 'map-pin',
    'sparkles', 'plane', 'utensils', 'camera', 'star', 'smile'
  )),
  is_shared boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint personal_taste_widgets_owner_pair unique (id, couple_id, owner_id)
);

create index personal_taste_widgets_couple_order_idx
  on public.personal_taste_widgets (couple_id, owner_id, sort_order, created_at);

create table public.personal_taste_items (
  id uuid primary key default gen_random_uuid(),
  widget_id uuid not null,
  couple_id uuid not null references public.couples (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  category text not null check (char_length(btrim(category)) between 1 and 60),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  description text check (description is null or char_length(description) <= 2000),
  image_path text check (image_path is null or char_length(image_path) <= 400),
  is_favorite boolean not null default false,
  is_priority boolean not null default false,
  is_completed boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint personal_taste_items_widget_owner_fk
    foreign key (widget_id, couple_id, owner_id)
    references public.personal_taste_widgets (id, couple_id, owner_id)
    on delete cascade
);

create index personal_taste_items_widget_order_idx
  on public.personal_taste_items (widget_id, sort_order, created_at);
create index personal_taste_items_couple_idx
  on public.personal_taste_items (couple_id, owner_id);

alter table public.personal_taste_widgets enable row level security;
alter table public.personal_taste_items enable row level security;
revoke all on public.personal_taste_widgets, public.personal_taste_items from anon, authenticated;
grant select, insert, delete on public.personal_taste_widgets to authenticated;
grant update (category, title, description, icon, is_shared, sort_order)
  on public.personal_taste_widgets to authenticated;
grant select, insert, delete on public.personal_taste_items to authenticated;
grant update (category, title, description, image_path, is_favorite, is_priority, is_completed, sort_order)
  on public.personal_taste_items to authenticated;

create policy personal_taste_widgets_select on public.personal_taste_widgets
  for select to authenticated using (
    couple_id = (select public.current_couple_id())
    and public.is_couple_member(couple_id)
    and (owner_id = (select auth.uid()) or is_shared)
  );
create policy personal_taste_widgets_insert on public.personal_taste_widgets
  for insert to authenticated with check (
    couple_id = (select public.current_couple_id())
    and owner_id = (select auth.uid())
    and public.is_couple_member(couple_id)
  );
create policy personal_taste_widgets_update on public.personal_taste_widgets
  for update to authenticated using (
    couple_id = (select public.current_couple_id())
    and owner_id = (select auth.uid())
    and public.is_couple_member(couple_id)
  ) with check (
    couple_id = (select public.current_couple_id())
    and owner_id = (select auth.uid())
    and public.is_couple_member(couple_id)
  );
create policy personal_taste_widgets_delete on public.personal_taste_widgets
  for delete to authenticated using (
    couple_id = (select public.current_couple_id())
    and owner_id = (select auth.uid())
    and public.is_couple_member(couple_id)
  );

create policy personal_taste_items_select on public.personal_taste_items
  for select to authenticated using (
    couple_id = (select public.current_couple_id())
    and public.is_couple_member(couple_id)
    and exists (
      select 1 from public.personal_taste_widgets widget
      where widget.id = personal_taste_items.widget_id
        and widget.couple_id = personal_taste_items.couple_id
        and widget.owner_id = personal_taste_items.owner_id
        and (widget.owner_id = (select auth.uid()) or widget.is_shared)
    )
  );
create policy personal_taste_items_insert on public.personal_taste_items
  for insert to authenticated with check (
    couple_id = (select public.current_couple_id())
    and owner_id = (select auth.uid())
    and public.is_couple_member(couple_id)
    and exists (
      select 1 from public.personal_taste_widgets widget
      where widget.id = personal_taste_items.widget_id
        and widget.couple_id = personal_taste_items.couple_id
        and widget.owner_id = (select auth.uid())
    )
  );
create policy personal_taste_items_update on public.personal_taste_items
  for update to authenticated using (
    couple_id = (select public.current_couple_id())
    and owner_id = (select auth.uid())
    and public.is_couple_member(couple_id)
  ) with check (
    couple_id = (select public.current_couple_id())
    and owner_id = (select auth.uid())
    and public.is_couple_member(couple_id)
    and exists (
      select 1 from public.personal_taste_widgets widget
      where widget.id = personal_taste_items.widget_id
        and widget.couple_id = personal_taste_items.couple_id
        and widget.owner_id = (select auth.uid())
    )
  );
create policy personal_taste_items_delete on public.personal_taste_items
  for delete to authenticated using (
    couple_id = (select public.current_couple_id())
    and owner_id = (select auth.uid())
    and public.is_couple_member(couple_id)
  );

create trigger personal_taste_widgets_updated_at before update on public.personal_taste_widgets
  for each row execute function public.set_updated_at();
create trigger personal_taste_items_updated_at before update on public.personal_taste_items
  for each row execute function public.set_updated_at();

alter table public.appointments
  add column taste_item_id uuid references public.personal_taste_items (id) on delete set null;
grant insert (taste_item_id) on public.appointments to authenticated;
grant update (taste_item_id) on public.appointments to authenticated;

create function public.validate_appointment_taste_item()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.taste_item_id is not null
    and (tg_op = 'INSERT' or new.taste_item_id is distinct from old.taste_item_id)
    and not exists (
      select 1
      from public.personal_taste_items item
      join public.personal_taste_widgets widget
        on widget.id = item.widget_id and widget.couple_id = item.couple_id and widget.owner_id = item.owner_id
      where item.id = new.taste_item_id
        and item.couple_id = new.couple_id
        and widget.widget_type = 'couple_activities'
        and widget.is_shared
    )
  then
    raise exception 'taste_activity_not_available' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger appointments_taste_item_check
  before insert or update of taste_item_id on public.appointments
  for each row execute function public.validate_appointment_taste_item();

create function public.set_couple_taste_activity_completed(
  p_item_id uuid,
  p_is_completed boolean,
  p_appointment_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_couple_id uuid := public.current_couple_id();
begin
  if auth.uid() is null or v_couple_id is null or p_is_completed is null then
    raise exception 'not_authenticated_or_in_couple' using errcode = 'P0001';
  end if;

  if not exists (
    select 1
    from public.personal_taste_items item
    join public.personal_taste_widgets widget
      on widget.id = item.widget_id and widget.couple_id = item.couple_id and widget.owner_id = item.owner_id
    where item.id = p_item_id
      and item.couple_id = v_couple_id
      and widget.widget_type = 'couple_activities'
      and (
        widget.is_shared
        or (p_appointment_id is null and widget.owner_id = auth.uid())
      )
  ) then
    raise exception 'taste_activity_not_available' using errcode = 'P0001';
  end if;

  if p_appointment_id is not null and not exists (
    select 1 from public.appointments appointment
    where appointment.id = p_appointment_id
      and appointment.couple_id = v_couple_id
      and appointment.taste_item_id = p_item_id
      and appointment.status = 'completed'
  ) then
    raise exception 'completed_appointment_not_found' using errcode = 'P0001';
  end if;

  update public.personal_taste_items
  set is_completed = p_is_completed
  where id = p_item_id and couple_id = v_couple_id;
end;
$$;

create function public.can_access_personal_taste_image(p_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select split_part(p_path, '/', 1) = public.current_couple_id()::text
    and (
      split_part(p_path, '/', 2) = auth.uid()::text
      or exists (
        select 1
        from public.personal_taste_items item
        join public.personal_taste_widgets widget
          on widget.id = item.widget_id and widget.couple_id = item.couple_id and widget.owner_id = item.owner_id
        where item.image_path = p_path
          and item.couple_id = public.current_couple_id()
          and widget.is_shared
      )
    );
$$;

revoke all on function public.validate_appointment_taste_item() from public, anon, authenticated;
revoke all on function public.set_couple_taste_activity_completed(uuid, boolean, uuid) from public, anon, authenticated;
revoke all on function public.can_access_personal_taste_image(text) from public, anon, authenticated;
grant execute on function public.set_couple_taste_activity_completed(uuid, boolean, uuid) to authenticated;
grant execute on function public.can_access_personal_taste_image(text) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('personal-tastes', 'personal-tastes', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy personal_tastes_images_select on storage.objects for select to authenticated
  using (bucket_id = 'personal-tastes' and public.can_access_personal_taste_image(name));
create policy personal_tastes_images_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'personal-tastes'
    and (storage.foldername(name))[1] = (select public.current_couple_id())::text
    and (storage.foldername(name))[2] = (select auth.uid())::text
  );
create policy personal_tastes_images_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'personal-tastes'
    and (storage.foldername(name))[1] = (select public.current_couple_id())::text
    and (storage.foldername(name))[2] = (select auth.uid())::text
  );

alter publication supabase_realtime add table public.personal_taste_widgets;
alter publication supabase_realtime add table public.personal_taste_items;
