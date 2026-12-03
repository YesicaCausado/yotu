import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

type PushEvent = {
  id: string;
  recipient_id: string;
  title: string;
  body: string;
  path: string;
  status: string;
  attempts: number;
};

type PushSubscriptionRow = {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};

const paths = new Set([
  "/inicio/",
  "/citas/",
  "/cajita/",
  "/calendario/",
  "/hablemos/",
  "/perfil/gustos/",
  "/pareja/",
]);

function jsonResponse(body: Record<string, unknown>, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);

  const webhookSecret = Deno.env.get("PUSH_WEBHOOK_SECRET");
  if (!webhookSecret) return jsonResponse({ error: "push_not_configured" }, 503);
  if (request.headers.get("x-push-hook-secret") !== webhookSecret) {
    return jsonResponse({ error: "unauthorized" }, 401);
  }

  let payload: { event_id?: unknown };
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }
  if (typeof payload.event_id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.event_id)) {
    return jsonResponse({ error: "invalid_event_id" }, 400);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const publicKey = Deno.env.get("VAPID_PUBLIC_KEY");
  const privateKey = Deno.env.get("VAPID_PRIVATE_KEY");
  const subject = Deno.env.get("VAPID_SUBJECT");
  const appUrlValue = Deno.env.get("PUSH_APP_URL");
  if (!supabaseUrl || !serviceRoleKey || !publicKey || !privateKey || !subject || !appUrlValue) {
    return jsonResponse({ error: "push_not_configured" }, 503);
  }

  let appUrl: URL;
  try {
    appUrl = new URL(appUrlValue);
  } catch {
    return jsonResponse({ error: "invalid_app_url" }, 500);
  }
  if (appUrl.protocol !== "https:" && appUrl.hostname !== "localhost") {
    return jsonResponse({ error: "invalid_app_url" }, 500);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: event, error: eventError } = await supabase
    .from("push_notification_events")
    .select("id, recipient_id, title, body, path, status, attempts")
    .eq("id", payload.event_id)
    .maybeSingle<PushEvent>();
  if (eventError) return jsonResponse({ error: "event_lookup_failed" }, 500);
  if (!event || !paths.has(event.path)) return jsonResponse({ error: "event_not_found" }, 404);

  const { data: claimed, error: claimError } = await supabase
    .from("push_notification_events")
    .update({ status: "sending", attempts: event.attempts + 1, last_error: null })
    .eq("id", event.id)
    .in("status", ["pending", "queued", "failed"])
    .select("id")
    .maybeSingle();
  if (claimError) return jsonResponse({ error: "event_claim_failed" }, 500);
  if (!claimed) return jsonResponse({ status: "already_processed" }, 200);

  const { data: subscriptions, error: subscriptionsError } = await supabase
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .eq("user_id", event.recipient_id)
    .returns<PushSubscriptionRow[]>();
  if (subscriptionsError) {
    const { error: updateError } = await supabase.from("push_notification_events").update({
      status: "failed",
      last_error: "subscription_lookup_failed",
    }).eq("id", event.id);
    if (updateError) return jsonResponse({ error: "delivery_status_update_failed" }, 500);
    return jsonResponse({ error: "subscription_lookup_failed" }, 500);
  }
  if (!subscriptions?.length) {
    const { error: updateError } = await supabase.from("push_notification_events").update({
      status: "no_subscribers",
      sent_at: new Date().toISOString(),
    }).eq("id", event.id);
    if (updateError) return jsonResponse({ error: "delivery_status_update_failed" }, 500);
    return jsonResponse({ status: "no_subscribers" }, 200);
  }

  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
  } catch {
    const { error: updateError } = await supabase.from("push_notification_events").update({
      status: "failed",
      last_error: "invalid_vapid_configuration",
    }).eq("id", event.id);
    if (updateError) return jsonResponse({ error: "delivery_status_update_failed" }, 500);
    return jsonResponse({ error: "invalid_vapid_configuration" }, 500);
  }
  const baseUrl = `${appUrl.origin}${appUrl.pathname.replace(/\/?$/, "/")}`;
  const notificationUrl = new URL(event.path.replace(/^\/+/, ""), baseUrl).toString();
  const message = JSON.stringify({
    title: event.title,
    body: event.body,
    url: notificationUrl,
    tag: event.id,
  });
  let delivered = 0;
  let expired = 0;
  let failed = 0;

  await Promise.all(subscriptions.map(async (subscription) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await webpush.sendNotification(
          {
            endpoint: subscription.endpoint,
            keys: { p256dh: subscription.p256dh, auth: subscription.auth },
          },
          message,
          { TTL: 86400 },
        );
        delivered += 1;
        return;
      } catch (error) {
        const statusCode = typeof error === "object" && error !== null && "statusCode" in error
          ? Number(error.statusCode)
          : 0;
        if (statusCode === 404 || statusCode === 410) {
          const { error: deleteError } = await supabase
            .from("push_subscriptions")
            .delete()
            .eq("id", subscription.id);
          if (deleteError) failed += 1;
          else expired += 1;
          return;
        }
        if (attempt === 1) {
          failed += 1;
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }));

  const status = delivered > 0 ? "sent" : expired === subscriptions.length ? "no_subscribers" : "failed";
  const { error: updateError } = await supabase
    .from("push_notification_events")
    .update({
      status,
      sent_at: new Date().toISOString(),
      last_error: status === "failed" ? `delivery_failed:${failed}` : null,
    })
    .eq("id", event.id);
  if (updateError) return jsonResponse({ error: "delivery_status_update_failed" }, 500);

  return jsonResponse({ status, delivered, expired, failed }, status === "failed" ? 502 : 200);
});
