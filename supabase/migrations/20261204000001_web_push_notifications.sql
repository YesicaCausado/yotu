create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  endpoint text not null unique check (endpoint ~ '^https://'),
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index push_subscriptions_user_idx on public.push_subscriptions (user_id);
create trigger push_subscriptions_updated_at
  before update on public.push_subscriptions
  for each row execute function public.set_updated_at();

alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
grant select, delete on public.push_subscriptions to authenticated;
grant all on public.push_subscriptions to service_role;

create policy push_subscriptions_owner on public.push_subscriptions
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create function public.save_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'not_authenticated' using errcode = 'P0001';
  end if;
  if p_endpoint is null or char_length(p_endpoint) > 2048
    or p_endpoint !~ '^https://'
    or p_p256dh is null or char_length(p_p256dh) not between 20 and 200
    or p_p256dh !~ '^[A-Za-z0-9_-]+$'
    or p_auth is null or char_length(p_auth) not between 16 and 200
    or p_auth !~ '^[A-Za-z0-9_-]+$'
  then
    raise exception 'invalid_push_subscription' using errcode = 'P0001';
  end if;

  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
  values (v_user_id, p_endpoint, p_p256dh, p_auth)
  on conflict (endpoint) do update
    set user_id = excluded.user_id,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        updated_at = now();
end;
$$;

revoke all on function public.save_push_subscription(text, text, text)
  from public, anon, authenticated;
grant execute on function public.save_push_subscription(text, text, text) to authenticated;

create table public.push_notification_events (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references public.couples (id) on delete cascade,
  recipient_id uuid not null references auth.users (id) on delete cascade,
  category text not null check (category in (
    'appointment', 'surprise', 'talk', 'budget', 'taste', 'couple'
  )),
  title text not null check (char_length(title) between 1 and 80),
  body text not null check (char_length(body) between 1 and 180),
  path text not null check (path in (
    '/inicio/', '/citas/', '/cajita/', '/calendario/', '/hablemos/', '/perfil/gustos/', '/pareja/'
  )),
  status text not null default 'pending' check (status in (
    'pending', 'queued', 'sending', 'sent', 'no_subscribers', 'failed'
  )),
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz
);

create trigger push_notification_events_updated_at
  before update on public.push_notification_events
  for each row execute function public.set_updated_at();

create index push_notification_events_pending_idx
  on public.push_notification_events (created_at)
  where status in ('pending', 'queued', 'failed');

alter table public.push_notification_events enable row level security;
revoke all on public.push_notification_events from anon, authenticated;
grant all on public.push_notification_events to service_role;

