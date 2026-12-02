"use client";

import { getUser } from "@/lib/dal";
import { dbErrorMessage, GENERIC_ERROR } from "@/lib/errors";
import { errorState, successState, validationError, type FormState } from "@/lib/form";
import { createClient } from "@/lib/supabase/client";
import { tasteItemSchema, tasteWidgetSchema } from "@/lib/validation";

const SESSION_EXPIRED = "Tu sesión ha caducado. Vuelve a iniciar sesión.";
const PAGE_SIZE = 1000;

async function getMembership() {
  const user = await getUser();
  if (!user) return { user: null, supabase: null, coupleId: null, error: null };
  const supabase = await createClient();
  const { data: coupleId, error } = await supabase.rpc("current_couple_id");
  return { user, supabase, coupleId, error };
}

function isTasteImagePath(path: string, coupleId: string, userId: string) {
  return new RegExp(`^${coupleId}/${userId}/taste-item-[0-9a-f-]{36}\\.(jpg|png|webp)$`, "i").test(path);
}

async function removeImages(paths: string[]) {
  if (!paths.length) return true;
  try {
    const storage = (await createClient()).storage.from("personal-tastes");
    for (let offset = 0; offset < paths.length; offset += PAGE_SIZE) {
      const { error } = await storage.remove(paths.slice(offset, offset + PAGE_SIZE));
      if (error) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function saveTasteWidget(formData: FormData): Promise<FormState> {
  const parsed = tasteWidgetSchema.safeParse({
    id: formData.get("id") ?? "",
    widgetType: formData.get("widgetType"),
    category: formData.get("category"),
    title: formData.get("title"),
    description: formData.get("description") ?? "",
    icon: formData.get("icon"),
    isShared: formData.get("isShared") ?? "false",
    sortOrder: formData.get("sortOrder") ?? "0",
  });
  if (!parsed.success) return validationError(parsed.error);

  const { user, supabase, coupleId, error } = await getMembership();
  if (!user || !supabase) return errorState(SESSION_EXPIRED);
  if (error) return errorState(dbErrorMessage(error));
  if (!coupleId) return errorState("Vincula tu perfil con tu pareja para guardar tus gustos.");

  const widgetFields = {
    category: parsed.data.category,
    title: parsed.data.title,
    description: parsed.data.description,
    icon: parsed.data.icon,
    is_shared: parsed.data.isShared,
    sort_order: parsed.data.sortOrder,
  };
  const query = parsed.data.id
    ? supabase.from("personal_taste_widgets").update(widgetFields).eq("id", parsed.data.id).eq("owner_id", user.id)
    : supabase.from("personal_taste_widgets").insert({
      ...widgetFields,
      widget_type: parsed.data.widgetType,
      couple_id: coupleId,
      owner_id: user.id,
    });
  const { data, error: saveError } = await query.select("id").maybeSingle();
  if (saveError) return errorState(dbErrorMessage(saveError));
  if (!data) return errorState("No se pudo guardar la tarjeta. Actualiza la página e inténtalo de nuevo.");
  return successState(parsed.data.id ? "Tarjeta actualizada." : "Tarjeta creada.");
}

export async function saveTasteItem(formData: FormData): Promise<FormState> {
  const parsed = tasteItemSchema.safeParse({
    id: formData.get("id") ?? "",
    widgetId: formData.get("widgetId"),
    category: formData.get("category"),
    title: formData.get("title"),
    description: formData.get("description") ?? "",
    imagePath: formData.get("imagePath") ?? "",
    isFavorite: formData.get("isFavorite") ?? "false",
    isPriority: formData.get("isPriority") ?? "false",
    isCompleted: formData.get("isCompleted") ?? "false",
    sortOrder: formData.get("sortOrder") ?? "0",
  });
  if (!parsed.success) return validationError(parsed.error);

  const { user, supabase, coupleId, error } = await getMembership();
  if (!user || !supabase) return errorState(SESSION_EXPIRED);
  if (error) return errorState(dbErrorMessage(error));
  if (!coupleId) return errorState("Vincula tu perfil con tu pareja para guardar tus gustos.");
  if (parsed.data.imagePath && !isTasteImagePath(parsed.data.imagePath, coupleId, user.id)) {
    return errorState(GENERIC_ERROR);
  }

  let oldImagePath: string | null = null;
  if (parsed.data.id) {
    const { data: current, error: readError } = await supabase
      .from("personal_taste_items")
      .select("image_path")
      .eq("id", parsed.data.id)
      .eq("owner_id", user.id)
      .maybeSingle();
    if (readError) return errorState(dbErrorMessage(readError));
    if (!current) return errorState("No encontramos ese detalle en tus tarjetas.");
    oldImagePath = current.image_path;
  }

  const itemFields = {
    category: parsed.data.category,
    title: parsed.data.title,
    description: parsed.data.description,
    image_path: parsed.data.imagePath || null,
    is_favorite: parsed.data.isFavorite,
    is_priority: parsed.data.isPriority,
    is_completed: parsed.data.isCompleted,
    sort_order: parsed.data.sortOrder,
  };
  const query = parsed.data.id
    ? supabase.from("personal_taste_items").update(itemFields).eq("id", parsed.data.id).eq("owner_id", user.id)
    : supabase.from("personal_taste_items").insert({
      ...itemFields,
      widget_id: parsed.data.widgetId,
      couple_id: coupleId,
      owner_id: user.id,
    });
  const { data, error: saveError } = await query.select("id").maybeSingle();
  if (saveError) return errorState(dbErrorMessage(saveError));
  if (!data) return errorState("No se pudo guardar el detalle. Actualiza la página e inténtalo de nuevo.");

  if (oldImagePath && oldImagePath !== parsed.data.imagePath && !(await removeImages([oldImagePath]))) {
    return successState("Detalle guardado. No se pudo eliminar la imagen anterior.");
  }
  return successState(parsed.data.id ? "Detalle actualizado." : "Detalle agregado.");
}

export async function deleteTasteItem(itemId: string): Promise<FormState> {
  const { user, supabase, error } = await getMembership();
  if (!user || !supabase) return errorState(SESSION_EXPIRED);
  if (error) return errorState(dbErrorMessage(error));

  const { data: item, error: readError } = await supabase
    .from("personal_taste_items")
    .select("image_path")
    .eq("id", itemId)
    .eq("owner_id", user.id)
    .maybeSingle();
  if (readError) return errorState(dbErrorMessage(readError));
  if (!item) return errorState("No encontramos ese detalle.");

  const { data: deleted, error: deleteError } = await supabase
    .from("personal_taste_items")
    .delete()
    .eq("id", itemId)
    .eq("owner_id", user.id)
    .select("id")
    .maybeSingle();
  if (deleteError) return errorState(dbErrorMessage(deleteError));
  if (!deleted) return errorState("No se pudo eliminar el detalle.");
  if (item.image_path && !(await removeImages([item.image_path]))) {
    return successState("Detalle eliminado. No se pudo eliminar su imagen.");
  }
  return successState("Detalle eliminado.");
}

export async function deleteTasteWidget(widgetId: string): Promise<FormState> {
  const { user, supabase, error } = await getMembership();
  if (!user || !supabase) return errorState(SESSION_EXPIRED);
  if (error) return errorState(dbErrorMessage(error));

  const items: { image_path: string | null }[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error: readError } = await supabase
      .from("personal_taste_items")
      .select("image_path")
      .eq("widget_id", widgetId)
      .eq("owner_id", user.id)
      .order("id")
      .range(offset, offset + PAGE_SIZE - 1);
    if (readError) return errorState(dbErrorMessage(readError));
    items.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) break;
  }

  const { data: deleted, error: deleteError } = await supabase
    .from("personal_taste_widgets")
    .delete()
    .eq("id", widgetId)
    .eq("owner_id", user.id)
    .select("id")
    .maybeSingle();
  if (deleteError) return errorState(dbErrorMessage(deleteError));
  if (!deleted) return errorState("No se pudo eliminar la tarjeta.");
  const imagePaths = items.map((item) => item.image_path).filter((path): path is string => Boolean(path));
  if (!(await removeImages(imagePaths))) return successState("Tarjeta eliminada. No se pudieron limpiar todas sus imágenes.");
  return successState("Tarjeta y sus detalles eliminados.");
}

export async function setTasteActivityCompleted(itemId: string, isCompleted: boolean, appointmentId: string | null = null) {
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_couple_taste_activity_completed", {
    p_item_id: itemId,
    p_is_completed: isCompleted,
    p_appointment_id: appointmentId,
  });
  if (error) throw new Error(dbErrorMessage(error));
}

