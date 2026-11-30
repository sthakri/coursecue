import Link from "next/link";
import { PublicFooter, PublicHeader } from "@/components/PublicNavigation";
import { Button } from "@/components/ui/button";

export const metadata = {
  title: "How it works | CourseCue",
  description: "Connect Canvas, review coursework, and choose how to receive reminders.",
};

const steps = [
  {
    title: "Connect Canvas",
    body: <>Sign in to Canvas and go to <strong>Account</strong>, <strong>Settings</strong>, then <strong>New Access Token</strong>. Enter your school’s Canvas address and the new token in CourseCue. CourseCue encrypts your token before saving it.</>,
  },
  {
    title: "Review your coursework",
    body: <>Once your courses are connected, open <strong>Assignments</strong> to review deadlines, search for an item, and mark finished work complete. Use <strong>Sync Now</strong> to check Canvas between automatic updates.</>,
  },
  {
    title: "Choose whether to get reminders",
    body: <>In <strong>Settings</strong>, select <strong>Enable Nudges</strong> and allow notifications on your device. You can set quiet hours, choose a frequency, or pause scheduled reminders.</>,
  },
];

const questions = [
  {
    title: "What if my Canvas token expires?",
    body: <>CourseCue shows a reconnect message if Canvas rejects your token. Create a new access token in Canvas, then use <strong>Reconnect Canvas</strong> in CourseCue to resume sync. You can still see previously synced assignments.</>,
  },
  {
    title: "Can I get reminders on my phone?",
    body: <>Yes. For notifications on iPhone and iPad, add CourseCue to your Home Screen and open it there. On Android, you can enable notifications in Chrome or from the installed app. <Link href="/install" className="text-info underline underline-offset-4">See steps for your device.</Link></>,
  },
  {
    title: "Where do the activity patterns come from?",
    body: <>Insights use the times you’re active in CourseCue to suggest when you might want to study. A few visits at different times give the app more activity to work with.</>,
  },
];

export default function HowItWorksPage() {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <PublicHeader active="/how-it-works" />
      <main id="public-main" tabIndex={-1} className="mx-auto w-full max-w-3xl scroll-mt-14 px-5 pb-16 pt-12 sm:px-8 sm:pt-16">
        <h1 className="text-balance text-3xl font-bold tracking-tight sm:text-4xl">How CourseCue works</h1>
        <ol className="mt-8 list-decimal space-y-6 pl-6 marker:text-lg marker:font-bold marker:text-info sm:space-y-8">
          {steps.map(({ title, body }) => (
            <li key={title} className="pl-2">
              <h2 className="text-xl font-bold">{title}</h2>
              <p className="mt-2 leading-relaxed text-muted-foreground">{body}</p>
            </li>
          ))}
        </ol>
        <Button asChild className="mt-7 min-h-11"><Link href="/login">Connect Canvas</Link></Button>

        <section aria-labelledby="questions-heading" className="mt-12 border-t border-border pt-7">
          <h2 id="questions-heading" className="text-2xl font-bold">Common questions</h2>
          <dl className="mt-2 divide-y divide-border">
            {questions.map(({ title, body }) => (
              <div key={title} className="py-4">
                <dt className="font-semibold">{title}</dt>
                <dd className="mt-1 text-sm leading-relaxed text-muted-foreground">{body}</dd>
              </div>
            ))}
          </dl>
        </section>
      </main>
      <PublicFooter />
    </div>
  );
}
