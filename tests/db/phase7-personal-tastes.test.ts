import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { asUser, createTestDb, createUser, expectError } from "./helpers";

let db: PGlite;
let owner: string;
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

async function createWidget(userId: string, type = "favorites", shared = false) {
  const [row] = await asUser<{ id: string }>(
    db,
    userId,
    `insert into public.personal_taste_widgets
      (couple_id, owner_id, widget_type, category, title, is_shared)
     values ($1, auth.uid(), $2, 'personal', 'Mis favoritos', $3)
     returning id`,
    [coupleId, type, shared],
  );
  return row.id;
}

async function createItem(userId: string, widgetId: string, imagePath: string | null = null) {
  const [row] = await asUser<{ id: string }>(
    db,
    userId,
    `insert into public.personal_taste_items
      (widget_id, couple_id, owner_id, category, title, image_path)
     values ($1, $2, auth.uid(), 'comida', 'Arepas', $3)
     returning id`,
    [widgetId, coupleId, imagePath],
  );
  return row.id;
}

async function addAppointment(userId: string, tasteItemId: string | null, status = "planned") {
  const [row] = await asUser<{ id: string }>(
    db,
    userId,
    `insert into public.appointments
      (couple_id, request_key, title, date, start_time, category, taste_item_id, status)
     values ($1, gen_random_uuid(), 'Una cita', '2026-12-24', '18:30', 'romantica', $2, $3)
     returning id`,
    [coupleId, tasteItemId, status],
  );
  return row.id;
}

beforeEach(async () => {
  db = await createTestDb();
  owner = await createUser(db, "owner@example.com");
  partner = await createUser(db, "partner@example.com");
  outsider = await createUser(db, "outsider@example.com");
  coupleId = await createCouple(owner);
  await asUser(db, partner, "select public.accept_invitation($1)", [await invite(owner)]);
});

describe("Mis gustos", () => {
  it("mantiene privados los widgets hasta compartirlos y solo su propietario puede editarlos", async () => {
    const widgetId = await createWidget(owner);
    const itemId = await createItem(owner, widgetId);

    expect(await asUser(db, partner, "select id from public.personal_taste_widgets")).toEqual([]);
    expect(await asUser(db, partner, "select id from public.personal_taste_items")).toEqual([]);
    expect(await asUser(db, outsider, "select id from public.personal_taste_widgets")).toEqual([]);

    await asUser(db, owner, "update public.personal_taste_widgets set is_shared = true where id = $1", [widgetId]);
    expect(await asUser<{ id: string }>(db, partner, "select id from public.personal_taste_widgets")).toEqual([{ id: widgetId }]);
    expect(await asUser<{ id: string }>(db, partner, "select id from public.personal_taste_items")).toEqual([{ id: itemId }]);

    await asUser(db, partner, "update public.personal_taste_widgets set title = 'Alterado' where id = $1", [widgetId]);
    await asUser(db, partner, "update public.personal_taste_items set title = 'Alterado' where id = $1", [itemId]);
    expect(await asUser<{ title: string }>(db, owner, "select title from public.personal_taste_widgets where id = $1", [widgetId]))
      .toEqual([{ title: "Mis favoritos" }]);
    expect(await asUser<{ title: string }>(db, owner, "select title from public.personal_taste_items where id = $1", [itemId]))
      .toEqual([{ title: "Arepas" }]);
    expect(await asUser(db, outsider, "select id from public.personal_taste_items")).toEqual([]);
  });

  it("permite compartir imágenes solo dentro de la pareja y revoca su lectura al dejar de compartir", async () => {
    const widgetId = await createWidget(owner, "favorites", true);
    const path = `${coupleId}/${owner}/taste-item-${crypto.randomUUID()}.jpg`;
    const itemId = await createItem(owner, widgetId, path);
    await asUser(db, owner, "insert into storage.objects (bucket_id, name) values ('personal-tastes', $1)", [path]);

    expect(await asUser<{ name: string }>(db, partner, "select name from storage.objects where bucket_id = 'personal-tastes'"))
      .toEqual([{ name: path }]);
    expect(await asUser(db, outsider, "select name from storage.objects where bucket_id = 'personal-tastes'")).toEqual([]);
    expect(await expectError(
      db,
      outsider,
      "insert into storage.objects (bucket_id, name) values ('personal-tastes', $1)",
      [path],
    )).toMatch(/row-level security/);

    await asUser(db, owner, "update public.personal_taste_widgets set is_shared = false where id = $1", [widgetId]);
    expect(await asUser(db, partner, "select name from storage.objects where bucket_id = 'personal-tastes'")).toEqual([]);
    expect(await asUser<{ image_path: string }>(db, owner, "select image_path from public.personal_taste_items where id = $1", [itemId]))
      .toEqual([{ image_path: path }]);
  });

  it("vincula citas solo a actividades compartidas y exige confirmación para marcarlas realizadas", async () => {
    const widgetId = await createWidget(owner, "couple_activities", true);
    const itemId = await createItem(owner, widgetId);

    expect(await expectError(db, outsider,
      `insert into public.appointments
        (couple_id, request_key, title, date, start_time, category, taste_item_id)
       values ($1, gen_random_uuid(), 'Cita ajena', '2026-12-24', '18:30', 'romantica', $2)`,
      [coupleId, itemId],
    )).toMatch(/row-level security/);
    const appointmentId = await addAppointment(partner, itemId);

    expect(await expectError(db, partner,
      "select public.set_couple_taste_activity_completed($1, true, $2)",
      [itemId, appointmentId],
    )).toMatch(/completed_appointment_not_found/);
    expect(await asUser<{ is_completed: boolean }>(
      db,
      owner,
      "select is_completed from public.personal_taste_items where id = $1",
      [itemId],
    )).toEqual([{ is_completed: false }]);

    await asUser(db, partner, "update public.appointments set status = 'completed' where id = $1", [appointmentId]);
    await asUser(db, partner, "select public.set_couple_taste_activity_completed($1, true, $2)", [itemId, appointmentId]);
    expect(await asUser<{ is_completed: boolean }>(
      db,
      owner,
      "select is_completed from public.personal_taste_items where id = $1",
      [itemId],
    )).toEqual([{ is_completed: true }]);
  });

  it("no permite vincular a una cita una actividad cuyo widget no se comparte", async () => {
    const widgetId = await createWidget(owner, "couple_activities");
    const itemId = await createItem(owner, widgetId);

    expect(await asUser(db, partner, "select id from public.personal_taste_items where id = $1", [itemId])).toEqual([]);
    expect(await expectError(
      db,
      owner,
      `insert into public.appointments
        (couple_id, request_key, title, date, start_time, category, taste_item_id)
       values ($1, gen_random_uuid(), 'Cita privada', '2026-12-24', '18:30', 'romantica', $2)`,
      [coupleId, itemId],
    )).toMatch(/taste_activity_not_available/);
  });

  it("permite al propietario completar y eliminar sus propios widgets y elementos", async () => {
    const widgetId = await createWidget(owner, "custom");
    const itemId = await createItem(owner, widgetId);

    await asUser(db, owner, "update public.personal_taste_items set title = 'Actualizado' where id = $1", [itemId]);
    await asUser(db, owner, "delete from public.personal_taste_widgets where id = $1", [widgetId]);
    expect(await asUser(db, owner, "select id from public.personal_taste_widgets")).toEqual([]);
    expect(await asUser(db, owner, "select id from public.personal_taste_items")).toEqual([]);
  });
});
