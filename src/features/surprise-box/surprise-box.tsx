"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type FormEvent } from "react";
import Image from "next/image";
import {
  CalendarHeart,
  Camera,
  Clock3,
  Gift,
  Heart,
  MapPin,
  MessageCircleHeart,
  Sparkles,
  X,
} from "lucide-react";
import { Alert, FormMessage } from "@/components/ui/alert";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { SurpriseForm } from "@/features/appointments/surprise-form";
import { TasteInspiration } from "@/features/tastes/taste-inspiration";
import { respondToSurprise, saveDigitalSurprise } from "@/features/surprise-box/actions";
import { createClient } from "@/lib/supabase/client";
import { getCoupleAppointments, getCoupleContext, getUser, type AppointmentWithCover, type CoupleContext } from "@/lib/dal";
import { formatLongDate, todayIn } from "@/lib/dates";
import type { FormState } from "@/lib/form";
import type { Database, DigitalGiftType, DigitalSurpriseStatus, SurpriseReaction } from "@/types/database";

type DigitalSurprise = Database["public"]["Tables"]["digital_surprises"]["Row"];
type DigitalSurpriseDetails = Database["public"]["Tables"]["digital_surprise_details"]["Row"];
type SurpriseResponse = Database["public"]["Tables"]["surprise_responses"]["Row"];
type GiftWithDetails = DigitalSurprise & { details: DigitalSurpriseDetails | null; imageUrl: string | null };
type SurpriseEntry =
  | { kind: "appointment"; item: AppointmentWithCover }
  | { kind: "gift"; item: GiftWithDetails };

const GIFT_LABELS: Record<DigitalGiftType, string> = {
  letter: "Carta de amor",
  voucher: "Vale romántico",
  memory: "Recuerdo con fotografía",
  message: "Mensaje especial",
  custom: "Sorpresa personalizada",
};
const GIFT_ICONS: Record<DigitalGiftType, typeof Heart> = {
  letter: Heart,
  voucher: Heart,
  memory: Camera,
  message: MessageCircleHeart,
  custom: Sparkles,
};
const REACTION_LABELS: Record<SurpriseReaction, string> = {
  heart: "Me encantó",
  smile: "Me hizo sonreír",
  surprised: "Me sorprendió",
  laugh: "Me hizo reír",
};
const inputClass = "h-11 w-full rounded-xl border border-line bg-cream-50 px-4 text-[15px] text-ink-900 placeholder:text-ink-300 focus:border-[#FF057F] focus:outline-none focus:ring-2 focus:ring-[#FF057F]/20";

