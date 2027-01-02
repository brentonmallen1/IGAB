# IGAB design system

This is the one place that says what IGAB's interface looks like, and why.
The primitives in `frontend/src/components/ui` are the implementation;
Storybook (`npm run storybook` in `frontend/`) shows every one in every theme,
at phone, half-window and desktop widths.

The brand rules, *Steady. Clear. Trustworthy.*, the anti-references, and the
40-theme requirement live in [CLAUDE.md § Design Context](../CLAUDE.md#design-context).
This document turns them into components.

## Why this exists

An audit on 2026-12-05 counted what had grown up without a shared vocabulary:

| | Count |
|---|---|
| Raw `<button>`s | 830, in **133** class families |
| Ways a button reacts to hover | 4 (text colour, background, opacity, border) |
| Focus looks on text fields alone | 5 |
| Banner and notice styles | about 40, most a faint wash on the same surface as the content around them |
| Segmented-control styles | about 20, almost each used in one file |
| Badge and pill styles | about 66 |

Each one was reasonable on the day it was written. Together they made the app
feel unreliable, which in a money app reads as *the numbers* being unreliable.
The fix is the same one CLAUDE.md applies to logic:
**one implementation of each control**, chosen deliberately, and a ratchet
that stops a second one from growing back.

## How styling works

| Layer | Where | Rule |
|---|---|---|
| Tokens | `src/themes/base.css`, one file per palette | Every colour, size and radius is a CSS custom property. Themes set them; nothing else invents one. |
| Tailwind | `src/themes/tailwind.css` | Utilities bound to those tokens and nothing else: `bg-raised`, `text-fg-muted`, `p-md`, `rounded-sm`. The default palette is gone; `bg-red-500` does not exist. No preflight reset. |
| Primitives | `src/components/ui` | Button, IconButton, Fab, Field, Input, Textarea, Select, Checkbox, CheckboxField, RadioGroup, Switch, SegmentedControl, ToggleChip, SelectChip, ActionChip, DateChip, ChipRemove, Banner, Badge, PageHeader, Table, Meter, MediaSlot. Radix underneath for keyboard and ARIA; the look is ours. |
| House components | `src/components/common` | Dialog, BottomSheet, SideDrawer, Tooltip, Combobox, ContextMenu, Surface, Markdown. Kept as they are (see [Overlays](#overlays)). `Markdown` is the one renderer for text someone wrote in markdown (an AI answer, an item's notes); a caller that marks figures passes `figures`. |
| Legacy CSS | `*.css` beside each component | Stays until its area migrates, then is deleted in that PR. |

**Rules:**

1. **Use the primitive.** A raw `<button>`, `<input>`, `<select>` or
   `<textarea>` outside `components/ui` is counted per file, and the count only
   goes down (see [Adoption](#adoption)).
2. **`className` on a primitive is for placement**: margin, width, grid
   position. A different look is a new variant, added to the primitive, with a
   story.
3. **Only the scale.** No raw pixel values (`p-[13px]`) outside
   `components/ui`. A primitive may use one where its geometry needs it (the
   switch is 40px wide), with a comment saying so.
4. **Colour means something.** The accent, positive, warning, negative and
   info colours mark state. A box is not tinted to make it look nicer.
5. **One focus ring.** `base.css` draws `--focus-ring` on every
   focus-visible control. No primitive or page overrides it.
6. **Every control reaches 44px on a phone** (`--tap-min`). The primitives do
   this themselves; a page never adds its own floor.

## Tokens

### Colour roles

| Class | Token | Use |
|---|---|---|
| `bg-canvas` | `--surface-canvas` | The page |
| `bg-raised` | `--surface-raised` | Cards, sections |
| `bg-sunken` | `--surface-sunken` | Wells inside a card: table bodies, a segmented track |
| `bg-chrome` | `--surface-chrome` | Toolbars, filter bars, sticky headers, page header band |
| `bg-overlay` | `--surface-overlay` | Dialogs, sheets, popovers |
| `bg-hover` | `--bg-hover` | Hover on a quiet control or row |
| `text-fg` | `--text-primary` | Body text, figures, banner text |
| `text-fg-secondary` | `--text-secondary` | Labels, supporting text |
| `text-fg-muted` | `--text-muted` | Hints, placeholders, timestamps |
| `border-edge` / `border-edge-strong` | `--edge` / `--edge-strong` | Hairlines / control borders |
| `accent` | `--color-accent` | Anything you can press (its text, edge or a wash); solid fill for the primary and for whatever is on |
| `positive` | `--color-positive` | Funded, done, money in |
| `warning` | `--color-warning` | A decision is coming |
| `negative` | `--color-negative` | Wrong, short, overspent |
| `info` | `--color-info` | Worth knowing |

**One colour says "you can press this".** Secondary buttons, icon buttons,
plain filter chips and quiet row actions are drawn in the accent; the primary
and anything that is on (a chosen segment, a pressed toggle, a chip that is
on) are filled with it. Grey is for words, not controls. Status colours keep
their meanings and are never borrowed for this. The Default palette's accent
is violet, the one hue no status uses: its old blue was the info tone's
blue, and in Dark only a pale, washed-out blue passes contrast on the
blue-grey surfaces. Every other palette keeps its own accent.

**Three named exceptions, each asked for by the household.** No others:

- `Meter` fills with the accent. A grey bar on a grey track read as
  nothing, and the cool-off is the one progress the wishlist exists to show.
- `FactStrip` heading icons are in the accent, so the figures' titles stand
  apart from their values.
- `MediaSlot` with a `tintSeed` draws an empty picture in one of eight
  `--chart-N` tints over the sunken surface, picked by the item, not by any
  state. It replaces a repeated grey "no picture" icon that made every
  pictureless card look alike. The tints are token mixes, so every theme
  draws its own.

The sidebar stays dark in the light themes, so it reads `--sidebar-accent`
(the dark sibling's accent in those themes): a light page's accent there
failed AA in 19 of 20.

`src/themes/contrast.test.ts` holds every theme to WCAG AA for these pairs,
including tone text on the tinted wash Banner and Badge use (`TONE_TINT`,
imported from `components/ui/tones.ts`, so changing the wash changes the
test).

### Spacing

`2xs` 2px · `xs` 4px · `sm` 8px · `md` 16px · `lg` 24px · `xl` 32px. Nothing
between them. A control does not need a 6px or 12px pad because its height is
its own token:

| | Height |
|---|---|
| `h-control-sm` | 28px. Toolbars, table rows, dense lists |
| `h-control` | 32px. Everywhere else |
| `min-h-tap` | 44px. Every control on a phone (built in) |

Gaps: `gap-xs` inside a control (icon to label), `gap-sm` between controls,
`gap-md` between fields, `gap-lg` between sections.

### Type

| Class | Size | Use |
|---|---|---|
| `text-display` | 28px | A page's one headline figure (Ready to Assign, an account balance) |
| `text-xl` | 22px | Page title |
| `text-lg` | 18px | Section title, dialog title |
| `text-base` | 14px | Body |
| `text-sm` | 13px | Controls, table text, banner text |
| `text-xs` | 11px | Hints, meta, badges |
| `text-2xs` | 10px | Upper-case labels only |

Weights: `font-medium` for controls and labels, `font-semibold` for titles,
`font-bold` only for a display figure. Fields never set a text size: `base.css`
sizes them and lifts them to 16px on touch screens, where iOS zooms into
anything smaller.

### Widths

One breakpoint, the one `useIsMobile()` uses: `phone:` is 768px and below,
`desktop:` is above. `touch:` is `(hover: none)`, the same test `useIsTouch()`
makes.

A component that must fit the space it is **given** rather than the window
(a header in a half-width window, a card in a column) uses a container query:
`@container` on the parent, then `@sm:` (480px), `@md:` (640px) or `@lg:`
(900px) on the children.

## Components

### Buttons

| Variant | For | Example |
|---|---|---|
| `primary` | The one action the view or dialog exists for. **At most one** visible at a time. | Assign, Save, Move money |
| `secondary` (default) | Every other labelled action: accent text on the accent's tinted box, filled on hover | Cancel, Export, Add account |
| `danger` | Deletes, or cannot be taken back | Delete payee, Remove connection |
| `ghost` | Quiet actions inside dense UI: accent text, no box | Row actions, card header tools, "Add category" |
| `remove` | The ✕ or bin that takes one item out of a list: grey, red on hover | A calculator's row, a split line, a chat |
| `link` | An action inside a sentence, and a name in a table that opens something | "See all transactions" |
| `figure` | An amount in a table that opens the transactions behind it: body color, dotted underline. In a report use `DrillFigure`, which also names it for a screen reader | A month in Spending Trends |
| `bar` / `barPrimary` | On a solid accent bar (the selection bar, the reconcile bar); `barPrimary` for the bar's one finishing action | Archive, Create adjustment / Finish reconciling |
| `media` | On a photo: a dark scrim and white in every theme, because the ground is the picture, not the theme | The receipt viewer's tools, a thumbnail's delete |

- **Labels are verbs** that say what happens: "Move money", not "OK". A
  destructive confirm repeats the verb: "Delete", not "Yes".
- **Order:** in a dialog footer, Cancel then the action, with the action
  rightmost. In a toolbar, the most-used action leftmost.
- **Hover changes the background, never opacity.** Fading a primary button
  drops its label under AA in the lighter palettes, at the moment someone is
  about to press it.
- **Busy, not disabled.** While saving, `busy` shows a spinner and ignores
  presses, but the button keeps its label and its focus. Disable a button only
  when it can't apply here, and say why in its tooltip or beside it.
- Sizes: `md` by default, `sm` in toolbars and dense rows.
- Corners: `rounded-control` (6px), shared with fields and segmented
  options, so a search box and the button beside it match.
- A link that looks like a button: `<Button asChild><Link …/></Button>`.
- **Disabled looks disabled.** `settings-btn` had no disabled style, so a
  button that did nothing (Add user on an empty form) looked ready to press.
- A file picker is a Button that calls the hidden input's `click()`, never a
  `<label>` dressed as one: a label takes no focus, so the keyboard could not
  reach it.
- Tests ask for the role, not the classes: every Button and IconButton
  carries `data-variant`.

- **A toggle** carries `aria-pressed`; when on it is filled with the accent,
  as everything that is on is. Its name stays put ("Show split
  lines"); a tooltip may say what a click will do.

**IconButton** is a button that is only an icon. `label` is required: it is
the accessible name and the hover tooltip. If a reader would hesitate over
the icon, use a Button with words.

**Fab** is the phone bar's round, raised +: the filled primary, 48px. One per
screen at most, for the thing the screen exists for.

### Fields

`<Field label hint error>` wraps exactly one control and wires the label,
hint and error to it. Never write `id`, `htmlFor` or `aria-describedby` by
hand.

- **Stacked** (default) for forms and dialogs. **Inline** (`inline`) for a
  switch, a checkbox or a short select in a settings row. A text field is
  never inline.
- **`inline="desktop"`** is a settings row: label and hint on the left, the
  control on the right on a desktop, stacked at full width on a phone (a
  180px select beside a paragraph squeezes the words to a few letters a
  line). Settings rows use it with `className="settings-field"` for the row's
  padding and ruling, and give a Select `settings-control` for its width.
- An on/off setting is `SettingsToggle`, not a Field: the whole row is the
  tap target, and the description is not part of the switch's name.
- An **error** replaces the hint, turns the border negative, is announced,
  and says what to do: "Enter an amount, like 12.50", never "Invalid".
- A **hint** is one line, and only when the label is not enough.
- `Input`, `Select` and `Textarea` share one look, and the same height as a
  Button of the same size, so a toolbar lines up.
- `Input size="lg"` is the **headline** field: the one name a form is about
  (an item's name in the wishlist's add form), at the tap height in a larger,
  semibold type. One per form, first in it.
- `Input look="bare"` draws no box of its own, for a text box inside a row
  that is already the field (a phone sheet's "Memo  Optional note…" row).
  The row owns the edge and the height.
- `action` puts a small button beside the label ("what do these mean?")
  without making it part of the control's name.
- A house control that renders its own `<input>` reads `useField()`:
  `AmountInput` inside a Field takes its id, its description and the field
  look (`inputLook`); outside one, its look is the caller's.
- The house pickers do the same: `Combobox`, `CategoryCombobox` and
  `PickerField` inside a Field are named by its label and drawn as its box;
  outside one (a register cell) they keep the caller's look.
- `group` is for a label over **several** controls: a − 2 + stepper, a
  From / To pair of pickers. The label names the group (`role="group"`),
  because a `<label>` would only have named the first control.
- `hideLabel` keeps the label for a screen reader only: a row of controls
  under a heading that already says what they are (a split's lines).
- **`LockedValue`** is a value that cannot change here (a reconciled row's
  Cleared state, an account a bank-fed row cannot leave): the field box,
  sunken, with a lock. The Field's hint says why.
- **`SearchInput`** is a search box: the field look, a magnifier, and a
  clear button while it holds text. It needs an `aria-label` unless a Field
  names it; a placeholder is not a name.
- In a dialog, `.dialog-form__field` is only for a **group** under one
  caption (a mode switch and the box it reveals). Its caption is drawn like a
  Field's label; it sets no font size, because Inputs inherit theirs.

**Select or Combobox.** `Select` is a native `<select>`: up to about fifteen
options, no search. On the installed iPhone app the native picker is the one
a thumb already knows. Longer or grouped lists (accounts, categories, payees)
use the house `Combobox`.

### Choosing one or several

| | When |
|---|---|
| `CheckboxField` | One yes/no in a form saved with a button: the box, its sentence, an optional hint under the words. The box sits on the sentence's first line. |
| `Checkbox` | A bare box inside a row that has its own layout: picking several from a list with a balance or a count beside each name. Its row's `<label>` names it. |
| `RadioGroup` | One of a few where each option needs a sentence: "Everything" or "Structure only". A visible question as its label; `detail` shows what the chosen option needs next (a picker). |
| `Switch` | A setting that takes effect **immediately**. If nothing happens until Save, it is a Checkbox. |
| `SegmentedControl` | One of 2 to 5 views or modes, all visible: chart period, list or board. The chosen one is filled with the accent. Never empty. `fill` for two sentence-long modes across a dialog. An option that can't be chosen right now is `disabled` with a `title` saying why. A long row (the reports' date presets) scrolls sideways; it never breaks onto a second line inside its track. |

**Filter chips** narrow what a list shows, in a filter bar:

| | When |
|---|---|
| `ToggleChip` | One filter, on or off: "Overspent 8". `tone` says what it is about; on, it fills with that tone's wash. A plain (neutral) chip is accent at rest and filled solid when on. |
| `SelectChip` | One of a list behind a native select: "More filters", the views picker. `fill` for full width in a sheet. `disabled` dims a filter the current mode ignores, with a `title` saying so; it stays drawn so a choice made in another mode doesn't look cleared. |
| `ActionChip` | A figure you press to open what it counts: the budget header's "$120 overspent" (opens Cover) and "overspent last month" (opens the list), the phone account header's notice count. The chip face, never pressed or on. A toned chip (`negative`, `warning`, `info`) sits on that tone's wash, because the figure is a state; neutral is grey, for a figure that is settled. |
| `DateChip` | Any other day, beside ToggleChips for the common ones (Today, Yesterday). The native date input covers the face, invisible, so a tap opens the phone's own picker. |

**`ChipRemove`** is the ✕ inside a chip that takes it away (a tag, a search
filter, a picker's clear). It draws in the chip's own colour, so it belongs
to whatever chip it sits in, and on a phone its hit area reaches the tap
floor without making the chip taller.

Both are bordered, `h-control-sm`, with the button's corners, so a row of
them reads as controls. The budget's statuses and More filters were coloured
words with no edge, which read as figures and a label.

**Tabs** swap the panel under them: the selected tab in accent text on the
accent's wash, underlined; the rest secondary text. Arrow keys move, Enter or Space opens, and
only the selected tab is in the Tab order. `inactive` shows a tab that can't
be used right now; pressing it still calls `onValueChange` so its owner can
say why (the editor's Describe and From receipt, once an entry is started).
The editor's entry methods are the first; AI Activity and the Assign menu
drew the same underline by hand, and Reports drew filled pills. Reports and
AI Activity use it now; the Guide's tabs move with the Guide.

**PanelTabs** is Tabs with the selected panel under them, for a dialog's
side panel: one group of settings at a time instead of every group stacked.
The wishlist item (Envelope, Price watch, Notes) and its form (Details,
Wait, Price watch) use it. Controlled, so a form can open the tab its error
is on.
`flush` is for a side panel that scrolls and whose sections pad themselves,
such as the budget's category panel (Plan, Notes, History): the panel is as
tall as the open tab, where a dialog holds at its tallest.

### Banners

A Banner is a notice about this page or section: something to know or to act
on. It is a box tinted from its tone, with a border and icon in that tone, so
it reads as a notice on any surface. The text stays body colour; secondary
grey falls under AA on the warmer washes in some palettes.

| Tone | Means | Example |
|---|---|---|
| `neutral` | A fact; nothing to do | "Read-only: this month was imported." |
| `info` | Worth knowing; may offer an action | "5 transactions to review · Review" |
| `accent` | The one thing on this view to act on | "$420 ready to assign" |
| `positive` | Done | "Reconciled." |
| `warning` | A decision is needed | "3 possible duplicates · Review" |
| `negative` | Something is wrong | "Sync failed. Harborstone asked to reconnect." |

- **Placement:** under the page header and above the content it is about, or
  at the top of the section it concerns. Never more than two stacked; past
  that, summarise ("3 accounts need attention") and link.
- **Title** is the news in a few words; the body is one or two sentences; at
  most two action buttons, `size="sm"`. A third way out that only puts the
  notice away ("It's a different thing") is a `link` Button after them.
- **`solid`** fills the box with the tone instead of tinting it, for work that
  is waiting on the person: the account page's duplicates and to-review bars.
  The tint blended into the page there and was read past. Duplicates come
  first, because merging one can settle a row still waiting for review. Keep
  the tint for everything else; if every notice is solid, none stands out.
- **An answer for everything at once** ("Keep all 12 separate") goes in a
  `MoreMenu` ("…"), away from the answers for the one in front of the person,
  so it takes a second click.
- **Dismissible** only if it stays true afterwards (a tip), never for a
  problem that still exists.
- `live` when it appears because of something the person just did, so a
  screen reader announces it. Not for a banner present on load.
- **Actions** sit at the end of the line while the words have room and wrap
  under them when they don't; they are `size="sm"` secondary Buttons.
- **Several things to check** are one Banner with a title and a list, not a
  stack of boxes (the duplicate review's checks).
- **Not a Banner:** an error in a form field (Field's `error`), a result that
  goes away by itself (a toast), or a figure's state (colour on the figure).
- **Still legacy:** the app-wide strips (offline, card due) and the
  credit-card callout move with their areas. The AI review banner is a
  Banner (accent; warning when a read failed a check; negative when the read
  failed). Hygiene findings stay quiet raised cards, not Banners: they are
  explanations with lists, and a page can carry several.

### Badges

A short, non-pressable label on a thing: its status ("Reconciled",
"Bank-pending") or its kind ("Essential", "Loan"). The tone colour on a 12%
wash of itself. A count in a corner stays `count-badge` (base.css). A chip
you can press is a ToggleChip, a Button or a SegmentedControl option.

`Badge solid` is the one for a badge over a picture (`MediaSlot badge`): the
tone filled, inverse text on it (`TONE_SOLID`), and a raised fill with an
edge for `neutral`. A wash is see-through, so on a light photo it was all
but gone; a solid badge reads the same on any picture. `contrast.test.ts`
holds inverse text on each solid tone to AA in every theme. Storybook "Badges
on pictures" shows it on a light, a dark and a busy photo.

### Cards, tables and meters

Built for the wishlist, the first area rebuilt with no stylesheet of its own;
each is in Storybook under "Cards, tables and meters".

| | For |
|---|---|
| `Surface pressable` | A card the whole of which opens something (a link stretched over it). Its edge firms up under the pointer, the one hover a card has. |
| `Surface edge="accent"` | A card the person marked (a priority): the accent edge all round, drawn inside so it takes no room. |
| `edge-mark` | The same mark at the start of a row: a 3px accent bar inside it. A utility in `tailwind.css`, so a table row (`TableRow marked`) and a list row are one edge. |
| `Table` | A table read across: a raised section, the header in muted small type, rows ruled by a hairline, scrolling sideways inside the section when it is wider than its room. `TableCell quiet` for supporting text, `align="end"` for figures, `clip` for a sentence in a column of short facts (one line, the whole text in its title). `TableCell sub` is a second, smaller line (the group a category is in), `negative` an amount below zero, `nowrap` a date or month. `TableRow total` adds up the rows above it. A column that sorts spreads `sortableProps` (`useSortableColumns`) on its `TableHeaderCell`, which draws the arrow. Every report table is this one; only the Plan vs Spent and Seasonality grids draw their own (`reportConventions.test.ts`). `TableGroupRow` heads a group inside the one table, on the sunken band, so a grouped list keeps its columns lined up all the way down instead of becoming a table per group. |
| `Meter` | How far along something is (a cool-off): a thin grey bar, a native `<progress>`. Grey because how far a wait has run is a fact, not a state. |
| `Facts` | A few facts, each a label and its value (a `<dl>`): `across` puts them side by side, label over value (a cool-off's added, length and end); `list` puts one to a line, label at the start and figure at the end (an envelope's balance under its picker). No box or edge: a fact is read, not chosen, and a bordered balance under a picker read as a second picker. Use it instead of a sentence strung together with "·" when the reader is looking for one of the facts in it. |
| `MediaSlot` | Where a thing's picture goes: `card` (a 5:2 band on top of a card), `row` (a phone list, the tap floor's size), `thumb` (a table row), `picture` (a dialog's own picture of the thing, 128px square, beside its name). Without a picture, a sunken well with a picture icon, the same in every theme. `badge` pins a `Badge solid` to its top corner, over the picture. |

- **A mark is never colour alone.** A marked card or row also says so in
  words: a "Priority" badge on a card (solid, over its picture), hidden text
  in a row.
- `contrast.test.ts` holds the Meter's fill on its track and the accent edge
  on a raised card to the 3:1 non-text bar in every theme.

## Page anatomy

```
┌─ PageHeader (bg-chrome band, hairline under it) ───────────────┐
│ ← Back                                                         │
│ Title (text-xl, semibold)   meta              [actions →]      │
│ subtitle (text-sm, fg-muted)                                   │
│ body: the page at a glance (an account's balance equation)     │
└────────────────────────────────────────────────────────────────┘
  Banner(s)                                          gap-md
  Section (Surface raised)                            gap-lg
  Section …
```

- **PageHeader owns the band**, edge to edge. A page returns its
  `<PageHeader>` first and its padded body after it, never the header inside
  the body's padding:

  ```tsx
  return (
    <>
      <PageHeader title="Payees" actions={…} />
      <div className="payees-page">…</div>
    </>
  )
  ```

  Pages used to paint the band themselves, or not: Payees had one, Accounts
  didn't, and All transactions sat against the app bar with its title cut
  off. `className` on PageHeader is placement only (Payees pins it with
  `position: sticky`).
- **The title stands out:** `text-xl` semibold in the band, so the page's
  name is the first thing read. The one headline figure of a page is
  `text-display` (Ready to Assign) or `text-xl` bold (an account's working
  balance), never smaller than the title.
- **`meta`** follows the title on its row: a count, status badges, a fold
  control. **`body`** (children) is under the title row inside the band:
  what the page is about at a glance. Notices are not body: they are Banners
  under the header.
- **Actions** are Buttons, `md`, at most one `primary` (the page's main
  action). An icon-only tool is an `IconButton variant="secondary"` beside
  them, so it reads as a button and not as decoration.
- **It fits the space it is given.** The band is a container. At 640px of
  its own width or more, the actions end the title row. Below that (a
  half-width window beside the sidebar) they take the last row, after the
  body, so the figures stay with the name; the title truncates with the full
  name on hover. The account header broke at half width because its balance
  row could neither wrap nor shrink; a window media query cannot see that the
  sidebar took half the room.
- On a phone the title and back chevron move into the app bar; the band
  keeps only meta, subtitle, actions and body, and is not drawn when there
  are none.
- **Not on PageHeader, deliberately:**
  - **Budget.** Its name is the month, in the app bar, and Ready to Assign
    is the page's headline figure, not a header. The Ready to Assign card
    wraps instead of overflowing.
  - **Reports, Guide, Settings, Wishlist, Import, System, Budget selector**
    draw their own headers today (Reports and Guide a tab bar). Each moves
    to PageHeader when its area migrates.

## Overlays

Dialog, BottomSheet, SideDrawer, Tooltip, ContextMenu and Combobox stay as
they are. They already share one geometry (`useAnchoredPosition`, which
measures the *visual* viewport so a raised keyboard is respected) and one
exit contract (close button, backdrop tap, gesture, a history entry so the
iPhone app's edge swipe closes them), pinned by `overlayContract.test.tsx`.
Radix's Popover, Menu and Dialog would bring a second positioning engine and
a second dismissal model. CLAUDE.md forbids a second implementation, so Radix
is used only where nothing floats: checkboxes, switches, toggle groups and
`Slot`.

A `Menu` primitive comes with the first migration that needs one, built on
`ContextMenu`.

### Dialog size and layout

A dialog is as wide as its content needs, never the narrowest width that
technically fits. A form squeezed into 520px became one tall column that
scrolled on a screen with room to spare, and nothing showed that it scrolled.

`<Dialog width>` is required. The sizes are `--dialog-w-*` in `base.css`, and
panels that still build their own overlay use the same variables. A narrow
window caps every one of them at `--dialog-max-w` (the window less a
`--spacing-lg` gutter each side): a hand-built panel writes
`width: min(var(--dialog-w-*), var(--dialog-max-w))`, never a gutter of its own.

| Size | Width | For |
|---|---|---|
| `sm` | 440px | A confirmation, or one choice |
| `md` | 560px | Prose, or a short form of up to about four fields in one group |
| `lg` | 75% of the window, 640–1040px | A form with two or more groups, or a list read across |
| `xl` | 75% of the window, 720–1400px | A table read across many columns |

**A form with groups** uses `DialogColumns`, with each group in a
`DialogSection`:

- The **main column** holds what the person writes or reads: the name, the
  amount, the note, the preview.
- The **sunken side panel** holds settings and secondary groups: who, when,
  how often, options.
- The columns sit side by side once the dialog is 720px wide. Below that, and
  on a phone, they stack with the main column first. This is a container query
  on the panel, so a `lg` dialog in a narrow window stacks too.

**A dialog about one thing** (an item opened from a list) says what it is in
its header: `eyebrow` above the title for where it comes from (an item's
vendor), `description` under it for one line of facts (its link, or what an
ending would record), and `headerActions` at the end of the header for the few
controls that change the thing as a whole (whose, priority, Edit). On a
phone the sheet has no header row, so the same three open the panel instead.

**Hierarchy inside a dialog**, from loudest to quietest:

1. The title (`text-lg`, semibold).
2. Section headings (`text-base`, semibold, body colour). Each can have one
   muted line saying what the group decides.
3. Values in the fields (body colour).
4. Field labels (`text-sm`, medium, secondary colour).
5. Help text (`text-xs`, muted).

A group that is optional, and off for most people, folds to a one-line
summary with a button that opens it ("Price watch · Off · Set up").

**Scrolling shows.** When the body has more below, its lower edge fades into
the footer. Once it has scrolled, a hairline appears under the header.
`useScrollEdges` sets both. Don't add a scroll box inside a dialog: the body
is the one scroller.

## Adoption

`src/components/ui/rawControls.test.ts` counts raw controls in every file
outside `components/ui` against `rawControls.baseline.json` (1,159 in 277
files at the start). A file may go down, never up, and a new file starts at
zero. When a migration lowers a count, write the new baseline with
`UPDATE_RAW_CONTROLS=1 npx vitest run src/components/ui/rawControls`; until
then the test fails, so freed slack can't be spent again.

A control that stays raw on purpose says why in the code:
`data-raw-control="<reason>"` on its tag, the reason from a closed list in
`rawControls.test.ts`. The counter skips it, so the count is only what is
left to migrate. The reasons:

| Reason | For |
|---|---|
| `option` | an option in a list, menu or picker (a Combobox row, a menu item) |
| `row` | a row, tile or name that opens what it shows: the content, not a control beside it |
| `mark` | a mark inside a dense grid row, smaller than a control (a status glyph, the cleared circle) |
| `sort` | a sortable column header |
| `chart` | a part of a chart or graph: a legend entry, a bar, a map node |
| `in-place` | text edited where it sits (an inline rename, the chat composer) |
| `field-look` | a button drawn as a field that opens a picker (PickerField, the app bar search) |

A new kind of exception is a design decision: it is added to that list and
this table, not marked in passing.

Tailwind scans only `components/ui` and the folders listed in `tailwind.css`.
A page joins that list in the PR that migrates it, so an old class such as
`.hidden` can never pick up a utility by accident.

**Migration order**, reported problems first:

1. Banners: every notice family moves to `Banner`.
2. Page headers: `PageHeader` gets the band and the container query; the
   ten pages on it move it out of their padding; the account register
   adopts it; the Ready to Assign card and the app bar's search stop
   overflowing a half-width window. **Done.**
3. Buttons and filters: `dialog-btn` and `settings-btn` (about 170
   buttons in 56 files) onto Button; the budget's status filters and More
   filters onto ToggleChip and SelectChip; Sign out on the budgets page.
   **Done.** The rest of the raw buttons (about 630, in some 130 smaller
   styles) move with their areas below. Buttons that disable themselves
   with a "Saving…" label while they work moved to `busy` in step 9.
4. Settings: SettingsToggle onto `Switch`, settings inputs onto `Field`.
   **Done.** Every settings select and number box is in a Field, so each
   has a label a screen reader finds; the add-user and change-password
   forms have visible labels instead of placeholders. Fields inside dialogs
   move with a forms pass.
5. Dialog forms: every `dialog-form` field onto Field, CheckboxField,
   RadioGroup and SegmentedControl; DialogForm.css keeps layout only.
   **Done.** Left on purpose: the payee merge's "Keep this name" list and the
   view editor's in-place rename (pickers, not form fields), and the Guide's
   planning tools (step 7).
6. Register: the transaction editor, the toolbar and the reconcile bar
   first. **Done:** every editor field in a Field (its labels now name their
   controls), the transfer switch a CheckboxField (nothing happens until
   Save), the partner question a RadioGroup, the notes and the AI review
   banner Banners, the entry methods `Tabs`; the search box `SearchInput`;
   the selection bar and the reconcile bar on the `bar` variants; hygiene,
   the phone header and Tools sheet on Button, IconButton and Switch. Left
   raw on purpose: the payee dropdown's and search syntax's options (list
   options, like a Combobox's), the merge preview's value picks, a filter
   chip's ✕, a hygiene row's name (a name that navigates). Then the grid
   and the phone sheets. **Done:** the row and select-all boxes are the
   shared `Checkbox` (each row's named after its payee), the inline split
   editor's lines are Fields like the editor's split, the duplicate pair's
   actions, the quick-add's and split sheet's buttons are Buttons, Spent /
   Received a `SegmentedControl`, and a failed receipt upload a warning
   Banner. Left raw on purpose: the grid's 16px marks (status glyphs, the
   cleared circle, ⋯, Select linked), because a 28px button would make
   every row taller; the sort headers; rows that open something (a split
   line, the split summary, the quick-add's Payee, Category and Account
   rows, a folded split line); the quick-add's date chips (Other is the
   phone's own date picker under a chip); the Split action at the foot of
   the category list; hidden file pickers. The quick-add rows, the split
   sheet's rows and the account sheets are one phone pattern (label,
   value, chevron) that could become one shared list row.
7. Reports, Guide, AI activity. Reports and AI Activity first. **Done:**
   the report tabs and AI Activity's views are `Tabs`; every one-of-a-few
   switch (date presets, Bars / Lines, Table / Treemap, horizons, Group by,
   the runway's modes) a `SegmentedControl`; the View and Saved filter
   pickers `SelectChip`s and Liabilities' filters `ToggleChip`s; on/off
   report options pressed Buttons or Checkboxes; the star one
   `ReportStarButton` for desktop and phone (they had drifted to two
   colours); AI Activity's row actions IconButtons, its working buttons
   `busy`, its searches `SearchInput`, removing for good the danger
   variant. Left raw on purpose: chart legends, bars and table rows that
   drill in; the multi-select pickers (a searchable list, not one
   control); rows and tiles that open something (a scan's thumbnail, a
   chat row, a model call's heading, the switcher's chats); the chat
   composer's auto-growing box; an empty chat's example questions. Then
   the Guide. **Done:** its section tabs, the tools' picker, the category
   planner's plans and the card walkthrough's months are `Tabs`; the
   roadmap's Journey / Browse / Map, the money explorer's two modes and
   the savings example's switch `SegmentedControl`s; the glossary's search
   a `SearchInput` and its topics and the card intents `ToggleChip`s;
   every calculator field a Field (the tools' `.tool` field paint is
   gone); the Guide's text links `Button variant="link"`. Left raw on
   purpose: the map's boxes and their fold marks (graph nodes at fixed
   positions), the roadmap's position dots, stage headers and rows that
   fold open, the answer tiles of a decision, the glossary's term chips
   (they open a definition, they don't filter), the paycheck column's
   name (a heading edited in place), the emergency fund's range slider.
   The wishlist used `.guide-link-button`, `.guide-viewswitch`,
   `.guide-icon-button`, `.guide-checkup__run` and `.tool__field`; they
   went with its rebuild.

8. Colour pass. **Done.** The owner's read after step 7: the migrated
   screens lost the colour that said "you can press this", so what is
   clickable was harder to see. Of three options shown on real screens
   (accent for chosen things only; plus actions; filled) the owner picked
   filled, then found the Default blue too easy to lose, and picked violet
   from four accents. The look lives in `components/ui` (buttonVariants,
   chipStyles, Tabs, SegmentedControl), plus the `remove` variant for the
   delete-one-item ✕. Three hand-made controls the shots exposed moved on:
   the budget's row-density switch (two drifted copies, desktop and the
   phone Tools sheet), Months and the history clock in the budget header,
   and Enter / Skip on scheduled rows (which now span the row's two lines,
   so an upcoming row is shorter, not taller). The light themes' sidebar
   accent was fixed and is tested. Still hand-made: Assign and the two
   overspent pills in the budget header, and the app bar's icons.
9. The last hand-made controls on the budget page. **Done.** Assign is the
   primary Button. The two overspent pills are `ActionChip`s: red for now,
   grey for last month, which is settled. The phone's Tools button and the
   move history's close are IconButtons. The top bar's month arrows, today,
   undo, redo, assistant, privacy, light/dark and theme are IconButtons, so
   they are drawn in the accent, and a toggle that is on (privacy, the
   assistant) is filled. 46 Buttons that swapped their label for
   "Saving…" and disabled themselves are `busy` now. Left raw on purpose:
   the top bar's search box (a field, not a button) and the theme list's
   options. Fifteen working labels remain on hand-made buttons in areas
   never migrated (Payees, sign-in, the budget picker, import, SimpleFIN
   setup, the integrity check, the Assign and Move Money popovers, the
   liability page, account types); they move with those areas.

10. Everything else. **Done.** The inside of the budget page (the grid's
   select boxes, the category inspector and its target form, the card band,
   the Assign and Move Money popovers, the multi-month and peek views, the
   filter strip and the views and filters dialogs), the app shell (the
   sidebar's actions, the phone's More sheet, toasts, the offline strip),
   the standalone pages (budget picker, sign-in, CSV import, Activity,
   accounts and assets, liabilities), the remaining settings (AI tabs,
   assistant voice, tags, users, integrity, sync schedule), Payees and the
   payee merge, import review, and the overlays' own close buttons. Every
   control left raw on purpose is marked with its reason, so the baseline
   only counts what is left: 73, of which 55 are the wishlist's.

   The sidebar's icon buttons draw in `--sidebar-accent`: `Sidebar.css`
   sets `--color-accent` to it on the logo and the section actions only
   (contrast.test holds it on the sidebar and on its 12% wash). Not the
   whole sidebar, because AI Activity's count badge draws inverse text on
   the accent, which fails on the light themes' lighter sidebar accent.

   That left 18 raw and unmarked, each waiting on a primitive that did not
   exist yet. Step 11 built them.

11. The missing primitives. **Done.** Outside the wishlist, no control is
   raw and unmarked; the baseline is the wishlist's 55.
   - `IconButton variant="media"`: buttons on a photo (the receipt viewer,
     a thumbnail's delete). A fixed dark scrim and white, because the
     ground is the picture, not the theme.
   - `ChipRemove`: the ✕ inside a chip (tags, search filters, the report
     pickers' clear), in the chip's own colour, reaching the tap floor on a
     phone without growing the chip.
   - `DateChip`: any other day, beside `ToggleChip`s for the common ones
     (quick add's Today / Yesterday / Other).
   - `Fab`: the phone bar's round, raised +.
   - `ActionChip` `warning` and `info` tones: the phone account header's
     notice count.
   - `Input look="bare"`: a text box inside a row that is already the field
     (the quick-add and split-line memos).
   - Activity's "Revert to here" line is a `remove` Button.

The wishlist was not migrated control by control. It is being rebuilt as a
whole (what it does as well as how it looks); its old UI and its 55 raw
controls are gone, so the baseline is empty. The new `components/wishlist/`
and `pages/WishlistPage/` are held to primitives only, with no CSS of their
own, by `wishlistStyling.test.ts`. So is the Wishlist report, which lives in
its own folder for that reason (`components/reports/wishlist/`, scanned by
Tailwind): the report chrome around it (`ReportHeader`, `MetricCard`,
`ReportExportButton`) is the shared one, and the report's own parts are
primitives, with the chart's colours as CSS variables.

Each migration PR deletes the CSS it replaces, lowers the baseline, and
updates the tests that read those class names (89 test files do today).

## Decisions to approve

These change how existing screens look once their area migrates. Each is the
recommendation; any can be reversed before the first page moves.

1. **Hover by background on every button.** Primary hover is
   `--color-accent-hover`. Ends opacity fading.
2. **One focus ring everywhere.** Dialog fields lose their softer glow and
   take the same ring as buttons.
3. **32px controls.** Fields grow about 3px (from about 29px) to match
   buttons, so a row of a field and a button lines up.
4. **Banner look.** A 12% tint with a 40% border in the tone colour, a tone
   icon, and body-colour text, as in Storybook "Banner and Badge".
5. **Page title at 22px in a chrome band**, up from 18px with no band.
6. **Native select** for short lists; Combobox for long ones.
7. **Secondary buttons use the strong edge with primary text** (from
   `settings-btn`), not `dialog-btn`'s fainter grey border and grey label.
8. **Field labels in the secondary text colour**, one step under the values
   they label and under section headings. A form whose labels and values
   were the same colour read as a dozen equal lines.
9. **Dialogs sized by content, up to 75% of the window**, with grouped
   forms in two columns (see [Dialog size and layout](#dialog-size-and-layout)).
