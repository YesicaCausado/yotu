"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarDays, CalendarRange, Gift, HeartHandshake, House, MessageCircleHeart, UserRound } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { getUser } from "@/lib/dal";

const items = [
  { href: "/inicio", label: "Inicio", Icon: House },
  { href: "/citas", label: "Nuestras citas", Icon: CalendarDays },
  { href: "/cajita", label: "Nuestra cajita", Icon: Gift },
  { href: "/calendario", label: "Calendario", Icon: CalendarRange },
  { href: "/hablemos", label: "Hablemos", Icon: MessageCircleHeart },
  { href: "/pareja", label: "Pareja", Icon: HeartHandshake },
  { href: "/perfil", label: "Perfil", Icon: UserRound },
];

export function AppNav({ variant }: { variant: "top" | "bottom" }) {
  const pathname = usePathname();
  const isActive = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  const [hasPendingSurprises, setHasPendingSurprises] = useState(false);
  const refreshSurprises = useCallback(async (userId: string) => {
    const supabase = createClient();
    const [appointmentResult, giftResult] = await Promise.all([
      supabase.from("appointments").select("id", { count: "exact", head: true })
        .eq("is_surprise", true).neq("created_by", userId).is("opened_at", null).lte("reveal_at", new Date().toISOString()),
      supabase.from("digital_surprises").select("id", { count: "exact", head: true })
        .eq("recipient_id", userId).neq("status", "draft").is("opened_at", null).lte("deliver_at", new Date().toISOString()),
    ]);
    setHasPendingSurprises(
      Boolean(appointmentResult.count || giftResult.count || appointmentResult.error || giftResult.error),
    );
  }, []);

  useEffect(() => {
    let active = true;
    const supabase = createClient();
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let timer: number | null = null;
    void getUser().then((user) => {
      if (!active || !user) return;
      const refresh = () => {
        void refreshSurprises(user.id).catch(() => { if (active) setHasPendingSurprises(true); });
      };
      refresh();
      timer = window.setInterval(refresh, 30_000);
      channel = supabase
        .channel(`nav-surprises:${user.id}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "appointments" }, refresh)
        .on("postgres_changes", { event: "*", schema: "public", table: "digital_surprises", filter: `recipient_id=eq.${user.id}` }, refresh)
        .subscribe();
    }).catch(() => { if (active) setHasPendingSurprises(true); });
    return () => {
      active = false;
      if (timer !== null) window.clearInterval(timer);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [refreshSurprises]);

  if (variant === "top") {
    return (
      <nav aria-label="Principal" className="hidden sm:block">
        <ul className="flex items-center gap-1">
          {items.map(({ href, label, Icon }) => (
            <li key={href}>
              <Link
                href={href}
                aria-current={isActive(href) ? "page" : undefined}
                className={`relative inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm text-ink-700 transition-colors hover:bg-blush-100 aria-[current=page]:bg-blush-100 aria-[current=page]:font-medium aria-[current=page]:text-wine-700 ${href === "/cajita" ? "text-[#FF057F]" : ""}`}
              >
                {href === "/cajita" && <Icon className="size-4" aria-hidden />}
                {label}
                {href === "/cajita" && hasPendingSurprises && <span className="size-1.5 rounded-full bg-[#FF057F]" aria-label="Hay sorpresas pendientes" />}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    );
  }

  return (
    <nav
      aria-label="Principal"
      className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-cream-50/95 pb-[env(safe-area-inset-bottom)] backdrop-blur sm:hidden"
    >
      <ul className="mx-auto grid max-w-xl grid-cols-7">
        {items.map(({ href, label, Icon }) => (
          <li key={href}>
            <Link
              href={href}
              aria-label={label}
              aria-current={isActive(href) ? "page" : undefined}
              className={`relative flex flex-col items-center gap-1 py-2.5 text-[0.7rem] text-ink-500 transition-colors aria-[current=page]:text-wine-600 ${href === "/cajita" ? "text-[#FF057F] aria-[current=page]:text-[#FF057F]" : ""}`}
            >
              <Icon className="size-5" aria-hidden />
              {href === "/cajita" && hasPendingSurprises && <span className="absolute right-1/4 top-1 size-2 rounded-full bg-[#FF057F] ring-2 ring-cream-50" aria-label="Hay sorpresas pendientes" />}
              {href === "/cajita" ? "Cajita" : label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
