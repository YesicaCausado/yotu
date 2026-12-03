create table public.surprise_nudges (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references public.couples (id) on delete cascade,
  surprise_kind text not null check (surprise_kind in ('appointment', 'gift')),
  surprise_id uuid not null,
  sender_id uuid not null references auth.users (id) on delete cascade,
  recipient_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  seen_at timestamptz,
  constraint surprise_nudges_distinct_members check (sender_id <> recipient_id),
  constraint surprise_nudges_once unique (surprise_kind, surprise_id, sender_id)
);

create index surprise_nudges_recipient_unseen_idx
  on public.surprise_nudges (recipient_id, created_at desc)
  where seen_at is null;

alter table public.surprise_nudges enable row level security;
revoke all on public.surprise_nudges from anon, authenticated;
grant select on public.surprise_nudges to authenticated;
grant update (seen_at) on public.surprise_nudges to authenticated;

create policy surprise_nudges_select on public.surprise_nudges
  for select to authenticated using (
    couple_id = (select public.current_couple_id())
    and public.is_couple_member(couple_id)
    and (sender_id = (select auth.uid()) or recipient_id = (select auth.uid()))
  );

create policy surprise_nudges_mark_seen on public.surprise_nudges
  for update to authenticated using (
    recipient_id = (select auth.uid())
    and couple_id = (select public.current_couple_id())
  ) with check (
    recipient_id = (select auth.uid())
    and couple_id = (select public.current_couple_id())
  );

create function public.send_surprise_nudge(
  p_surprise_kind text,
  p_surprise_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_couple_id uuid := public.current_couple_id();
  v_creator_id uuid;
  v_nudge_id uuid;
begin
  if v_user_id is null or v_couple_id is null or p_surprise_id is null then
    raise exception 'not_authenticated_or_in_couple' using errcode = 'P0001';
  end if;

  if p_surprise_kind = 'appointment' then
    select appointment.created_by into v_creator_id
    from public.appointments appointment
    where appointment.id = p_surprise_id
      and appointment.couple_id = v_couple_id
      and appointment.is_surprise
      and appointment.reveal_at is not null
      and appointment.opened_at is null
      and appointment.created_by is distinct from v_user_id;
  elsif p_surprise_kind = 'gift' then
    select surprise.sender_id into v_creator_id
    from public.digital_surprises surprise
    where surprise.id = p_surprise_id
      and surprise.couple_id = v_couple_id
      and surprise.recipient_id = v_user_id
      and surprise.status <> 'draft'
      and surprise.opened_at is null;
  else
    raise exception 'invalid_surprise_nudge' using errcode = 'P0001';
  end if;

  if v_creator_id is null or not exists (
    select 1
    from public.couple_members member
    where member.couple_id = v_couple_id
      and member.user_id = v_creator_id
  ) then
    raise exception 'surprise_not_available' using errcode = 'P0001';
  end if;

  insert into public.surprise_nudges (
    couple_id, surprise_kind, surprise_id, sender_id, recipient_id
  ) values (
    v_couple_id, p_surprise_kind, p_surprise_id, v_user_id, v_creator_id
  )
  on conflict (surprise_kind, surprise_id, sender_id) do nothing
  returning id into v_nudge_id;

  if v_nudge_id is null then
    select nudge.id into v_nudge_id
    from public.surprise_nudges nudge
    where nudge.surprise_kind = p_surprise_kind
      and nudge.surprise_id = p_surprise_id
      and nudge.sender_id = v_user_id;
  end if;

  return v_nudge_id;
end;
$$;

revoke all on function public.send_surprise_nudge(text, uuid) from public, anon, authenticated;
grant execute on function public.send_surprise_nudge(text, uuid) to authenticated;

alter publication supabase_realtime add table public.surprise_nudges;
