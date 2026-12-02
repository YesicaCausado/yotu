"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { CalendarHeart, Camera, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { saveAppointment } from "@/features/appointments/actions";
import { appointmentCategories, appointmentStatuses } from "@/lib/validation";
import type { AppointmentWithCover } from "@/lib/dal";
import { TasteInspiration } from "@/features/tastes/taste-inspiration";
import { useSharedTasteActivities } from "@/features/tastes/use-shared-taste-activities";
import type { FormState } from "@/lib/form";
import { Button } from "@/components/ui/button";
import { Alert, FormMessage } from "@/components/ui/alert";

const CATEGORY_LABELS: Record<(typeof appointmentCategories)[number], string> = {
  romantica: "Romántica",
  comida: "Comida",
  paseo: "Paseo",
  cine: "Cine",
  viaje: "Viaje",
  celebracion: "Celebración",
  otra: "Otra",
};
const ACCEPTED_IMAGES = ["image/jpeg", "image/png", "image/webp"];
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const BUDGET_MODES = [
  { value: "invites", title: "Yo invito", detail: "Asumo el presupuesto; mi pareja puede ofrecer aportar." },
  { value: "accepts_contributions", title: "Acepto aportes", detail: "Mi pareja puede proponer cuánto desea aportar." },
  { value: "split", title: "Dividimos los gastos", detail: "Proponemos y acordamos cuánto pone cada quien." },
  { value: "shared_budget", title: "Presupuesto compartido", detail: "Anotamos lo disponible y acordamos el total juntos." },
] as const;

