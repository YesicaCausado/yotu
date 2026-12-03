"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  CalendarDays,
  CalendarHeart,
  Clock3,
  Gift,
  Heart,
  HeartHandshake,
  MessageCircleHeart,
  Sparkles,
} from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { createClient } from "@/lib/supabase/client";
import type { Database } from "@/types/database";

type SurpriseKind = "appointment" | "gift";
type HomeSurprise = { id: string; kind: SurpriseKind; deliverAt: string };
type NudgeRow = Database["public"]["Tables"]["surprise_nudges"]["Row"];

const QUICK_LINKS = [
  { href: "/citas", label: "Nuestras citas", description: "Planes y recuerdos compartidos", Icon: CalendarHeart },
  { href: "/cajita", label: "Nuestra cajita", description: "Sorpresas y regalos", Icon: Gift },
  { href: "/calendario", label: "Calendario", description: "Fechas importantes y actividades", Icon: CalendarDays },
  { href: "/hablemos", label: "Hablemos", description: "Un espacio para escucharse", Icon: MessageCircleHeart },
  { href: "/perfil/gustos", label: "Mis gustos", description: "Ideas para conocerse mejor", Icon: Heart },
  { href: "/pareja", label: "Nuestra pareja", description: "Perfil e invitaciones", Icon: HeartHandshake },
] as const;

