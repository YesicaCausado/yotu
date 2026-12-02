alter table public.appointments
  add column opened_at timestamptz;

drop policy appointments_delete on public.appointments;
create policy appointments_delete on public.appointments for delete to authenticated
  using (
    couple_id = (select public.current_couple_id())
    and (not is_surprise or (created_by = (select auth.uid()) and opened_at is null))
  );

alter table public.appointment_surprise_details
  add column budget numeric(10, 2) check (budget is null or budget between 0 and 99999999);

drop policy appointment_surprise_details_select on public.appointment_surprise_details;
create policy appointment_surprise_details_select on public.appointment_surprise_details
  for select to authenticated using (
    couple_id = (select public.current_couple_id())
    and public.is_couple_member(couple_id)
    and exists (
      select 1 from public.appointments appointment
      where appointment.id = appointment_surprise_details.appointment_id
        and appointment.couple_id = appointment_surprise_details.couple_id
        and (
          appointment.created_by = (select auth.uid())
          or (appointment.reveal_at <= now() and appointment.opened_at is not null)
        )
    )
  );

create function public.create_or_update_surprise_appointment_with_budget(
  p_appointment_id uuid,
  p_request_key uuid,
  p_title text,
  p_description text,
  p_appointment_date date,
  p_appointment_start_time time,
  p_appointment_end_time time,
  p_reveal_at timestamptz,
  p_location text,
  p_category text,
  p_image_path text,
  p_notes text,
  p_budget numeric
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_appointment_id uuid;
begin
  if auth.uid() is null or not exists (
    select 1 from public.couple_members member
    where member.couple_id = public.current_couple_id()
      and member.user_id <> auth.uid()
  ) then
    raise exception 'partner_not_found' using errcode = 'P0001';
  end if;
  if p_budget is not null and (p_budget < 0 or p_budget > 99999999) then
    raise exception 'invalid_surprise_budget' using errcode = 'P0001';
  end if;

  v_appointment_id := public.create_or_update_surprise_appointment(
    p_appointment_id, p_request_key, p_title, p_description, p_appointment_date,
    p_appointment_start_time, p_appointment_end_time, p_reveal_at, p_location,
    p_category, p_image_path, p_notes
  );
  update public.appointment_surprise_details
  set budget = p_budget
  where appointment_id = v_appointment_id;
  return v_appointment_id;
end;
$$;

create function public.open_surprise_appointment(p_appointment_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_opened_at timestamptz;
begin
  if v_user_id is null then
    raise exception 'not_authenticated' using errcode = 'P0001';
  end if;

  update public.appointments
  set opened_at = coalesce(opened_at, now())
  where id = p_appointment_id
    and couple_id = public.current_couple_id()
    and is_surprise
    and created_by <> v_user_id
    and reveal_at <= now()
  returning opened_at into v_opened_at;

  if v_opened_at is null then
    raise exception 'surprise_not_ready_or_not_found' using errcode = 'P0001';
  end if;

  update public.appointments appointment
  set budget = details.budget
  from public.appointment_surprise_details details
  where appointment.id = p_appointment_id
    and details.appointment_id = appointment.id;

  update public.appointment_surprise_notifications
  set seen_at = coalesce(seen_at, now())
  where appointment_id = p_appointment_id and recipient_id = v_user_id;

  return v_opened_at;
end;
$$;

create table public.digital_surprises (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references public.couples (id) on delete cascade,
  sender_id uuid not null references auth.users (id) on delete cascade,
  recipient_id uuid not null references auth.users (id) on delete cascade,
  request_key uuid not null,
  gift_type text not null check (gift_type in ('letter', 'voucher', 'memory', 'message', 'custom')),
  deliver_at timestamptz not null,
  status text not null check (status in ('draft', 'scheduled', 'pending', 'opened')),
  opened_at timestamptz,
  created_at timestamptz not null default now(),
  constraint digital_surprises_unique_request unique (couple_id, sender_id, request_key),
  constraint digital_surprises_distinct_members check (sender_id <> recipient_id),
  constraint digital_surprises_opened_status check ((status = 'opened') = (opened_at is not null))
);

create index digital_surprises_recipient_idx
  on public.digital_surprises (recipient_id, deliver_at desc);
create index digital_surprises_couple_idx
  on public.digital_surprises (couple_id, created_at desc);

create table public.digital_surprise_details (
  surprise_id uuid primary key references public.digital_surprises (id) on delete cascade,
  couple_id uuid not null references public.couples (id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 100),
  content text not null check (char_length(btrim(content)) between 1 and 5000),
  image_path text check (image_path is null or char_length(image_path) <= 400)
);

create table public.surprise_responses (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references public.couples (id) on delete cascade,
  surprise_kind text not null check (surprise_kind in ('appointment', 'gift')),
  surprise_id uuid not null,
  responder_id uuid not null references auth.users (id) on delete cascade,
  request_key uuid not null,
  reaction text check (reaction is null or reaction in ('heart', 'smile', 'surprised', 'laugh')),
  message text check (message is null or char_length(message) <= 1000),
  created_at timestamptz not null default now(),
  constraint surprise_responses_unique_request unique (responder_id, request_key),
  constraint surprise_responses_has_content check (reaction is not null or nullif(btrim(message), '') is not null)
);

alter table public.digital_surprises enable row level security;
alter table public.digital_surprise_details enable row level security;
alter table public.surprise_responses enable row level security;
revoke all on public.digital_surprises, public.digital_surprise_details, public.surprise_responses
  from anon, authenticated;
grant select on public.digital_surprises, public.digital_surprise_details, public.surprise_responses
  to authenticated;

create policy digital_surprises_select on public.digital_surprises for select to authenticated
  using (
    couple_id = (select public.current_couple_id())
    and public.is_couple_member(couple_id)
    and (sender_id = (select auth.uid()) or (recipient_id = (select auth.uid()) and status <> 'draft'))
  );

create policy digital_surprise_details_select on public.digital_surprise_details for select to authenticated
  using (
    couple_id = (select public.current_couple_id())
    and exists (
      select 1 from public.digital_surprises surprise
      where surprise.id = digital_surprise_details.surprise_id
        and surprise.couple_id = digital_surprise_details.couple_id
        and (
          surprise.sender_id = (select auth.uid())
          or (surprise.recipient_id = (select auth.uid()) and surprise.opened_at is not null)
        )
    )
  );

create policy surprise_responses_select on public.surprise_responses for select to authenticated
  using (
    couple_id = (select public.current_couple_id())
    and public.is_couple_member(couple_id)
  );

create function public.create_digital_surprise(
  p_request_key uuid,
  p_gift_type text,
  p_title text,
  p_content text,
  p_deliver_at timestamptz,
  p_image_path text,
  p_is_draft boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_couple_id uuid := public.current_couple_id();
  v_recipient_id uuid;
  v_surprise_id uuid;
  v_status text;
begin
  if v_user_id is null or v_couple_id is null then
    raise exception 'not_authenticated_or_in_couple' using errcode = 'P0001';
  end if;
  if p_request_key is null
    or p_gift_type is null
    or p_gift_type not in ('letter', 'voucher', 'memory', 'message', 'custom')
    or p_title is null or char_length(btrim(p_title)) not between 1 and 100
    or p_content is null or char_length(btrim(p_content)) not between 1 and 5000
    or p_deliver_at is null
    or p_is_draft is null
    or (p_image_path is not null and p_image_path !~ (
      '^' || v_couple_id::text || '/' || v_user_id::text
      || '/digital-gift-[0-9a-f-]{36}\.(jpg|png|webp)$'
    ))
  then
    raise exception 'invalid_digital_surprise' using errcode = 'P0001';
  end if;

  select member.user_id into v_recipient_id
  from public.couple_members member
  where member.couple_id = v_couple_id and member.user_id <> v_user_id
  limit 1;
  if v_recipient_id is null then
    raise exception 'partner_not_found' using errcode = 'P0001';
  end if;

  v_status := case
    when p_is_draft then 'draft'
    when p_deliver_at > now() then 'scheduled'
    else 'pending'
  end;
  insert into public.digital_surprises (
    couple_id, sender_id, recipient_id, request_key, gift_type, deliver_at, status
  ) values (
    v_couple_id, v_user_id, v_recipient_id, p_request_key, p_gift_type, p_deliver_at, v_status
  )
  on conflict (couple_id, sender_id, request_key) do nothing
  returning id into v_surprise_id;

  if v_surprise_id is null then
    select id into v_surprise_id from public.digital_surprises
    where couple_id = v_couple_id and sender_id = v_user_id and request_key = p_request_key;
    return v_surprise_id;
  end if;

  insert into public.digital_surprise_details (surprise_id, couple_id, title, content, image_path)
  values (v_surprise_id, v_couple_id, btrim(p_title), btrim(p_content), p_image_path)
  on conflict (surprise_id) do update set
    title = excluded.title,
    content = excluded.content,
    image_path = excluded.image_path;

  return v_surprise_id;
end;
$$;

create function public.sync_digital_surprises()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or public.current_couple_id() is null then
    raise exception 'not_authenticated_or_in_couple' using errcode = 'P0001';
  end if;
  update public.digital_surprises
  set status = 'pending'
  where couple_id = public.current_couple_id()
    and status = 'scheduled'
    and deliver_at <= now();
end;
$$;

create function public.open_digital_surprise(p_surprise_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_opened_at timestamptz;
begin
  update public.digital_surprises
  set opened_at = coalesce(opened_at, now()), status = 'opened'
  where id = p_surprise_id
    and couple_id = public.current_couple_id()
    and recipient_id = auth.uid()
    and status <> 'draft'
    and deliver_at <= now()
  returning opened_at into v_opened_at;
  if v_opened_at is null then
    raise exception 'surprise_not_ready_or_not_found' using errcode = 'P0001';
  end if;
  return v_opened_at;
end;
$$;

create function public.respond_to_surprise(
  p_surprise_kind text,
  p_surprise_id uuid,
  p_request_key uuid,
  p_reaction text,
  p_message text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_couple_id uuid := public.current_couple_id();
  v_owner_id uuid;
  v_opened boolean := false;
  v_response_id uuid;
begin
  if v_user_id is null or v_couple_id is null
    or p_request_key is null
    or p_surprise_kind not in ('appointment', 'gift')
    or (p_reaction is not null and p_reaction not in ('heart', 'smile', 'surprised', 'laugh'))
    or (p_message is not null and char_length(p_message) > 1000)
    or (p_reaction is null and nullif(btrim(p_message), '') is null)
  then
    raise exception 'invalid_surprise_response' using errcode = 'P0001';
  end if;

  if p_surprise_kind = 'appointment' then
    select appointment.created_by, appointment.opened_at is not null and appointment.reveal_at <= now()
    into v_owner_id, v_opened
    from public.appointments appointment
    where appointment.id = p_surprise_id
      and appointment.couple_id = v_couple_id
      and appointment.is_surprise;
  else
    select surprise.sender_id, surprise.opened_at is not null
    into v_owner_id, v_opened
    from public.digital_surprises surprise
    where surprise.id = p_surprise_id
      and surprise.couple_id = v_couple_id
      and surprise.deliver_at <= now();
  end if;

  if v_owner_id is null or v_owner_id = v_user_id or not v_opened then
    raise exception 'surprise_not_opened_or_not_found' using errcode = 'P0001';
  end if;

  insert into public.surprise_responses (
    couple_id, surprise_kind, surprise_id, responder_id, request_key, reaction, message
  ) values (
    v_couple_id, p_surprise_kind, p_surprise_id, v_user_id, p_request_key, p_reaction, nullif(btrim(p_message), '')
  )
  on conflict (responder_id, request_key) do nothing
  returning id into v_response_id;
  if v_response_id is null then
    select id into v_response_id from public.surprise_responses
    where responder_id = v_user_id and request_key = p_request_key;
  end if;
  return v_response_id;
end;
$$;

create function public.can_access_digital_gift_image(p_path text)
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
        select 1 from public.digital_surprise_details details
        join public.digital_surprises surprise on surprise.id = details.surprise_id
        where details.image_path = p_path
          and surprise.recipient_id = auth.uid()
          and surprise.opened_at is not null
      )
    );
$$;

create or replace function public.can_access_surprise_cover(p_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    split_part(p_path, '/', 1) = public.current_couple_id()::text
    and (
      split_part(p_path, '/', 2) = auth.uid()::text
      or exists (
        select 1
        from public.appointment_surprise_details details
        join public.appointments appointment on appointment.id = details.appointment_id
        where details.image_path = p_path
          and details.couple_id = public.current_couple_id()
          and appointment.opened_at is not null
      )
    );
$$;

revoke all on function public.create_or_update_surprise_appointment_with_budget(uuid, uuid, text, text, date, time, time, timestamptz, text, text, text, text, numeric)
  from public, anon, authenticated;
revoke all on function public.open_surprise_appointment(uuid) from public, anon, authenticated;
revoke all on function public.create_digital_surprise(uuid, text, text, text, timestamptz, text, boolean)
  from public, anon, authenticated;
revoke all on function public.sync_digital_surprises() from public, anon, authenticated;
revoke all on function public.open_digital_surprise(uuid) from public, anon, authenticated;
revoke all on function public.respond_to_surprise(text, uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.can_access_digital_gift_image(text) from public, anon, authenticated;
grant execute on function public.create_or_update_surprise_appointment_with_budget(uuid, uuid, text, text, date, time, time, timestamptz, text, text, text, text, numeric)
  to authenticated;
grant execute on function public.open_surprise_appointment(uuid) to authenticated;
grant execute on function public.create_digital_surprise(uuid, text, text, text, timestamptz, text, boolean)
  to authenticated;
grant execute on function public.sync_digital_surprises() to authenticated;
grant execute on function public.open_digital_surprise(uuid) to authenticated;
grant execute on function public.respond_to_surprise(text, uuid, uuid, text, text) to authenticated;
grant execute on function public.can_access_digital_gift_image(text) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('digital-gifts', 'digital-gifts', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy digital_gifts_select on storage.objects for select to authenticated
  using (bucket_id = 'digital-gifts' and public.can_access_digital_gift_image(name));
create policy digital_gifts_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'digital-gifts'
    and (storage.foldername(name))[1] = (select public.current_couple_id())::text
    and (storage.foldername(name))[2] = (select auth.uid())::text
  );
create policy digital_gifts_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'digital-gifts'
    and (storage.foldername(name))[1] = (select public.current_couple_id())::text
    and (storage.foldername(name))[2] = (select auth.uid())::text
  );

alter publication supabase_realtime add table public.digital_surprises;
alter publication supabase_realtime add table public.surprise_responses;