import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { request } from "node:https";
import { promisify } from "node:util";
import { expect, vi } from "vitest";
import { syncUserCanvas } from "@/lib/canvas-sync";

const docker = promisify(execFile);
const batch = (start: number, size: number) => Array.from({ length: size }, (_, i) => start + i);
const student = (i: number) => "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
const host = (i: number) => `campus${i % 2}.example.invalid`;

type Transition = (args: { action: string; ids?: string[] }) => Promise<number>;
export async function loadProof(race: (claim: () => Promise<string>, transition: Transition) => Promise<void>) {
  // Only use the ID just returned by Docker. No database URL or published port.
  const id = execFileSync("docker", ["run", "--rm", "-d", "--network", "none",
    "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "postgres:16"], { encoding: "utf8" }).trim();
  const psql = ["exec", "-i", id, "psql", "-XAtq", "-U", "postgres", "-v", "ON_ERROR_STOP=1"];
  try {
    await docker("docker", ["exec", id, "sh", "-ec", "until pg_isready -q -U postgres -h 127.0.0.1; do sleep 0.1; done"],
      { timeout: 30000 });
    execFileSync("docker", psql, { input: `
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      grant usage on schema auth, public to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql as 'select current_setting(''request.jwt.claim.sub'', true)::uuid';
      ${readFileSync("supabase/schema.sql", "utf8")}
      insert into auth.users select ('00000000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid from generate_series(0,24) i;
      insert into public.profiles(id) select id from auth.users;
      insert into public.canvas_connections(user_id, connection_version, canvas_host, encrypted_token)
        values ${batch(0, 25).map(i => `('${student(i)}','${student(i)}','${host(i)}','v2:fixture')`).join(",")};
    ` });
    const sql = async (query: string) => {
      const { stdout } = await docker("docker", [...psql, "-c", "set role service_role; " + query]);
      return stdout.trim();
    };

    const active = [0, 0], peak = [0, 0];
    let rosters = 0;
    let remaining = 12;
    let barrier = Promise.withResolvers<void>();
    // Keep the winning lease open until every same-owner contender has received a decision.
    vi.mocked(request).mockImplementation(((url: URL, _: unknown, respond: (res: EventEmitter) => void) => {
      const campus = [host(0), host(1)].indexOf(url.hostname);
      if (campus < 0) throw new Error("Unexpected mock host");
      return Object.assign(new EventEmitter(), { end: async () => {
        await barrier.promise;
        peak[campus] = Math.max(peak[campus], ++active[campus]);
        await new Promise(resolve => setTimeout(resolve, 25));
        active[campus]--;
        const roster = url.pathname.endsWith("/courses");
        if (roster) rosters++;
        const res = Object.assign(new EventEmitter(), { statusCode: 200, headers: {} });
        respond(res);
        res.emit("data", Buffer.from(roster ? '[{"id":1,"name":"Math"}]' : "[]"));
        res.emit("end");
      } });
    }) as unknown as typeof request);

    // The connection version is fixed in the seed. RPCs run in independent database sessions.
    const sync = (i: number) => syncUserCanvas({
      from: () => ({ select: () => ({ eq: () => ({
        maybeSingle: () => ({ data: { connection_version: student(i) } }),
      }) }) }),
      async rpc(name: string, args: Record<string, unknown>) {
        const params = Object.entries(args).map(([key, value]) => {
          if (value === null) return `${key} => null`;
          const literal = typeof value === "object" ? JSON.stringify(value) : String(value);
          return `${key} => '${literal.replaceAll("'", "''")}'`;
        });
        const raw = await sql(`select to_json(public.${name}(${params.join(",")}))`);
        if (name === "claim_canvas_sync" && --remaining === 0) barrier.resolve();
        if (!raw) throw new Error("Missing result for " + name);
        return { data: JSON.parse(raw) };
      },
    } as unknown as Parameters<typeof syncUserCanvas>[0], student(i));

    let start = performance.now();
    const same = await Promise.all(batch(0, 12).map(() => sync(0)));
    expect(same.filter(r => !r.ok && r.reason === "coalesced")).toHaveLength(11);
    expect(same.filter(r => r.ok)).toHaveLength(1);
    expect(rosters).toBe(1);
    expect(vi.mocked(request)).toHaveBeenCalledTimes(3);
    process.stdout.write(`same: 12 attempts, 11 coalesced, 1 fetch cycle (3 requests), ${Math.round(performance.now() - start)} ms\n`);

    vi.mocked(request).mockClear();
    peak.fill(0);
    remaining = 24;
    barrier = Promise.withResolvers<void>();
    start = performance.now();
    const many = await Promise.all(batch(1, 24).map(sync));
    expect(many.every(r => r.ok)).toBe(true);
    expect(vi.mocked(request)).toHaveBeenCalledTimes(72);
    expect(peak).toEqual([5, 5]);
    process.stdout.write(`many: 24 published, 72 requests, peaks ${peak}, ${Math.round(performance.now() - start)} ms\n`);

    const [owner, item] = (await sql(`
      reset role;
      insert into auth.users select md5(i::text)::uuid from generate_series(1,1000) i;
      insert into public.profiles(id) select id from auth.users on conflict do nothing;
      insert into public.courses(user_id,canvas_host,canvas_course_id,name)
        select md5(i::text)::uuid,'school.example.invalid',n,'Math' from generate_series(1,1000) i, generate_series(1,6) n;
      insert into public.assignments(user_id,course_id,canvas_host,canvas_course_id,canvas_assignment_id,title,due_at,is_completed,dismissed_at)
        select user_id,id,canvas_host,canvas_course_id,n,'Quiz',
          case when n=19 then now() - interval '1 hour' else now() + (n-20)*interval '1 day' end, n%3=0,
          case when n%10=0 then now() end from public.courses, generate_series(1,40) n where canvas_host='school.example.invalid';
      analyze public.courses; analyze public.assignments;
      select user_id,id from public.assignments where due_at = now() - interval '1 hour' and not is_completed and dismissed_at is null limit 1;
    `)).split("|");
    let decisions = 0;
    start = performance.now();
    await race(async () => {
      const winner = await sql(`select public.claim_nudge('${owner}','${item}','overdue')`);
      decisions++;
      return winner;
    }, async ({ action, ids }) => Number(await sql(
      `select public.transition_nudges('${action}', '{${ids ?? []}}')`)));
    expect(decisions).toBe(12);
    expect(await sql("select count(*) from public.nudge_logs where delivery_state='delivered'")).toBe("1");
    process.stdout.write(`nudges: 12 workers, 1 claim, 1 mock send, ${Math.round(performance.now() - start)} ms\n`);

    const latency = await sql(`
      set role authenticated;
      do $$
      declare plan json; uid uuid; samples numeric[] := '{}';
      begin
        for i in 1..210 loop
          uid := md5(i::text)::uuid;
          perform set_config('request.jwt.claim.sub', uid::text, true);
          execute format('explain (analyze, timing off, format json) select due_at from public.active_assignments
            where user_id = %L and not is_completed and dismissed_at is null order by id limit 500',uid) into plan;
          if (plan->0->'Plan'->>'Actual Rows')::int <> 144 then raise exception 'unexpected dashboard rows'; end if;
          if i > 10 then samples := array_append(samples, (plan->0->>'Execution Time')::numeric); end if;
        end loop;
        perform set_config('load.times', (select percentile_disc(array[0.5,0.95]) within group (order by ms)::text
          from unnest(samples) ms), true);
      end $$;
      select current_setting('load.times');
    `);
    process.stdout.write(`dashboard: 200 reads, 144 rows each, p50/p95 ms ${latency}\n`);
  } finally {
    await docker("docker", ["rm", "-f", id]);
  }
}
