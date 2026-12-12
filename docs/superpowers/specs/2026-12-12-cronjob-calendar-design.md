# CronJob maintenance calendar

Find quieter maintenance windows by comparing planned CronJob starts across a week. This read-only view cannot predict job duration, cluster load or whether maintenance is safe.

## Approaches

The user chose an hourly heatmap with a clickable job list. A dot per start shows precise timing but crowds busy hours. The heatmap makes gaps easier to compare and the list restores timing detail on demand.

## Calendar

Add a List / Calendar switch to the CronJobs explorer. Keep List as the default. Reuse the current cluster, namespace and filters and keep their scope visible. Show Monday through Sunday with hourly rows, previous and next week controls and a return to this week.

Each cell counts starts outside the frequent group. Use green for zero and deeper blue for higher counts. Label green as “No additional starts”. Show frequent jobs separately above the grid with their names and cadence. Exclude suspended jobs from projections.

## Hour details

Clicking any hour, including green cells, opens a side panel. Show the selected date, time range, time zone, total starts and distinct CronJob count. List individual starts in chronological order with name, namespace and time. List every frequent job scheduled in that hour once with namespace, cadence and start count. Include both groups in totals. Selecting another hour updates the panel. Support keyboard selection and closing.

## Proposed defaults and constraints

Use an automatic 15-minute cutoff. Group schedules with starts every 15 minutes or more often during active periods, including restricted hours. For irregular schedules, keep individual starts unless a repeating cadence is clear. No threshold setting in this version.

Expose schedule and time zone from the existing CronJob data. Calculate from current schedules only. Display in the user's local zone, respecting each job's configured zone. When the controller zone is unknown for an unspecified zone, label the UTC assumption. Distinguish repeated hours and mark skipped hours at daylight saving changes. Flag unprojectable jobs and incomplete data visibly so missing schedules cannot appear as confirmed quiet hours.

Leave parser selection and rendering details to implementation. Verify frequent-only, mixed, empty and suspended cases, namespace collisions, week boundaries, time zone transitions and errors. A sample hour with every-minute and every-five-minute jobs alone must be green and list both jobs with 72 total starts.
