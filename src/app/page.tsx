import Link from "next/link";
import { redirect } from "next/navigation";
import { BookOpen, Brain, Bell, ChevronDown, Smartphone } from "lucide-react";
import { PublicFooter, PublicHeader } from "@/components/PublicNavigation";
import InstallSteps from "@/components/pwa/InstallSteps";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/server";

const features = [
  {
    icon: BookOpen,
    title: "Canvas sync",
    body: "See assignments, courses, and due dates from your connected Canvas account.",
  },
  {
    icon: Brain,
    title: "Workload and activity",
    body: "Spot busy days in the workload heatmap and see when you’ve been active in CourseCue.",
  },
  {
    icon: Bell,
    title: "Study reminders",
    body: "Deadline reminders with quiet hours and a pause button. Overdue reminders stop after three days.",
  },
];

export default async function HomePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (user) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("onboarding_complete, canvas_domain")
      .eq("id", user.id)
      .single();

    if (profile?.onboarding_complete && profile?.canvas_domain) {
      redirect("/dashboard");
    }
    redirect("/onboarding");
  }

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <PublicHeader />
      <main id="public-main" tabIndex={-1} className="scroll-mt-14">
        <section className="bg-background text-foreground flex flex-col items-center justify-center px-5 pt-16 pb-16 sm:pt-20 text-center w-full border-b border-border">
          <h1 className="mb-5 max-w-2xl text-balance text-3xl font-bold leading-tight sm:text-4xl">
            Your Canvas assignments in one planner
          </h1>

          <p className="text-muted-foreground text-lg max-w-xl leading-relaxed mb-8">
            See what’s due, check off finished work, and choose when to get reminders.
          </p>

          <Button
            asChild
            className="bg-primary hover:bg-primary-hover text-primary-foreground font-semibold px-7 py-3 text-base h-auto rounded-sm shadow-none transition-colors"
          >
            <Link href="/login">Connect Canvas</Link>
          </Button>
          <a href="#mobile-install" className="mt-3 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-info hover:underline">
            <Smartphone size={16} aria-hidden="true" /> Install on your phone
          </a>
        </section>

        <section id="mobile-install" aria-labelledby="mobile-install-heading" className="scroll-mt-20 border-t border-border bg-surface-subtle px-5 py-12 sm:py-16">
          <div className="mx-auto grid max-w-5xl items-start gap-6 md:grid-cols-[1fr_1.2fr] md:gap-12">
            <div>
              <h2 id="mobile-install-heading" className="text-balance text-2xl font-bold sm:text-3xl">Add CourseCue to your Home Screen</h2>
              <p className="mt-3 max-w-sm text-sm leading-relaxed text-muted-foreground">
                Open your planner in one tap. On iPhone and iPad, open CourseCue from the Home Screen to enable notifications.
              </p>
            </div>
            <div className="space-y-3">
              {([["ios", "iPhone or iPad", "Safari"], ["android", "Android", "Chrome"]] as const).map(([platform, device, browser]) => (
                <details key={platform} name="mobile-install-platform" className="group rounded-sm border border-border bg-card">
                  <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                    <span className="font-semibold">{device}</span>
                    <span className="text-sm text-muted-foreground">{browser}</span>
                    <ChevronDown size={18} aria-hidden="true" className="ml-auto shrink-0 group-open:rotate-180" />
                  </summary>
                  <div className="border-t border-border px-4 py-5">
                    <InstallSteps platform={platform} />
                  </div>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section id="features" className="py-16 px-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 max-w-5xl mx-auto">
            {features.map(({ icon: Icon, title, body }) => (
              <div
                key={title}
                className="rounded-sm border border-border bg-card p-6"
              >
                <div className="w-10 h-10 rounded-sm bg-info-soft border border-info/20 flex items-center justify-center mb-4">
                  <Icon className="text-info" size={18} aria-hidden="true" />
                </div>
                <h2 className="text-foreground font-semibold text-base mb-2">
                  {title}
                </h2>
                <p className="text-muted-foreground text-sm leading-relaxed">{body}</p>
              </div>
            ))}
          </div>
        </section>
      </main>
      <PublicFooter />
    </div>
  );
}
