import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Tables } from "@/database.types";

export type PushDevice = Pick<Tables<"push_subscriptions">, "endpoint" | "p256dh" | "auth">;

export async function readDeliveryProfile(
  client: SupabaseClient<Database>, userId: string,
  device: PushDevice,
) {
  const [profile, subscription] = await Promise.all([
    client.from("profiles")
      .select("timezone, quiet_hours_start, quiet_hours_end, nudge_frequency, nudge_paused_until, canvas_reconnect_required")
      .eq("id", userId).maybeSingle(),
    client.from("push_subscriptions").select("p256dh, auth")
      .eq("user_id", userId).eq("endpoint", device.endpoint).maybeSingle(),
  ]);
  if (profile.error || subscription.error || !profile.data || !subscription.data) return null;
  if (subscription.data.p256dh !== device.p256dh || subscription.data.auth !== device.auth) return null;
  return profile.data;
}
