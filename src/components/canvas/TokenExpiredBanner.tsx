import Link from "next/link";
import { AlertCircle } from "lucide-react";

export default function TokenExpiredBanner() {
  return (
    <div className="border-b border-danger/30 bg-danger-soft py-3 pl-16 pr-5 lg:pl-6">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div role="status" className="flex items-start gap-2.5 text-sm">
          <AlertCircle aria-hidden="true" size={17} className="mt-0.5 shrink-0 text-danger" />
          <div>
            <p className="font-semibold text-danger">Canvas needs a new access token</p>
            <p className="text-body">Your saved coursework is still here. Reconnect for new updates.</p>
          </div>
        </div>
        <Link
          href="/onboarding"
          className="inline-flex min-h-11 items-center rounded-sm border border-danger/35 px-3 text-sm font-semibold text-danger transition-colors hover:bg-danger hover:text-white"
        >
          Reconnect Canvas
        </Link>
      </div>
    </div>
  );
}
