import { NextRequest, NextResponse } from "next/server";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { canvasAccountConflict, testCanvasConnection } from "@/lib/canvas";
import { encrypt } from "@/lib/crypto";
import { env } from "@/lib/env";
import { createClient as createServiceClient } from "@supabase/supabase-js";
import type { Database } from "@/database.types";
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

// Never attach session cookies to the privileged client.
function serviceClient() {
  return createServiceClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function DELETE() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  const { error } = await serviceClient().from("canvas_connections").delete().eq("user_id", user.id);
  if (error) return NextResponse.json({ error: "Could not disconnect Canvas." }, { status: 500 });
  return new NextResponse(null, { status: 204 });
}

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
  const service = serviceClient();
  const { data: existing, error: connectionError } = await service.from("canvas_connections")
    .select("canvas_host, canvas_user_id").eq("user_id", user.id).maybeSingle();
  if (connectionError) {
    return NextResponse.json({ error: "Could not load your Canvas connection. Try again." }, { status: 500 });
  }
  const expectedUserId = existing?.canvas_host === domain ? existing.canvas_user_id : null;
  const result = await testCanvasConnection(token, domain, expectedUserId);
  if (!result.success) {
    return NextResponse.json({ error: result.error }, { status: result.conflict ? 409 : 422 });
  }

  const { data: profile, error: readError } = await supabase.from("profiles")
    .select("onboarding_complete").eq("id", user.id).maybeSingle();
  if (readError) {
    return NextResponse.json({ error: "Could not load your Canvas connection. Try again." }, { status: 500 });
  }

  const reconnecting = profile?.onboarding_complete === true;
  if (!reconnecting) {
    const { error } = await service.from("profiles").upsert({ id: user.id, timezone });
    if (error) return NextResponse.json({ error: "Could not save your profile." }, { status: 500 });
  }
  const { error } = await service.from("canvas_connections").upsert({
    user_id: user.id, canvas_host: domain, canvas_user_id: result.canvasUserId,
    encrypted_token: await encrypt(token, { userId: user.id, host: domain }),
    connection_version: crypto.randomUUID(), reconnect_required: false,
    last_synced_at: null, updated_at: new Date().toISOString(),
  });
  if (error?.code === "PT409") return NextResponse.json({ error: canvasAccountConflict }, { status: 409 });
  if (error) {
    return NextResponse.json({ error: "Canvas verified your token. Saving it failed. Try again." }, { status: 500 });
  }

  return NextResponse.json({ success: true, courseCount: result.courseCount, domain, reconnecting });
}
