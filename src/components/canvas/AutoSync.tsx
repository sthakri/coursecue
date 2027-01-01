"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useCourseCueStore } from "@/lib/store";

const SYNC_INTERVAL_MS = 5 * 60 * 1000;
const RATE_LIMIT_BACKOFF_MS = 30 * 60 * 1000;

export default function AutoSync({ reconnectRequired }: { reconnectRequired: boolean }) {
  const router = useRouter();
  const bumpAssignmentsVersion = useCourseCueStore((s) => s.bumpAssignmentsVersion);

  useEffect(() => {
    let timer: number | undefined;
    let activeRequest: AbortController | undefined;
    let nextSyncAt = reconnectRequired ? Date.now() + RATE_LIMIT_BACKOFF_MS : 0;

    function scheduleSync() {
      window.clearTimeout(timer);
      if (!document.hidden && !activeRequest) {
        timer = window.setTimeout(sync, Math.max(0, nextSyncAt - Date.now()));
      }
    }

    async function sync() {
      if (document.hidden) return;
      const request = new AbortController();
      activeRequest = request;
      nextSyncAt = Date.now() + SYNC_INTERVAL_MS;

      try {
        const res = await fetch("/api/canvas/sync?source=auto", { method: "POST", signal: request.signal });
        if (res.status === 429 || res.status === 401) {
          nextSyncAt = Date.now() + RATE_LIMIT_BACKOFF_MS;
          if (res.status === 401) router.refresh();
        } else if (res.status === 200) {
          bumpAssignmentsVersion();
          router.refresh();
        }
      } catch {
        // Network failures are retried at the next regular sync.
      } finally {
        activeRequest = undefined;
        if (!request.signal.aborted) scheduleSync();
      }
    }

    document.addEventListener("visibilitychange", scheduleSync);
    scheduleSync();
    return () => {
      window.clearTimeout(timer);
      activeRequest?.abort();
      document.removeEventListener("visibilitychange", scheduleSync);
    };
  }, [router, reconnectRequired, bumpAssignmentsVersion]);

  return null;
}
