import Link from "next/link";
import { CalendarDays, BarChart3, Bell } from "lucide-react";
import { PublicFooter, PublicHeader } from "@/components/PublicNavigation";
import { Button } from "@/components/ui/button";

export const metadata = {
  title: "Features | CourseCue",
  description: "See Canvas deadlines, plan your workload, and set up study reminders.",
};

const features = [
  {
    icon: CalendarDays,
    title: "An assignment planner that syncs with Canvas",
    body: "Review deadlines by date, search for an assignment, or filter by course. Use Sync Now for a refresh between automatic syncs.",
    points: [
      "Imports coursework from active courses, including Canvas quizzes and graded discussions when they’re available to your account.",
      "Looks 30 days back and 60 days ahead, and includes undated coursework in active courses.",
      "Keeps your completion and dismissal choices in CourseCue. Submit your work in Canvas.",
    ],
  },
  {
    icon: BarChart3,
    title: "A clearer view of busy weeks",
    body: "See how deadlines stack up and how coursework is distributed across your courses.",
    points: [
      "Use the workload heatmap to spot days with multiple deadlines.",
      "See the hours when you’ve been most active in CourseCue. These patterns are based on app activity.",
    ],
  },
  {
    icon: Bell,
    title: "Reminders you control",
    body: "Get push notifications for upcoming deadlines and recently overdue work on devices where you’ve enabled nudges.",
    points: [
      "Set quiet hours, adjust the frequency, or pause scheduled reminders in Settings.",
      "Send a test notification to check that your device can receive reminders.",
    ],
  },
];

export default function FeaturesPage() {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <PublicHeader active="/features" />
      <main id="public-main" tabIndex={-1} className="mx-auto w-full max-w-3xl scroll-mt-14 px-5 pb-16 pt-12 sm:px-8 sm:pt-16">
        <h1 className="text-balance text-3xl font-bold tracking-tight sm:text-4xl">Plan your Canvas coursework</h1>
        <div className="mt-8 divide-y divide-border border-y border-border">
          {features.map(({ icon: Icon, title, body, points }) => (
            <section key={title} className="py-6 sm:py-8">
              <div className="mb-3 flex items-center gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-sm bg-info-soft text-info">
                  <Icon size={20} aria-hidden="true" />
                </span>
                <h2 className="text-xl font-bold leading-tight">{title}</h2>
              </div>
              <p className="leading-relaxed text-muted-foreground">{body}</p>
              <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed marker:text-info">
                {points.map((point) => <li key={point}>{point}</li>)}
              </ul>
            </section>
          ))}
        </div>
        <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-2">
          <Button asChild className="min-h-11"><Link href="/login">Connect Canvas</Link></Button>
          <Link href="/how-it-works" className="inline-flex min-h-11 items-center text-sm font-semibold text-info underline underline-offset-4">See how setup works</Link>
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
