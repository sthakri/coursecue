export function dashboardReturnPath(value: string | string[] | undefined): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/dashboard";

  const origin = "https://coursecue.invalid";
  try {
    const url = new URL(value, origin);
    if (url.origin === origin && (url.pathname === "/dashboard" || url.pathname.startsWith("/dashboard/") || url.pathname === "/onboarding")) {
      return `${url.pathname}${url.search}${url.hash}`;
    }
  } catch {
    // Invalid URLs fall back to the dashboard.
  }
  return "/dashboard";
}
