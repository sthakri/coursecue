import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import InstallPage from "@/app/install/page";
import HomePage from "@/app/page";

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
afterEach(() => vi.unstubAllGlobals());

describe("install page hydration", () => {
  it.each([
    { userAgent: "Android Chrome", standalone: false },
    { userAgent: "iPhone Safari", standalone: true },
  ])("keeps the initial markup stable on $userAgent (standalone=$standalone)", (device) => {
    const serverMarkup = renderToString(createElement(InstallPage));
    const navigator = { userAgent: device.userAgent, standalone: device.standalone, maxTouchPoints: 5 };
    vi.stubGlobal("navigator", navigator);
    vi.stubGlobal("window", {
      navigator,
      location: { href: "https://coursecue.example/install" },
      matchMedia: () => ({ matches: device.standalone }),
    });
    expect(renderToString(createElement(InstallPage))).toBe(serverMarkup);
  });

  it("includes the landing page instructions for both platforms in the server response", async () => {
    const markup = renderToString(await HomePage());
    expect(markup).toContain('href="#mobile-install"');
    expect(markup).toContain("<strong>Open as Web App</strong>");
    expect(markup).toContain("<strong>Install and create shortcut</strong>");
  });
});
