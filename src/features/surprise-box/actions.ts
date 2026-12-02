"use client";

import { createClient } from "@/lib/supabase/client";
import { getUser } from "@/lib/dal";
import { dateTimeLocalToIso } from "@/lib/dates";
import { dbErrorMessage, GENERIC_ERROR } from "@/lib/errors";
import { errorState, successState, validationError, type FormState } from "@/lib/form";
import { digitalSurpriseSchema, surpriseResponseSchema } from "@/lib/validation";

export async function saveDigitalSurprise(formData: FormData): Promise<FormState> {
  const user = await getUser();
  if (!user) return errorState("Tu sesión ha caducado. Vuelve a iniciar sesión.");
  const parsed = digitalSurpriseSchema.safeParse({
    requestKey: formData.get("requestKey"),
    giftType: formData.get("giftType"),
    title: formData.get("title"),
    content: formData.get("content"),
    deliverAt: formData.get("deliverAt") ?? "",
    isDraft: formData.get("isDraft") ?? "false",
    imagePath: formData.get("imagePath") ?? "",
  });
  if (!parsed.success) return validationError(parsed.error);

  const supabase = createClient();
  const { data: coupleId, error: coupleError } = await supabase.rpc("current_couple_id");
  if (coupleError) return errorState(dbErrorMessage(coupleError));
  if (!coupleId) return errorState(dbErrorMessage({ message: "not_in_couple" }));
  const imagePattern = new RegExp(
    `^${coupleId}/${user.id}/digital-gift-[0-9a-f-]{36}\\.(jpg|png|webp)$`,
  );
  if (parsed.data.imagePath && !imagePattern.test(parsed.data.imagePath)) {
    return errorState(GENERIC_ERROR);
  }

  const { data: couple, error: timezoneError } = await supabase
    .from("couples")
    .select("timezone")
    .eq("id", coupleId)
    .maybeSingle();
  if (timezoneError) return errorState(dbErrorMessage(timezoneError));
  if (!couple) return errorState("No encontramos vuestro espacio de pareja.");

  let deliverAt = new Date().toISOString();
  if (parsed.data.deliverAt) {
    try {
      deliverAt = dateTimeLocalToIso(parsed.data.deliverAt, couple.timezone);
    } catch (error) {
      return errorState(error instanceof RangeError ? error.message : GENERIC_ERROR);
    }
  }

  const { error } = await supabase.rpc("create_digital_surprise", {
    p_request_key: parsed.data.requestKey,
    p_gift_type: parsed.data.giftType,
    p_title: parsed.data.title,
    p_content: parsed.data.content,
    p_deliver_at: deliverAt,
    p_image_path: parsed.data.imagePath || null,
    p_is_draft: parsed.data.isDraft,
  });
  if (error) return errorState(dbErrorMessage(error));
  return successState(parsed.data.isDraft
    ? "Borrador guardado; solo tú puedes verlo."
    : deliverAt > new Date().toISOString()
      ? "El regalo quedó programado."
      : "El regalo fue enviado a vuestra cajita.");
}

export async function respondToSurprise(formData: FormData): Promise<FormState> {
  if (!(await getUser())) return errorState("Tu sesión ha caducado. Vuelve a iniciar sesión.");
  const parsed = surpriseResponseSchema.safeParse({
    surpriseKind: formData.get("surpriseKind"),
    surpriseId: formData.get("surpriseId"),
    requestKey: formData.get("requestKey"),
    reaction: formData.get("reaction") ?? "",
    message: formData.get("message") ?? "",
  });
  if (!parsed.success) return validationError(parsed.error);

  const { error } = await createClient().rpc("respond_to_surprise", {
    p_surprise_kind: parsed.data.surpriseKind,
    p_surprise_id: parsed.data.surpriseId,
    p_request_key: parsed.data.requestKey,
    p_reaction: parsed.data.reaction,
    p_message: parsed.data.message,
  });
  if (error) return errorState(dbErrorMessage(error));
  return successState("Tu respuesta quedó guardada para los dos.");
}
