import webpush from "web-push";
import { env } from "@/lib/env";
import { pushEndpointSchema } from "@/lib/validations";

// Initialise VAPID details once at module load, not on every send.
webpush.setVapidDetails(
  "https://github.com/sthakri/coursecue",
  env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
  env.VAPID_PRIVATE_KEY
);

export async function sendPushNotification(
  subscription: webpush.PushSubscription,
  message: string,
  title = "CourseCue",
  ttlSeconds = 24 * 60 * 60,
  assignmentId?: string,
  silent?: boolean,
  destination?: "canvas-reconnect",
): Promise<void> {
  // Validate stored rows too: older subscriptions did not restrict destinations.
  pushEndpointSchema.parse(subscription.endpoint);
  // TTL limits how long the push service can queue a reminder.
  await webpush.sendNotification(
    subscription,
    JSON.stringify({ title, body: message, assignmentId, silent, destination }),
    { TTL: ttlSeconds, timeout: 10_000 }
  );
}
