"use client";

import { useEffect, useState } from "react";
import { Bell, BellOff } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";

type Props = { userId: string };

const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";
const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
const workerPath = `${basePath}/push-sw.js`;
const workerScope = `${basePath}/`;

function decodeApplicationServerKey(value: string) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const normalized = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  const binary = window.atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function PushNotificationSettings({ userId }: Props) {
  const [supported, setSupported] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    const canPush = "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window;
    void Promise.resolve()
      .then(async () => {
        if (!active) return;
        setSupported(canPush);
        if (!canPush) return;
        const registration = await navigator.serviceWorker.getRegistration(workerScope);
        const subscription = await registration?.pushManager.getSubscription();
        if (!subscription) {
          setEnabled(false);
          return;
        }
        const { data, error: lookupError } = await createClient()
          .from("push_subscriptions")
          .select("id")
          .eq("user_id", userId)
          .eq("endpoint", subscription.endpoint)
          .maybeSingle();
        if (lookupError) throw new Error(lookupError.message);
        if (active) setEnabled(Boolean(data));
      })
      .catch(() => {
        if (active) {
          setError(true);
          setMessage("No se pudo comprobar el estado de las notificaciones.");
        }
      });
    return () => { active = false; };
  }, [userId]);

  async function enable() {
    if (!publicKey) {
      setError(true);
      setMessage("Las notificaciones push todavía no están configuradas en este despliegue.");
      return;
    }

    setPending(true);
    setError(false);
    setMessage("");
    try {
      const permission = Notification.permission === "granted"
        ? "granted"
        : await Notification.requestPermission();
      if (permission !== "granted") {
        setError(true);
        setMessage(permission === "denied"
          ? "El navegador bloqueó los avisos. Actívalos en los permisos del sitio."
          : "Necesitas permitir las notificaciones para recibir avisos.");
        return;
      }

      const registration = await navigator.serviceWorker.register(workerPath, { scope: workerScope });
      await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription() ??
        await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: decodeApplicationServerKey(publicKey),
        });
      const keys = subscription.toJSON().keys;
      if (!keys?.p256dh || !keys.auth) {
        throw new Error("El navegador no proporcionó las claves de notificación.");
      }

      const { error: saveError } = await createClient().rpc("save_push_subscription", {
        p_endpoint: subscription.endpoint,
        p_p256dh: keys.p256dh,
        p_auth: keys.auth,
      });
      if (saveError) throw new Error(saveError.message);

      setEnabled(true);
      setMessage("Listo: recibirás avisos cuando tu pareja comparta una novedad.");
    } catch (caught) {
      setError(true);
      setMessage(caught instanceof Error
        ? `No se pudieron activar los avisos: ${caught.message}`
        : "No se pudieron activar los avisos. Inténtalo de nuevo.");
    } finally {
      setPending(false);
    }
  }

  async function disable() {
    setPending(true);
    setError(false);
    setMessage("");
    try {
      const registration = await navigator.serviceWorker.getRegistration(workerScope);
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        const { error: deleteError } = await createClient()
          .from("push_subscriptions")
          .delete()
          .eq("user_id", userId)
          .eq("endpoint", subscription.endpoint);
        if (deleteError) throw new Error(deleteError.message);
        const removed = await subscription.unsubscribe();
        if (!removed) throw new Error("El navegador no confirmó la cancelación.");
      }
      setEnabled(false);
      setMessage("Las notificaciones push quedaron desactivadas en este dispositivo.");
    } catch (caught) {
      setError(true);
      setMessage(caught instanceof Error
        ? `No se pudieron desactivar los avisos: ${caught.message}`
        : "No se pudieron desactivar los avisos. Inténtalo de nuevo.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-ink-500">
        Recibe avisos del sistema cuando tu pareja comparta citas, sorpresas,
        mensajes, presupuestos o gustos. El aviso no incluye contenido privado.
      </p>
      {!supported && (
        <Alert tone="error">Este navegador no permite notificaciones push. Prueba con un navegador compatible y conexión segura.</Alert>
      )}
      {supported && !publicKey && (
        <Alert tone="error">Las notificaciones push no están configuradas en este despliegue.</Alert>
      )}
      {message && <Alert tone={error ? "error" : "success"}>{message}</Alert>}
      {supported && (publicKey || enabled) && (
        <Button
          variant={enabled ? "secondary" : "primary"}
          pending={pending}
          disabled={pending}
          onClick={() => { void (enabled ? disable() : enable()); }}
          aria-pressed={enabled}
        >
          {enabled ? <BellOff className="size-4" aria-hidden /> : <Bell className="size-4" aria-hidden />}
          {enabled ? "Desactivar en este dispositivo" : "Activar notificaciones push"}
        </Button>
      )}
    </div>
  );
}