export function SurpriseBox() {
  const [context, setContext] = useState<CoupleContext | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [appointments, setAppointments] = useState<AppointmentWithCover[]>([]);
  const [gifts, setGifts] = useState<GiftWithDetails[]>([]);
  const [responses, setResponses] = useState<SurpriseResponse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [formMode, setFormMode] = useState<"appointment" | "gift" | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);

  const refresh = useCallback(async (coupleId: string, currentUserId: string) => {
    const supabase = createClient();
    const { error: syncError } = await supabase.rpc("sync_digital_surprises");
    if (syncError) throw new Error("No se pudieron sincronizar los regalos programados.");

    const [appointmentRows, giftResult, responseResult] = await Promise.all([
      getCoupleAppointments(coupleId),
      supabase.from("digital_surprises").select("*").eq("couple_id", coupleId).order("created_at", { ascending: false }),
      supabase.from("surprise_responses").select("*").eq("couple_id", coupleId).order("created_at", { ascending: true }),
    ]);
    if (giftResult.error) throw new Error("No se pudieron cargar los regalos de la cajita.");
    if (responseResult.error) throw new Error("No se pudieron cargar las respuestas a las sorpresas.");

    const surprises = giftResult.data ?? [];
    const { data: details, error: detailsError } = surprises.length
      ? await supabase.from("digital_surprise_details").select("*").in("surprise_id", surprises.map((item) => item.id))
      : { data: [], error: null };
    if (detailsError) throw new Error("No se pudieron cargar los detalles disponibles de los regalos.");
    const detailsById = new Map((details ?? []).map((detail) => [detail.surprise_id, detail]));
    const imagePaths = (details ?? []).map((detail) => detail.image_path).filter((path): path is string => Boolean(path));
    const imageUrls = new Map<string, string>();
    if (imagePaths.length) {
      const { data, error: imageError } = await supabase.storage.from("digital-gifts").createSignedUrls(imagePaths, 60 * 60);
      if (imageError) throw new Error("No se pudieron cargar las imágenes de los regalos.");
      data?.forEach((item) => {
        if (item.path && item.signedUrl) imageUrls.set(item.path, item.signedUrl);
      });
    }

    setAppointments((appointmentRows ?? []).filter((item) => item.is_surprise));
    setGifts(surprises.map((item) => {
      const detail = detailsById.get(item.id) ?? null;
      return { ...item, details: detail, imageUrl: detail?.image_path ? imageUrls.get(detail.image_path) ?? null : null };
    }));
    setResponses(responseResult.data ?? []);
    setUserId(currentUserId);
    setError(null);
  }, []);

  useEffect(() => {
    let active = true;
    let currentCoupleId: string | null = null;
    let currentUserId: string | null = null;
    const supabase = createClient();
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let timer: number | null = null;

    void Promise.all([getCoupleContext(), getUser()])
      .then(async ([coupleContext, user]) => {
        if (!active) return;
        setContext(coupleContext);
        currentCoupleId = coupleContext?.couple.id ?? null;
        currentUserId = user?.id ?? null;
        if (!coupleContext || !user) return;
        await refresh(coupleContext.couple.id, user.id);
        if (!active) return;
        channel = supabase
          .channel(`surprise-box:${coupleContext.couple.id}`)
          .on("postgres_changes", { event: "*", schema: "public", table: "appointments", filter: `couple_id=eq.${coupleContext.couple.id}` }, () => {
            void refresh(coupleContext.couple.id, user.id).catch((cause) => setError(cause instanceof Error ? cause.message : "No se pudo actualizar la cajita."));
          })
          .on("postgres_changes", { event: "*", schema: "public", table: "digital_surprises", filter: `couple_id=eq.${coupleContext.couple.id}` }, () => {
            void refresh(coupleContext.couple.id, user.id).catch((cause) => setError(cause instanceof Error ? cause.message : "No se pudo actualizar la cajita."));
          })
          .on("postgres_changes", { event: "*", schema: "public", table: "surprise_responses", filter: `couple_id=eq.${coupleContext.couple.id}` }, () => {
            void refresh(coupleContext.couple.id, user.id).catch((cause) => setError(cause instanceof Error ? cause.message : "No se pudo actualizar la cajita."));
          })
          .subscribe();
        timer = window.setInterval(() => {
          if (currentCoupleId && currentUserId) {
            void refresh(currentCoupleId, currentUserId).catch((cause) => setError(cause instanceof Error ? cause.message : "No se pudo actualizar la cajita."));
          }
        }, 20_000);
      })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "No se pudo cargar la cajita."); })
      .finally(() => { if (active) setLoading(false); });
    return () => {
      active = false;
      if (timer !== null) window.clearInterval(timer);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [refresh]);

  const entries = useMemo<SurpriseEntry[]>(() => [
    ...appointments.map((item) => ({ kind: "appointment" as const, item })),
    ...gifts.map((item) => ({ kind: "gift" as const, item })),
  ].sort((a, b) => b.item.created_at.localeCompare(a.item.created_at)), [appointments, gifts]);

  const refreshCurrent = useCallback(async () => {
    if (context && userId) await refresh(context.couple.id, userId);
  }, [context, refresh, userId]);

  async function openAppointment(appointmentId: string) {
    if (!context || openingId) return;
    setOpeningId(appointmentId);
    setError(null);
    try {
      const { error: openError } = await createClient().rpc("open_surprise_appointment", { p_appointment_id: appointmentId });
      if (openError) throw new Error("Esta cita todavía no está lista para abrirse.");
      await new Promise((resolve) => window.setTimeout(resolve, 650));
      await refreshCurrent();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo revelar la cita.");
    } finally {
      setOpeningId(null);
    }
  }

  async function openGift(giftId: string) {
    if (!context || openingId) return;
    setOpeningId(giftId);
    setError(null);
    try {
      const { error: openError } = await createClient().rpc("open_digital_surprise", { p_surprise_id: giftId });
      if (openError) throw new Error("Este regalo todavía no está listo para abrirse.");
      await new Promise((resolve) => window.setTimeout(resolve, 650));
      await refreshCurrent();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo revelar el regalo.");
    } finally {
      setOpeningId(null);
    }
  }

  if (loading) return <p className="text-sm text-ink-500">Preparando vuestra cajita…</p>;
  if (error && !context) return <Alert tone="error">{error}</Alert>;
  if (!context) {
    return (
      <Card>
        <EmptyState
          icon={Gift}
          title="La cajita espera por ustedes"
          description="Vinculen sus perfiles para poder preparar y compartir sorpresas."
          action={<ButtonLink href="/pareja">Ir a Pareja</ButtonLink>}
        />
      </Card>
    );
  }

  const receivedPendingCount = entries.filter((entry) => {
    if (!userId) return false;
    if (entry.kind === "appointment") {
      const item = entry.item;
      return item.created_by !== userId && !item.opened_at && Boolean(item.reveal_at && new Date(item.reveal_at) <= new Date());
    }
    return entry.item.recipient_id === userId && entry.item.status === "pending";
  }).length;

  return (
    <div className="space-y-8">
      <section className="relative overflow-hidden rounded-[2rem] border border-[#FF057F]/15 bg-gradient-to-br from-white via-[#fff8fb] to-[#ffe8f2] px-5 py-10 text-center shadow-soft sm:py-14">
        <span className="absolute -left-10 top-4 size-36 rounded-full bg-[#FF057F]/5 blur-2xl" aria-hidden />
        <span className="absolute -right-10 bottom-0 size-40 rounded-full bg-[#FF057F]/10 blur-3xl" aria-hidden />
        <div className={`gift-illustration relative mx-auto mb-7 flex size-36 items-center justify-center ${receivedPendingCount ? "animate-gift-arrive" : ""}`}>
          <div className="absolute bottom-5 h-16 w-24 rounded-b-2xl border border-[#FF057F]/20 bg-white shadow-lg" />
          <div className="absolute bottom-5 h-16 w-4 bg-[#FF057F]/80" />
          <div className="absolute bottom-[4.35rem] h-5 w-28 rounded-lg border border-[#FF057F]/25 bg-[#fffafd] shadow-sm" />
          <div className="absolute bottom-[4.35rem] h-5 w-4 bg-[#FF057F]/80" />
          <Gift className="relative z-10 size-9 text-[#FF057F]" strokeWidth={1.5} aria-hidden />
          <Sparkles className="absolute right-2 top-5 size-5 text-[#FF057F]" aria-hidden />
        </div>
        <p className="text-xs font-semibold uppercase tracking-[0.24em] text-[#FF057F]">Un espacio para sorprenderse</p>
        <h1 className="mt-3 font-display text-3xl font-semibold text-ink-900 sm:text-4xl">Hay algo especial esperando por ustedes</h1>
        <p className="mx-auto mt-3 max-w-lg text-sm leading-6 text-ink-500">
          Citas para compartir y pequeños regalos que se convierten en recuerdos.
        </p>
        {receivedPendingCount > 0 && (
          <p className="mt-4 inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-medium text-[#c90062] shadow-sm">
            <span className="size-2 rounded-full bg-[#FF057F]" aria-hidden /> {receivedPendingCount} sorpresa{receivedPendingCount === 1 ? "" : "s"} esperando
          </p>
        )}
      </section>

      {error && <Alert tone="error">{error}</Alert>}

      <section>
        <CardHeader title="Crear una sorpresa" description="Elige cómo quieres hacerle el día más especial." />
        <div className="grid gap-4 sm:grid-cols-2">
          <button type="button" disabled={!context.partner} onClick={() => setFormMode("appointment")} className="group flex items-center gap-4 rounded-2xl border border-line bg-white p-5 text-left shadow-soft transition hover:-translate-y-0.5 hover:border-[#FF057F]/40 disabled:cursor-not-allowed disabled:opacity-50">
            <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-[#FF057F]/10 text-[#FF057F]"><CalendarHeart className="size-6" aria-hidden /></span>
            <span><span className="block font-semibold text-ink-900">Preparar una cita sorpresa</span><span className="mt-1 block text-sm text-ink-500">Un plan especial que aparecerá en vuestras citas.</span></span>
          </button>
          <button type="button" disabled={!context.partner} onClick={() => setFormMode("gift")} className="group flex items-center gap-4 rounded-2xl border border-line bg-white p-5 text-left shadow-soft transition hover:-translate-y-0.5 hover:border-[#FF057F]/40 disabled:cursor-not-allowed disabled:opacity-50">
            <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-[#FF057F]/10 text-[#FF057F]"><Gift className="size-6" aria-hidden /></span>
            <span><span className="block font-semibold text-ink-900">Preparar un regalo digital</span><span className="mt-1 block text-sm text-ink-500">Una carta, un vale o un recuerdo para guardar.</span></span>
          </button>
        </div>
        {!context.partner && <p className="mt-3 text-sm text-ink-500">Vinculen a la otra persona en Pareja para empezar a sorprenderse.</p>}
      </section>

      <section>
        <CardHeader title="Sorpresas recibidas e historial" description="Vuestros detalles, citas y recuerdos en un mismo lugar." />
        {entries.length === 0 ? (
          <Card className="text-center">
            <p className="font-medium text-ink-800">Todavía no hay sorpresas en la cajita.</p>
            <p className="mt-1 text-sm text-ink-500">La primera puede ser una pequeña sorpresa para tu pareja.</p>
          </Card>
        ) : (
          <div className="space-y-4">
            {entries.map((entry) => entry.kind === "appointment" ? (
              <AppointmentSurpriseCard
                key={`appointment-${entry.item.id}`}
                appointment={entry.item}
                userId={userId!}
                timeZone={context.couple.timezone}
                opening={openingId === entry.item.id}
                responses={responses.filter((response) => response.surprise_kind === "appointment" && response.surprise_id === entry.item.id)}
                onOpen={() => void openAppointment(entry.item.id)}
              />
            ) : (
              <GiftSurpriseCard
                key={`gift-${entry.item.id}`}
                gift={entry.item}
                userId={userId!}
                timeZone={context.couple.timezone}
                opening={openingId === entry.item.id}
                responses={responses.filter((response) => response.surprise_kind === "gift" && response.surprise_id === entry.item.id)}
                onOpen={() => void openGift(entry.item.id)}
                onRespond={refreshCurrent}
              />
            ))}
          </div>
        )}
      </section>

      {formMode === "appointment" && (
        <SurpriseForm
          coupleId={context.couple.id}
          userId={userId!}
          timeZone={context.couple.timezone}
          date={todayIn(context.couple.timezone)}
          appointment={null}
          onClose={() => setFormMode(null)}
          onSaved={() => { void refreshCurrent().catch((cause) => setError(cause instanceof Error ? cause.message : "No se pudo actualizar la cajita.")); }}
        />
      )}
      {formMode === "gift" && (
        <DigitalGiftForm
          coupleId={context.couple.id}
          userId={userId!}
          timeZone={context.couple.timezone}
          onClose={() => setFormMode(null)}
          onSaved={() => { setFormMode(null); void refreshCurrent().catch((cause) => setError(cause instanceof Error ? cause.message : "No se pudo actualizar la cajita.")); }}
        />
      )}
    </div>
  );
}

function AppointmentSurpriseCard({
  appointment,
  userId,
  timeZone,
  opening,
  responses,
  onOpen,
}: {
  appointment: AppointmentWithCover;
  userId: string;
  timeZone: string;
  opening: boolean;
  responses: SurpriseResponse[];
  onOpen: () => void;
}) {
  const ownSurprise = appointment.created_by === userId;
  const isReady = Boolean(appointment.reveal_at && new Date(appointment.reveal_at) <= new Date());
  const isOpened = appointment.opened_at !== null;
  const detailsVisible = ownSurprise || isOpened;
  const title = appointment.surpriseDetailsAvailable ? appointment.title : "Una cita sorpresa";
  return (
    <Card className="relative overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-[#FF057F]/10 text-[#FF057F]">
            {isOpened ? <CalendarHeart className="size-5" aria-hidden /> : <Gift className="size-5" aria-hidden />}
          </span>
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#FF057F]">Cita sorpresa · {ownSurprise ? "Enviada" : "Recibida"}</p>
            <h3 className="mt-1 font-display text-xl font-semibold text-ink-900">{title}</h3>
            <p className="mt-1 text-sm text-ink-500">{statusLabel(isOpened ? "opened" : isReady ? "pending" : "scheduled")}</p>
          </div>
        </div>
        <div className="text-right text-xs text-ink-400">
          <time dateTime={appointment.created_at}>Creada {formatDate(appointment.created_at)}</time>
          {appointment.reveal_at && <p>Entrega {formatDate(appointment.reveal_at, timeZone)}</p>}
        </div>
      </div>
      {!detailsVisible ? (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#fff7fb] p-4">
          <p className="flex items-center gap-2 text-sm text-ink-600">
            <Clock3 className="size-4 text-[#FF057F]" aria-hidden />
            {isReady && appointment.reveal_at ? `Lista desde ${formatDate(appointment.reveal_at)}` : `Se podrá abrir ${appointment.reveal_at ? `el ${formatDate(appointment.reveal_at)}` : "pronto"}`}
          </p>
          <Button type="button" disabled={!isReady || opening} onClick={onOpen}>{opening ? "Abriendo…" : "Abrir sorpresa"}</Button>
        </div>
      ) : (
        <div className="mt-5 animate-fade-in border-t border-line pt-4">
          {!appointment.surpriseDetailsAvailable ? (
            <p className="text-sm text-ink-500">Los detalles de esta cita se están preparando.</p>
          ) : (
            <div className="space-y-2 text-sm text-ink-700">
              <p className="font-medium">{formatLongDate(appointment.date)} · {appointment.start_time.slice(0, 5)}</p>
              {appointment.location && <p className="flex items-center gap-2"><MapPin className="size-4 text-[#FF057F]" aria-hidden />{appointment.location}</p>}
              {appointment.description && <p className="whitespace-pre-wrap leading-6">{appointment.description}</p>}
              {appointment.notes && <p className="whitespace-pre-wrap leading-6 text-ink-500">{appointment.notes}</p>}
              {appointment.budget !== null && <p>Presupuesto aproximado: {new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(appointment.budget)}</p>}
              {appointment.coverUrl && <Image src={appointment.coverUrl} alt="Imagen de referencia de la cita" width={1200} height={800} unoptimized className="mt-3 h-72 w-full rounded-2xl object-cover" />}
              <ButtonLink href="/citas" variant="secondary" className="mt-2">Ver en Nuestras citas</ButtonLink>
            </div>
          )}
        </div>
      )}
      {isOpened && !ownSurprise && <ResponseForm kind="appointment" id={appointment.id} responses={responses} />}
      {responses.length > 0 && <ResponseList responses={responses} />}
    </Card>
  );
}

function GiftSurpriseCard({
  gift,
  userId,
  timeZone,
  opening,
  responses,
  onOpen,
  onRespond,
}: {
  gift: GiftWithDetails;
  userId: string;
  timeZone: string;
  opening: boolean;
  responses: SurpriseResponse[];
  onOpen: () => void;
  onRespond: () => Promise<void>;
}) {
  const ownSurprise = gift.sender_id === userId;
  const now = new Date();
  const status: DigitalSurpriseStatus = gift.status === "draft"
    ? "draft"
    : gift.opened_at
      ? "opened"
      : new Date(gift.deliver_at) > now
        ? "scheduled"
        : "pending";
  const Icon = GIFT_ICONS[gift.gift_type];
  return (
    <Card className="relative overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-[#FF057F]/10 text-[#FF057F]">
            {status === "opened" || ownSurprise ? <Icon className="size-5" aria-hidden /> : <Gift className="size-5" aria-hidden />}
          </span>
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#FF057F]">Regalo digital · {ownSurprise ? "Enviado" : "Recibido"}</p>
            <h3 className="mt-1 font-display text-xl font-semibold text-ink-900">
              {gift.details?.title ?? (status === "draft" ? "Borrador" : GIFT_LABELS[gift.gift_type])}
            </h3>
            <p className="mt-1 text-sm text-ink-500">{statusLabel(status)} · {GIFT_LABELS[gift.gift_type]}</p>
          </div>
        </div>
        <div className="text-right text-xs text-ink-400">
          <time dateTime={gift.created_at}>Creado {formatDate(gift.created_at)}</time>
          {gift.status !== "draft" && <p>Entrega {formatDate(gift.deliver_at, timeZone)}</p>}
        </div>
      </div>
      {!ownSurprise && status === "scheduled" && (
        <p className="mt-5 flex items-center gap-2 rounded-xl bg-[#fff7fb] p-4 text-sm text-ink-600">
          <Clock3 className="size-4 text-[#FF057F]" aria-hidden /> Disponible {formatDate(gift.deliver_at, timeZone)}
        </p>
      )}
      {!ownSurprise && status === "pending" && (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#fff7fb] p-4">
          <p className="text-sm text-ink-600">Hay algo especial preparado para ti.</p>
          <Button type="button" disabled={opening} onClick={onOpen}>{opening ? "Abriendo…" : "Abrir regalo"}</Button>
        </div>
      )}
      {gift.details && (status === "opened" || ownSurprise) && (
        <div className="mt-5 animate-fade-in space-y-3 border-t border-line pt-4">
          <p className="whitespace-pre-wrap text-sm leading-7 text-ink-700">{gift.details.content}</p>
          {gift.imageUrl && <Image src={gift.imageUrl} alt={`Imagen del regalo: ${gift.details.title}`} width={1200} height={800} unoptimized className="h-72 w-full rounded-2xl object-cover" />}
          {status === "opened" && !ownSurprise && <ResponseForm kind="gift" id={gift.id} responses={responses} onSaved={onRespond} />}
        </div>
      )}
      {status === "draft" && <p className="mt-4 text-sm text-ink-500">Este borrador solo es visible para ti.</p>}
      {responses.length > 0 && <ResponseList responses={responses} />}
    </Card>
  );
}

function ResponseForm({
  kind,
  id,
  responses,
  onSaved,
}: {
  kind: "appointment" | "gift";
  id: string;
  responses: SurpriseResponse[];
  onSaved?: () => Promise<void>;
}) {
  const [state, setState] = useState<FormState | null>(null);
  const [pending, startTransition] = useTransition();
  const [sent, setSent] = useState(false);

  function submit(formData: FormData) {
    formData.set("surpriseKind", kind);
    formData.set("surpriseId", id);
    formData.set("requestKey", crypto.randomUUID());
    startTransition(async () => {
      try {
        const result = await respondToSurprise(formData);
        setState(result);
        if (result.status === "success") {
          setSent(true);
          await onSaved?.();
        }
      } catch {
        setState({ status: "error", message: "No se pudo enviar tu respuesta. Comprueba tu conexión e inténtalo de nuevo." });
      }
    });
  }

  return (
    <div className="mt-5 border-t border-line pt-4">
      {responses.length > 0 && <p className="mb-3 text-sm font-medium text-ink-700">Tu respuesta también forma parte del recuerdo.</p>}
      {sent ? <FormMessage state={state!} /> : (
        <form action={submit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="flex-1 text-sm text-ink-600">
            Reacción
            <select name="reaction" defaultValue="heart" className={`${inputClass} mt-1`}>
              {Object.entries(REACTION_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="flex-[2] text-sm text-ink-600">
            Respuesta (opcional)
            <input name="message" maxLength={1000} placeholder="Escribe algo bonito…" className={`${inputClass} mt-1`} />
          </label>
          <Button type="submit" pending={pending}>{pending ? "Enviando…" : "Responder"}</Button>
        </form>
      )}
      {state?.status === "error" && <div className="mt-3"><FormMessage state={state} /></div>}
    </div>
  );
}

function ResponseList({ responses }: { responses: SurpriseResponse[] }) {
  return (
    <ul className="mt-4 space-y-2 border-t border-line pt-4">
      {responses.map((response) => (
        <li key={response.id} className="rounded-xl bg-[#fff7fb] px-4 py-3 text-sm text-ink-700">
          {response.reaction && <span className="font-medium text-[#c90062]">{REACTION_LABELS[response.reaction]} </span>}
          {response.message && <span>{response.message}</span>}
        </li>
      ))}
    </ul>
  );
}

function DigitalGiftForm({
  coupleId,
  userId,
  timeZone,
  onClose,
  onSaved,
}: {
  coupleId: string;
  userId: string;
  timeZone: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [state, setState] = useState<FormState | null>(null);
  const [pending, startTransition] = useTransition();
  const [imageFile, setImageFile] = useState<File | null>(null);

  function useTasteInspiration(item: { title: string; description: string | null; category: string }) {
    const field = formRef.current?.elements.namedItem("content");
    if (!(field instanceof HTMLTextAreaElement)) return;
    const suggestion = [item.title, item.description].filter(Boolean).join(" — ");
    field.value = field.value.trim() ? `${field.value.trim()}\n${suggestion}` : suggestion;
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (pending) return;
    const formData = new FormData(form);
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const draft = submitter instanceof HTMLButtonElement && submitter.value === "draft";
    formData.set("requestKey", crypto.randomUUID());
    formData.set("isDraft", draft ? "true" : "false");
    startTransition(async () => {
      let uploadedPath: string | null = null;
      if (imageFile) {
        if (!["image/jpeg", "image/png", "image/webp"].includes(imageFile.type)) {
          setState({ status: "error", message: "Usa una imagen JPG, PNG o WebP." });
          return;
        }
        if (imageFile.size > 5 * 1024 * 1024) {
          setState({ status: "error", message: "La imagen debe pesar 5 MB o menos." });
          return;
        }
        const extension = imageFile.type === "image/jpeg" ? "jpg" : imageFile.type === "image/png" ? "png" : "webp";
        uploadedPath = `${coupleId}/${userId}/digital-gift-${crypto.randomUUID()}.${extension}`;
        try {
          const { error } = await createClient().storage.from("digital-gifts").upload(uploadedPath, imageFile, {
            contentType: imageFile.type,
            upsert: false,
            cacheControl: "3600",
          });
          if (error) {
            setState({ status: "error", message: "No se pudo subir la imagen del regalo." });
            return;
          }
        } catch {
          setState({ status: "error", message: "No se pudo subir la imagen del regalo." });
          return;
        }
      }
      formData.set("imagePath", uploadedPath ?? "");
      let result: FormState;
      try {
        result = await saveDigitalSurprise(formData);
      } catch {
        result = { status: "error", message: "No se pudo guardar el regalo. Comprueba tu conexión e inténtalo de nuevo." };
      }
      if (result.status === "error") {
        if (uploadedPath) {
          try {
            const { error } = await createClient().storage.from("digital-gifts").remove([uploadedPath]);
            setState({ ...result, message: error ? `${result.message} No se pudo limpiar la imagen subida.` : result.message });
          } catch {
            setState({ ...result, message: `${result.message} No se pudo limpiar la imagen subida.` });
          }
        } else {
          setState(result);
        }
        return;
      }
      onSaved();
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/45 p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="gift-form-title" className="max-h-[92dvh] w-full max-w-xl overflow-y-auto rounded-3xl border border-[#FF057F]/20 bg-cream-50 text-ink-900 shadow-2xl">
        <form ref={formRef} onSubmit={submit} className="flex flex-col gap-5 p-5 sm:p-7">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="flex items-center gap-2 text-sm font-medium text-[#FF057F]"><Gift className="size-4" aria-hidden /> Un regalo hecho para tu pareja</p>
              <h2 id="gift-form-title" className="mt-1 font-display text-3xl font-semibold text-ink-900">Preparar un regalo digital</h2>
            </div>
            <Button type="button" variant="ghost" className="size-10 px-0" onClick={onClose} aria-label="Cerrar"><X className="size-5" aria-hidden /></Button>
          </div>
          {state && <FormMessage state={state} />}
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink-700">
            Tipo de regalo
            <select name="giftType" defaultValue="letter" className={inputClass}>
              {Object.entries(GIFT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink-700">
            Título
            <input name="title" required maxLength={100} className={inputClass} placeholder="Un recuerdo para siempre" />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink-700">
            Contenido
            <textarea name="content" required maxLength={5000} rows={6} className={`${inputClass} h-auto py-3`} placeholder="Escribe aquí tu carta, mensaje o las instrucciones del vale…" />
          </label>
          <TasteInspiration onUse={useTasteInspiration} />
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink-700">
            Entrega (opcional)
            <input name="deliverAt" type="datetime-local" className={inputClass} />
            <span className="text-xs font-normal text-ink-500">Déjalo vacío para enviar ahora. La fecha se interpreta en {timeZone}.</span>
          </label>
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-ink-700">Imagen opcional</span>
            <label className="inline-flex w-fit cursor-pointer items-center gap-2 rounded-full border border-line px-4 py-2 text-sm text-ink-700 hover:border-[#FF057F]/40">
              <Camera className="size-4 text-[#FF057F]" aria-hidden /> Elegir imagen
              <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={(event) => setImageFile(event.target.files?.[0] ?? null)} />
            </label>
            {imageFile && <span className="text-xs text-ink-500">{imageFile.name}</span>}
            <span className="text-xs text-ink-500">JPG, PNG o WebP · máximo 5 MB</span>
          </div>
          <div className="flex flex-col-reverse justify-end gap-3 border-t border-line pt-4 sm:flex-row">
            <Button type="button" variant="secondary" onClick={onClose}>Cancelar</Button>
            <Button type="submit" name="saveAction" value="draft" variant="secondary" pending={pending}>{pending ? "Guardando…" : "Guardar borrador"}</Button>
            <Button type="submit" name="saveAction" value="send" pending={pending}>{pending ? "Guardando…" : "Enviar regalo"}</Button>
          </div>
        </form>
      </section>
    </div>
  );
}

function statusLabel(status: DigitalSurpriseStatus) {
  return {
    draft: "Borrador",
    scheduled: "Programada",
    pending: "Pendiente de abrir",
    opened: "Abierta · recuerdo guardado",
  }[status];
}

function formatDate(value: string, timeZone?: string) {
  const options: Intl.DateTimeFormatOptions = { dateStyle: "medium" };
  if (value.includes("T")) options.timeStyle = "short";
  if (timeZone) options.timeZone = timeZone;
  return new Intl.DateTimeFormat("es", options).format(new Date(value));
}