create function public.enqueue_push_notification(
  p_couple_id uuid,
  p_recipient_id uuid,
  p_actor_id uuid,
  p_category text,
  p_title text,
  p_body text,
  p_path text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_actor_id is null or p_recipient_id is null or p_actor_id = p_recipient_id then
    return;
  end if;

  insert into public.push_notification_events (
    couple_id, recipient_id, category, title, body, path
  )
  select p_couple_id, p_recipient_id, p_category, p_title, p_body, p_path
  where exists (
    select 1 from public.couple_members member
    where member.couple_id = p_couple_id
      and member.user_id = p_actor_id
  )
  and exists (
    select 1 from public.couple_members member
    where member.couple_id = p_couple_id
      and member.user_id = p_recipient_id
  );
end;
$$;

create function public.request_push_delivery(p_event_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_function_url text;
  v_hook_secret text;
  v_status text;
  v_updated_at timestamptz;
  v_attempts integer;
begin
  select status, updated_at, attempts
    into v_status, v_updated_at, v_attempts
  from public.push_notification_events
  where id = p_event_id;
  if not found or v_attempts >= 5 or v_status = 'sending'
    or (v_status = 'queued' and v_updated_at > now() - interval '2 minutes')
    or v_status not in ('pending', 'queued', 'failed')
  then
    return;
  end if;

  select decrypted_secret into v_function_url
  from vault.decrypted_secrets
  where name = 'push_function_url'
  order by created_at desc
  limit 1;

  select decrypted_secret into v_hook_secret
  from vault.decrypted_secrets
  where name = 'push_hook_secret'
  order by created_at desc
  limit 1;

  if v_function_url is null or v_hook_secret is null then
    return;
  end if;

  perform net.http_post(
    url := v_function_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-push-hook-secret', v_hook_secret
    ),
    body := jsonb_build_object('event_id', p_event_id)
  );

  update public.push_notification_events
  set status = 'queued'
  where id = p_event_id and status in ('pending', 'queued', 'failed');
end;
$$;

create function public.dispatch_push_notification_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.request_push_delivery(new.id);
  return new;
end;
$$;

create trigger push_notification_events_dispatch
  after insert on public.push_notification_events
  for each row execute function public.dispatch_push_notification_event();

create function public.notify_push_for_appointment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_partner_id uuid;
begin
  if new.is_surprise or new.created_by is null then
    return new;
  end if;

  if tg_op = 'UPDATE' and
    (old.title, old.description, old.date, old.start_time, old.end_time, old.location, old.category,
      old.image_path, old.budget, old.budget_mode, old.budget_currency, old.notes, old.status)
      is not distinct from
    (new.title, new.description, new.date, new.start_time, new.end_time, new.location, new.category,
      new.image_path, new.budget, new.budget_mode, new.budget_currency, new.notes, new.status)
  then
    return new;
  end if;

  select member.user_id into v_partner_id
  from public.couple_members member
  where member.couple_id = new.couple_id
    and member.user_id <> new.created_by
  limit 1;

  perform public.enqueue_push_notification(
    new.couple_id,
    v_partner_id,
    new.created_by,
    'appointment',
    case when tg_op = 'INSERT' then 'Nueva cita compartida' else 'Cita actualizada' end,
    case when tg_op = 'INSERT' then 'Tu pareja agregó una cita a vuestro espacio.' else 'Tu pareja actualizó una cita compartida.' end,
    '/citas/'
  );
  return new;
end;
$$;

create trigger appointments_push_notification
  after insert or update of title, description, date, start_time, end_time, location, category,
    image_path, budget, budget_mode, budget_currency, notes, status
  on public.appointments
  for each row execute function public.notify_push_for_appointment();

create function public.notify_push_for_opened_appointment_surprise()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.opened_at is null and new.opened_at is not null and new.is_surprise then
    perform public.enqueue_push_notification(
      new.couple_id, new.created_by, auth.uid(), 'surprise',
      'Abrieron tu cita sorpresa',
      'Tu pareja descubrió la cita que preparaste.',
      '/cajita/'
    );
  end if;
  return new;
end;
$$;

create trigger appointment_surprise_opened_push
  after update of opened_at on public.appointments
  for each row execute function public.notify_push_for_opened_appointment_surprise();

create function public.notify_push_for_surprise_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_title text;
  v_body text;
begin
  if new.event_type = 'surprise_received' then
    v_title := 'Una sorpresa te espera';
    v_body := 'Tu pareja preparó una cita sorpresa para ti.';
  elsif new.event_type = 'surprise_revealed' then
    v_title := 'Tu sorpresa está lista';
    v_body := 'Ya puedes abrir tu cita sorpresa.';
  elsif new.event_type = 'date_approaching' then
    v_title := 'Se acerca una cita especial';
    v_body := 'Pronto llegará el momento de vuestra cita sorpresa.';
  else
    v_title := 'Hoy tienen una cita especial';
    v_body := 'Llegó el momento de disfrutar vuestra cita sorpresa.';
  end if;

  perform public.enqueue_push_notification(
    new.couple_id, new.recipient_id, new.actor_id,
    'surprise', v_title, v_body, '/cajita/'
  );
  return new;
end;
$$;

create trigger appointment_surprise_notifications_push
  after insert on public.appointment_surprise_notifications
  for each row execute function public.notify_push_for_surprise_notification();

create function public.notify_push_for_digital_surprise()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and new.status <> 'draft' then
    perform public.enqueue_push_notification(
      new.couple_id, new.recipient_id, new.sender_id, 'surprise',
      case when new.status = 'scheduled' then 'Una sorpresa está programada' else 'Una sorpresa te espera' end,
      'Tu pareja preparó algo especial para ti.',
      '/cajita/'
    );
  elsif tg_op = 'UPDATE' and old.status = 'scheduled' and new.status = 'pending' then
    perform public.enqueue_push_notification(
      new.couple_id, new.recipient_id, new.sender_id, 'surprise',
      'Tu sorpresa ya está disponible',
      'Ya puedes abrir el regalo que preparó tu pareja.',
      '/cajita/'
    );
  elsif tg_op = 'UPDATE' and old.opened_at is null and new.opened_at is not null then
    perform public.enqueue_push_notification(
      new.couple_id, new.sender_id, new.recipient_id, 'surprise',
      'Abrieron tu sorpresa',
      'Tu pareja descubrió el regalo que preparaste.',
      '/cajita/'
    );
  end if;
  return new;
end;
$$;

create trigger digital_surprises_push_notification
  after insert or update of status, opened_at on public.digital_surprises
  for each row execute function public.notify_push_for_digital_surprise();

create function public.process_scheduled_push_notifications()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event_id uuid;
begin
  for v_event_id in
    select event.id
    from public.push_notification_events event
    where event.attempts < 5
      and (
        event.status in ('pending', 'failed')
        or (
          event.status = 'queued'
          and event.updated_at <= now() - interval '2 minutes'
        )
      )
    order by event.created_at
    limit 100
  loop
    perform public.request_push_delivery(v_event_id);
  end loop;

  update public.digital_surprises
  set status = 'pending'
  where status = 'scheduled'
    and deliver_at <= now();

  insert into public.appointment_surprise_notifications (
    couple_id, appointment_id, recipient_id, actor_id, event_type
  )
  select appointment.couple_id, appointment.id, member.user_id, appointment.created_by, event.event_type
  from public.appointments appointment
  left join public.appointment_surprise_details details
    on details.appointment_id = appointment.id
  join public.couple_members member
    on member.couple_id = appointment.couple_id
  cross join lateral (
    values
      ('surprise_revealed'::text, appointment.is_surprise
        and appointment.reveal_at <= now() and appointment.opened_at is null),
      ('date_approaching'::text,
        coalesce(details.starts_at, appointment.starts_at) > now()
        and coalesce(details.starts_at, appointment.starts_at) <= now() + interval '24 hours'),
      ('date_started'::text,
        coalesce(details.starts_at, appointment.starts_at) <= now()
        and coalesce(details.starts_at, appointment.starts_at) > now() - interval '24 hours')
  ) event(event_type, is_due)
  where appointment.status = 'planned'
    and event.is_due
  on conflict do nothing;
end;
$$;

revoke all on function public.process_scheduled_push_notifications()
  from public, anon, authenticated;

select cron.schedule(
  'yotu-scheduled-push-notifications',
  '* * * * *',
  'select public.process_scheduled_push_notifications()'
);

create function public.notify_push_for_surprise_response()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_recipient_id uuid;
begin
  if new.surprise_kind = 'appointment' then
    select appointment.created_by into v_recipient_id
    from public.appointments appointment
    where appointment.id = new.surprise_id
      and appointment.couple_id = new.couple_id;
  else
    select surprise.sender_id into v_recipient_id
    from public.digital_surprises surprise
    where surprise.id = new.surprise_id
      and surprise.couple_id = new.couple_id;
  end if;

  perform public.enqueue_push_notification(
    new.couple_id, v_recipient_id, new.responder_id, 'surprise',
    'Tu pareja respondió a tu sorpresa',
    'Hay una nueva reacción o mensaje en Nuestra cajita.',
    '/cajita/'
  );
  return new;
end;
$$;

create trigger surprise_responses_push_notification
  after insert on public.surprise_responses
  for each row execute function public.notify_push_for_surprise_response();

create function public.notify_push_for_surprise_nudge()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.enqueue_push_notification(
    new.couple_id, new.recipient_id, new.sender_id, 'surprise',
    'Tu pareja te dio un toque',
    'Está esperando con ilusión una sorpresa.',
    '/inicio/'
  );
  return new;
end;
$$;

create trigger surprise_nudges_push_notification
  after insert on public.surprise_nudges
  for each row execute function public.notify_push_for_surprise_nudge();

create function public.notify_push_for_couple_talk()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_title text;
  v_body text;
begin
  if new.event_type = 'entry_shared' then
    v_title := 'Tu pareja compartió algo en Hablemos';
    v_body := 'Cuando quieras, puedes abrirlo con calma.';
  elsif new.event_type = 'message_received' then
    v_title := 'Hay una nueva respuesta en Hablemos';
    v_body := 'Tu pareja dejó un mensaje en vuestra conversación.';
  elsif new.event_type = 'agreement_proposed' then
    v_title := 'Nuevo acuerdo propuesto';
    v_body := 'Tu pareja propuso un acuerdo para revisar juntos.';
  else
    v_title := 'Hablemos tiene una novedad';
    v_body := 'Tu pareja actualizó una conversación compartida.';
  end if;

  perform public.enqueue_push_notification(
    new.couple_id, new.recipient_id, new.actor_id,
    'talk', v_title, v_body, '/hablemos/'
  );
  return new;
end;
$$;

create trigger couple_talk_notifications_push
  after insert on public.couple_talk_notifications
  for each row execute function public.notify_push_for_couple_talk();

create function public.notify_push_for_budget()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_title text;
  v_body text;
begin
  if new.event_type in ('proposal_received', 'counteroffer_received') then
    v_title := 'Nueva propuesta para una cita';
    v_body := 'Tu pareja compartió una propuesta de presupuesto.';
  elsif new.event_type = 'agreement_confirmed' then
    v_title := 'Presupuesto acordado';
    v_body := 'Hay una actualización en el presupuesto de una cita.';
  else
    v_title := 'Actualización del presupuesto';
    v_body := 'Tu pareja actualizó el presupuesto de una cita.';
  end if;

  perform public.enqueue_push_notification(
    new.couple_id, new.recipient_id, new.actor_id,
    'budget', v_title, v_body, '/citas/'
  );
  return new;
end;
$$;

create trigger appointment_budget_notifications_push
  after insert on public.appointment_budget_notifications
  for each row execute function public.notify_push_for_budget();

create function public.notify_push_for_expense()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_partner_id uuid;
begin
  select member.user_id into v_partner_id
  from public.couple_members member
  where member.couple_id = new.couple_id
    and member.user_id <> new.created_by
  limit 1;

  perform public.enqueue_push_notification(
    new.couple_id, v_partner_id, new.created_by, 'budget',
    'Nuevo gasto compartido',
    'Tu pareja registró un gasto relacionado con una cita.',
    '/citas/'
  );
  return new;
end;
$$;

create trigger appointment_expenses_push_notification
  after insert on public.appointment_expenses
  for each row execute function public.notify_push_for_expense();

create function public.notify_push_for_taste_widget()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_couple_id uuid;
  v_owner_id uuid;
  v_is_shared boolean;
  v_partner_id uuid;
  v_changed boolean;
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;

  if tg_op = 'INSERT' then
    v_couple_id := new.couple_id;
    v_owner_id := new.owner_id;
    v_is_shared := new.is_shared;
    v_changed := new.is_shared;
  elsif tg_op = 'UPDATE' then
    v_couple_id := new.couple_id;
    v_owner_id := new.owner_id;
    v_is_shared := new.is_shared or old.is_shared;
    v_changed := (old.is_shared, old.category, old.title, old.description, old.icon)
      is distinct from (new.is_shared, new.category, new.title, new.description, new.icon);
  else
    v_couple_id := old.couple_id;
    v_owner_id := old.owner_id;
    v_is_shared := old.is_shared;
    v_changed := old.is_shared;
  end if;
  if not v_is_shared or not v_changed then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  select member.user_id into v_partner_id
  from public.couple_members member
  where member.couple_id = v_couple_id and member.user_id <> v_owner_id
  limit 1;
  perform public.enqueue_push_notification(
    v_couple_id, v_partner_id, v_owner_id, 'taste',
    'Actualización en Mis gustos',
    'Tu pareja compartió o actualizó información en sus gustos.',
    '/perfil/gustos/'
  );
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create trigger personal_taste_widgets_push_notification
  after insert or update or delete on public.personal_taste_widgets
  for each row execute function public.notify_push_for_taste_widget();

create function public.notify_push_for_taste_item()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_widget_id uuid;
  v_couple_id uuid;
  v_owner_id uuid;
  v_is_shared boolean;
  v_partner_id uuid;
  v_changed boolean;
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;

  if tg_op = 'INSERT' then
    v_widget_id := new.widget_id;
    v_couple_id := new.couple_id;
    v_owner_id := new.owner_id;
    v_changed := true;
  elsif tg_op = 'UPDATE' then
    v_widget_id := new.widget_id;
    v_couple_id := new.couple_id;
    v_owner_id := new.owner_id;
    v_changed := (old.category, old.title, old.description, old.image_path, old.is_favorite, old.is_priority, old.is_completed)
      is distinct from (new.category, new.title, new.description, new.image_path, new.is_favorite, new.is_priority, new.is_completed);
  else
    v_widget_id := old.widget_id;
    v_couple_id := old.couple_id;
    v_owner_id := old.owner_id;
    v_changed := true;
  end if;

  select widget.is_shared into v_is_shared
  from public.personal_taste_widgets widget
  where widget.id = v_widget_id
    and widget.couple_id = v_couple_id
    and widget.owner_id = v_owner_id;
  if not coalesce(v_is_shared, false) or not v_changed then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  select member.user_id into v_partner_id
  from public.couple_members member
  where member.couple_id = v_couple_id and member.user_id <> v_owner_id
  limit 1;
  perform public.enqueue_push_notification(
    v_couple_id, v_partner_id, v_owner_id, 'taste',
    'Actualización en Mis gustos',
    'Tu pareja compartió o actualizó una preferencia.',
    '/perfil/gustos/'
  );
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create trigger personal_taste_items_push_notification
  after insert or update or delete on public.personal_taste_items
  for each row execute function public.notify_push_for_taste_item();

create function public.notify_push_for_personal_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_couple_id uuid;
  v_owner_id uuid;
  v_visibility text;
  v_partner_id uuid;
  v_changed boolean := true;
  v_removed boolean := false;
begin
  if tg_op = 'DELETE' then
    v_couple_id := old.couple_id;
    v_owner_id := old.user_id;
    v_visibility := old.visibility;
    v_removed := true;
  else
    v_couple_id := new.couple_id;
    v_owner_id := new.user_id;
    v_visibility := new.visibility;
    if tg_op = 'UPDATE' then
      v_changed := (old.activity_date, old.start_time, old.end_time, old.visibility)
        is distinct from (new.activity_date, new.start_time, new.end_time, new.visibility);
      if old.visibility = 'shared' and new.visibility <> 'shared' then
        v_visibility := old.visibility;
      end if;
    end if;
  end if;

  if v_visibility <> 'shared' or not v_changed then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  select member.user_id into v_partner_id
  from public.couple_members member
  where member.couple_id = v_couple_id and member.user_id <> v_owner_id
  limit 1;
  perform public.enqueue_push_notification(
    v_couple_id, v_partner_id, v_owner_id, 'appointment',
    case when v_removed then 'Actividad compartida eliminada' else 'Actividad compartida actualizada' end,
    case when v_removed then 'Tu pareja quitó una actividad compartida del calendario.' else 'Tu pareja actualizó una actividad compartida del calendario.' end,
    '/calendario/'
  );
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create trigger personal_activities_push_notification
  after update of activity_date, start_time, end_time, visibility or delete
  on public.personal_activities
  for each row execute function public.notify_push_for_personal_activity();

create function public.notify_push_for_shared_activity_details()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_activity public.personal_activities%rowtype;
  v_partner_id uuid;
  v_changed boolean := true;
begin
  if tg_op = 'DELETE' then
    v_activity.id := old.activity_id;
    v_activity.user_id := old.user_id;
    select activity.couple_id, activity.visibility
      into v_activity.couple_id, v_activity.visibility
    from public.personal_activities activity where activity.id = old.activity_id;
  else
    select activity.* into v_activity
    from public.personal_activities activity
    where activity.id = new.activity_id;
    if tg_op = 'UPDATE' then
      v_changed := (old.title, old.description, old.category, old.location, old.color)
        is distinct from (new.title, new.description, new.category, new.location, new.color);
    end if;
  end if;

  if v_activity.id is null or v_activity.visibility <> 'shared' or not v_changed then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  select member.user_id into v_partner_id
  from public.couple_members member
  where member.couple_id = v_activity.couple_id
    and member.user_id <> v_activity.user_id
  limit 1;
  perform public.enqueue_push_notification(
    v_activity.couple_id, v_partner_id, v_activity.user_id, 'appointment',
    'Actividad compartida actualizada',
    'Tu pareja compartió o actualizó una actividad del calendario.',
    '/calendario/'
  );
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create trigger personal_activity_details_push_notification
  after insert or update on public.personal_activity_details
  for each row execute function public.notify_push_for_shared_activity_details();

create function public.notify_push_for_couple_membership()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_partner_id uuid;
begin
  select member.user_id into v_partner_id
  from public.couple_members member
  where member.couple_id = new.couple_id
    and member.user_id <> new.user_id
  limit 1;

  perform public.enqueue_push_notification(
    new.couple_id, v_partner_id, new.user_id, 'couple',
    'Tu pareja se unió a Yotu',
    'Ya pueden compartir su espacio en pareja.',
    '/pareja/'
  );
  return new;
end;
$$;

create trigger couple_members_push_notification
  after insert on public.couple_members
  for each row execute function public.notify_push_for_couple_membership();

create function public.notify_push_for_couple_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_partner_id uuid;
begin
  if (old.name, old.anniversary_date, old.timezone)
    is not distinct from (new.name, new.anniversary_date, new.timezone) then
    return new;
  end if;

  select member.user_id into v_partner_id
  from public.couple_members member
  where member.couple_id = new.id
    and member.user_id <> v_actor_id
  limit 1;
  perform public.enqueue_push_notification(
    new.id, v_partner_id, v_actor_id, 'couple',
    'Vuestro espacio de pareja cambió',
    'Tu pareja actualizó los datos compartidos de la pareja.',
    '/pareja/'
  );
  return new;
end;
$$;

create trigger couples_push_notification
  after update of name, anniversary_date, timezone on public.couples
  for each row execute function public.notify_push_for_couple_update();

revoke all on function public.enqueue_push_notification(uuid, uuid, uuid, text, text, text, text)
  from public, anon, authenticated;
revoke all on function public.request_push_delivery(uuid)
  from public, anon, authenticated;
revoke all on function public.dispatch_push_notification_event()
  from public, anon, authenticated;
revoke all on function public.notify_push_for_appointment()
  from public, anon, authenticated;
revoke all on function public.notify_push_for_opened_appointment_surprise()
  from public, anon, authenticated;
revoke all on function public.notify_push_for_surprise_notification()
  from public, anon, authenticated;
revoke all on function public.notify_push_for_digital_surprise()
  from public, anon, authenticated;
revoke all on function public.notify_push_for_surprise_response()
  from public, anon, authenticated;
revoke all on function public.notify_push_for_surprise_nudge()
  from public, anon, authenticated;
revoke all on function public.notify_push_for_couple_talk()
  from public, anon, authenticated;
revoke all on function public.notify_push_for_budget()
  from public, anon, authenticated;
revoke all on function public.notify_push_for_expense()
  from public, anon, authenticated;
revoke all on function public.notify_push_for_taste_widget()
  from public, anon, authenticated;
revoke all on function public.notify_push_for_taste_item()
  from public, anon, authenticated;
revoke all on function public.notify_push_for_personal_activity()
  from public, anon, authenticated;
revoke all on function public.notify_push_for_shared_activity_details()
  from public, anon, authenticated;
revoke all on function public.notify_push_for_couple_membership()
  from public, anon, authenticated;
revoke all on function public.notify_push_for_couple_update()
  from public, anon, authenticated;
