"use client";

import { useEffect } from "react";
import { registerServiceWorker } from "@/lib/push";

export default function RegisterServiceWorker() {
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      void registerServiceWorker().catch(() => {
        console.warn("CourseCue could not register its service worker.");
      });
    }
  }, []);

  return null;
}
