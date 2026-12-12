# Resource list status

Generic resources should show the latest reported condition and avoid filling the table with invented Unknown values. Keep existing kind-specific summaries, deletion handling, custom columns and detail views unchanged.

## Approaches

Literal coloring makes every True condition green, including Failed. The user chose semantic coloring. It requires a small list of negative types and keeps unfamiliar conditions predictable.

## Display rules

- Among conditions with a nonblank type, select the newest valid lastTransitionTime by instant. Prefer dated conditions over undated ones. Use the first in API order for ties or when no timestamps parse.
- Show the type verbatim. True is green and False is red. Reverse those colors for Degraded, Failed and Stalled (exact matches). Missing, Unknown or unrecognized values are gray. Include the raw type and value in accessible text and a tooltip.
- Without a usable condition, use a nonblank phase with existing coloring. Otherwise leave the status empty. Explicit Unknown remains visible.
- Hide Status when no current result row has a displayable status. In mixed results use an em dash for missing values. Reevaluate on search and live updates.

## Implementation and checks

Derive the label and optional condition information in the shared Rust row model. Keep sorting by label. Use the same data in Explorer across hosts. Test timestamp order and ties, polarity, unknown values, phase fallback, absent status, mixed results, live updates and existing specialized summaries.
