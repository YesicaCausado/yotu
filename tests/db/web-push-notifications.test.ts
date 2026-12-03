import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { asUser, createTestDb, createUser } from "./helpers";

let db: PGlite;
let creator: string;
let recipient: string;
let coupleId: string;

async function createCoupleAndPartner() {
  const [couple] = await asUser<{ id: string }>(
    db,
    creator,
    "select public.create_couple('Nosotros') as id",
  );
  coupleId = couple.id;
  const [invitation] = await asUser<{ token: string }>(
    db,
    creator,
    "select * from public.create_invitation()",
  );
  await asUser(db, recipient, "select public.accept_invitation($1)", [invitation.token]);
}

beforeEach(async () => {
  db = await createTestDb();
  creator = await createUser(db, "creador@example.com");
  recipient = await createUser(db, "pareja@example.com");
  await createCoupleAndPartner();
  await db.exec("delete from public.push_notification_events; delete from net.requests;");
});

describe("Notificaciones Web Push", () => {
  it("notifica citas compartidas al otro miembro y no expone las sorpresas", async () => {
    await asUser(
      db,
      creator,
      `insert into public.appointments
        (couple_id, request_key, title, date, start_time, category)
       values ($1, gen_random_uuid(), 'Cena', current_date, '19:00', 'comida')`,
      [coupleId],
    );

    const events = await db.query<{ recipient_id: string; category: string; path: string; status: string }>(
      "select recipient_id, category, path, status from public.push_notification_events",
    );
    expect(events.rows).toEqual([{
      recipient_id: recipient,
      category: "appointment",
      path: "/citas/",
      status: "pending",
    }]);
    const [event] = (await db.query<{ title: string; body: string }>(
      "select title, body from public.push_notification_events",
    )).rows;
    expect(event.title).toBe("Nueva cita compartida");
    expect(event.body).not.toContain("Cena");

    const { rows: [surprise] } = await db.query<{ id: string }>(
      `insert into public.appointments
        (couple_id, request_key, created_by, title, date, start_time, category, is_surprise, reveal_at)
       values ($1, gen_random_uuid(), $2, 'Sorpresa pendiente', current_date, '20:00', 'otra', true, now() + interval '1 day')
       returning id`,
      [coupleId, creator],
    );
    const afterSurprise = await db.query<{ recipient_id: string; category: string; path: string }>(
      "select recipient_id, category, path from public.push_notification_events order by created_at",
    );
    expect(afterSurprise.rows).toHaveLength(2);
    expect(afterSurprise.rows[1]).toEqual({
      recipient_id: recipient,
      category: "surprise",
      path: "/cajita/",
    });
    expect(surprise.id).toBeTruthy();
  });

  it("notifica gustos solo cuando el widget está compartido", async () => {
    await asUser(
      db,
      creator,
      `insert into public.personal_taste_widgets
        (couple_id, owner_id, widget_type, category, title, is_shared)
       values ($1, auth.uid(), 'favorites', 'Comida', 'Mis favoritos', false)`,
      [coupleId],
    );
    expect(await db.query("select id from public.push_notification_events")).toMatchObject({ rows: [] });

    await asUser(
      db,
      creator,
      `update public.personal_taste_widgets set is_shared = true
       where owner_id = auth.uid()`,
    );
    const events = await db.query<{ recipient_id: string; category: string; path: string }>(
      "select recipient_id, category, path from public.push_notification_events",
    );
    expect(events.rows).toEqual([{
      recipient_id: recipient,
      category: "taste",
      path: "/perfil/gustos/",
    }]);
  });

  it("notifica eventos personales compartidos, pero no los privados", async () => {
    await asUser(
      db,
      creator,
      `select public.save_personal_activity(
        null, gen_random_uuid(), 'Plan privado', null, current_date,
        '10:00', '11:00', 'personal', null, null, '#FF057F', 'private'
      )`,
    );
    expect((await db.query("select id from public.push_notification_events")).rows).toEqual([]);

    await asUser(
      db,
      creator,
      `select public.save_personal_activity(
        null, gen_random_uuid(), 'Plan compartido', null, current_date,
        '12:00', '13:00', 'exercise', null, null, '#FF057F', 'shared'
      )`,
    );
    const events = await db.query<{ recipient_id: string; category: string; path: string }>(
      "select recipient_id, category, path from public.push_notification_events",
    );
    expect(events.rows).toEqual([{
      recipient_id: recipient,
      category: "appointment",
      path: "/calendario/",
    }]);
  });

  it("entrega sorpresas programadas aunque la pareja no tenga la app abierta", async () => {
    const [gift] = await asUser<{ id: string }>(
      db,
      creator,
      `select public.create_digital_surprise(
        gen_random_uuid(), 'letter', 'Carta', 'Contenido privado',
        now() + interval '1 day', null, false
      ) as id`,
    );
    await db.query(
      "update public.digital_surprises set deliver_at = now() - interval '1 minute' where id = $1",
      [gift.id],
    );

    await db.query("select public.process_scheduled_push_notifications()");

    const [row] = (await db.query<{ status: string; body: string }>(
      `select surprise.status, event.body
       from public.digital_surprises surprise
       join public.push_notification_events event
         on event.recipient_id = surprise.recipient_id
       where surprise.id = $1
       order by event.created_at desc`,
      [gift.id],
    )).rows;
    expect(row.status).toBe("pending");
    expect(row.body).toBe("Ya puedes abrir el regalo que preparó tu pareja.");
  });

  it("avisa al creador cuando la pareja abre una cita sorpresa o da un toque", async () => {
    const { rows: [appointment] } = await db.query<{ id: string }>(
      `insert into public.appointments
        (couple_id, request_key, created_by, title, date, start_time, category, is_surprise, reveal_at)
       values ($1, gen_random_uuid(), $2, 'Sorpresa pendiente', current_date, '20:00', 'otra', true, now() - interval '1 minute')
       returning id`,
      [coupleId, creator],
    );
    await asUser(db, recipient, "select public.open_surprise_appointment($1)", [appointment.id]);
    expect((await db.query<{ recipient_id: string; category: string }>(
      `select recipient_id, category from public.push_notification_events
       where recipient_id = $1 and body = 'Tu pareja descubrió la cita que preparaste.'`,
      [creator],
    )).rows).toEqual([{ recipient_id: creator, category: "surprise" }]);

    const [gift] = await asUser<{ id: string }>(
      db,
      creator,
      `select public.create_digital_surprise(
        gen_random_uuid(), 'letter', 'Carta', 'Contenido privado',
        now() + interval '1 day', null, false
      ) as id`,
    );
    await asUser(db, recipient, "select public.send_surprise_nudge('gift', $1)", [gift.id]);
    expect((await db.query<{ recipient_id: string; category: string; path: string }>(
      `select recipient_id, category, path from public.push_notification_events
       where recipient_id = $1 and path = '/inicio/'`,
      [creator],
    )).rows).toEqual([{
      recipient_id: creator,
      category: "surprise",
      path: "/inicio/",
    }]);
  });

  it("avisa por Hablemos y presupuestos sin enviar avisos al autor", async () => {
    await asUser(
      db,
      creator,
      `select public.save_couple_talk_entry(
        null, gen_random_uuid(), 'share', 'important', 'Un tema compartido',
        array['sadness']::text[], array['listen']::text[], 'talk_now', null
      )`,
    );
    expect((await db.query<{ recipient_id: string; category: string; path: string }>(
      "select recipient_id, category, path from public.push_notification_events",
    )).rows).toEqual([{
      recipient_id: recipient,
      category: "talk",
      path: "/hablemos/",
    }]);

    await db.exec("delete from public.push_notification_events");
    const [appointment] = await asUser<{ id: string }>(
      db,
      creator,
      `insert into public.appointments
        (couple_id, request_key, title, date, start_time, category)
       values ($1, gen_random_uuid(), 'Cita', current_date, '19:00', 'romantica')
       returning id`,
      [coupleId],
    );
    await db.exec("delete from public.push_notification_events");
    await asUser(
      db,
      creator,
      "select public.create_appointment_budget_proposal($1, gen_random_uuid(), 70000, 30000, null)",
      [appointment.id],
    );
    expect((await db.query<{ recipient_id: string; category: string; path: string }>(
      "select recipient_id, category, path from public.push_notification_events",
    )).rows).toEqual([{
      recipient_id: recipient,
      category: "budget",
      path: "/citas/",
    }]);
  });

  it("avisa al integrante existente cuando la pareja queda vinculada", async () => {
    const inviter = await createUser(db, "invitante@example.com");
    const joiner = await createUser(db, "quien-se-une@example.com");
    const [newCouple] = await asUser<{ id: string }>(
      db,
      inviter,
      "select public.create_couple('Otra pareja') as id",
    );
    const [invitation] = await asUser<{ token: string }>(
      db,
      inviter,
      "select * from public.create_invitation()",
    );
    await asUser(db, joiner, "select public.accept_invitation($1)", [invitation.token]);

    expect((await db.query<{ recipient_id: string; category: string; path: string }>(
      "select recipient_id, category, path from public.push_notification_events where couple_id = $1",
      [newCouple.id],
    )).rows).toEqual([{
      recipient_id: inviter,
      category: "couple",
      path: "/pareja/",
    }]);
  });

  it("guarda una suscripción solo para la cuenta autenticada y envía al gateway configurado", async () => {
    const endpoint = "https://push.example.test/subscription";
    await asUser(db, recipient, "select public.save_push_subscription($1, $2, $3)", [
      endpoint,
      "A".repeat(87),
      "B".repeat(22),
    ]);

    expect(await asUser<{ endpoint: string }>(
      db,
      recipient,
      "select endpoint from public.push_subscriptions",
    )).toEqual([{ endpoint }]);
    expect(await asUser(db, creator, "select endpoint from public.push_subscriptions")).toEqual([]);

    await db.exec(`
      insert into vault.decrypted_secrets (name, decrypted_secret) values
        ('push_function_url', 'https://project.supabase.co/functions/v1/send-push'),
        ('push_hook_secret', 'test-hook-secret')
    `);
    await asUser(
      db,
      creator,
      `insert into public.appointments
        (couple_id, request_key, title, date, start_time, category)
       values ($1, gen_random_uuid(), 'Paseo', current_date, '19:00', 'paseo')`,
      [coupleId],
    );

    const [request] = (await db.query<{ url: string; headers: { "x-push-hook-secret": string }; body: { event_id: string } }>(
      "select url, headers, body from net.requests",
    )).rows;
    expect(request.url).toBe("https://project.supabase.co/functions/v1/send-push");
    expect(request.headers["x-push-hook-secret"]).toBe("test-hook-secret");
    expect(request.body.event_id).toMatch(/^[0-9a-f-]{36}$/i);
    expect((await db.query<{ status: string }>(
      "select status from public.push_notification_events",
    )).rows).toEqual([{ status: "queued" }]);
  });
});
