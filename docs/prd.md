# CourseCue v2 product requirements

## Problem and target user

College students taking several Canvas courses can miss deadlines even when
they check Canvas regularly. A paper due Friday may look manageable until they
discover two other courses have work due Thursday. Students need to see those
overlaps early enough to decide when to start.

## User journeys

- **Plan the week.** On Sunday, a student connects Canvas and sees upcoming
  assignments across courses in deadline order. The workload chart shows
  three assignments due Thursday. They review the titles and choose to start
  the lab report on Monday.
- **Set a reminder.** The student chooses a Monday evening reminder for the
  report. When it arrives, they can see the course, assignment and deadline
  and open the assignment in Canvas.
- **Adjust to a change.** The instructor moves the report to Friday. After
  sync, the chart and assignment list reflect Friday. The student can review,
  reschedule or cancel the reminder.

## Success metric

Reduce the share of required Canvas submissions that students miss. For
students with four weeks of comparable history, compare their first four
full weeks using CourseCue with the preceding four weeks. Divide submissions
marked missing by Canvas one day after the due time by all eligible submissions
due in each period. Use each student's individual deadlines and exclude
excused work and assignments with unknown status. Report both counts alongside
the rates. Changes in course difficulty may also affect the comparison.

## In scope

- Connect and disconnect Canvas. Show upcoming assignments with course,
  title, local due time and a link to Canvas. Show undated work separately.
- Show when data last synced and flag failed updates so students can check
  Canvas before relying on an old deadline.
- Chart assignment counts by day across courses. Let students inspect the
  assignments behind each count. Counts measure deadline overlap, not hours
  of effort.
- Let students opt into study reminders, choose when to receive them and
  edit or disable them. Suppress pending reminders for work known to be
  submitted or removed.

## Non-goals

Canvas remains the place to submit work and manage courses. CourseCue will
not serve as an LMS, predict grades, provide social features or use an LLM
to plan study sessions.

## Constraints and risks

- **Canvas API limits.** Respect request limits and back off when throttled.
  Delayed updates can hide deadline changes, so keep sync status visible.
- **Student privacy.** Limit collection to data needed for planning and
  measuring missed deadlines. Keep each student's records private, let them
  delete synced data and offer discreet reminders on shared screens.
- **Cost.** Sync and notification costs grow with enrollment. Avoid redundant
  refreshes and duplicate reminders. Track cost per active student.
- **Reminder fatigue.** Too many alerts may lead students to disable them.
  Give students control over timing and make cancellation easy.