export function HomeHighlights({
  coupleId,
  userId,
  partnerName,
}: {
  coupleId: string | null;
  userId: string;
  partnerName: string;
}) {
  const activeRef = useRef(false);
  const [surprises, setSurprises] = useState<HomeSurprise[]>([]);
  const [sentNudges, setSentNudges] = useState<Set<string>>(new Set());
  const [receivedNudges, setReceivedNudges] = useState<NudgeRow[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!coupleId) return;
    const supabase = createClient();
    const [appointmentsResult, giftsResult, incomingResult] = await Promise.all([
      supabase
        .from("appointments")
        .select("id, created_by, reveal_at")
        .eq("couple_id", coupleId)
        .eq("is_surprise", true)
        .neq("created_by", userId)
        .is("opened_at", null),
      supabase
        .from("digital_surprises")
        .select("id, deliver_at, status")
        .eq("couple_id", coupleId)
        .eq("recipient_id", userId)
        .neq("status", "draft")
        .is("opened_at", null),
      supabase
        .from("surprise_nudges")
        .select("*")
        .eq("couple_id", coupleId)
        .eq("recipient_id", userId)
        .is("seen_at", null)
        .order("created_at", { ascending: false })
        .limit(5),
    ]);

    if (appointmentsResult.error || giftsResult.error || incomingResult.error) {
      throw new Error("No se pudieron cargar las sorpresas de Inicio.");
    }

    const nextSurprises: HomeSurprise[] = [
      ...(appointmentsResult.data ?? []).flatMap((appointment) =>
        appointment.reveal_at
          ? [{ id: appointment.id, kind: "appointment" as const, deliverAt: appointment.reveal_at }]
          : [],
      ),
      ...(giftsResult.data ?? []).map((gift) => ({
        id: gift.id,
        kind: "gift" as const,
        deliverAt: gift.deliver_at,
      })),
    ].filter((surprise) => Number.isFinite(Date.parse(surprise.deliverAt)))
      .sort((a, b) => Date.parse(a.deliverAt) - Date.parse(b.deliverAt));

    const keys = nextSurprises.map(({ kind, id }) => ({ kind, id }));
    let nextSentNudges = new Set<string>();
    if (keys.length) {
      const { data, error: nudgeError } = await supabase
        .from("surprise_nudges")
        .select("surprise_kind, surprise_id")
        .eq("couple_id", coupleId)
        .eq("sender_id", userId)
        .in("surprise_id", keys.map(({ id }) => id));
      if (nudgeError) throw new Error("No se pudo consultar el estado de los toques.");
      nextSentNudges = new Set((data ?? []).map((nudge) => `${nudge.surprise_kind}:${nudge.surprise_id}`));
    }

    if (!activeRef.current) return;
    setSurprises(nextSurprises);
    setSentNudges(nextSentNudges);
    setReceivedNudges(incomingResult.data ?? []);
    setError(null);
  }, [coupleId, userId]);

  useEffect(() => {
    activeRef.current = true;
    if (!coupleId) {
      return () => { activeRef.current = false; };
    }

    const supabase = createClient();
    const refreshSafely = () => {
      void refresh().catch((cause) => {
        if (activeRef.current) setError(cause instanceof Error ? cause.message : "No se pudieron actualizar las sorpresas.");
      }).finally(() => { if (activeRef.current) setLoading(false); });
    };
    const channel = supabase
      .channel(`home-highlights:${coupleId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "appointments", filter: `couple_id=eq.${coupleId}` }, refreshSafely)
      .on("postgres_changes", { event: "*", schema: "public", table: "digital_surprises", filter: `couple_id=eq.${coupleId}` }, refreshSafely)
      .on("postgres_changes", { event: "*", schema: "public", table: "surprise_nudges", filter: `couple_id=eq.${coupleId}` }, refreshSafely)
      .subscribe();
    const timer = window.setInterval(refreshSafely, 30_000);
    const clockStart = window.setTimeout(() => setNow(Date.now()), 0);
    const clock = window.setInterval(() => setNow(Date.now()), 1_000);
    refreshSafely();

    return () => {
      activeRef.current = false;
      window.clearInterval(timer);
      window.clearTimeout(clockStart);
      window.clearInterval(clock);
      void supabase.removeChannel(channel);
    };
  }, [coupleId, refresh]);

  async function sendNudge(surprise: HomeSurprise) {
    const key = `${surprise.kind}:${surprise.id}`;
    if (pendingId) return;
    setPendingId(key);
    setFeedback(null);
    setError(null);
    try {
      const { data: nudgeId, error: nudgeError } = await createClient().rpc("send_surprise_nudge", {
        p_surprise_kind: surprise.kind,
        p_surprise_id: surprise.id,
      });
      if (nudgeError || !nudgeId) throw new Error("No se pudo enviar el toque. Inténtalo de nuevo.");
      setSentNudges((current) => new Set(current).add(key));
      setFeedback(`Le avisamos a ${partnerName} que estás esperando la sorpresa.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo enviar el toque.");
    } finally {
      setPendingId(null);
    }
  }

  async function markNudgeSeen(nudge: NudgeRow) {
    setError(null);
    const { data, error: updateError } = await createClient()
      .from("surprise_nudges")
      .update({ seen_at: new Date().toISOString() })
      .eq("id", nudge.id)
      .eq("recipient_id", userId)
      .select("id")
      .maybeSingle();
    if (updateError || !data) {
      setError("No se pudo marcar el aviso como leído.");
      return;
    }
    setReceivedNudges((current) => current.filter((entry) => entry.id !== nudge.id));
    try {
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudieron actualizar los avisos.");
    }
  }

  const nextSurprise = surprises[0];
  const remainingMs = nextSurprise ? Math.max(0, Date.parse(nextSurprise.deliverAt) - now) : 0;
  const nudgeKey = nextSurprise ? `${nextSurprise.kind}:${nextSurprise.id}` : "";
  const timeLeft = formatRemaining(remainingMs);

  return (
    <div className="space-y-6">
      {error && <Alert tone="error">{error}</Alert>}
      {feedback && (
        <Alert tone="success">
          <span className="flex items-center justify-between gap-3">
            {feedback}
            <button type="button" className="shrink-0 underline" onClick={() => setFeedback(null)}>Cerrar</button>
          </span>
        </Alert>
      )}

      {receivedNudges.length > 0 && (
        <section aria-label="Toques de tu pareja" className="space-y-2">
          {receivedNudges.map((nudge) => (
            <Card key={nudge.id} className="flex flex-wrap items-center justify-between gap-3 border-[#FF057F]/20 bg-[#fff7fb] p-4">
              <p className="text-sm text-ink-700">
                <span className="font-semibold">{partnerName}</span> te dio un toque: está esperando una sorpresa.
              </p>
              <div className="flex items-center gap-2">
                <ButtonLink href="/cajita" variant="secondary" className="h-9 px-4 text-xs">Ir a la cajita</ButtonLink>
                <Button type="button" variant="ghost" className="h-9 px-3 text-xs" onClick={() => void markNudgeSeen(nudge)}>Visto</Button>
              </div>
            </Card>
          ))}
        </section>
      )}

      {nextSurprise && (
        <Card className="overflow-hidden border-[#FF057F]/20 bg-gradient-to-br from-white via-[#fff8fb] to-[#ffe8f2] p-0 shadow-soft">
          <button
            type="button"
            className="flex w-full items-center gap-4 p-5 text-left sm:p-6"
            aria-expanded={expandedId === nudgeKey}
            onClick={() => {
              setExpandedId((current) => current === nudgeKey ? null : nudgeKey);
              setFeedback(null);
            }}
          >
            <span className="relative flex size-16 shrink-0 items-center justify-center rounded-2xl bg-[#FF057F]/10 text-[#FF057F]">
              <Gift className="size-8" aria-hidden />
              <Sparkles className="absolute -right-1 -top-1 size-4" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold uppercase tracking-[0.16em] text-[#FF057F]">
                {surprises.length > 1 ? `${surprises.length} sorpresas esperando` : "Una sorpresa para ti"}
              </span>
              <span className="mt-1 block font-display text-xl font-semibold text-ink-900">
                {remainingMs > 0 ? "Tu cajita está cerrada" : "Tu sorpresa ya está lista"}
              </span>
              {remainingMs > 0 && (
                <span className="mt-2 flex items-center gap-2 text-sm text-ink-600">
                  <Clock3 className="size-4 text-[#FF057F]" aria-hidden />
                  Disponible en <strong className="tabular-nums">{timeLeft}</strong>
                </span>
              )}
            </span>
            <span className="shrink-0 text-sm font-medium text-[#c90062]">
              {expandedId === nudgeKey ? "Cerrar" : "Ver"}
            </span>
          </button>

          {expandedId === nudgeKey && (
            <div className="space-y-4 border-t border-[#FF057F]/10 px-5 pb-5 pt-4 sm:px-6 sm:pb-6">
              <p className="text-sm leading-6 text-ink-700" aria-live="polite">
                {remainingMs > 0
                  ? <>Aún falta <strong className="text-[#c90062]">{timeLeft}</strong> para ver tu sorpresa.</>
                  : "Tu sorpresa ya está disponible. Puedes abrirla en Nuestra cajita."}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={Boolean(pendingId) || sentNudges.has(nudgeKey)}
                  pending={pendingId === nudgeKey}
                  onClick={() => void sendNudge(nextSurprise)}
                >
                  {sentNudges.has(nudgeKey) ? "Toque enviado" : `Dar un toque a ${partnerName}`}
                </Button>
                <ButtonLink href="/cajita">Ir a Nuestra cajita</ButtonLink>
              </div>
            </div>
          )}
        </Card>
      )}

      {coupleId && !loading && !nextSurprise && (
        <p className="text-sm text-ink-500">Cuando tu pareja programe una sorpresa, su cajita aparecerá aquí.</p>
      )}

      <section>
        <CardHeader title="Accesos rápidos" description="Lo más importante de vuestro espacio, a un toque." />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {QUICK_LINKS.map(({ href, label, description, Icon }) => (
            <Link
              key={href}
              href={href}
              className="group flex items-center gap-3 rounded-2xl border border-line bg-white p-4 shadow-soft transition hover:-translate-y-0.5 hover:border-[#FF057F]/30 hover:bg-[#fffafd] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF057F]"
            >
              <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-[#FF057F]/10 text-[#FF057F] transition group-hover:bg-[#FF057F]/15">
                <Icon className="size-5" aria-hidden />
              </span>
              <span className="min-w-0">
                <span className="block font-semibold text-ink-900">{label}</span>
                <span className="mt-0.5 block text-xs text-ink-500">{description}</span>
              </span>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}

function formatRemaining(milliseconds: number) {
  const totalSeconds = Math.ceil(milliseconds / 1_000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days} ${days === 1 ? "día" : "días"}`);
  if (hours || days) parts.push(`${hours} h`);
  if (minutes || hours || days) parts.push(`${minutes} min`);
  if (!days) parts.push(`${seconds} s`);
  return parts.join(" ");
}
