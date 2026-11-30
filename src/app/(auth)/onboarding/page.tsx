import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import OnboardingWizard from "@/components/auth/OnboardingWizard";

export const metadata = {
  title: "Get Started — CourseCue",
  description: "Connect your Canvas account and set up CourseCue.",
};

export default async function OnboardingPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) redirect("/login");

  const { data: profile } = await supabase.from("profiles")
    .select("canvas_domain, onboarding_complete").eq("id", user.id).maybeSingle().throwOnError();

  return (
    <main className="min-h-screen bg-background flex flex-col items-center justify-center p-4">
      <OnboardingWizard
        userEmail={user.email}
        initialDomain={profile?.canvas_domain ?? ""}
        reconnecting={profile?.onboarding_complete === true}
      />
    </main>
  );
}
