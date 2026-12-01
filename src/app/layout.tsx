import type { Metadata, Viewport } from "next";
import { Lato } from "next/font/google";
import { Toaster } from "@/components/ui/sonner";
import RegisterServiceWorker from "@/components/pwa/RegisterServiceWorker";
import { env } from "@/lib/env";
import "./globals.css";

const lato = Lato({
  subsets: ["latin"],
  weight: ["400", "700", "900"],
  display: "swap",
  variable: "--font-lato",
});

export const metadata: Metadata = {
  title: "CourseCue",
  applicationName: "CourseCue",
  description: "Your Canvas assignments, organised around what’s next. Plan your coursework and get reminders that know when to stop.",
  manifest: "/manifest.json",
  icons: {
    icon: ["/favicon.ico", { url: "/icons/icon.svg", type: "image/svg+xml", sizes: "any" }],
    apple: { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
  },
  appleWebApp: { title: "CourseCue", statusBarStyle: "default", capable: true },
  other: { "apple-mobile-web-app-capable": "yes" },
};

export const viewport: Viewport = { themeColor: "#4B1610" };

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full antialiased">
      <body
        className={`${lato.variable} font-sans min-h-full flex flex-col bg-background`}
      >
        {children}
        {env.NODE_ENV === "production" && <RegisterServiceWorker />}
        <Toaster theme="light" toastOptions={{ classNames: { toast: "!rounded-sm !border-border !bg-popover !text-popover-foreground", description: "!text-muted-foreground", actionButton: "!bg-primary !text-primary-foreground" } }} />
      </body>
    </html>
  );
}
