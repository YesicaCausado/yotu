import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { asUser, createTestDb, createUser, expectError } from "./helpers";

let db: PGlite;
let creator: string;
let recipient: string;
let outsider: string;
let coupleId: string;

async function createCouple(userId: string) {
  const [row] = await asUser<{ id: string }>(db, userId, "select public.create_couple('Nosotros') as id");
  return row.id;
}

async function invite(userId: string) {
  const [row] = await asUser<{ token: string }>(db, userId, "select * from public.create_invitation()");
  return row.token;
}

async function createGift(isDraft = false) {
  const [gift] = await asUser<{ id: string }>(
    db,
    creator,
    `select public.create_digital_surprise(
      gen_random_uuid(), 'letter', 'Una carta', 'Un mensaje',
      now() + interval '1 day', null, $1
    ) as id`,
    [isDraft],
  );
  return gift.id;
}

beforeEach(async () => {
  db = await createTestDb();
  creator = await createUser(db, "creador@example.com");
  recipient = await createUser(db, "destinatario@example.com");
  outsider = await createUser(db, "externo@example.com");
  coupleId = await createCouple(creator);
  await asUser(db, recipient, "select public.accept_invitation($1)", [await invite(creator)]);
});

describe("Toques de sorpresa desde Inicio", () => {
  it("permite a quien espera una sorpresa avisar al creador, sin duplicar el toque", async () => {
    const giftId = await createGift();
    const [first] = await asUser<{ id: string }>(
      db,
      recipient,
      "select public.send_surprise_nudge('gift', $1) as id",
      [giftId],
    );
    const [duplicate] = await asUser<{ id: string }>(
      db,
      recipient,
      "select public.send_surprise_nudge('gift', $1) as id",
      [giftId],
    );

    expect(duplicate.id).toBe(first.id);
    expect(await asUser<{ sender_id: string; recipient_id: string }>(
      db,
      creator,
      "select sender_id, recipient_id from public.surprise_nudges where id = $1",
      [first.id],
    )).toEqual([{ sender_id: recipient, recipient_id: creator }]);
    expect(await asUser(db, outsider, "select id from public.surprise_nudges")).toEqual([]);

    await asUser(db, creator, "update public.surprise_nudges set seen_at = now() where id = $1", [first.id]);
    const [seen] = await asUser<{ seen_at: Date | string | null }>(
      db,
      creator,
      "select seen_at from public.surprise_nudges where id = $1",
      [first.id],
    );
    expect(seen.seen_at).not.toBeNull();
  });

  it("rechaza toques enviados por el creador, para borradores o para sorpresas ajenas", async () => {
    const giftId = await createGift();
    const draftId = await createGift(true);

    expect(await expectError(
      db,
      creator,
      "select public.send_surprise_nudge('gift', $1)",
      [giftId],
    )).toMatch(/surprise_not_available/);
    expect(await expectError(
      db,
      recipient,
      "select public.send_surprise_nudge('gift', $1)",
      [draftId],
    )).toMatch(/surprise_not_available/);
    expect(await expectError(
      db,
      outsider,
      "select public.send_surprise_nudge('gift', $1)",
      [giftId],
    )).toMatch(/not_authenticated_or_in_couple/);
    expect(await expectError(
      db,
      recipient,
      "insert into public.surprise_nudges (couple_id, surprise_kind, surprise_id, sender_id, recipient_id) values ($1, 'gift', $2, auth.uid(), $3)",
      [coupleId, giftId, creator],
    )).toMatch(/permission denied/);
  });

  it("acepta toques para citas sorpresa que todavía no se han abierto", async () => {
    const { rows: [appointment] } = await db.query<{ id: string }>(
      `insert into public.appointments
        (couple_id, request_key, created_by, title, date, start_time, category, is_surprise, reveal_at)
       values ($1, gen_random_uuid(), $2, 'Una cita', current_date, '18:00', 'romantica', true, now() + interval '1 day')
       returning id`,
      [coupleId, creator],
    );

    const [nudge] = await asUser<{ id: string }>(
      db,
      recipient,
      "select public.send_surprise_nudge('appointment', $1) as id",
      [appointment.id],
    );

    expect(await asUser<{ surprise_kind: string; surprise_id: string }>(
      db,
      creator,
      "select surprise_kind, surprise_id from public.surprise_nudges where id = $1",
      [nudge.id],
    )).toEqual([{ surprise_kind: "appointment", surprise_id: appointment.id }]);
  });
});
