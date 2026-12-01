# Control Tower design system

The dashboard lives in `dashboard/`. All tokens are in `dashboard/src/styles.css`; use them and the existing classes, and don't add new hex values or a CSS framework.

## Direction

- **Who:** supply-chain planners, managers and admins checking stockout risk and approving reorders or transfer trucks, often while presenting the screen.
- **Feel:** a calm operations console. Dense but readable, with an industrial/technical tone and numbers first.
- **Signature:** the six-step pipeline strip on the Overview (feeds → quality → forecast → risk → approvals → orders). Also the coverage bar (`.cover`) with its lead-time tick, and the US supply map with dashed pending and solid approved truck flows.

## Typography

- Display: IBM Plex Sans Condensed 600 (`--display`) for h1–h3, KPI and flow values.
- Body: IBM Plex Sans 400/500/600 (`--body`), 14px / 1.5.
- Data and labels: IBM Plex Mono (`--mono`) for SKUs, IDs, counts, table headers, field labels and eyebrows.
- Scale: h1 26 · h2 18 · h3 15 · body 14 · secondary 13 · meta 12 · label 11 (mono, uppercase, 0.05–0.08em tracking).
- Big numbers: 28–30px display 600 with `tabular-nums`. Every number column uses `.num` (mono and tabular, right-aligned in tables).

## Color

- Neutrals: `--bg`, `--surface`, `--surface-2`, `--ink`, `--muted`, `--line`.
- One accent, a petrol blue (`--accent`, `--accent-soft`, `--accent-ink`), used for nav state, primary buttons, focus and pending flows.
- Semantic: `--high` red, `--medium` amber, `--low` green, `--over` indigo (overstock), each with a `-soft` fill. These colors mean risk level only. Never use them as decoration.
- Dark mode is defined twice (the system preference and `[data-theme="dark"]`) and the two blocks must stay identical.

## Depth and shape

- Borders only: 1px `--line`. `--shadow` is only for things that float (toast, drawer, sticky bulk bar, sign-in card).
- Status is shown by a 3px left border on `.kpi`, `.rec` and `.notice`.
- Radius: 6px on controls and buttons, 8px on panels and tables, 10px on the sign-in card, 999px on chips and counts.

## Spacing and density

- 2px-based grid. Panel padding 16; grid gap 14; page gap 18; main padding 22×28 (16 on mobile).
- Table cells 8×10; buttons 6×12 (small 3×9); inputs 6×9.
- Sidebar 232px; the map's side panel 320px.

## Components (reuse; don't re-create)

- `PageHead` (eyebrow, h1, lede, actions), `.panel` with `.panel-head`, `.grid.kpis`, `.grid.two`.
- `.btn`, `.btn.primary`, `.btn.danger`, `.btn.danger-solid`, `.btn.small`, `.btn-row`.
- `.field` (a mono label span over the control), `.input`, `.filters`.
- `.chip` with high, medium, low, over, neutral and accent variants; `RiskChip` for risk levels.
- `.table-wrap` plus `table`. Clickable rows get `tr.clickable`, `tabIndex={0}`, an `aria-label` and an Enter key handler.
- Pipeline strip (`.flow`): each `li` carries `data-tone` (ok, warn, bad, neutral), drawn as a 3px top lamp in that tone. The `bad` step is tinted with `--high-soft`, and arrow notches on the shared borders mark the flow (hidden where the strip wraps).
- `.segmented`: a tray on `--surface-2`, 2px padding, 6px radius, with the selected item raised (surface fill, 1px `--line` ring). Use it for view switches, whether they're buttons (`.btn` with `role="tab"` and `aria-selected`) or radios (Admin).
- `.rec` decision cards: 17px display title, a 24px value (`.rec-value`), and actions in `.rec-actions`, a full-width `--surface-2` tray along the card's bottom edge.
- `Loading`, `ErrorState` and `Empty` from `components/States.tsx`. Every query view shows all three states.
- The toast comes from `useToast()`. The drawer (`.drawer`) is a `role="dialog"` that closes on Escape and moves focus to its Close button.

## Rules

- Focus: the global `:focus-visible` ring (2px `--focus`, offset 2). Never remove it without putting a replacement in its place.
- Motion: transform and opacity only, with the ease-out curve `cubic-bezier(0.23, 1, 0.32, 1)`. Buttons press to `scale(0.97)`; the drawer slides in (0.24s), the toast rises (0.2s), the backdrop fades, and the mobile sidebar slides. Hover changes are colour transitions of 0.12s. `prefers-reduced-motion` turns all motion off.
- Links: the underline is drawn in 35% of the link colour, offset 3px, and goes full colour on hover. Product links in tables show no underline until hovered.
- Numbers and dates go through `api/format.ts` (`Intl`).
- Copy: sentence case, specific button labels ("Upload and check", "Confirm reject"), and loading text ending in "…".
- Form inputs: a visible `.field` label or an `aria-label`; `name` and `autoComplete="off"` on non-auth text fields; placeholders end in "…".
- Check UI changes against the `web-design-guidelines` skill before shipping.
