import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import SettingsForm from "@/components/settings/SettingsForm";
import PushNotificationButton from "@/components/push/PushNotificationButton";
import { saveNotificationSettings, pauseNotificationsAction } from "@/app/actions";
import { FALLBACK_TIMEZONE } from "@/lib/time";
import Link from "next/link";

export const metadata = { title: "Settings — CourseCue" };

export default async function SettingsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: profile } = await supabase
    .from("profiles")
    .select("canvas_token, canvas_domain, canvas_reconnect_required, quiet_hours_start, quiet_hours_end, nudge_frequency, stress_threshold, nudge_paused_until, timezone")
    .eq("id", user.id)
    .single().throwOnError();

  return (
    <>
      <header className="border-b border-border bg-background sticky top-0 z-30 min-h-20">
        <div className="pl-[4.5rem] lg:pl-6 pr-5 py-4 min-h-20 flex items-center justify-between gap-4 max-w-7xl mx-auto">
          <h1 className="text-foreground font-semibold text-2xl sm:text-3xl">Settings</h1>
        </div>
      </header>

      <main className="flex-1 px-5 py-6 sm:px-6 sm:py-7 max-w-2xl w-full mx-auto">
        <div className="flex flex-col gap-5">
          {/* Canvas Connection */}
          <section className="rounded-sm bg-card border border-border p-5 sm:p-6">
            <h2 className="text-foreground font-semibold text-lg mb-4">Canvas connection</h2>
            {profile?.canvas_token && profile?.canvas_domain ? (
              <div className="flex items-start justify-between gap-4 flex-wrap">
                <div>
                  <p className="text-foreground text-sm font-medium break-all">{profile.canvas_domain}</p>
                  <p className={profile.canvas_reconnect_required ? "text-danger text-sm mt-1" : "text-muted-foreground text-sm mt-1"}>
                    {profile.canvas_reconnect_required ? "A new access token is needed to resume sync." : "Access token saved. CourseCue checks it during each sync."}
                  </p>
                </div>
                <Link href="/onboarding" className="inline-flex min-h-11 items-center rounded-sm border border-input bg-secondary px-3 text-sm font-medium text-foreground hover:bg-muted transition-colors">
                  {profile.canvas_reconnect_required ? "Reconnect Canvas" : "Replace access token"}
                </Link>
              </div>
            ) : (
              <div className="flex items-center justify-between flex-wrap gap-3">
                <p className="text-muted-foreground text-sm">Canvas not connected</p>
                <Link href="/onboarding" className="rounded-sm bg-primary hover:bg-primary-hover text-white text-sm font-semibold px-4 py-2 transition-colors shadow-none">
                  Connect Canvas
                </Link>
              </div>
            )}
          </section>

          {/* Push Notifications */}
          <section className="rounded-sm bg-card border border-border p-5 sm:p-6">
            <h2 className="text-foreground font-semibold text-lg mb-4">Push Notifications</h2>
            <PushNotificationButton userId={user.id} showDeviceControls />
            <p className="mt-4 text-sm text-muted-foreground">Enable nudges separately on each device. Quiet hours and pauses apply to scheduled reminders across devices. Tests are sent immediately, and your device controls sound and vibration.</p>
          </section>

          <section className="rounded-sm border border-border bg-card p-5 sm:p-6">
            <h2 className="text-lg font-semibold">Help & feedback</h2>
            <div className="mt-3 flex flex-wrap gap-4 text-sm font-semibold text-info">
              <Link href="/install" className="inline-flex min-h-11 items-center underline">Install on your phone</Link>
              <Link href="/feedback" className="inline-flex min-h-11 items-center underline">Share feedback</Link>
            </div>
          </section>

          {/* Notification settings form */}
          <SettingsForm
            saveSettings={saveNotificationSettings}
            pauseNotifications={pauseNotificationsAction}
            initialQuietStart={profile?.quiet_hours_start ?? null}
            initialQuietEnd={profile?.quiet_hours_end ?? null}
            initialFrequency={profile?.nudge_frequency ?? "normal"}
            initialThreshold={profile?.stress_threshold ?? 5}
            initialPausedUntil={profile?.nudge_paused_until ?? null}
            initialTimezone={profile?.timezone ?? FALLBACK_TIMEZONE}
          />

          {/* Account */}
          <section id="account" className="scroll-mt-24 rounded-sm bg-card border border-border p-5 sm:p-6">
            <h2 className="text-foreground font-semibold text-lg mb-4">Account</h2>
            <div>
              <p className="text-body text-sm font-medium">Email</p>
              <p className="text-muted-foreground text-sm">{user.email}</p>
            </div>
          </section>
        </div>
      </main>
    </>
  );
}
