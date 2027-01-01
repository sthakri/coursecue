"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useCourseCueStore } from "@/lib/store";

export default function SyncNowButton() {
  const router = useRouter();
  const bumpAssignmentsVersion = useCourseCueStore((s) => s.bumpAssignmentsVersion);
  const isSyncing = useCourseCueStore((s) => s.isSyncing);
  const setIsSyncing = useCourseCueStore((s) => s.setIsSyncing);

  async function handleSync() {
    setIsSyncing(true);
    try {
      const res = await fetch("/api/canvas/sync?source=manual", { method: "POST" });
      const data = (await res.json()) as {
        error?: string;
        synced?: number;
        tokenExpired?: boolean;
        decryptFailed?: boolean;
      };
      if (res.status === 202) {
        toast.info("A Canvas sync is already in progress.");
        return;
      }
      if (!res.ok) {
        if (res.status === 401 && (data.tokenExpired || data.decryptFailed)) {
          router.refresh();
          toast.error(data.error ?? "Canvas needs a new access token.", {
            action: { label: "Reconnect", onClick: () => router.push("/onboarding") },
          });
        } else {
          toast.error(data.error ?? "Canvas sync failed. Try again.");
        }
        return;
      }
      const synced = data.synced ?? 0;
      toast.success(synced === 0 ? "Canvas is up to date." : `Synced ${synced} ${synced === 1 ? "assignment" : "assignments"}.`);
      bumpAssignmentsVersion();
      router.refresh();
    } catch { toast.error("Could not sync Canvas. Check your connection and try again."); }
    finally { setIsSyncing(false); }
  }

  return (
    <Button onClick={handleSync} disabled={isSyncing} aria-busy={isSyncing} className="bg-primary hover:bg-primary-hover text-white font-semibold text-sm rounded-sm shadow-none min-h-11 px-4">
      {isSyncing ? "Syncing…" : "Sync now"}
    </Button>
  );
}
