"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

export type SharedTasteActivity = {
  id: string;
  title: string;
  widgetTitle: string;
  isCompleted: boolean;
};
const PAGE_SIZE = 1000;

export function useSharedTasteActivities(coupleId: string) {
  const [activities, setActivities] = useState<SharedTasteActivity[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const supabase = createClient();
    void (async () => {
      try {
        const widgets: { id: string; title: string }[] = [];
        for (let offset = 0; ; offset += PAGE_SIZE) {
          const { data, error: widgetError } = await supabase
            .from("personal_taste_widgets")
            .select("id, title")
            .eq("couple_id", coupleId)
            .eq("widget_type", "couple_activities")
            .eq("is_shared", true)
            .order("sort_order")
            .range(offset, offset + PAGE_SIZE - 1);
          if (widgetError) throw new Error("No se pudieron cargar las actividades compartidas.");
          widgets.push(...(data ?? []));
          if (!data || data.length < PAGE_SIZE) break;
        }
        if (!widgets.length) {
          if (active) setActivities([]);
          return;
        }
        const widgetIds = new Set(widgets.map((widget) => widget.id));
        const items: { id: string; title: string; widget_id: string; is_completed: boolean }[] = [];
        for (let offset = 0; ; offset += PAGE_SIZE) {
          const { data, error: itemError } = await supabase
            .from("personal_taste_items")
            .select("id, title, widget_id, is_completed")
            .eq("couple_id", coupleId)
            .order("sort_order")
            .range(offset, offset + PAGE_SIZE - 1);
          if (itemError) throw new Error("No se pudieron cargar las actividades compartidas.");
          items.push(...(data ?? []));
          if (!data || data.length < PAGE_SIZE) break;
        }
        const widgetTitles = new Map(widgets.map((widget) => [widget.id, widget.title]));
        if (active) setActivities(items.filter((item) => widgetIds.has(item.widget_id)).map((item) => ({
          id: item.id,
          title: item.title,
          widgetTitle: widgetTitles.get(item.widget_id) ?? "Quiero hacer contigo",
          isCompleted: item.is_completed,
        })));
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "No se pudieron cargar las actividades compartidas.");
      }
    })();
    return () => { active = false; };
  }, [coupleId]);

  return { activities, error };
}