export function AppointmentForm({
  coupleId,
  date,
  initialStartTime,
  appointment,
  onClose,
  onSaved,
}: {
  coupleId: string;
  date: string;
  initialStartTime?: string;
  appointment: AppointmentWithCover | null;
  onClose: () => void;
  onSaved: (state: FormState) => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const coverPathRef = useRef<HTMLInputElement>(null);
  const requestKeyRef = useRef<string | null>(null);
  const [state, setState] = useState<FormState | null>(null);
  const [pending, startTransition] = useTransition();
  const [removeCover, setRemoveCover] = useState(false);
  const [tasteItemId, setTasteItemId] = useState(appointment?.taste_item_id ?? "");
  const [appointmentStatus, setAppointmentStatus] = useState(appointment?.status ?? "planned");
  const { activities: tasteActivities, error: tasteActivitiesError } = useSharedTasteActivities(coupleId);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = formRef.current;
    if (!form || pending) return;
    const formData = new FormData(form);
    const file = formData.get("coverFile");
    formData.delete("coverFile");
    setState(null);

    startTransition(async () => {
      let uploadedPath: string | null = null;
      if (file instanceof File && file.size > 0) {
        if (!ACCEPTED_IMAGES.includes(file.type)) {
          setState({ status: "error", message: "Usa una imagen JPG, PNG o WebP." });
          return;
        }
        if (file.size > MAX_IMAGE_BYTES) {
          setState({ status: "error", message: "La portada debe pesar 5 MB o menos." });
          return;
        }

        const extension = file.type === "image/jpeg" ? "jpg" : file.type === "image/png" ? "png" : "webp";
        uploadedPath = `${coupleId}/appointment-cover-${crypto.randomUUID()}.${extension}`;
        const supabase = createClient();
        try {
          const { error } = await supabase.storage
            .from("appointment-covers")
            .upload(uploadedPath, file, { contentType: file.type, upsert: false, cacheControl: "3600" });
          if (error) {
            setState({ status: "error", message: "No se pudo subir la portada. Inténtalo de nuevo." });
            return;
          }
        } catch {
          setState({ status: "error", message: "No hubo conexión para subir la portada. Inténtalo de nuevo." });
          return;
        }
        if (coverPathRef.current) coverPathRef.current.value = uploadedPath;
      } else if (removeCover && coverPathRef.current) {
        coverPathRef.current.value = "";
      }

      requestKeyRef.current ??= crypto.randomUUID();
      formData.set("requestKey", requestKeyRef.current);
      formData.set("imagePath", coverPathRef.current?.value ?? "");
      let result: FormState;
      try {
        result = await saveAppointment(formData);
      } catch {
        if (uploadedPath) {
          try {
            const { error: cleanupError } = await createClient().storage.from("appointment-covers").remove([uploadedPath]);
            if (cleanupError) {
              setState({ status: "error", message: "No se pudo guardar la cita ni limpiar la portada subida." });
              return;
            }
          } catch {
            setState({ status: "error", message: "No se pudo guardar la cita ni limpiar la portada subida." });
            return;
          }
          if (coverPathRef.current) coverPathRef.current.value = appointment?.image_path ?? "";
        }
        setState({ status: "error", message: "No se pudo guardar la cita por un problema de conexión. Inténtalo de nuevo." });
        return;
      }
      if (result.status === "error") {
        if (uploadedPath) {
          try {
            const { error: cleanupError } = await createClient().storage.from("appointment-covers").remove([uploadedPath]);
            if (cleanupError) {
              setState({ ...result, message: `${result.message} No se pudo limpiar la portada subida.` });
              return;
            }
          } catch {
            setState({ ...result, message: `${result.message} No se pudo limpiar la portada subida.` });
            return;
          }
          if (coverPathRef.current) coverPathRef.current.value = appointment?.image_path ?? "";
        }
        setState(result);
        return;
      }

      onSaved(result);
      onClose();
    });
  };

  function useTasteInspiration(item: { title: string; description: string | null; category: string }) {
    const field = formRef.current?.elements.namedItem("description");
    if (!(field instanceof HTMLTextAreaElement)) return;
    const suggestion = [item.title, item.description].filter(Boolean).join(" — ");
    field.value = field.value.trim() ? `${field.value.trim()}\n${suggestion}` : suggestion;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/45 p-4"
      role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <section role="dialog" aria-modal="true" aria-labelledby="appointment-form-title" className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-3xl border border-line bg-cream-50 text-ink-900 shadow-2xl">
      <form ref={formRef} onSubmit={handleSubmit} className="flex flex-col gap-5 p-5 sm:p-7">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="flex items-center gap-2 text-sm font-medium text-rose-500">
              <CalendarHeart className="size-4" aria-hidden />
              Cada momento juntos cuenta
            </p>
            <h2 id="appointment-form-title" className="mt-1 font-display text-3xl font-semibold text-wine-700">
              {appointment ? "Editar cita" : "Una nueva aventura"}
            </h2>
          </div>
          <Button type="button" variant="ghost" className="size-10 px-0" onClick={onClose} aria-label="Cerrar">
            <X className="size-5" aria-hidden />
          </Button>
        </div>

        {state && <FormMessage state={state} />}
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 sm:col-span-2">
            <span className="text-sm font-medium text-ink-700">Título</span>
            <input name="title" required maxLength={100} defaultValue={appointment?.title ?? ""} className={inputClass} />
            <FieldError state={state} name="title" />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-ink-700">Fecha</span>
            <input name="date" type="date" required defaultValue={appointment?.date ?? date} className={inputClass} />
            <FieldError state={state} name="date" />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-ink-700">Categoría</span>
            <select name="category" defaultValue={appointment?.category ?? "romantica"} className={inputClass}>
              {appointmentCategories.map((category) => (
                <option key={category} value={category}>{CATEGORY_LABELS[category]}</option>
              ))}
            </select>
            <FieldError state={state} name="category" />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-ink-700">Hora de inicio</span>
            <input name="startTime" type="time" required defaultValue={appointment?.start_time.slice(0, 5) ?? initialStartTime ?? "18:00"} className={inputClass} />
            <FieldError state={state} name="startTime" />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-ink-700">Hora de finalización (opcional)</span>
            <input name="endTime" type="time" defaultValue={appointment?.end_time?.slice(0, 5) ?? ""} className={inputClass} />
            <FieldError state={state} name="endTime" />
          </label>
          <label className="flex flex-col gap-1.5 sm:col-span-2">
            <span className="text-sm font-medium text-ink-700">Lugar</span>
            <input name="location" maxLength={200} defaultValue={appointment?.location ?? ""} placeholder="¿A dónde van?" className={inputClass} />
            <FieldError state={state} name="location" />
          </label>
          <label className="flex flex-col gap-1.5 sm:col-span-2">
            <span className="text-sm font-medium text-ink-700">Descripción o detalles</span>
            <textarea name="description" rows={3} maxLength={3000} defaultValue={appointment?.description ?? ""} placeholder="Cuéntense el plan..." className={`${inputClass} h-auto py-3`} />
            <FieldError state={state} name="description" />
          </label>
          <div className="sm:col-span-2">
            <TasteInspiration onUse={useTasteInspiration} />
          </div>
          <label className="flex flex-col gap-1.5 sm:col-span-2">
            <span className="text-sm font-medium text-ink-700">Actividad que quieren compartir (opcional)</span>
            <select name="tasteItemId" value={tasteItemId} onChange={(event) => setTasteItemId(event.currentTarget.value)} className={inputClass}>
              <option value="">Sin actividad vinculada</option>
              {appointment?.taste_item_id && !tasteActivities.some((item) => item.id === appointment.taste_item_id) && (
                <option value={appointment.taste_item_id}>Actividad vinculada anteriormente</option>
              )}
              {tasteActivities.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.widgetTitle}: {item.title}{item.isCompleted ? " · realizada" : ""}
                </option>
              ))}
            </select>
            {tasteActivitiesError && <p role="status" className="text-xs text-danger-700">{tasteActivitiesError}</p>}
            <p className="text-xs text-ink-500">Solo aparecen las actividades de pareja que puedes consultar.</p>
            <FieldError state={state} name="tasteItemId" />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-ink-700">Presupuesto estimado en COP (opcional)</span>
            <input name="budget" type="number" min="0" max="99999999.99" step="1" defaultValue={appointment?.budget ?? ""} placeholder="100000" className={inputClass} />
            <FieldError state={state} name="budget" />
          </label>
          <input type="hidden" name="budgetCurrency" value="COP" />
          <fieldset className="sm:col-span-2">
            <legend className="mb-2 text-sm font-medium text-ink-700">¿Cómo quieren organizar el presupuesto?</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {BUDGET_MODES.map((mode) => (
                <label key={mode.value} className="flex cursor-pointer items-start gap-3 rounded-2xl border border-line bg-cream-100 p-3 has-[:checked]:border-wine-400 has-[:checked]:bg-blush-100">
                  <input
                    type="radio"
                    name="budgetMode"
                    value={mode.value}
                    defaultChecked={(appointment?.budget_mode ?? "invites") === mode.value}
                    className="mt-1 accent-wine-600"
                  />
                  <span>
                    <span className="block text-sm font-medium text-wine-700">{mode.title}</span>
                    <span className="mt-0.5 block text-xs leading-5 text-ink-500">{mode.detail}</span>
                  </span>
                </label>
              ))}
            </div>
            <p className="mt-2 text-xs text-ink-500">Aportes voluntarios. Nada se considera acordado hasta que ambos acepten una propuesta.</p>
            <FieldError state={state} name="budgetMode" />
          </fieldset>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-ink-700">Estado</span>
            <select
              name="status"
              value={appointmentStatus}
              onChange={(event) => {
                const nextStatus = appointmentStatuses.find((status) => status === event.currentTarget.value);
                if (nextStatus) setAppointmentStatus(nextStatus);
              }}
              disabled={!appointment}
              className={inputClass}
            >
              <option value="planned">Próxima</option>
              <option value="completed">Realizada</option>
              <option value="cancelled">Cancelada</option>
            </select>
            {!appointment && <input type="hidden" name="status" value="planned" />}
            <FieldError state={state} name="status" />
          </label>
          {appointment && tasteItemId && appointmentStatus === "completed" && (
            <label className="flex items-start gap-3 rounded-xl border border-[#FF057F]/15 bg-[#fff7fb] p-3 text-sm text-ink-700 sm:col-span-2">
              <input type="checkbox" name="completeTasteItem" value="true" className="mt-1 accent-[#FF057F]" />
              <span>
                <span className="font-medium">Confirmo que esta actividad ya se realizó</span>
                <span className="mt-0.5 block text-xs text-ink-500">La actividad solo cambiará de estado si marcas esta casilla.</span>
              </span>
            </label>
          )}
          <label className="flex flex-col gap-1.5 sm:col-span-2">
            <span className="text-sm font-medium text-ink-700">Notas adicionales (opcional)</span>
            <textarea name="notes" rows={2} maxLength={3000} defaultValue={appointment?.notes ?? ""} className={`${inputClass} h-auto py-3`} />
            <FieldError state={state} name="notes" />
          </label>
          <div className="flex flex-col gap-2 sm:col-span-2">
            <span className="text-sm font-medium text-ink-700">Imagen de portada (opcional)</span>
            {appointment?.coverUrl && !removeCover && (
              <div className="h-32 rounded-2xl bg-cover bg-center" style={{ backgroundImage: `url("${appointment.coverUrl}")` }} aria-label="Portada actual" />
            )}
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-line px-4 py-2 text-sm text-wine-700 hover:bg-blush-100">
                <Camera className="size-4" aria-hidden />
                Elegir imagen
                <input name="coverFile" type="file" accept={ACCEPTED_IMAGES.join(",")} className="sr-only" onChange={() => setRemoveCover(false)} />
              </label>
              {appointment?.image_path && !removeCover && (
                <button type="button" onClick={() => setRemoveCover(true)} className="text-sm text-danger-700 underline">
                  Quitar portada
                </button>
              )}
              {removeCover && (
                <button type="button" onClick={() => setRemoveCover(false)} className="text-sm text-wine-700 underline">
                  Conservar portada
                </button>
              )}
              <span className="text-xs text-ink-500">JPG, PNG o WebP · máximo 5 MB</span>
            </div>
            <input ref={coverPathRef} type="hidden" name="imagePath" defaultValue={appointment?.image_path ?? ""} />
            <input type="hidden" name="appointmentId" value={appointment?.id ?? ""} />
            <FieldError state={state} name="imagePath" />
          </div>
        </div>

        <div className="flex flex-col-reverse justify-end gap-3 border-t border-line pt-4 sm:flex-row">
          <Button type="button" variant="secondary" onClick={onClose}>Cancelar</Button>
          <Button type="submit" pending={pending}>{pending ? "Guardando..." : appointment ? "Guardar cambios" : "Guardar cita"}</Button>
        </div>
      </form>
      </section>
    </div>
  );
}

const inputClass =
  "h-11 w-full rounded-xl border border-line bg-cream-50 px-4 text-[15px] text-ink-900 placeholder:text-ink-300 focus:border-wine-500 focus:outline-none focus:ring-2 focus:ring-blush-200 disabled:opacity-60";

function FieldError({ state, name }: { state: FormState | null; name: string }) {
  const message = state?.fieldErrors?.[name]?.[0];
  return message ? <Alert tone="error">{message}</Alert> : null;
}
