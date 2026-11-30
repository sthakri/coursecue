import Link from "next/link";
import BrandMark from "@/components/BrandMark";

const publicLinks = [
  { href: "/features", label: "Features" },
  { href: "/how-it-works", label: "How it works" },
] as const;

export function PublicHeader({ active }: { active?: (typeof publicLinks)[number]["href"] }) {
  return (
    <header className="sticky top-0 z-40 border-b border-sidebar-border bg-sidebar text-sidebar-foreground">
      <a href="#public-main" className="sr-only focus:not-sr-only focus:absolute focus:left-5 focus:top-2 focus:z-50 focus:rounded-sm focus:bg-sidebar-primary focus:px-3 focus:py-2 focus:font-semibold focus:text-sidebar-primary-foreground">
        Skip to content
      </a>
      <div className="mx-auto flex min-h-14 max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
        <Link href="/" className="flex min-h-11 items-center gap-2 text-lg font-bold tracking-tight">
          <BrandMark />
          CourseCue
        </Link>
        <nav aria-label="Main" className="hidden items-center gap-6 md:flex">
          {publicLinks.map(({ href, label }) => (
            <Link key={href} href={href} aria-current={active === href ? "page" : undefined}
              className="inline-flex min-h-11 items-center text-sm text-sidebar-muted underline-offset-4 hover:text-sidebar-foreground hover:underline focus-visible:outline-sidebar-ring aria-[current=page]:font-bold aria-[current=page]:underline">
              {label}
            </Link>
          ))}
        </nav>
        <Link href="/login" className="inline-flex min-h-11 items-center rounded-sm bg-sidebar-primary px-4 text-sm font-semibold text-sidebar-primary-foreground hover:bg-secondary">
          Sign in
        </Link>
      </div>
    </header>
  );
}

export function PublicFooter() {
  return (
    <footer className="mt-auto border-t border-border px-5 py-6 text-center">
      <nav aria-label="Site information" className="flex flex-wrap justify-center gap-x-5 text-sm font-semibold text-info">
        {[...publicLinks, { href: "/install", label: "Install" }, { href: "/feedback", label: "Feedback" }].map(({ href, label }) => (
          <Link key={href} href={href} className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">{label}</Link>
        ))}
      </nav>
      <p className="mt-2 text-sm text-muted-foreground">Built for students, by a student.</p>
    </footer>
  );
}
