"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Image from "next/image";
import {
  BookOpen,
  Camera,
  Coffee,
  Film,
  Flower2,
  Gift,
  Heart,
  MapPin,
  Music2,
  Plane,
  Smile,
  Sparkles,
  Star,
  Utensils,
} from "lucide-react";
import { Alert, FormMessage } from "@/components/ui/alert";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  deleteTasteItem,
  deleteTasteWidget,
  reorderTasteItem,
  reorderTasteWidget,
  setTasteActivityCompleted,
} from "@/features/tastes/actions";
import {
  TasteItemEditor,
  TasteWidgetEditor,
  type TasteWidgetFormValue,
} from "@/features/tastes/taste-editors";
import { getCoupleContext, getUser, type CoupleContext } from "@/lib/dal";
import { createClient } from "@/lib/supabase/client";
import type { FormState } from "@/lib/form";
import type { Database, TasteWidgetIcon, TasteWidgetType } from "@/types/database";

type TasteWidget = Database["public"]["Tables"]["personal_taste_widgets"]["Row"];
type TasteItem = Database["public"]["Tables"]["personal_taste_items"]["Row"];
type TasteItemWithImage = TasteItem & { imageUrl: string | null };
type WidgetWithItems = TasteWidget & { items: TasteItemWithImage[] };
const PAGE_SIZE = 1000;

const WIDGET_ICONS: Record<TasteWidgetIcon, typeof Heart> = {
  heart: Heart,
  gift: Gift,
  flower: Flower2,
  music: Music2,
  film: Film,
  book: BookOpen,
  coffee: Coffee,
  "map-pin": MapPin,
  sparkles: Sparkles,
  plane: Plane,
  utensils: Utensils,
  camera: Camera,
  star: Star,
  smile: Smile,
};
const PRESETS: { widget_type: TasteWidgetType; category: string; title: string; icon: TasteWidgetIcon }[] = [
  { widget_type: "favorites", category: "Preferencias", title: "Mis favoritos", icon: "heart" },
  { widget_type: "wishlist", category: "Deseos", title: "Mi lista de deseos", icon: "gift" },
  { widget_type: "couple_activities", category: "Planes en pareja", title: "Quiero hacer contigo", icon: "sparkles" },
  { widget_type: "surprise_guide", category: "Preferencias", title: "Cómo sorprenderme", icon: "flower" },
  { widget_type: "about_me", category: "Sobre mí", title: "Pequeños detalles sobre mí", icon: "smile" },
];

