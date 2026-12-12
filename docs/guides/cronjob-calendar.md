# Find a maintenance window with the CronJob calendar

Open **Workloads → CronJobs → Calendar**. The calendar projects planned starts from the current schedules, even when you browse a past week. It does not show run history or how long a job runs.

## Compare hours

1. Check the cluster, namespaces, name search and any [workload status filter](../../README.md#find-workloads-by-status). Clear filters if you want to see all accessible CronJobs. Suspended CronJobs contribute no starts.
2. Use the arrows to move between Monday–Sunday weeks. **This week** returns to the current week. Check the time zone beside the week controls.
3. Look for consecutive green hours. Blue cells count individual starts, with darker shades for busier hours. Green means **No additional starts** beyond the frequent jobs listed above the grid.
4. Select each hour in the proposed window, including green cells. You can also focus a cell with Tab and press Enter. The panel shows the total starts, distinct CronJobs, individual start times and frequent jobs grouped by name and namespace. Press Escape to close it.

## Why a green hour can have 72 starts

The calendar groups jobs that repeat at regular intervals of 15 minutes or less during their active hours. Irregular schedules stay in the individual count. For example, suppose only these two jobs are scheduled from 04:00 to 05:00.

| CronJob | Schedule | Starts |
| --- | --- | ---: |
| `infra/heartbeat` | Every minute | 60 |
| `workers/queue-check` | Every 5 minutes | 12 |

The cell is green and the panel shows **72 starts across 2 CronJobs**. If a backup also starts at 04:30, the cell turns blue and shows **1**. The panel shows **73 starts across 3 CronJobs**.

## Before scheduling maintenance

- Check whether earlier Jobs could still be running. A quiet hour alone cannot establish that maintenance is safe.
- Each CronJob’s configured time zone determines its schedule. The grid displays your local time. If a job has no time zone, kubecmdr flags its UTC assumption. Confirm the controller’s time zone before relying on those times.
- During a clock change, skipped hours are disabled and repeated hours show their UTC offsets. Check both occurrences of a repeated hour.
- If the connection is stale or a schedule cannot be projected, counts may be incomplete. A **?** means there are no known individual starts for that hour. Refresh and check the flagged jobs in **List** before choosing a window.
