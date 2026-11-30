"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import BrandMark from "@/components/BrandMark";
import InstallSteps, { type InstallPlatform } from "@/components/pwa/InstallSteps";
import { Button } from "@/components/ui/button";

const platforms = { ios: "iPhone or iPad", android: "Android" } as const;

function subscribeToDisplayMode(onChange: () => void) {
  const displayMode = window.matchMedia("(display-mode: standalone)");
  displayMode.addEventListener("change", onChange);
  return () => displayMode.removeEventListener("change", onChange);
}

function getDeviceStatus(): InstallPlatform | "installed" {
  const isAppleStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (isAppleStandalone || window.matchMedia("(display-mode: standalone)").matches) return "installed";
  return /Android/i.test(navigator.userAgent) ? "android" : "ios";
}

export default function InstallPage() {
  // Match the server render before reading phone settings on the client.
  const device = useSyncExternalStore(subscribeToDisplayMode, getDeviceStatus, () => "ios" as const);
  const [selected, setSelected] = useState<InstallPlatform | null>(null);
  const alreadyInstalled = device === "installed";
  const platform = selected ?? (device === "android" ? "android" : "ios");

  return (
    <main className="mx-auto w-full max-w-xl px-5 py-10 sm:py-16">
      <Link href="/" className="inline-flex min-h-11 items-center gap-2 font-bold tracking-tight">
        <BrandMark />
        CourseCue
      </Link>
      {alreadyInstalled ? (
        <div className="mt-6">
          <h1 className="text-3xl font-bold">CourseCue is already installed</h1>
          <p className="mt-3 text-muted-foreground">You’re using the Home Screen app. Enable Nudges in Settings if you’d like reminders.</p>
        </div>
      ) : (
        <>
          <header className="my-6">
            <h1 className="text-balance text-3xl font-bold sm:text-4xl">Add CourseCue to your Home Screen</h1>
            <p className="mt-3 text-muted-foreground">Choose your device for step-by-step instructions. You can keep using CourseCue in your browser at any time.</p>
          </header>
          <div role="group" aria-label="Device" className="mb-4 flex gap-1 rounded-sm border border-border bg-secondary p-1">
            {(Object.keys(platforms) as InstallPlatform[]).map((option) => (
              <button key={option} type="button" onClick={() => setSelected(option)} aria-pressed={platform === option} aria-controls="install-instructions"
                className={`min-h-11 flex-1 rounded-sm px-2 text-sm font-semibold ${platform === option ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-card"}`}>
                {platforms[option]}
              </button>
            ))}
          </div>
          <div id="install-instructions" className="rounded-sm border border-border bg-card p-5 sm:p-6">
            <InstallSteps platform={platform} />
          </div>
        </>
      )}
      <Button asChild variant={alreadyInstalled ? "default" : "outline"} className="mt-6 min-h-11 w-full sm:w-auto">
        <Link href="/dashboard" prefetch={false}>{alreadyInstalled ? "Open CourseCue" : "Continue in browser"}</Link>
      </Button>
    </main>
  );
}
