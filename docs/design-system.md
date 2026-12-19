# Explorer design system

## Sunset Premium

<img src="../src/port-side.svg" width="72" height="72" alt="Wheel and terminal prompt">
<img src="../src-tauri/icons/icon.png" width="96" height="96" alt="Desktop icon on a peach tile">

The header, About view and browser tab share [one SVG](../src/port-side.svg). The [icon generator](../scripts/build-icons.mjs) adds the peach tile for the Mac and Windows apps.

Edit the SVG to change the artwork everywhere. To adjust only the desktop icons, change the transform in the icon generator. It centers the 100-unit SVG at 88% scale on the 100-unit tile.

After [installing dependencies](../CONTRIBUTING.md#prepare-a-workstation), run these commands from the repository root.

```sh
node scripts/build-icons.mjs
npm run build:desktop
npm run build:web
cargo test --locked -p kubecmdr-server --test routes packaged_favicon_is_served_as_svg
```

Check the 16, 24 and 32 px Windows icons on light and dark backgrounds. If the SVG changed, also check the mark at 23 × 25 pixels in the charcoal header and on the light About screen. Commit the source changes together with the regenerated PNG, ICNS and ICO files in `src-tauri/icons`. If you rename the SVG, update the imports, favicon link, Vite asset rule, icon generator and Docker allowlist together. The hosted app serves the favicon as a same-origin file.

## Workspace colors and spacing

[app.css](../src/app.css) defines a dense desktop workspace shared by the browser. The root uses 14px type with 1.45 line height and the system stack (-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif). Text is `#302931` on `#faf8f7`.

| CSS variable | Value | Use |
| --- | --- | --- |
| `--control-height` | 28px | Toolbar controls |
| `--inset` | 12px | Outer alignment and first table cell |
| `--chrome` | #29252f | Header and resource sidebar |
| `--chrome-text` | #f7f1ed | Text on charcoal |
| `--chrome-active` | #533629 | Active navigation background |
| `--peach` | #ffbc7a | Active navigation text and focus on charcoal |
| `--terminal-bg` | #211e27 | Log and shell background |
| `--terminal-fg` | #fff4ea | Default log and shell text |
| `--muted` | #6d6060 | Secondary information |
| `--line` | #e6ded9 | Dividers |
| `--accent` | #ac400f | Emphasis |
| `--tint` | #ffebdb | Selection |
| `--shadow` | `0 1px 2px #30232a08, 0 6px 20px #30232a04` | Elevation |

Use copper for actions on light surfaces and peach for the active entry in the charcoal sidebar. Keep popovers light, including those opened from the header. In the workspace, pair selected rows with a copper edge so users can distinguish selection from hover.

## Controls and resource data

Native buttons, inputs and selects use 13px text, 3px by 8px padding and a 6px radius. Buttons leave 5px between content. Lucide SVGs default to 16px with 1.75 stroke width. Pair an icon with visible text or give the button an accessible name.

Use [StatusBadge](../src/StatusBadge.tsx) for table states. Keep the text legible without color. Pair [AllocationTrack](../src/AllocationTrack.tsx) with a numeric reading and describe the scale. Keep the track and value on one line so rows retain their height. The green fill shows usage. Label the purple request marker **Req** and the orange limit marker **Lim**.

[Explorer](../src/Explorer.tsx) uses sticky headers, 27px cells with 10px horizontal padding, 13px tabular numerals and tinted selected rows. Distinguish an unavailable reading (—) from zero. Show “Loading…” while waiting. Distinguish an empty scope from no search matches. Keep prior results marked stale on a failed refresh and surface the error with a way to retry.

## Keyboard and panels

Default focus-visible outlines are 2px solid `#bf4b11`. Tab to a [divider](../src/ResizeHandle.tsx). Right grows the sidebar, Up grows details and the opposite directions shrink them in 16px steps. Home and End reach the limits. Double-click resets. The sidebar and narrow overlay each start at 220px and remember their widths independently. The [resource picker](../README.md#find-a-resource-type) shares the namespace picker’s controls and keyboard navigation. Details starts at 43% of available height before clamping. Escape closes the narrow sidebar. Check the Secret panel’s Close focus after key rotation.

## Proposed improvements

Test new controls with keyboard-only navigation, high contrast and zoom. Prefer a named button for every new row action and announce changing status to assistive technology. These are review goals. Existing views need individual checks.
