import { readDeliveryProfile, type PushDevice } from "@/lib/push-eligibility"
import { removeExpiredSubscription } from "@/lib/expired-subscription"
import { readAllPages } from "@/lib/read-all-pages"
import { canNotify } from "@/lib/notification-preferences"
import { queue, schedules } from "@trigger.dev/sdk"
import { createServerClient } from "@supabase/ssr"
import { env } from "@/lib/env"
import { generateProductiveWindowNudge } from "@/lib/nim"
import { sendPushNotification } from "@/lib/webpush"
import { getLocalHour, getLocalDay, getDefaultTimezone, coerceTimezone } from "@/lib/time"
import {
  pickDeadlineThreshold,
  formatAssignmentTitle,
  buildDeadlineMessage,
  type DeadlineType,
  type DeadlineThreshold,
} from "@/lib/deadline"
import type { Database } from "@/database.types"
import webpush from "web-push"
import ws from "ws"

import { filterDailyOverdueNudge, overdueReminderTtl, OVERDUE_REMINDER_WINDOW_MS } from "@/lib/overdue-dedup";
import { isActiveSlot } from "@/lib/ml";

// Limit overlapping work. The database arbitrates individual claims.
const nudgeQueue = queue({ name: "nudge-engine", concurrencyLimit: 1 })

// ─────────────────────────────────────────────────────────────────────────────

