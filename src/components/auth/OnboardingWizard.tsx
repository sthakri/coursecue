"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Eye, EyeOff, CheckCircle, LogOut } from "lucide-react";
import { toast } from "sonner";
import BrandMark from "@/components/BrandMark";
import { createClient } from "@/lib/supabase/client";
import { env } from "@/lib/env";
import { enablePushNotifications, pushErrorMessage, unsubscribePushDevice } from "@/lib/push";

export default function OnboardingWizard({ userEmail, initialDomain, reconnecting }: {
  userEmail?: string;
  initialDomain: string;
  reconnecting: boolean;
}) {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [domain, setDomain] = useState(initialDomain);
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [courseCount, setCourseCount] = useState(0);
  const enablingNotifications = useRef(false);

  async function handleSignOut() {
    await unsubscribePushDevice();
    const { error } = await createClient().auth.signOut({ scope: "local" });
    if (error) { toast.error("Could not sign out. Please try again."); return; }
    router.push("/");
  }

  async function handleConnect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/canvas/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, domain, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
      });
      const result: { success?: boolean; courseCount?: number; domain?: string; reconnecting?: boolean; error?: string } = await res.json();
      if (!res.ok || !result.success) {
        setError(result.error ?? "Could not connect to Canvas. Try again.");
        return;
      }
      setToken("");
      setShowToken(false);
      if (result.reconnecting) {
        window.location.replace("/dashboard");
        return;
      }
      setDomain(result.domain ?? domain);
      setCourseCount(result.courseCount ?? 0);
      setStep(2);
    } catch {
      setError("We couldn't connect to Canvas. Check your connection, domain, and token, then try again.");
    } finally {
      setLoading(false);
    }
  }

  function isIOS(): boolean {
    if (typeof window === "undefined") return false;
    return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Mac") && "ontouchend" in document);
  }

  async function handleEnableNotifications() {
    if (enablingNotifications.current) return;
    enablingNotifications.current = true;
    setLoading(true);
    try {
      const result = await enablePushNotifications(env.NEXT_PUBLIC_VAPID_PUBLIC_KEY);
      if (result === "unsupported") {
        toast.info(isIOS() ? "Open CourseCue from your Home Screen to enable notifications (iOS 16.4 or later)." : "Notifications are unavailable in this browser.");
        return;
      }
      if (result === "idle") return;
      if (result === "denied") toast.info("Notifications blocked — enable CourseCue in device settings.");
      else toast.success("Nudges enabled! You'll get timely reminders.");
      setStep(4);
    } catch (error) {
      toast.error(pushErrorMessage(error));
    } finally {
      enablingNotifications.current = false;
      setLoading(false);
    }
  }

  async function handleGoToDashboard() {
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setError("Your session expired. Sign in again to finish setup."); return; }
      const { data, error } = await supabase.from("profiles")
        .update({ onboarding_complete: true }).eq("id", user.id).select("id");
      if (error || !data?.length) { setError("Could not finish setup. Please try again."); return; }
      router.push("/dashboard");
    } catch { setError("Could not finish setup. Check your connection and try again."); }
    finally { setLoading(false); }
  }

  const inputCls = "w-full rounded-sm bg-background border border-input text-foreground placeholder:text-muted-foreground text-sm px-4 py-3 focus:outline-none focus:ring-1 focus:ring-ring min-h-11";

  return (
    <div className="w-full max-w-md bg-card rounded-sm border border-border p-6 sm:p-8 shadow-none">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <Link href="/" className="flex items-center gap-2">
          <BrandMark size={28} />
          <span className="font-bold text-foreground tracking-tight">CourseCue</span>
        </Link>
        <div className="flex items-center gap-3">
          {userEmail && <span className="text-muted-foreground text-xs hidden sm:block truncate max-w-[120px]">{userEmail}</span>}
          <button type="button" disabled={loading} onClick={handleSignOut} className="flex items-center gap-1.5 text-muted-foreground hover:text-danger text-xs transition-colors bg-transparent">
            <LogOut size={13} /> Sign out
          </button>
        </div>
      </div>

      {reconnecting ? null : (
        <div className="mb-8 flex justify-center gap-2">
          <span className="sr-only">Step {step} of 4</span>
          {[1, 2, 3, 4].map((n) => (
            <div aria-hidden="true" key={n} className={`h-1.5 rounded-full ${n === step ? "bg-primary w-6" : n < step ? "bg-primary-soft w-3" : "bg-muted w-3"}`} />
          ))}
        </div>
      )}

      {/* Step 1 */}
      {step === 1 && (
        <form className="space-y-5" onSubmit={handleConnect}>
          <div>
            <h1 className="text-foreground font-bold text-2xl">{reconnecting ? "Reconnect Canvas" : "Connect Canvas"}</h1>
            <p className="text-muted-foreground text-sm mt-1">
              {reconnecting ? "Add a new access token to resume updates. Your saved coursework and notification settings stay in place." : "Connect your school’s Canvas to bring your coursework into CourseCue."}
            </p>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="domain" className="text-body text-sm block">Canvas domain</label>
            <input id="domain" type="text" autoCapitalize="none" spellCheck={false} placeholder="yourschool.instructure.com" value={domain} onChange={(e) => setDomain(e.target.value)} className={inputCls} required />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="token" className="text-body text-sm block">Personal access token</label>
            <div className="relative">
              <input id="token" type={showToken ? "text" : "password"} autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby="canvas-token-help" value={token} onChange={(e) => setToken(e.target.value)} className={`${inputCls} pr-12`} required />
              <button type="button" onClick={() => setShowToken(!showToken)} aria-label={showToken ? "Hide access token" : "Show access token"} className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-muted-foreground hover:text-primary-hover">
                {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <p id="canvas-token-help" className="text-muted-foreground text-xs">In Canvas, open <strong>Account</strong>, then <strong>Settings</strong>, and choose <strong>New Access Token</strong>. Copy the token into this field.</p>
          </div>
          <button type="submit" disabled={loading || !domain.trim() || !token.trim()} aria-busy={loading}
            className="w-full rounded-sm bg-primary hover:bg-primary-hover disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold text-sm py-3 transition-colors shadow-none min-h-11">
            {loading ? "Checking Canvas…" : reconnecting ? "Save new access token" : "Connect Canvas"}
          </button>
          {error && <p role="alert" className="text-danger text-sm">{error}</p>}
          {reconnecting && <Link className="inline-flex min-h-11 items-center text-sm text-muted-foreground underline hover:text-foreground" href="/dashboard/settings">Back to settings</Link>}
        </form>
      )}

      {/* Step 2 */}
      {step === 2 && (
        <div className="space-y-5 text-center">
          <CheckCircle className="text-success w-12 h-12 mx-auto" />
          <div>
            <h1 className="text-foreground font-bold text-xl break-all">Connected to {domain}</h1>
            <p className="text-muted-foreground text-sm mt-1">Found {courseCount} course{courseCount !== 1 ? "s" : ""}</p>
          </div>
          <div className="flex gap-3">
            <button type="button" onClick={() => setStep(1)} className="flex-1 rounded-sm border border-border bg-transparent text-muted-foreground hover:text-foreground hover:bg-surface-subtle text-sm font-medium py-3 transition-colors min-h-11">← Back</button>
            <button type="button" onClick={() => setStep(3)} className="flex-[2] rounded-sm bg-primary hover:bg-primary-hover text-white font-semibold text-sm py-3 transition-colors min-h-11">Continue →</button>
          </div>
        </div>
      )}

      {/* Step 3 */}
      {step === 3 && (
        <div className="space-y-5">
          <div>
            <h1 className="text-foreground font-bold text-2xl">Enable Nudges</h1>
            <p className="text-muted-foreground text-sm mt-1">Get timely reminders before assignments are due.</p>
          </div>
          <button type="button" disabled={loading} aria-busy={loading} onClick={handleEnableNotifications} className="w-full rounded-sm bg-primary hover:bg-primary-hover text-white font-semibold text-sm py-3 transition-colors shadow-none min-h-11 disabled:opacity-60">{loading ? "Enabling nudges…" : "Enable Nudges"}</button>
          <div className="flex gap-3">
            <button type="button" disabled={loading} onClick={() => setStep(2)} className="flex-1 rounded-sm border border-border bg-transparent text-muted-foreground hover:text-foreground hover:bg-surface-subtle text-sm font-medium py-3 transition-colors min-h-11">← Back</button>
            <button type="button" disabled={loading} onClick={() => setStep(4)} className="flex-[2] text-muted-foreground hover:text-muted-foreground text-sm py-3 bg-transparent min-h-11 transition-colors">Enable later on Dashboard</button>
          </div>
        </div>
      )}

      {/* Step 4 */}
      {step === 4 && (
        <div className="space-y-5 text-center">
          <CheckCircle aria-hidden="true" className="mx-auto h-12 w-12 text-success" />
          <div>
            <h1 className="text-foreground font-bold text-2xl">You&apos;re all set!</h1>
            <p className="text-muted-foreground text-sm mt-1">Your Canvas assignments will sync when you open the dashboard.</p>
          </div>
          <div className="flex gap-3">
            <button type="button" onClick={() => setStep(3)} className="flex-1 rounded-sm border border-border bg-transparent text-muted-foreground hover:text-foreground hover:bg-surface-subtle text-sm font-medium py-3 transition-colors min-h-11">← Back</button>
            <button type="button" disabled={loading} onClick={handleGoToDashboard} className="flex-[2] rounded-sm bg-primary hover:bg-primary-hover text-white font-semibold text-sm py-3 transition-colors shadow-none min-h-11">{loading ? "Finishing setup…" : "Go to Dashboard →"}</button>
          </div>
        </div>
      )}
      {step !== 1 && error && <p role="alert" className="mt-4 text-sm text-danger">{error}</p>}
    </div>
  );
}
