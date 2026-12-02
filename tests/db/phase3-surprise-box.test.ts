import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { asUser, createTestDb, createUser, expectError } from "./helpers";

let db: PGlite;
let creator: string;
let partner: string;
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

beforeEach(async () => {
  db = await createTestDb();
  creator = await createUser(db, "creador@example.com");
  partner = await createUser(db, "pareja@example.com");
  outsider = await createUser(db, "externo@example.com");
  coupleId = await createCouple(creator);
  await asUser(db, partner, "select public.accept_invitation($1)", [await invite(creator)]);
});

describe("Nuestra cajita", () => {
  it("mantiene ocultos el contenido y la imagen del regalo hasta que la persona lo abre", async () => {
    const imagePath = `${coupleId}/${creator}/digital-gift-12345678-1234-1234-1234-123456789abc.jpg`;
    const [gift] = await asUser<{ id: string }>(
      db,
      creator,
      `select public.create_digital_surprise(
        gen_random_uuid(), 'letter', 'Una carta secreta', 'Te quiero mucho',
        now() + interval '1 hour', $1, false
      ) as id`,
      [imagePath],
    );

    expect(await asUser<{ status: string }>(
      db,
      partner,
      "select status from public.digital_surprises where id = $1",
      [gift.id],
    )).toEqual([{ status: "scheduled" }]);
    expect(await asUser(db, partner, "select title, content from public.digital_surprise_details where surprise_id = $1", [gift.id])).toEqual([]);
    expect(await asUser(db, outsider, "select id from public.digital_surprises")).toEqual([]);
    expect(await asUser<{ title: string; content: string }>(
      db,
      creator,
      "select title, content from public.digital_surprise_details where surprise_id = $1",
      [gift.id],
    )).toEqual([{ title: "Una carta secreta", content: "Te quiero mucho" }]);

    await asUser(db, creator, "insert into storage.objects (bucket_id, name) values ('digital-gifts', $1)", [imagePath]);
    expect(await asUser(db, partner, "select name from storage.objects where bucket_id = 'digital-gifts'")).toEqual([]);
    expect(await expectError(db, partner, "select public.open_digital_surprise($1)", [gift.id])).toMatch(/surprise_not_ready_or_not_found/);

    await db.query("update public.digital_surprises set deliver_at = now() - interval '1 minute' where id = $1", [gift.id]);
    await asUser(db, partner, "select public.sync_digital_surprises()");
    await asUser(db, partner, "select public.open_digital_surprise($1)", [gift.id]);
    expect(await asUser<{ title: string; content: string }>(
      db,
      partner,
      "select title, content from public.digital_surprise_details where surprise_id = $1",
      [gift.id],
    )).toEqual([{ title: "Una carta secreta", content: "Te quiero mucho" }]);
    expect(await asUser<{ name: string }>(
      db,
      partner,
      "select name from storage.objects where bucket_id = 'digital-gifts'",
    )).toEqual([{ name: imagePath }]);
  });

  it("reserva los borradores para quien los crea y solo permite responder sorpresas abiertas", async () => {
    const [draft] = await asUser<{ id: string }>(
      db,
      creator,
      `select public.create_digital_surprise(
        gen_random_uuid(), 'voucher', 'Vale secreto', 'Un abrazo',
        now(), null, true
      ) as id`,
    );
    expect(await asUser(db, partner, "select id from public.digital_surprises where id = $1", [draft.id])).toEqual([]);
    expect(await expectError(
      db,
      partner,
      "select public.respond_to_surprise('gift', $1, gen_random_uuid(), 'heart', null)",
      [draft.id],
    )).toMatch(/surprise_not_opened_or_not_found/);

    const [gift] = await asUser<{ id: string }>(
      db,
      creator,
      `select public.create_digital_surprise(
        gen_random_uuid(), 'message', 'Para ti', 'Un mensaje',
        now() - interval '1 minute', null, false
      ) as id`,
    );
    await asUser(db, partner, "select public.open_digital_surprise($1)", [gift.id]);
    await asUser(
      db,
      partner,
      "select public.respond_to_surprise('gift', $1, gen_random_uuid(), 'heart', 'Me encantó')",
      [gift.id],
    );
    expect(await asUser<{ reaction: string; message: string }>(
      db,
      creator,
      "select reaction, message from public.surprise_responses where surprise_id = $1",
      [gift.id],
    )).toEqual([{ reaction: "heart", message: "Me encantó" }]);
  });
});