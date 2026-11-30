"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CheckCircle, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { env } from "@/lib/env";
import { disablePushNotifications, enablePushNotifications, getDeviceSubscription, pushErrorMessage, savePushSubscription, supportsPush } from "@/lib/push";
import TestNotifButton from "./TestNotifButton";

type PushState = "loading" | "idle" | "requesting" | "disabling" | "subscribed" | "denied" | "unsupported";

export default function PushNotificationButton({ userId, showDeviceControls = false }: { userId: string; showDeviceControls?: boolean }) {
  const [state, setState] = useState<PushState>("loading");
  const requesting = useRef(false);
  const checkVersion = useRef(0);

  useEffect(() => {
    let mounted = true;
    async function checkSubscription() {
      await Promise.resolve();
      if (requesting.current) return;
      const version = ++checkVersion.current;
      let next: PushState = "idle";
      try {
        if (!supportsPush()) next = "unsupported";
        else if (Notification.permission === "denied") next = "denied";
        else if (Notification.permission === "granted") {
          const subscription = await getDeviceSubscription();
          if (subscription && mounted) {
            await savePushSubscription(subscription, userId);
            next = "subscribed";
          }
        }
      } catch { /* A failed check leaves the enable action available. */ }
      if (mounted && !requesting.current && version === checkVersion.current) setState(next);
    }
    void checkSubscription();
    window.addEventListener("focus", checkSubscription);
    window.addEventListener("push-subscription-changed", checkSubscription);
    return () => {
      mounted = false;
      window.removeEventListener("focus", checkSubscription);
      window.removeEventListener("push-subscription-changed", checkSubscription);
    };
  }, [userId]);

  async function handleClick() {
    if (state !== "idle" || requesting.current) return;
    requesting.current = true;
    checkVersion.current++;
    setState("requesting");
    try {
      const next = await enablePushNotifications(env.NEXT_PUBLIC_VAPID_PUBLIC_KEY, userId);
      setState(next);
      if (next === "subscribed") toast.success("Nudges enabled");
    } catch (error) {
      toast.error(pushErrorMessage(error));
      setState(Notification.permission === "denied" ? "denied" : "idle");
    } finally { requesting.current = false; }
  }

  async function handleDisable() {
    if (requesting.current) return;
    requesting.current = true;
    checkVersion.current++;
    setState("disabling");
    try {
      await disablePushNotifications();
      toast.success("Nudges disabled on this device");
    } catch (error) { toast.error(pushErrorMessage(error)); }
    finally {
      requesting.current = false;
      setState("idle");
      window.dispatchEvent(new Event("push-subscription-changed"));
    }
  }

  if (state === "unsupported") return (
    <div className="text-sm text-muted-foreground">
      <p role="status">This browser can’t receive CourseCue notifications.</p>
      {showDeviceControls && <Link href="/install" className="inline-flex min-h-11 items-center text-info underline">See installation and browser help</Link>}
    </div>
  );
  if (state === "denied") return <p role="status" className="text-sm text-muted-foreground">Notifications are blocked. Allow CourseCue in your browser or device settings.</p>;
  if (state === "subscribed") return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <span role="status" className="flex items-center gap-1.5 text-success text-sm font-medium">
          <CheckCircle size={15} aria-hidden="true" /> Nudges enabled on this device
        </span>
        {showDeviceControls && <button type="button" onClick={handleDisable} className="min-h-11 rounded-sm border border-input px-3 text-sm text-foreground hover:bg-muted">Disable on this device</button>}
      </div>
      {showDeviceControls && <TestNotifButton />}
    </div>
  );

  const busy = state === "loading" || state === "requesting" || state === "disabling";
  return (
    <Button
      type="button"
      disabled={busy}
      aria-busy={busy}
      className="bg-card hover:bg-surface-subtle border border-border text-muted-foreground hover:text-foreground rounded-sm min-h-11 shadow-none text-sm font-medium"
      onClick={handleClick}
    >
      {busy && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
      {state === "loading" ? "Checking nudges…" : state === "requesting" ? "Enabling nudges…" : state === "disabling" ? "Disabling nudges…" : "Enable Nudges"}
    </Button>
  );
}
