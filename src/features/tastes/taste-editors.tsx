"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { Camera, X } from "lucide-react";
import Image from "next/image";
import { FormMessage } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { saveTasteItem, saveTasteWidget } from "@/features/tastes/actions";
import { createClient } from "@/lib/supabase/client";
import type { FormState } from "@/lib/form";
import type { TasteWidgetIcon, TasteWidgetType } from "@/types/database";

export type TasteWidgetFormValue = {
  id?: string;
  widget_type: TasteWidgetType;
  category: string;
  title: string;
  description: string | null;
  icon: TasteWidgetIcon;
  is_shared: boolean;
  sort_order: number;
};

export type TasteItemFormValue = {
  id?: string;
  widget_id: string;
  category: string;
  title: string;
  description: string | null;
  image_path: string | null;
  imageUrl: string | null;
  is_favorite: boolean;
  is_priority: boolean;
  is_completed: boolean;
  sort_order: number;
};

export function TasteWidgetEditor({
  value,
  order,
  onCancel,
  onSaved,
}: {
  value?: TasteWidgetFormValue;
  order: number;
  onCancel: () => void;
  onSaved: (result: FormState) => void;
}) {
  const [state, setState] = useState<FormState | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      try {
        const result = await saveTasteWidget(formData);
        setState(result);
        if (result.status === "success") onSaved(result);
      } catch {
        setState({ status: "error", message: "No se pudo guardar la tarjeta. Inténtalo de nuevo." });
      }
    });
  }

  return (
    <form onSubmit={submit} className="space-y-4 rounded-2xl border border-[#FF057F]/20 bg-white p-4">
      {state && <FormMessage state={state} />}
      <input type="hidden" name="id" value={value?.id ?? ""} />
      <input type="hidden" name="sortOrder" value={value?.sort_order ?? order} />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-ink-700">Tipo de tarjeta</span>
          <select name="widgetType" defaultValue={value?.widget_type ?? "custom"} disabled={Boolean(value)} className={inputClass}>
            {WIDGET_TYPES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
          {value && <input type="hidden" name="widgetType" value={value.widget_type} />}
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-ink-700">Categoría</span>
          <input name="category" required maxLength={60} defaultValue={value?.category ?? ""} placeholder="Por ejemplo: Mis favoritos" className={inputClass} />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-ink-700">Nombre</span>
          <input name="title" required maxLength={80} defaultValue={value?.title ?? ""} placeholder="¿Cómo se llamará?" className={inputClass} />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-ink-700">Icono</span>
          <select name="icon" defaultValue={value?.icon ?? "heart"} className={inputClass}>
            {WIDGET_ICONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 sm:col-span-2">
          <span className="text-sm font-medium text-ink-700">Descripción (opcional)</span>
          <textarea name="description" rows={2} maxLength={500} defaultValue={value?.description ?? ""} className={`${inputClass} h-auto py-3`} />
        </label>
      </div>
      <label className="flex items-start gap-3 text-sm text-ink-700">
        <input type="checkbox" name="isShared" value="true" defaultChecked={value?.is_shared ?? false} className="mt-1 accent-[#FF057F]" />
        <span>
          <span className="font-medium">Compartir con mi pareja</span>
          <span className="mt-0.5 block text-xs text-ink-500">Si lo desactivas, solo tú podrás ver esta tarjeta y sus detalles.</span>
        </span>
      </label>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancelar</Button>
        <Button type="submit" pending={pending}>{pending ? "Guardando..." : value ? "Guardar cambios" : "Crear tarjeta"}</Button>
      </div>
    </form>
  );
}

export function TasteItemEditor({
  widgetId,
  widgetType,
  value,
  order,
  coupleId,
  userId,
  onCancel,
  onSaved,
}: {
  widgetId: string;
  widgetType: TasteWidgetType;
  value?: TasteItemFormValue;
  order: number;
  coupleId: string;
  userId: string;
  onCancel: () => void;
  onSaved: (result: FormState) => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const imagePathRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<FormState | null>(null);
  const [pending, startTransition] = useTransition();
  const [removeImage, setRemoveImage] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = formRef.current;
    if (!form || pending) return;
    const formData = new FormData(form);
    const file = formData.get("imageFile");
    formData.delete("imageFile");
    setState(null);

    startTransition(async () => {
      let uploadedPath: string | null = null;
      if (file instanceof File && file.size > 0) {
        if (!ACCEPTED_IMAGES.includes(file.type)) {
          setState({ status: "error", message: "Usa una imagen JPG, PNG o WebP." });
          return;
        }
        if (file.size > MAX_IMAGE_BYTES) {
          setState({ status: "error", message: "La imagen debe pesar 5 MB o menos." });
          return;
        }
        const extension = file.type === "image/jpeg" ? "jpg" : file.type === "image/png" ? "png" : "webp";
        uploadedPath = `${coupleId}/${userId}/taste-item-${crypto.randomUUID()}.${extension}`;
        try {
          const { error } = await createClient().storage.from("personal-tastes").upload(uploadedPath, file, {
            contentType: file.type,
            upsert: false,
            cacheControl: "3600",
          });
          if (error) {
            setState({ status: "error", message: "No se pudo subir la imagen. Inténtalo de nuevo." });
            return;
          }
          if (imagePathRef.current) imagePathRef.current.value = uploadedPath;
          formData.set("imagePath", uploadedPath);
        } catch {
          setState({ status: "error", message: "No hubo conexión para subir la imagen. Inténtalo de nuevo." });
          return;
        }
      } else if (removeImage && imagePathRef.current) {
        imagePathRef.current.value = "";
        formData.set("imagePath", "");
      }

      try {
        const result = await saveTasteItem(formData);
        if (result.status === "error") {
          if (uploadedPath) {
            const { error } = await createClient().storage.from("personal-tastes").remove([uploadedPath]);
            if (error) {
              setState({ ...result, message: `${result.message} No se pudo limpiar la imagen subida.` });
              return;
            }
            if (imagePathRef.current) imagePathRef.current.value = value?.image_path ?? "";
          }
          setState(result);
          return;
        }
        setState(result);
        onSaved(result);
      } catch {
        if (uploadedPath) {
          try {
            const { error } = await createClient().storage.from("personal-tastes").remove([uploadedPath]);
            if (error) throw error;
          } catch {
            setState({ status: "error", message: "No se pudo guardar el detalle ni limpiar la imagen subida." });
            return;
          }
        }
        setState({ status: "error", message: "No se pudo guardar el detalle. Inténtalo de nuevo." });
      }
    });
  }

  return (
    <form ref={formRef} onSubmit={submit} className="space-y-4 rounded-2xl border border-line bg-cream-50 p-4">
      {state && <FormMessage state={state} />}
      <input type="hidden" name="id" value={value?.id ?? ""} />
      <input type="hidden" name="widgetId" value={widgetId} />
      <input type="hidden" name="sortOrder" value={value?.sort_order ?? order} />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-ink-700">Categoría</span>
          <input name="category" list={`taste-categories-${widgetId}`} required maxLength={60} defaultValue={value?.category ?? ""} placeholder="Elige o escribe una categoría" className={inputClass} />
          <datalist id={`taste-categories-${widgetId}`}>
            {(CATEGORY_OPTIONS[widgetType] ?? CATEGORY_OPTIONS.custom).map((category) => <option key={category} value={category} />)}
          </datalist>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-ink-700">Título</span>
          <input name="title" required maxLength={120} defaultValue={value?.title ?? ""} className={inputClass} />
        </label>
        <label className="flex flex-col gap-1.5 sm:col-span-2">
          <span className="text-sm font-medium text-ink-700">Descripción (opcional)</span>
          <textarea name="description" rows={3} maxLength={2000} defaultValue={value?.description ?? ""} className={`${inputClass} h-auto py-3`} />
        </label>
      </div>
      <div className="flex flex-wrap gap-4 text-sm text-ink-700">
        <label className="flex items-center gap-2">
          <input type="checkbox" name="isFavorite" value="true" defaultChecked={value?.is_favorite ?? false} className="accent-[#FF057F]" />
          Favorito
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" name="isPriority" value="true" defaultChecked={value?.is_priority ?? false} className="accent-[#FF057F]" />
          Prioritario
        </label>
        {widgetType === "couple_activities" && (
          <label className="flex items-center gap-2">
            <input type="checkbox" name="isCompleted" value="true" defaultChecked={value?.is_completed ?? false} className="accent-[#FF057F]" />
            Ya lo hicimos
          </label>
        )}
      </div>
      <div className="space-y-2">
        {value?.imageUrl && !removeImage && (
          <div className="flex items-center gap-3">
            <Image src={value.imageUrl} alt={`Imagen de ${value.title}`} width={64} height={64} unoptimized className="size-16 rounded-xl object-cover" />
            <button type="button" onClick={() => setRemoveImage(true)} className="text-sm text-danger-700 underline">Quitar imagen</button>
          </div>
        )}
        {removeImage && (
          <button type="button" onClick={() => setRemoveImage(false)} className="text-sm text-wine-700 underline">Conservar imagen</button>
        )}
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-line px-4 py-2 text-sm text-wine-700 hover:bg-blush-100">
          <Camera className="size-4" aria-hidden />
          Agregar imagen
          <input name="imageFile" type="file" accept={ACCEPTED_IMAGES.join(",")} className="sr-only" onChange={() => setRemoveImage(false)} />
        </label>
        <span className="ml-2 text-xs text-ink-500">JPG, PNG o WebP · máximo 5 MB</span>
        <input ref={imagePathRef} type="hidden" name="imagePath" defaultValue={value?.image_path ?? ""} />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>
          <X className="mr-1 size-4" aria-hidden />Cancelar
        </Button>
        <Button type="submit" pending={pending}>{pending ? "Guardando..." : value ? "Guardar detalle" : "Agregar detalle"}</Button>
      </div>
    </form>
  );
}

const WIDGET_TYPES: { value: TasteWidgetType; label: string }[] = [
  { value: "favorites", label: "Mis favoritos" },
  { value: "wishlist", label: "Mi lista de deseos" },
  { value: "couple_activities", label: "Quiero hacer contigo" },
  { value: "surprise_guide", label: "Cómo sorprenderme" },
  { value: "about_me", label: "Pequeños detalles sobre mí" },
  { value: "custom", label: "Personalizado" },
];
const WIDGET_ICONS: { value: TasteWidgetIcon; label: string }[] = [
  { value: "heart", label: "Corazón" },
  { value: "gift", label: "Regalo" },
  { value: "flower", label: "Flor" },
  { value: "music", label: "Música" },
  { value: "film", label: "Película" },
  { value: "book", label: "Libro" },
  { value: "coffee", label: "Café" },
  { value: "map-pin", label: "Lugar" },
  { value: "sparkles", label: "Destellos" },
  { value: "plane", label: "Viaje" },
  { value: "utensils", label: "Comida" },
  { value: "camera", label: "Fotografía" },
  { value: "star", label: "Estrella" },
  { value: "smile", label: "Sonrisa" },
];
const CATEGORY_OPTIONS: Record<string, string[]> = {
  favorites: ["Comida", "Bebida", "Flores", "Colores", "Música", "Películas y series", "Libros", "Perfumes", "Lugares", "Actividades"],
  wishlist: ["Regalos", "Productos", "Restaurantes", "Lugares", "Experiencias", "Actividades"],
  couple_activities: ["Viajes", "Conciertos", "Citas", "Películas", "Aprender", "Lugares", "Actividades"],
  surprise_guide: ["Cómo sorprenderme", "Detalles que valoro", "Me hace sentir amado", "Cuando estoy triste", "Citas que prefiero", "Fechas especiales"],
  about_me: ["Plan perfecto", "Lugar para relajarme", "Me hace reír", "Comida favorita", "Quiero aprender", "Recuerda esto"],
  custom: [],
};
const ACCEPTED_IMAGES = ["image/jpeg", "image/png", "image/webp"];
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const inputClass = "h-11 w-full rounded-xl border border-line bg-white px-4 text-[15px] text-ink-900 placeholder:text-ink-300 focus:border-[#FF057F] focus:outline-none focus:ring-2 focus:ring-[#FF057F]/20";
