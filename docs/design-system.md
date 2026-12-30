# CourseCue design system

## Working rules for agents

1. Look in [shared UI](../src/components/ui/) and the feature folder before
   creating a component. Reuse variants first, then style the caller through
   `className`. Leave shared primitives intact.
2. Use semantic tokens only. Never hardcode hex, RGB or literal palette
   utilities in components, SVGs or charts. Never change the palette without
   owner approval. Raise missing roles for review.
3. Read the [theme](../src/app/globals.css) before choosing a utility.
   For example, use `bg-primary text-primary-foreground` together. In D3,
   read the CSS variable when interpolation requires a resolved color.

## Color reference

Each name below is a CSS property with the leading `--` omitted. Tailwind
exposes the same suffix through `--color-*` except where noted. Values
describe the current root theme. The last column gives an example or the
declared role where a component has yet to adopt the token.

| Name | Value | Use |
| --- | --- | --- |
| `background` | `#FFFFFF` | Page canvas (root layout) |
| `foreground` | `#273540` | Body text and icons |
| `card` | `#FFFFFF` | Card surface |
| `card-foreground` | `#273540` | Card text |
| `popover` | `#FFFFFF` | Floating panel surface |
| `popover-foreground` | `#273540` | Floating panel text |
| `primary` | `#4B1610` | Default Button and link text |
| `primary-hover` | `#3B110C` | Login action hover |
| `primary-soft` | `#F4EBE9` | DashboardSidebar avatar background |
| `primary-foreground` | `#FFFFFF` | Default Button label |
| `info` | `#0069B5` | BehavioralInsightCard confidence and badge text |
| `info-hover` | `#004F89` | ProductiveWindowsChart peak hour |
| `info-soft` | `#E0EBF5` | BehavioralInsightCard badge background |
| `secondary` | `#F2F4F4` | Secondary Button surface |
| `secondary-foreground` | `#273540` | Secondary Button label |
| `surface-subtle` | `#F5F5F5` | PushNotificationButton hover |
| `muted` | `#E5E7EB` | Outline and ghost Button hover |
| `muted-foreground` | `#526575` | CardDescription and placeholder text |
| `accent` | `#F2F4F4` | Accent surface |
| `accent-foreground` | `#273540` | Text on accent surface |
| `destructive` | `#C8102E` | Invalid borders and destructive Button text |
| `danger-hover` | `#A00D25` | DashboardSidebar destructive action hover |
| `danger-soft` | `#FFF1F2` | Error surface |
| `warning` | `#805600` | Warning text |
| `warning-soft` | `#FFF4D6` | Warning surface |
| `success` | `#007D34` | High confidence in BehavioralInsightCard |
| `success-soft` | `#E8F5EC` | Success surface |
| `overlay` | `#273540` | DashboardSidebar backdrop |
| `border` | `#D7DADE` | Global border default and CardFooter divider |
| `input` | `#8D959F` | Input boundary |
| `ring` | `#0069B5` | Keyboard outline and focused control border |
| `chart-1` | `#1565A3` | ProductiveWindowsChart bars outside the peak |
| `chart-2` | `#007D34` | Series 2 |
| `chart-3` | `#C8102E` | Series 3 |
| `chart-4` | `#526575` | Series 4 |
| `chart-5` | `#F2F4F4` | Series 5 |
| `chart-empty` | `#F2F4F4` | Empty heatmap cells and chart tracks |
| `chart-low` | `#E0EBF5` | Low intensity fill |
| `chart-high` | `#1565A3` | WorkloadHeatmap upper endpoint |
| `chart-label-dark` | `#000000` | Dark label option in chartLabelColor |
| `sidebar` | `#4B1610` | Navigation rail |
| `sidebar-foreground` | `#E1D9CE` | Navigation text |
| `sidebar-muted` | `#E1D9CE` | Secondary navigation text |
| `sidebar-primary` | `#FFFFFF` | Current navigation item |
| `sidebar-primary-foreground` | `#4B1610` | Current item label |
| `sidebar-accent` | `#64271F` | Navigation hover surface |
| `sidebar-accent-foreground` | `#FFFFFF` | Text on navigation accent |
| `sidebar-border` | `#75433D` | Navigation dividers |
| `sidebar-ring` | `#FFFFFF` | Sidebar link and button focus |

`body` aliases `foreground` and `danger` aliases `destructive` in Tailwind.
The named chart helpers (empty, low, high and label-dark) are CSS variables
only. Use `chartLabelColor` from [chart contrast](../src/lib/chart-contrast.ts)
to choose between dark labels and primary foreground for a resolved fill.

## Type, space and shape

- **Type.** The root layout loads Lato at 400, 700 and 900. Both
  `--font-sans` and `--font-heading` start with `--font-lato`. The sans
  stack adds Lato Extended before the shared Helvetica Neue, Helvetica,
  Arial and sans-serif fallbacks. `--font-mono` uses ui-monospace,
  SFMono-Regular, Consolas and monospace.
