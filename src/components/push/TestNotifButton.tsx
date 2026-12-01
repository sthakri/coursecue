"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { getDeviceSubscription, PushSetupError, pushRequest, unsubscribePushDevice, withPushTimeout } from "@/lib/push";

export default function TestNotifButton() {
  const [sending, setSending] = useState<boolean | null>(null);
  const inFlight = useRef(false);

  async function handleClick(silent: boolean) {
    if (inFlight.current) return;
    if (!("Notification" in window) || Notification.permission !== "granted") {
      toast.info("Enable nudges on this device first.");
      return;
    }
    inFlight.current = true;
    setSending(silent);
    try {
      const subscription = await getDeviceSubscription();
      if (!subscription) {
        window.dispatchEvent(new Event("push-subscription-changed"));
        toast.error("Enable nudges on this device, then try again.");
        return;
      }
      const res = await pushRequest("/api/push/test", "POST", { endpoint: subscription.endpoint, silent });
      const data = await withPushTimeout(res.json(), "The server response timed out. Please try again.");
      if (res.ok) {
        toast.success("Test sent. Check this device’s notification center.");
      } else if (res.status === 410 || (res.status === 404 && data.expired)) {
        await unsubscribePushDevice(subscription.endpoint);
        window.dispatchEvent(new Event("push-subscription-changed"));
        toast.error("This device’s notification subscription expired. Enable nudges again.");
      } else {
        toast.error(data.error ?? "Could not send the test notification. Try again.");
      }
    } catch (error) {
      toast.error(error instanceof PushSetupError ? error.message : "Could not send the test notification. Try again.");
    }
    finally { inFlight.current = false; setSending(null); }
  }

  return (
    <div className="flex flex-wrap gap-2" aria-busy={sending !== null}>
      {[false, true].map(silent => (
        <button key={String(silent)} type="button" disabled={sending !== null} aria-busy={sending === silent} onClick={() => handleClick(silent)}
          className="min-h-11 rounded-sm border border-border bg-card px-3 py-2 text-sm text-muted-foreground transition-colors hover:border-input hover:text-foreground disabled:opacity-50">
          {sending === silent ? "Sending…" : silent ? "Send silent test" : "Send test notification"}
        </button>
      ))}
    </div>
  );
}
