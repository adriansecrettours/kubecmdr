# Explorer design system

## Current defaults

[app.css](../src/app.css) defines a dense desktop workspace shared by the browser. The root uses 14px type with 1.45 line height and the system stack (-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif). Text is `#302931` on `#faf8f7`.

| CSS variable | Value | Use |
| --- | --- | --- |
| `--control-height` | 28px | Toolbar controls |
| `--inset` | 12px | Outer alignment and first table cell |
| `--muted` | #6d6060 | Secondary information |
| `--line` | #e6ded9 | Dividers |
| `--accent` | #ac400f | Emphasis |
| `--tint` | #ffebdb | Selection |
| `--shadow` | `0 1px 2px #30232a08, 0 6px 20px #30232a04` | Elevation |

Use charcoal (`--chrome`) for the header and resource sidebar, with peach (`--peach`) for active navigation and focus on dark surfaces. Keep popovers light and reserve status colors for health. Logs and shells share `--terminal-bg` and `--terminal-fg`.

The Sunset Premium [wheel and prompt](../src/port-side.svg) appears in the header, About view and browser tab. Run `node scripts/build-icons.mjs` after changing the SVG to regenerate the tiled PNG, ICNS and ICO files in `src-tauri/icons`.

Native buttons, inputs and selects use 13px text, 3px by 8px padding and a 6px radius. Buttons leave 5px between content. Lucide SVGs default to 16px with 1.75 stroke width. Pair an icon with visible text or give the button an accessible name.

Use [StatusBadge](../src/StatusBadge.tsx) for table states. Keep the text legible without color. Pair [AllocationTrack](../src/AllocationTrack.tsx) with a numeric reading and describe the scale. Keep the track and value on one line so rows retain their height.

[Explorer](../src/Explorer.tsx) uses sticky headers, 27px cells with 10px horizontal padding, 13px tabular numerals and tinted selected rows. Distinguish an unavailable reading (—) from zero. Show “Loading…” while waiting. Distinguish an empty scope from no search matches. Keep prior results marked stale on a failed refresh and surface the error with a way to retry.

## Keyboard and panels

Default focus-visible outlines are 2px solid `#bf4b11`. Tab to a [divider](../src/ResizeHandle.tsx). Right grows the sidebar, Up grows details and the opposite directions shrink them in 16px steps. Home and End reach the limits. Double-click resets. The sidebar and narrow overlay each start at 220px and remember their widths independently. The [resource picker](../README.md#find-a-resource-type) shares the namespace picker’s controls and keyboard navigation. Details starts at 43% of available height before clamping. Escape closes the narrow sidebar. Check the Secret panel’s Close focus after key rotation.

## Proposed improvements

Test new controls with keyboard-only navigation, high contrast and zoom. Prefer a named button for every new row action and announce changing status to assistive technology. These are review goals. Existing views need individual checks.
