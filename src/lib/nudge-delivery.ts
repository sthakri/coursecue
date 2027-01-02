import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/database.types";
import { sendPushNotification } from "@/lib/webpush";

type Outcome = "release" | "uncertain" | "rejected" | "delivered";

// A grouped push covers only the assignments still eligible on this device.
// Acceptance on any device wins. A timeout must never become a retry.
export function nudgeDelivery(client: SupabaseClient<Database>, claims: string[]) {
  const results = new Map<string, Outcome>(claims.map(id => [id, "release"]));
  return {
    async send(ids: string[], ...args: Parameters<typeof sendPushNotification>) {
      const { data, error } = await client.rpc("transition_nudges", { action: "check", ids });
      if (error || !ids.length || data !== ids.length) throw new Error("Inactive nudge lease");
      try {
        await sendPushNotification(...args);
        for (const id of ids) results.set(id, "delivered");
      } catch (error) {
        const status = (error as { statusCode?: number })?.statusCode;
        // Only an explicit provider refusal permits another attempt.
        if (status === 429 || status === 500 || status === 503) throw error;
        for (const id of ids) {
          if (results.get(id) === "delivered" || results.get(id) === "uncertain") continue;
          results.set(id, status && status >= 400 && status < 500 && status !== 408 ? "rejected" : "uncertain");
        }
        throw error;
      }
    },
    async finish() {
      let delivered = false;
      for (const action of new Set(results.values())) {
        const ids = claims.filter(id => results.get(id) === action);
        const { data, error } = await client.rpc("transition_nudges", { action, ids });
        if (error) throw new Error("Could not finalize nudge claims");
        if (action === "delivered" && data) delivered = true;
      }
      return delivered;
    },
  };
}