export async function reorderTasteItem(itemId: string, sortOrder: number): Promise<FormState> {
  const { user, supabase, error } = await getMembership();
  if (!user || !supabase) return errorState(SESSION_EXPIRED);
  if (error) return errorState(dbErrorMessage(error));
  const { data, error: updateError } = await supabase
    .from("personal_taste_items")
    .update({ sort_order: sortOrder })
    .eq("id", itemId)
    .eq("owner_id", user.id)
    .select("id")
    .maybeSingle();
  if (updateError) return errorState(dbErrorMessage(updateError));
  if (!data) return errorState("No se pudo cambiar el orden del detalle.");
  return successState("Orden actualizado.");
}

export async function reorderTasteWidget(widgetId: string, sortOrder: number): Promise<FormState> {
  const { user, supabase, error } = await getMembership();
  if (!user || !supabase) return errorState(SESSION_EXPIRED);
  if (error) return errorState(dbErrorMessage(error));
  const { data, error: updateError } = await supabase
    .from("personal_taste_widgets")
    .update({ sort_order: sortOrder })
    .eq("id", widgetId)
    .eq("owner_id", user.id)
    .select("id")
    .maybeSingle();
  if (updateError) return errorState(dbErrorMessage(updateError));
  if (!data) return errorState("No se pudo cambiar el orden de la tarjeta.");
  return successState("Orden actualizado.");
}
