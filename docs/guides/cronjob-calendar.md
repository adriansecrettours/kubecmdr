# Find a maintenance window with the CronJob calendar

Open **Workloads → CronJobs → Calendar**. The calendar projects planned starts from the current schedules, even when you browse a past week. It does not show run history or how long a job runs.

## Compare hours

1. Check the cluster, namespaces, name search and any [workload status filter](../../README.md#find-workloads-by-status). Clear filters if you want to see all accessible CronJobs. Suspended CronJobs contribute no starts.
2. Use the arrows to move between Monday–Sunday weeks. **This week** returns to the current week. Check the time zone beside the week controls.
3. Look for consecutive green hours. Green means **No additional starts** beyond the frequent jobs listed above the grid. Read the number in each colored cell for the individual start count. Peach marks **1**, orange marks **2** and dark copper marks **3 or more**.
4. Select each hour in the proposed window, including green cells. You can also focus a cell with Tab and press Enter. The panel shows the total starts, distinct CronJobs, individual start times and frequent jobs grouped by name and namespace. Press Escape to close it.

## Why a green hour can have 72 starts

The calendar groups jobs that repeat at regular intervals of 15 minutes or less during their active hours. Irregular schedules stay in the individual count. For example, suppose only these two jobs are scheduled from 04:00 to 05:00.

| CronJob | Schedule | Starts |
| --- | --- | ---: |
| `infra/heartbeat` | Every minute | 60 |
| `workers/queue-check` | Every 5 minutes | 12 |

The cell is green and the panel shows **72 starts across 2 CronJobs**. If a backup also starts at 04:30, the cell turns peach and shows **1**. The panel shows **73 starts across 3 CronJobs**.

## Check a window that crosses an hour

For maintenance from 04:45 to 05:15, open both the 04:00 and 05:00 cells. Each total covers the full hour. A 04:30 backup falls outside the proposed window but may still be running at 04:45. A 05:10 export starts during maintenance. Check frequent jobs in both panels because their active hours can differ.

## Which starts affect the color?

The calendar checks whether the scheduled minutes are evenly spaced throughout each active hour, including the gap back to the first minute of the next hour. It groups intervals of 15 minutes or less. The examples below assume the schedule and display use the same time zone.

| Schedule | What you see |
| --- | --- |
| `*/15 9 * * MON-FRI` | On weekdays, the 09:00 panel lists four frequent starts. They add nothing to the cell count. |
| `*/20 * * * *` | Each hour has three individual starts at minutes 00, 20 and 40. |
| `0,5,10 * * * *` | All three starts count individually because the gap from minute 10 to the next hour is 50 minutes. |

The calendar reads five-field cron schedules and common aliases such as `@hourly` and `@daily`. If you see **Cannot project**, open **List**, select the named CronJob and check `spec.schedule` and `spec.timeZone` in **YAML**. The totals omit that job until the calendar can interpret its schedule and time zone.

## Before scheduling maintenance

- Check whether earlier Jobs could still be running. A quiet hour alone cannot establish that maintenance is safe.
- Each CronJob’s configured time zone determines its schedule. The grid displays your local time. If a job has no time zone, kubecmdr flags its UTC assumption. Confirm the controller’s time zone before relying on those times.
- During a clock change, skipped hours are disabled and repeated hours show their UTC offsets. Open both occurrences and compare the panel timestamps. In Amsterdam, for example, `2026-10-25 02:30:00 CEST` occurs an hour before `2026-10-25 02:30:00 CET`.
- If the connection is stale or a schedule cannot be projected, counts may be incomplete. A **?** means there are no known individual starts for that hour. Refresh and check the flagged jobs in **List** before choosing a window.