- **Hierarchy.** CardTitle uses `font-heading text-base leading-snug font-medium`
  and drops to `text-sm` in small cards. Descriptions use `text-sm` with muted
  foreground. Reserve `text-xs` for short supporting labels.
- **Spacing.** Use the Tailwind scale. The theme has no custom spacing unit.
  Card sections use `px-4` with `gap-4 py-4` on the parent. Small cards use
  3 instead of 4. Default buttons and inputs use `px-2.5`.
- **Radius.** `--radius` is 0.5rem. The `--radius-*` scale sets sm to 0.25rem,
  md to 0.375rem and lg to the base. For xl, 2xl, 3xl and 4xl multiply the
  base by 1.4, 1.8, 2.2 and 2.6 respectively.
- **Depth.** No custom shadow scale exists. SettingsForm uses `shadow-sm`.
  Card uses `ring-1 ring-foreground/10` for separation.

## Component choices and states

### Buttons

Use [Button](../src/components/ui/button.tsx) for actions. Choose default
for the primary action, secondary or outline for alternatives, ghost for
low emphasis, destructive for removal and link for inline actions.
Give icon-only controls an accessible name. Use `asChild` with a link for navigation.

Default is `h-8 rounded-lg text-sm font-medium`. Outline and ghost hover
use muted, secondary uses secondary/80, destructive increases its background
from destructive/10 to destructive/20 and link adds an underline.
The default primary hover at primary/80 applies to anchors only.
Use native `disabled` during blocked actions and `aria-busy` while pending.
Disabled buttons suppress pointer events and use half opacity.

### Cards

Compose [Card](../src/components/ui/card.tsx) with CardHeader, CardTitle,
CardDescription, CardAction, CardContent and CardFooter as needed.
Keep the rounded-xl card and paired foreground. The footer adds a top
border and muted/50 background. Keep static cards visually stable on hover.
Place real links or buttons inside for actions and check for clipped focus
indicators because the container hides overflow.

### Inputs

Pair [Input](../src/components/ui/input.tsx) with a visible Label using
matching htmlFor and id. Keep the input border, transparent fill, rounded-lg
corners and muted placeholder. Text starts at base and becomes small at md.
Set `disabled` for unavailable fields. Input adds input/50 fill and half
opacity. For errors, set `aria-invalid="true"` to trigger the destructive
border and ring. Associate a visible correction with `aria-describedby`.

### Badges

Follow [BehavioralInsightCard](../src/components/insights/BehavioralInsightCard.tsx)
for an informational pill. Use `inline-flex items-center gap-1 rounded-full`,
`px-2.5 py-1 text-xs font-medium` and `bg-info-soft text-info border border-info/20`.
Write the status in words. Keep a passive badge out of the tab order.
Use a button for an interactive filter.

## Accessibility review

- Check rendered pairs after applying opacity, including hover and error.
  Target at least 4.5:1 for normal text, 3:1 for large text and 3:1 for
  meaningful control boundaries, graphics and focus indicators against
  adjacent colors. Check [theme contrast tests](../src/lib/__tests__/theme-contrast.test.ts)
  and inspect actual surfaces. Pair status color with text or an icon and label.
- Tab through each control. Base focus-visible uses a 2px ring-colored outline
  offset by 3px. Sidebar buttons and links use sidebar-ring. The current page
  uses ring inset by 3px. Button and Input replace the outline with a ring
  border and 3px ring at 50% opacity for the default state. Verify the indicator remains visible.
- Aim for 44 × 44 CSS pixels for touch actions. Check at least 24 × 24 CSS
  pixels or the applicable [WCAG spacing exception](https://www.w3.org/TR/WCAG22/#target-size-minimum).
  Check the clickable area separately from the icon. Preserve reduced motion.

## Gaps observed on main

- [Skeleton](../src/components/ui/skeleton.tsx) uses `bg-slate-700` directly.
- [Root layout](../src/app/layout.tsx) repeats the primary hex in viewport
  themeColor. [Error](../src/app/error.tsx) and [not found](../src/app/not-found.tsx)
  use `text-white` on primary actions. [SettingsForm](../src/components/settings/SettingsForm.tsx)
  uses `after:bg-white` for the switch thumb. These bypass semantic aliases.
- [Login](../src/app/(auth)/login/page.tsx) uses `h-11 rounded-sm` and
  primary-hover, while the default Button uses `h-8 rounded-lg` and has
  no native primary button hover fill. Even the large preset is only `h-9`.
- There is no shared Badge in the UI directory, no dedicated on-danger
  foreground token and no separate dark palette in globals.css despite
  dark variants in shared controls. These gaps remain open for owner review.
