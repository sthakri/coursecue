import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Tables } from "@/database.types";

export async function removeExpiredSubscription(
  client: SupabaseClient<Database>, userId: string,
  sub: Pick<Tables<"push_subscriptions">, "endpoint" | "p256dh" | "auth">,
) {
  // A device can switch owners or rotate keys while delivery is pending.
  try {
    const { error } = await client.from("push_subscriptions").delete().eq("user_id", userId)
      .eq("endpoint", sub.endpoint).eq("p256dh", sub.p256dh).eq("auth", sub.auth);
    if (error) console.error("[push] subscription_delete_failed");
  } catch {
    console.error("[push] subscription_delete_failed");
  }
}
