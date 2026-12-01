"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Smartphone, X } from "lucide-react";

const subscribe = () => () => {};
const dismissedKey = "coursecue-install-tip-dismissed";

function needsInstall() {
  const mobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
    (navigator.userAgent.includes("Mac") && navigator.maxTouchPoints > 1);
  const installed = (navigator as Navigator & { standalone?: boolean }).standalone ||
    window.matchMedia("(display-mode: standalone)").matches;
  if (!mobile || installed) return false;
  try {
    return sessionStorage.getItem(dismissedKey) !== "true";
  } catch {
    return true;
  }
}

export default function MobileInstallGuide() {
  const show = useSyncExternalStore(subscribe, needsInstall, () => false);
  const [dismissed, setDismissed] = useState(false);
  if (!show || dismissed) return null;

  function dismiss() {
    try { sessionStorage.setItem(dismissedKey, "true"); } catch { /* Storage is optional. */ }
    setDismissed(true);
  }

  return (
    <aside aria-label="Install CourseCue" className="mb-5 flex items-start gap-3 rounded-sm border border-info/20 bg-info-soft p-4">
      <Smartphone className="mt-1 shrink-0 text-info" size={20} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">Add CourseCue to your Home Screen</p>
        <p className="mt-1 text-sm text-muted-foreground">Open your planner in one tap. On iPhone and iPad, use the Home Screen app for notifications.</p>
        <Link href="/install" className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-info underline underline-offset-4">See installation steps</Link>
      </div>
      <button type="button" aria-label="Dismiss installation tip" onClick={dismiss} className="flex size-11 shrink-0 items-center justify-center rounded-sm hover:bg-muted"><X size={18} aria-hidden="true" /></button>
    </aside>
  );
}
