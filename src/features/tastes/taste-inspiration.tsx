"use client";

import { useEffect, useState } from "react";
import { Heart, Sparkles } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { getCoupleContext, getUser } from "@/lib/dal";
import type { Database } from "@/types/database";

type Item = Database["public"]["Tables"]["personal_taste_items"]["Row"];
const PAGE_SIZE = 1000;

export function TasteInspiration({
  onUse,
}: {
  onUse?: (item: Pick<Item, "title" | "description" | "category">) => void;
}) {
  const [items, setItems] = useState<(Item & { widgetTitle: string })[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([getCoupleContext(), getUser()])
      .then(async ([context, user]) => {
        if (!context?.partner || !user) return;
        const supabase = createClient();
        const widgetRows: { id: string; title: string }[] = [];
        for (let offset = 0; ; offset += PAGE_SIZE) {
          const { data, error: widgetError } = await supabase
            .from("personal_taste_widgets")
            .select("id, title")
            .eq("couple_id", context.couple.id)
            .eq("owner_id", context.partner.id)
            .eq("is_shared", true)
            .order("sort_order")
            .range(offset, offset + PAGE_SIZE - 1);
          if (widgetError) throw new Error("No se pudieron cargar los gustos compartidos.");
          widgetRows.push(...(data ?? []));
          if (!data || data.length < PAGE_SIZE) break;
        }
        if (!widgetRows.length) {
          if (active) setItems([]);
          return;
        }
        const widgetIds = new Set(widgetRows.map((widget) => widget.id));
        const itemRows: Item[] = [];
        for (let offset = 0; ; offset += PAGE_SIZE) {
          const { data, error: itemError } = await supabase
            .from("personal_taste_items")
            .select("*")
            .eq("couple_id", context.couple.id)
            .order("sort_order")
            .range(offset, offset + PAGE_SIZE - 1);
          if (itemError) throw new Error("No se pudieron cargar las preferencias compartidas.");
          itemRows.push(...(data ?? []));
          if (!data || data.length < PAGE_SIZE) break;
        }
        const titleById = new Map(widgetRows.map((widget) => [widget.id, widget.title]));
        if (active) setItems(itemRows.filter((item) => widgetIds.has(item.widget_id)).map((item) => ({ ...item, widgetTitle: titleById.get(item.widget_id) ?? "" })));
      })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "No se pudieron cargar las preferencias compartidas."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  if (loading) return null;
  if (error) return <p role="status" className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-danger-700">{error}</p>;
  if (!items.length) return null;

  return (
    <details className="rounded-2xl border border-[#FF057F]/15 bg-[#fff7fb] p-3.5 text-left">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium text-wine-700">
        <Sparkles className="size-4 text-[#FF057F]" aria-hidden />
        Inspiración de los gustos que comparte
        <Heart className="ml-auto size-4 text-[#FF057F]" aria-hidden />
      </summary>
      <ul className="mt-3 grid gap-2 sm:grid-cols-2">
        {items.map((item) => (
          <li key={item.id} className="rounded-xl border border-[#FF057F]/10 bg-white p-3">
            <p className="text-[10px] font-medium uppercase tracking-wide text-[#FF057F]">{item.widgetTitle} · {item.category}</p>
            <p className="mt-1 text-sm font-medium text-ink-800">{item.title}</p>
            {item.description && <p className="mt-1 line-clamp-2 text-xs leading-5 text-ink-500">{item.description}</p>}
            {onUse && (
              <button
                type="button"
                onClick={() => onUse({ title: item.title, description: item.description, category: item.category })}
                className="mt-2 text-xs font-medium text-wine-700 underline"
              >
                Usar como inspiración
              </button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
