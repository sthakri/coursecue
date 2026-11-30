import { NextRequest, NextResponse } from "next/server";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { testCanvasConnection } from "@/lib/canvas";
import { encrypt } from "@/lib/crypto";
import { env } from "@/lib/env";
import { createClient } from "@/lib/supabase/server";
import { canvasConnectionSchema } from "@/lib/validations";

const ratelimit = new Ratelimit({
  redis: new Redis({
    url: env.UPSTASH_REDIS_REST_URL,
    token: env.UPSTASH_REDIS_REST_TOKEN,
  }),
  limiter: Ratelimit.slidingWindow(10, "1 h"),
  prefix: "rl:canvas:connect",
});

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Your session expired. Sign in and try again." }, { status: 401 });
  }

  const parsed = canvasConnectionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Check your Canvas domain and access token, then try again." }, { status: 422 });
  }

  const { success } = await ratelimit.limit(user.id);
  if (!success) {
    return NextResponse.json({ error: "Too many connection attempts. Try again later." }, { status: 429 });
  }

  const { token, domain, timezone } = parsed.data;
  const result = await testCanvasConnection(token, domain);
  if (!result.success) return NextResponse.json(result, { status: 422 });

  const { data: profile, error: readError } = await supabase.from("profiles")
    .select("onboarding_complete").eq("id", user.id).maybeSingle();
  if (readError) {
    return NextResponse.json({ error: "Could not load your Canvas connection. Try again." }, { status: 500 });
  }

  const reconnecting = profile?.onboarding_complete === true;
  const { error } = await supabase.from("profiles").upsert({
    id: user.id,
    canvas_domain: domain,
    canvas_token: await encrypt(token),
    canvas_connection_version: crypto.randomUUID(),
    canvas_reconnect_required: false,
    ...(reconnecting ? {} : { timezone }),
  });
  if (error) {
    return NextResponse.json({ error: "Canvas verified your token. Saving it failed. Try again." }, { status: 500 });
  }

  return NextResponse.json({ success: true, courseCount: result.courseCount, domain, reconnecting });
}