export function PersonalTastes() {
  const [context, setContext] = useState<CoupleContext | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [widgets, setWidgets] = useState<WidgetWithItems[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"mine" | "partner">("mine");
  const [widgetEditor, setWidgetEditor] = useState<TasteWidgetFormValue | "new" | null>(null);
  const [itemEditor, setItemEditor] = useState<{ widget: TasteWidget; item?: TasteItemWithImage } | null>(null);
  const [actionState, setActionState] = useState<FormState | null>(null);

  const refresh = useCallback(async (coupleId: string) => {
    const supabase = createClient();
    const widgetRows: TasteWidget[] = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { data, error: widgetError } = await supabase
        .from("personal_taste_widgets")
        .select("*")
        .eq("couple_id", coupleId)
        .order("sort_order")
        .order("created_at")
        .order("id")
        .range(offset, offset + PAGE_SIZE - 1);
      if (widgetError) throw new Error("No se pudieron cargar las tarjetas de gustos.");
      widgetRows.push(...(data ?? []));
      if (!data || data.length < PAGE_SIZE) break;
    }

    const itemRows: TasteItem[] = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { data, error: itemError } = await supabase
        .from("personal_taste_items")
        .select("*")
        .eq("couple_id", coupleId)
        .order("sort_order")
        .order("created_at")
        .order("id")
        .range(offset, offset + PAGE_SIZE - 1);
      if (itemError) throw new Error("No se pudieron cargar los detalles de tus tarjetas.");
      itemRows.push(...(data ?? []));
      if (!data || data.length < PAGE_SIZE) break;
    }

    const imagePaths = itemRows.map((item) => item.image_path).filter((path): path is string => Boolean(path));
    const imageUrls = new Map<string, string>();
    for (let offset = 0; offset < imagePaths.length; offset += PAGE_SIZE) {
      const { data, error: imageError } = await supabase.storage.from("personal-tastes").createSignedUrls(imagePaths.slice(offset, offset + PAGE_SIZE), 60 * 60);
      if (imageError) throw new Error("No se pudieron cargar las imágenes de tus gustos.");
      data?.forEach((image) => {
        if (image.path && image.signedUrl) imageUrls.set(image.path, image.signedUrl);
      });
    }

    const itemsByWidget = new Map<string, TasteItemWithImage[]>();
    itemRows.forEach((item) => {
      const items = itemsByWidget.get(item.widget_id) ?? [];
      items.push({ ...item, imageUrl: item.image_path ? imageUrls.get(item.image_path) ?? null : null });
      itemsByWidget.set(item.widget_id, items);
    });
    setWidgets(widgetRows.map((widget) => ({ ...widget, items: itemsByWidget.get(widget.id) ?? [] })));
    setError(null);
  }, []);

  useEffect(() => {
    let active = true;
    let channel: ReturnType<ReturnType<typeof createClient>["channel"]> | null = null;
    const supabase = createClient();
    void Promise.all([getCoupleContext(), getUser()])
      .then(async ([coupleContext, user]) => {
        if (!active) return;
        setContext(coupleContext);
        setUserId(user?.id ?? null);
        if (!coupleContext || !user) return;
        await refresh(coupleContext.couple.id);
        if (!active) return;
        channel = supabase
          .channel(`personal-tastes:${coupleContext.couple.id}`)
          .on("postgres_changes", { event: "*", schema: "public", table: "personal_taste_widgets", filter: `couple_id=eq.${coupleContext.couple.id}` }, () => {
            void refresh(coupleContext.couple.id).catch((cause) => setError(cause instanceof Error ? cause.message : "No se pudieron actualizar los gustos."));
          })
          .on("postgres_changes", { event: "*", schema: "public", table: "personal_taste_items", filter: `couple_id=eq.${coupleContext.couple.id}` }, () => {
            void refresh(coupleContext.couple.id).catch((cause) => setError(cause instanceof Error ? cause.message : "No se pudieron actualizar los gustos."));
          })
          .subscribe();
      })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "No se pudieron cargar los gustos."); })
      .finally(() => { if (active) setLoading(false); });
    return () => {
      active = false;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [refresh]);

  const ownWidgets = useMemo(
    () => widgets.filter((widget) => widget.owner_id === userId),
    [userId, widgets],
  );
  const partnerWidgets = useMemo(
    () => widgets.filter((widget) => widget.owner_id !== userId && widget.is_shared),
    [userId, widgets],
  );
  const visibleWidgets = activeTab === "mine" ? ownWidgets : partnerWidgets;
  const coupleId = context?.couple.id ?? "";

  async function reload() {
    if (!coupleId) return;
    try {
      await refresh(coupleId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudieron actualizar los gustos.");
    }
  }

  async function runAction(action: () => Promise<FormState>) {
    setActionState(null);
    try {
      const result = await action();
      setActionState(result);
      if (result.status === "success") await reload();
    } catch (cause) {
      setActionState({ status: "error", message: cause instanceof Error ? cause.message : "No se pudo completar la acción." });
    }
  }

  async function toggleActivity(item: TasteItemWithImage) {
    const next = !item.is_completed;
    if (next && !window.confirm(`¿Confirmas que ya realizaron “${item.title}”?`)) return;
    await runAction(async () => {
      await setTasteActivityCompleted(item.id, next);
      return { status: "success", message: next ? "Actividad marcada como realizada." : "Actividad marcada como pendiente." };
    });
  }

  async function deleteItem(item: TasteItemWithImage) {
    if (!window.confirm(`¿Eliminar “${item.title}” de esta tarjeta?`)) return;
    await runAction(() => deleteTasteItem(item.id));
  }

  async function deleteWidget(widget: WidgetWithItems) {
    if (!window.confirm(`¿Eliminar “${widget.title}” y todos sus detalles?`)) return;
    await runAction(() => deleteTasteWidget(widget.id));
  }

  async function moveWidget(widget: WidgetWithItems, offset: -1 | 1) {
    const ordered = [...ownWidgets].sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at));
    const index = ordered.findIndex((item) => item.id === widget.id);
    const target = index + offset;
    if (target < 0 || target >= ordered.length) return;
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    for (const [position, item] of ordered.entries()) {
      const result = await reorderTasteWidget(item.id, position * 10);
      if (result.status === "error") {
        setActionState(result);
        return;
      }
    }
    await reload();
  }

  async function moveItem(widget: WidgetWithItems, item: TasteItemWithImage, offset: -1 | 1) {
    const ordered = [...widget.items];
    const index = ordered.findIndex((entry) => entry.id === item.id);
    const target = index + offset;
    if (target < 0 || target >= ordered.length) return;
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    for (const [position, entry] of ordered.entries()) {
      const result = await reorderTasteItem(entry.id, position * 10);
      if (result.status === "error") {
        setActionState(result);
        return;
      }
    }
    await reload();
  }

  if (loading) return <p className="text-sm text-ink-500">Cargando tus gustos…</p>;
  if (error && !context) return <Alert tone="error">{error}</Alert>;
  if (!context) {
    return (
      <Card className="p-6">
        <h2 className="font-display text-2xl font-semibold text-wine-700">Tus gustos te esperan</h2>
        <p className="mt-2 text-sm text-ink-600">Vincula tu perfil con tu pareja para crear y compartir estas tarjetas de forma privada.</p>
        <ButtonLink href="/pareja" className="mt-4">Ir a Pareja</ButtonLink>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {error && <Alert tone="error">{error}</Alert>}
      {actionState && <FormMessage state={actionState} />}
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Gustos personales">
        <button type="button" role="tab" aria-selected={activeTab === "mine"} onClick={() => { setActiveTab("mine"); setWidgetEditor(null); setItemEditor(null); }} className={tabClass(activeTab === "mine")}>
          Mis gustos
        </button>
        <button type="button" role="tab" aria-selected={activeTab === "partner"} onClick={() => { setActiveTab("partner"); setWidgetEditor(null); setItemEditor(null); }} className={tabClass(activeTab === "partner")}>
          Los gustos de mi pareja
        </button>
      </div>

      {activeTab === "mine" && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-semibold text-wine-700">Construye tu espacio</h2>
            <p className="mt-1 text-sm text-ink-500">Tú decides qué tarjetas compartir con tu pareja.</p>
          </div>
          <Button type="button" onClick={() => { setItemEditor(null); setWidgetEditor("new"); }}>Crear tarjeta</Button>
        </div>
      )}

      {activeTab === "partner" && (
        <div>
          <h2 className="font-display text-2xl font-semibold text-wine-700">Lo que tu pareja comparte</h2>
          <p className="mt-1 text-sm text-ink-500">Solo aparecen las tarjetas que eligió compartir contigo.</p>
        </div>
      )}

      {activeTab === "mine" && widgetEditor && (
        <TasteWidgetEditor
          key={widgetEditor === "new" ? "new-widget" : widgetEditor.id}
          value={widgetEditor === "new" ? undefined : widgetEditor}
          order={ownWidgets.length}
          onCancel={() => setWidgetEditor(null)}
          onSaved={(result) => { setActionState(result); setWidgetEditor(null); void reload(); }}
        />
      )}

      {activeTab === "mine" && !ownWidgets.length && !widgetEditor && (
        <section className="rounded-3xl border border-dashed border-[#FF057F]/30 bg-white/70 p-5 sm:p-7">
          <h3 className="font-display text-xl font-semibold text-wine-700">Empieza con una tarjeta</h3>
          <p className="mt-1 text-sm text-ink-500">Las tarjetas empiezan vacías. Agrega solo lo que quieras compartir.</p>
          <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {PRESETS.map((preset) => (
              <button
                type="button"
                key={preset.widget_type}
                onClick={() => setWidgetEditor({ ...preset, description: null, is_shared: false, sort_order: ownWidgets.length })}
                className="rounded-2xl border border-line bg-white p-4 text-left text-sm font-medium text-ink-700 transition hover:border-[#FF057F]/40 hover:text-[#FF057F]"
              >
                {preset.title}
              </button>
            ))}
          </div>
        </section>
      )}

      {activeTab === "partner" && !partnerWidgets.length && (
        <Card className="p-6 text-center">
          <Heart className="mx-auto size-8 text-[#FF057F]" aria-hidden />
          <p className="mt-3 font-medium text-ink-800">Todavía no hay tarjetas compartidas</p>
          <p className="mt-1 text-sm text-ink-500">Cuando tu pareja decida compartir sus gustos, aparecerán aquí.</p>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        {visibleWidgets.map((widget, widgetIndex) => {
          const own = widget.owner_id === userId;
          const Icon = WIDGET_ICONS[widget.icon] ?? Heart;
          return (
            <Card key={widget.id} className="overflow-hidden border-[#FF057F]/10 bg-white">
              <div className="border-b border-line bg-gradient-to-r from-[#fff7fb] to-white p-4 sm:p-5">
                <div className="flex items-start gap-3">
                  <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-[#FF057F]/10 text-[#FF057F]">
                    <Icon className="size-5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#FF057F]">{widget.category}</p>
                    <h3 className="mt-0.5 font-display text-xl font-semibold text-ink-900">{widget.title}</h3>
                    {widget.description && <p className="mt-1 text-sm leading-6 text-ink-600">{widget.description}</p>}
                  </div>
                  {own && <span className="rounded-full bg-ink-900 px-2.5 py-1 text-[11px] text-white">{widget.is_shared ? "Compartida" : "Solo yo"}</span>}
                </div>
                {own && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Button type="button" variant="secondary" className="min-h-9 px-3 text-xs" onClick={() => { setItemEditor(null); setWidgetEditor(widget); }}>Editar</Button>
                    <Button type="button" variant="secondary" className="min-h-9 px-3 text-xs" onClick={() => { setWidgetEditor(null); setItemEditor({ widget }); }}>Agregar detalle</Button>
                    <Button type="button" variant="secondary" className="min-h-9 px-3 text-xs" onClick={() => void deleteWidget(widget)}>Eliminar</Button>
                    <button type="button" disabled={widgetIndex === 0} onClick={() => void moveWidget(widget, -1)} className="rounded-full border border-line px-3 text-xs text-ink-600 disabled:opacity-40" aria-label="Mover tarjeta arriba">↑</button>
                    <button type="button" disabled={widgetIndex === visibleWidgets.length - 1} onClick={() => void moveWidget(widget, 1)} className="rounded-full border border-line px-3 text-xs text-ink-600 disabled:opacity-40" aria-label="Mover tarjeta abajo">↓</button>
                  </div>
                )}
              </div>

              {activeTab === "mine" && widgetEditor !== null && widgetEditor !== "new" && widgetEditor.id === widget.id && (
                <div className="p-4">
                  <TasteWidgetEditor
                    value={widgetEditor}
                    order={widget.sort_order}
                    onCancel={() => setWidgetEditor(null)}
                    onSaved={(result) => { setActionState(result); setWidgetEditor(null); void reload(); }}
                  />
                </div>
              )}
              {itemEditor?.widget.id === widget.id && (
                <div className="p-4">
                  <TasteItemEditor
                    key={itemEditor.item?.id ?? "new-item"}
                    widgetId={widget.id}
                    widgetType={widget.widget_type}
                    value={itemEditor.item}
                    order={widget.items.length}
                    coupleId={coupleId}
                    userId={userId ?? ""}
                    onCancel={() => setItemEditor(null)}
                    onSaved={(result) => { setActionState(result); setItemEditor(null); void reload(); }}
                  />
                </div>
              )}

              <div className="space-y-3 p-4 sm:p-5">
                {!widget.items.length && <p className="rounded-xl bg-cream-50 px-4 py-3 text-sm text-ink-500">Esta tarjeta aún no tiene detalles.</p>}
                {widget.items.map((item, itemIndex) => (
                  <article key={item.id} className="rounded-2xl border border-line bg-cream-50 p-3.5">
                    <div className="flex items-start gap-3">
                      {item.imageUrl && <Image src={item.imageUrl} alt={`Imagen de ${item.title}`} width={56} height={56} unoptimized className="size-14 shrink-0 rounded-xl object-cover" />}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[11px] font-medium uppercase tracking-wide text-ink-500">{item.category}</span>
                          {item.is_favorite && <span className="rounded-full bg-[#FF057F]/10 px-2 py-0.5 text-[10px] font-medium text-[#FF057F]">Favorito</span>}
                          {item.is_priority && <span className="rounded-full bg-ink-900 px-2 py-0.5 text-[10px] font-medium text-white">Prioritario</span>}
                        </div>
                        <h4 className={`mt-1 font-medium text-ink-900 ${item.is_completed ? "line-through opacity-60" : ""}`}>{item.title}</h4>
                        {item.description && <p className="mt-1 whitespace-pre-wrap text-sm leading-5 text-ink-600">{item.description}</p>}
                      </div>
                    </div>
                    {widget.widget_type === "couple_activities" && (
                      <button type="button" onClick={() => void toggleActivity(item)} className="mt-3 rounded-full border border-[#FF057F]/20 px-3 py-1.5 text-xs font-medium text-wine-700 hover:bg-[#FF057F]/5">
                        {item.is_completed ? "Marcar pendiente" : "Marcar como realizada"}
                      </button>
                    )}
                    {own && (
                      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-2.5 text-xs">
                        <button type="button" className="text-wine-700 underline" onClick={() => { setWidgetEditor(null); setItemEditor({ widget, item }); }}>Editar</button>
                        <button type="button" className="text-danger-700 underline" onClick={() => void deleteItem(item)}>Eliminar</button>
                        <button type="button" disabled={itemIndex === 0} className="text-ink-500 underline disabled:opacity-40" onClick={() => void moveItem(widget, item, -1)}>Subir</button>
                        <button type="button" disabled={itemIndex === widget.items.length - 1} className="text-ink-500 underline disabled:opacity-40" onClick={() => void moveItem(widget, item, 1)}>Bajar</button>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

function tabClass(active: boolean) {
  return `rounded-full px-4 py-2 text-sm font-medium transition ${active ? "bg-[#FF057F] text-white shadow-sm" : "border border-line bg-white text-ink-600 hover:border-[#FF057F]/40 hover:text-[#FF057F]"}`;
}