export const nudgeEngine = schedules.task({
  id: "send-nudges",
  cron: "*/15 * * * *", // every 15 min (UTC) — deadline nudges land within ~15 min of intended time
  queue: nudgeQueue,
  run: async () => {
    if (env.NUDGE_ENABLED !== "true") {
      console.log("[nudge-engine] Nudges disabled (NUDGE_ENABLED != true). Skipping.")
      return
    }

    const now = new Date()
    console.log(`[nudge-engine] Run started at ${now.toISOString()}`)

    const serviceClient = createServerClient<Database>(
      env.NEXT_PUBLIC_SUPABASE_URL,
      env.SUPABASE_SERVICE_ROLE_KEY,
      {
        cookies: { getAll: () => [], setAll: () => {} },
        realtime: { transport: ws as unknown as typeof WebSocket },
      },
    )

    async function recheck(userId: string, sub: PushDevice, ids: string[]) {
      const [profile, work] = await Promise.all([
        readDeliveryProfile(serviceClient, userId, sub),
        serviceClient.from("active_assignments").select("id, title, due_at, reminder_revision")
          .eq("user_id", userId).in("id", ids).eq("is_completed", false)
          .is("dismissed_at", null).order("due_at"),
      ])
      if (!profile || work.error || !work.data?.length || !canNotify(profile, new Date())) return null
      return { profile, assignments: work.data }
    }

    // Fetch productive windows and push subscriptions in parallel.
    const [allWindows, allSubs, userProfiles] = await Promise.all([
      readAllPages((from, to) => serviceClient.from("productive_windows")
        .select("user_id, hour_of_day, day_of_week, score, updated_at").gt("score", 0)
        .order("user_id").order("day_of_week").order("hour_of_day").range(from, to)),
      readAllPages((from, to) => serviceClient.from("push_subscriptions")
        .select("user_id, endpoint, p256dh, auth").order("id").range(from, to)),
      readAllPages((from, to) => serviceClient.from("profiles")
        .select("id, timezone, quiet_hours_start, quiet_hours_end, nudge_frequency, nudge_paused_until")
        .order("id").range(from, to)),
    ])
    const subsByUser = new Map<string, typeof allSubs>()
    for (const s of allSubs) {
      const existing = subsByUser.get(s.user_id) ?? []
      existing.push(s)
      subsByUser.set(s.user_id, existing)
    }

    console.log(`[nudge-engine] productive_windows rows: ${allWindows.length}, push_subscriptions rows: ${allSubs.length}`)

    // ── Section A: Productive Window Nudges ───────────────────────────────────
    // Fire only during the user's local productive day+hour, at most once per 20h.

    const uniqueUserIds = [...new Set(allWindows.map((w) => w.user_id))]
    const profileByUser = new Map(
      (userProfiles ?? []).map((p) => [p.id, p]),
    )
    const tzByUser = new Map(
      (userProfiles ?? []).map((p) => {
        const coerced = coerceTimezone(p.timezone)
        if (p.timezone && coerced !== p.timezone) {
          console.warn(`[nudge-engine] uid=${p.id} has invalid timezone "${p.timezone}" — using ${coerced}`)
        }
        return [p.id, coerced]
      }),
    )

    // Key: "${day_of_week}:${hour_of_day}" — must match both day AND hour, not just hour.
    const windowsByUser = new Map<string, Set<string>>()
    for (const w of allWindows) {
      // Scores are all-time cumulative; slots whose score decayed to ~0 are
      // stale habits and must stop triggering nudges (matches Insights page).
      if (!isActiveSlot(w.score, w.updated_at, now)) continue
      if (!windowsByUser.has(w.user_id)) windowsByUser.set(w.user_id, new Set())
      windowsByUser.get(w.user_id)!.add(`${w.day_of_week}:${w.hour_of_day}`)
    }

    const productiveUserIds = uniqueUserIds.filter((uid) => {
      const tz = tzByUser.get(uid) ?? getDefaultTimezone()
      const localHour = getLocalHour(now, tz)
      const localDay = getLocalDay(now, tz)
      const key = `${localDay}:${localHour}`
      const matches = windowsByUser.get(uid)?.has(key) ?? false
      console.log(`[nudge-engine] Section A uid=${uid} tz=${tz} day=${localDay} hour=${localHour} key=${key} matches=${matches}`)
      return matches
    })

    // Extended to 14 days so assignments due next week are always found.
    const fourteenDaysFromNow = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000)

    console.log(`[nudge-engine] Section A: ${productiveUserIds.length} user(s) in productive window`)
    let productiveWindowSent = 0

    const sectionAResults = await Promise.allSettled(
      productiveUserIds.map(async (userId) => {
        const subs = subsByUser.get(userId) ?? []
        if (subs.length === 0) {
          console.log(`[nudge-engine] Section A uid=${userId} no push subscription — skipping`)
          return
        }

        const pf = profileByUser.get(userId)
        if (!pf) {
          console.log(`[nudge-engine] Section A uid=${userId} no profile — skipping`)
          return
        }

        if (!canNotify(pf, new Date())) return

        // Frequency check - minimal skips productive window nudges entirely
        if (pf.nudge_frequency === "minimal") {
          console.log(`[nudge-engine] Section A uid=${userId} frequency=minimal — skipping`)
          return
        }

        // Dedup window: 4h for aggressive, 20h for normal
        const dedupWindowMs = pf.nudge_frequency === "aggressive" ? 4 * 60 * 60 * 1000 : 20 * 60 * 60 * 1000
        const dedupSince = new Date(now.getTime() - dedupWindowMs)

        const { data: recentLogs } = await serviceClient
          .from("nudge_logs")
          .select("id")
          .eq("user_id", userId)
          .eq("nudge_type", "productive_window")
          .gte("sent_at", dedupSince.toISOString())
          .order("sent_at", { ascending: false })
          .limit(1)
          .throwOnError()

        if (recentLogs && recentLogs.length > 0) {
          console.log(`[nudge-engine] Section A uid=${userId} dedup hit — nudge already sent in last ${dedupWindowMs / 3_600_000}h`)
          return
        }

        // Only send a focus reminder when there is upcoming work in the planner.
        const { data: nearest, error: assignmentsError } = await serviceClient
          .from("active_assignments")
          .select("id")
          .eq("user_id", userId)
          .eq("is_completed", false)
          .is("dismissed_at", null)
          .gt("due_at", now.toISOString())
          .lt("due_at", fourteenDaysFromNow.toISOString())
          .order("due_at", { ascending: true })
          .limit(1)
          .maybeSingle()

        if (assignmentsError) {
          console.error(`[nudge-engine] Section A uid=${userId} assignments query error:`, assignmentsError)
          return
        }
        if (!nearest) return

        const nudgeText = await generateProductiveWindowNudge()

        const { data: claimId, error: claimError } = await serviceClient.rpc("claim_nudge", {
          p_user_id: userId, p_assignment_id: nearest.id, p_type: "productive_window",
        })
        if (claimError) console.error("[nudge-engine] productive_claim_failed")
        if (claimError || !claimId) return

        // Send to ALL devices for this user.
        let delivered = false
        for (const sub of subs) {
          const subscription: webpush.PushSubscription = {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          }
          try {
            const fresh = await recheck(userId, sub, [nearest.id])
            if (!fresh || fresh.profile.nudge_frequency === "minimal") continue
            const due = Date.parse(fresh.assignments[0].due_at ?? "")
            const sendTime = Date.now()
            if (!Number.isFinite(due) || due <= sendTime || due >= sendTime + 14 * 86_400_000) continue
            await sendPushNotification(subscription, nudgeText, "Time to study", 60 * 60)
            delivered = true
            console.log(`[nudge-engine] Section A uid=${userId} push accepted by service`)
          } catch (err: unknown) {
            const statusCode = (err as { statusCode?: number })?.statusCode
            if (statusCode === 410 || statusCode === 404) {
              await removeExpiredSubscription(serviceClient, userId, sub)
            } else {
              console.error("[push] delivery_failed")
            }
          }
        }

        if (delivered) {
          productiveWindowSent++
          await serviceClient.from("nudge_events").insert({ user_id: userId, nudge_type: "productive_window" })
        } else {
          // Nothing went out — release the claim so the next run retries.
          await serviceClient.from("nudge_logs").delete().eq("user_id", userId).eq("id", claimId)
          console.log(`[nudge-engine] Section A uid=${userId} released claim (0 devices delivered)`)
        }
      }),
    )

    for (let i = 0; i < sectionAResults.length; i++) {
      const r = sectionAResults[i]
      if (r.status === "rejected") {
        console.error(`[nudge-engine] Section A uid=${productiveUserIds[i]} threw:`, r.reason)
      }
    }
    console.log(`[nudge-engine] Section A done: productive_window_sent=${productiveWindowSent}`)

    // ── Section B: Deadline Nudges ────────────────────────────────────────────
    // Catch-up buckets over remaining time: 1h (≤90m), 6h (≤7h), 12h (≤13h).
    // Each assignment gets exactly the bucket containing its remaining time,
    // once. The push body uses the local deadline, which stays accurate in transit.

    const thirteenHoursFromNow = new Date(now.getTime() + 13 * 3_600_000)
    let deadlineSent = 0

    console.log(`[nudge-engine] Section B: processing ${subsByUser.size} user(s)`)
    const sectionBResults = await Promise.allSettled(
      [...subsByUser.entries()].map(async ([userId, subs]) => {
        const pf = profileByUser.get(userId)
        if (!canNotify(pf, new Date())) return

        // Fetch all incomplete assignments due within the widest threshold window.
        const { data: upcomingAssignments } = await serviceClient
          .from("active_assignments")
          .select("id, title, due_at, reminder_revision")
          .eq("user_id", userId)
          .eq("is_completed", false)
          .is("dismissed_at", null)
          .gt("due_at", now.toISOString())
          .lte("due_at", thirteenHoursFromNow.toISOString())
          .order("due_at", { ascending: true })
          .throwOnError()

        console.log(`[nudge-engine] Section B uid=${userId} assignments in 13h window: ${upcomingAssignments?.length ?? 0}`)
        if (!upcomingAssignments || upcomingAssignments.length === 0) return

        // Fetch already-sent deadline logs for this user's upcoming assignments.
        const revisions = new Map(upcomingAssignments.map(a => [a.id, a.reminder_revision]))
        const { data: sentLogs } = await serviceClient
          .from("nudge_logs")
          .select("assignment_id, nudge_type, reminder_revision")
          .eq("user_id", userId)
          .in("assignment_id", [...revisions.keys()])
          .in("nudge_type", ["12h", "6h", "1h"])
          .throwOnError()

        const sentByAssignment = new Map<string, Set<DeadlineType>>()
        for (const l of sentLogs ?? []) {
          if (!l.assignment_id || l.reminder_revision !== revisions.get(l.assignment_id)) continue
          const set = sentByAssignment.get(l.assignment_id) ?? new Set<DeadlineType>()
          set.add(l.nudge_type as DeadlineType)
          sentByAssignment.set(l.assignment_id, set)
        }

        // Group assignments by their current (not-yet-sent) bucket.
        const byBucket = new Map<DeadlineThreshold, typeof upcomingAssignments>()
        for (const a of upcomingAssignments) {
          if (!a.due_at) continue
          const threshold = pickDeadlineThreshold(
            new Date(a.due_at).getTime() - now.getTime(),
            sentByAssignment.get(a.id) ?? new Set<DeadlineType>(),
          )
          if (!threshold) continue
          const list = byBucket.get(threshold) ?? []
          list.push(a)
          byBucket.set(threshold, list)
        }

        for (const [threshold, list] of byBucket) {
          // In minimal mode, only send 1h deadline nudges.
          if (pf?.nudge_frequency === "minimal" && threshold.type !== "1h") continue

          // Claim the bucket FIRST — never send without a durable dedup record.
          // (An insert failure previously meant repeated sends every run.)
          const { data: claimed, error: claimError } = await serviceClient.from("nudge_logs").upsert(
            list.map((a) => ({
              user_id: userId,
              assignment_id: a.id,
              nudge_type: threshold.type,
              reminder_revision: a.reminder_revision,
              sent_at: now.toISOString(),
            })),
            { onConflict: "user_id,assignment_id,nudge_type", ignoreDuplicates: true },
          ).select("id, assignment_id")
          if (claimError) {
            console.error(`[nudge-engine] Section B uid=${userId} ${threshold.type} claim failed — NOT sending:`, claimError.message)
            continue
          }

          const claimedIds = new Set((claimed ?? []).map(row => row.assignment_id))
          const claimedList = list.filter(row => claimedIds.has(row.id))
          if (!claimedList.length) continue
          const ids = claimedList.map(a => a.id)
          const pending = new Set(ids)
          for (const sub of subs) {
            const subscription: webpush.PushSubscription = {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            }
            try {
              const fresh = await recheck(userId, sub, ids)
              if (!fresh || (fresh.profile.nudge_frequency === "minimal" && threshold.type !== "1h")) continue
              const sendTime = Date.now()
              const eligible = fresh.assignments.filter(a =>
                a.due_at && a.reminder_revision === revisions.get(a.id) &&
                pickDeadlineThreshold(Date.parse(a.due_at) - sendTime, sentByAssignment.get(a.id) ?? new Set<DeadlineType>())?.type === threshold.type)
              const earliest = eligible[0]
              if (!earliest?.due_at) continue
              const deadline = new Date(earliest.due_at)
              const ttl = Math.floor((deadline.getTime() - sendTime) / 1000)
              if (ttl <= 0) continue
              const message = buildDeadlineMessage(earliest.title, eligible.length, deadline, coerceTimezone(fresh.profile.timezone))
              const title = eligible.length === 1 ? "Assignment due soon" : "Assignments due soon"
              await sendPushNotification(subscription, message, title, ttl, eligible.length === 1 ? earliest.id : undefined)
              for (const item of eligible) pending.delete(item.id)
              console.log(`[nudge-engine] Section B uid=${userId} ${threshold.type} push sent successfully ✓`)
            } catch (err: unknown) {
              const statusCode = (err as { statusCode?: number })?.statusCode
              if (statusCode === 410 || statusCode === 404) {
                await removeExpiredSubscription(serviceClient, userId, sub)
              } else {
                console.error("[push] delivery_failed")
              }
            }
          }

          // Release only assignments that reached no device.
          if (pending.size) {
            await serviceClient
              .from("nudge_logs")
              .delete()
              .eq("user_id", userId)
              .in("id", (claimed ?? []).filter(row => row.assignment_id && pending.has(row.assignment_id)).map(row => row.id))
              .eq("nudge_type", threshold.type)
          }
          if (pending.size < claimedList.length) {
            deadlineSent++
            await serviceClient.from("nudge_events").insert({ user_id: userId, nudge_type: threshold.type })
          }
        }
      }),
    )

    for (let i = 0; i < sectionBResults.length; i++) {
      const r = sectionBResults[i]
      if (r.status === "rejected") {
        console.error(`[nudge-engine] Section B user[${i}] threw:`, r.reason)
      }
    }
    console.log(`[nudge-engine] Section B done: deadline_sent=${deadlineSent}`)

    // Keep completion records: they preserve local decisions across Canvas sync.
    // Pages limit visible history without deleting these records or nudge logs.

    // ── Section D: Overdue reminders ──────────────────────────────────────────
    // One nudge per 24h for the first 72h after the deadline, stopping earlier
    // if completed or dismissed. Quiet hours and pause are honored.
    // CLAIM BEFORE SEND: the nudge_logs row is upserted first; if the claim
    // fails we do NOT send. (Prod bug fixed 2026-08-23: sends succeeded while
    // every log insert failed → overdue spam every run.)
    let overdueSent = 0
    const twentyFourHoursAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000)

    console.log(`[nudge-engine] Section D: processing ${subsByUser.size} user(s) for overdue`)
    const sectionDResults = await Promise.allSettled(
      [...subsByUser.entries()].map(async ([userId, subs]) => {
        const pf = profileByUser.get(userId)
        if (!canNotify(pf, new Date())) return

        // Past-due, incomplete, non-dismissed assignments for this user.
        // Fetch up to 25 (not just 5): with >5 overdue, the oldest 5 once
        // fit and then got deduped — items 6+ could NEVER be nudged. Dedup
        // happens AFTER the fetch, then we cap sends at 5.
        const { data: overdueAssignments, error: overdueError } = await serviceClient
          .from("active_assignments")
          .select("id, title, due_at")
          .eq("user_id", userId)
          .eq("is_completed", false)
          .is("dismissed_at", null)
          .lt("due_at", now.toISOString())
          .gt("due_at", new Date(now.getTime() - OVERDUE_REMINDER_WINDOW_MS).toISOString())
          .order("due_at", { ascending: true })
          .limit(25)

        if (overdueError) {
          console.error(`[nudge-engine] Section D uid=${userId} overdue query error:`, overdueError)
          return
        }
        if (!overdueAssignments || overdueAssignments.length === 0) return

        // 24-hour daily dedup: skip any assignment nudged within the last 24 hours.
        const assignmentIds = overdueAssignments.map((a) => a.id)
        const { data: existingOverdueLogs, error: overdueLogsError } = await serviceClient
          .from("nudge_logs")
          .select("assignment_id, sent_at")
          .eq("user_id", userId)
          .eq("nudge_type", "overdue")
          .in("assignment_id", assignmentIds)
          .gte("sent_at", twentyFourHoursAgo.toISOString())

        if (overdueLogsError) {
          console.error(`[nudge-engine] Section D uid=${userId} history unavailable — NOT sending`, overdueLogsError.message)
          return
        }

        // Cap pushes per run AFTER the 24h dedup so the overdue queue rotates.
        const toNudge = filterDailyOverdueNudge(overdueAssignments, existingOverdueLogs ?? [], now).slice(0, 5)
        if (toNudge.length === 0) {
          console.log(`[nudge-engine] Section D uid=${userId} all overdue already nudged within last 24h — skipping`)
          return
        }

        for (const a of toNudge) {
          const ttl = overdueReminderTtl(a.due_at, new Date())
          if (ttl === 0) continue

          const { data: claimId, error: claimError } = await serviceClient.rpc("claim_nudge", {
            p_user_id: userId, p_assignment_id: a.id, p_type: "overdue",
          })
          if (claimError) console.error("[nudge-engine] overdue_claim_failed")
          if (claimError || !claimId) continue

          console.log(`[nudge-engine] Section D uid=${userId} overdue nudge claimed`)
          let delivered = false
          for (const sub of subs) {
            const subscription: webpush.PushSubscription = {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            }
            try {
              const fresh = await recheck(userId, sub, [a.id])
              const current = fresh?.assignments[0]
              if (!current) continue
              const remainingTtl = overdueReminderTtl(current.due_at, new Date())
              if (remainingTtl === 0) continue
              const nudgeText = `${formatAssignmentTitle(current.title)} is past due. Open your planner to review it.`
              await sendPushNotification(subscription, nudgeText, "Overdue assignment", remainingTtl, a.id)
              delivered = true
            } catch (err: unknown) {
              const statusCode = (err as { statusCode?: number })?.statusCode
              if (statusCode === 410 || statusCode === 404) {
                await removeExpiredSubscription(serviceClient, userId, sub)
              } else {
                console.error("[push] delivery_failed")
              }
            }
          }

          if (delivered) {
            overdueSent++
            await serviceClient.from("nudge_events").insert({ user_id: userId, nudge_type: "overdue" })
          } else {
            // Nothing went out — release the claim so the next run retries.
            await serviceClient.from("nudge_logs").delete().eq("user_id", userId).eq("id", claimId)
            console.log(`[nudge-engine] Section D uid=${userId} released overdue claim (0 devices delivered)`)
          }
        }
      }),
    )

    for (let i = 0; i < sectionDResults.length; i++) {
      const r = sectionDResults[i]
      if (r.status === "rejected") {
        console.error(`[nudge-engine] Section D user[${i}] threw:`, r.reason)
      }
    }
    console.log(`[nudge-engine] Section D done: overdue_sent=${overdueSent}`)

    return {
      productive_window_sent: productiveWindowSent,
      deadline_sent: deadlineSent,
      overdue_sent: overdueSent,
    }
  },
})
