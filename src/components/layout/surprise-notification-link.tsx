"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Gift } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { getUser } from "@/lib/dal";

export function SurpriseNotificationLink() {
  const [unread, setUnread] = useState(0);
  const [unreadNudges, setUnreadNudges] = useState(0);
  const [unavailable, setUnavailable] = useState(false);

  const refresh = useCallback(async (userId: string) => {
    const supabase = createClient();
    const [appointments, gifts, nudges] = await Promise.all([
      supabase.from("appointments")
        .select("id", { count: "exact", head: true })
        .eq("is_surprise", true)
        .neq("created_by", userId)
        .is("opened_at", null)
        .lte("reveal_at", new Date().toISOString()),
      supabase.from("digital_surprises")
        .select("id", { count: "exact", head: true })
        .eq("recipient_id", userId)
        .neq("status", "draft")
        .is("opened_at", null)
        .lte("deliver_at", new Date().toISOString()),
      supabase.from("surprise_nudges")
        .select("id", { count: "exact", head: true })
        .eq("recipient_id", userId)
        .is("seen_at", null),
    ]);
    if (appointments.error || gifts.error || nudges.error) {
      setUnavailable(true);
      return;
    }
    setUnread((appointments.count ?? 0) + (gifts.count ?? 0));
    setUnreadNudges(nudges.count ?? 0);
    setUnavailable(false);
  }, []);

  useEffect(() => {
    let active = true;
    const supabase = createClient();
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let syncTimer: number | null = null;
    void getUser()
      .then((user) => {
        if (!active || !user) return;
        const sync = async () => {
          const { error } = await supabase.rpc("sync_appointment_surprise_notifications");
          if (error) {
            setUnavailable(true);
            return;
          }
          await refresh(user.id);
        };
        void sync().catch(() => setUnavailable(true));
        syncTimer = window.setInterval(() => {
          void sync().catch(() => setUnavailable(true));
        }, 30_000);
        channel = supabase
          .channel(`surprise-notifications:${user.id}`)
          .on("postgres_changes", {
            event: "*",
            schema: "public",
            table: "appointments",
          }, () => { void refresh(user.id); })
          .on("postgres_changes", {
            event: "*",
            schema: "public",
            table: "digital_surprises",
            filter: `recipient_id=eq.${user.id}`,
          }, () => { void refresh(user.id); })
          .on("postgres_changes", {
            event: "*",
            schema: "public",
            table: "surprise_nudges",
            filter: `recipient_id=eq.${user.id}`,
          }, () => { void refresh(user.id); })
          .subscribe();
      })
      .catch(() => {
        if (active) setUnavailable(true);
      });
    return () => {
      active = false;
      if (syncTimer !== null) window.clearInterval(syncTimer);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [refresh]);

  const totalUnread = unread + unreadNudges;

  return (
    <Link
      href={unreadNudges > 0 ? "/inicio" : "/cajita"}
      aria-label={unavailable ? "Avisos de sorpresas no disponibles" : `Nuestra cajita${unread ? `, ${unread} sin abrir` : ""}${unreadNudges ? `, ${unreadNudges} toques sin leer` : ""}`}
      title={unavailable ? "No se pudieron cargar los avisos" : unreadNudges ? "Tu pareja dio un toque" : "Nuestra cajita"}
      className="relative inline-flex size-10 shrink-0 items-center justify-center rounded-full text-[#FF057F] transition-colors hover:bg-[#FF057F]/10"
    >
      <Gift className={`size-5 ${totalUnread > 0 ? "animate-gift-arrive" : ""}`} aria-hidden />
      {totalUnread > 0
        ? <span className="absolute -right-0.5 -top-0.5 flex size-5 items-center justify-center rounded-full bg-rose-500 text-[10px] font-semibold text-white">{totalUnread > 9 ? "9+" : totalUnread}</span>
        : unavailable && <span className="absolute right-0 top-0 size-2 rounded-full bg-danger-600" aria-hidden />}
    </Link>
  );
}
