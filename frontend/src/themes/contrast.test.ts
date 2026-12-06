import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
// Shared with overlayBounds.test.ts — one CSS reader, not two. The
// prefers-contrast layer is an at-rule, which topLevelRules skips: those
// overrides are conditional, so folding them into the base token maps would
// test a state the default render never reaches.
import { stripComments, topLevelRules } from '../test-utils/cssRules'
import { TONE_TINT } from '../components/ui/tones'

/**
 * Every theme ships its own palette, and a palette that looks right can still
 * be unreadable — the 2026-08 audit found 41% of text pairings below WCAG AA
 * across the 40 variants, with one as low as 1.17:1. Hand-tuning fixed that
 * once; this test is what keeps it fixed when the 41st theme lands.
 *
 * Small print matters here: the UI renders most secondary text at 10-13px, so
 * the large-text exemption (>=18.66px bold / >=24px regular) never applies and
 * every pairing below owes the full 4.5:1.
 */

const THEMES_DIR = dirname(fileURLToPath(import.meta.url))
/** `src/`, for reading a rule out of a component stylesheet. */
const SRC_DIR = join(THEMES_DIR, '..')

const AA_TEXT = 4.5
const AA_NON_TEXT = 3.0 // WCAG 1.4.11, for a border that is the only cue a control exists
/** Degrees of hue between the attention dot's warning and info discs. Every
 *  shipped pair clears 110°; 90° is a quarter turn, plainly two colours. */
const DOT_HUE_GAP = 90

/** Kept in step with the caps applied in component CSS. */
const BADGE_TINT = 12
const CHIP_TINT = 18
/** Sidebar.css: the account balance chip, resting / hovered / negative. */
const BALANCE_CHIP_TINT = 8
const BALANCE_CHIP_HOVER_TINT = 14
const NEGATIVE_CHIP_TINT = 24

/**
 * The Done button's fill, read out of Wishlist.css rather than retyped here.
 *
 * It is a `color-mix` written in a component stylesheet, not a theme token,
 * so the loader above never sees it — and a number copied into this file
 * would be the second implementation of a constant, free to drift from the
 * rule it claims to measure. Reading it means changing the wash changes what
 * is checked.
 */
function washPercent(file: string, selector: string): number {
  const src = stripComments(readFileSync(join(SRC_DIR, file), 'utf8'))
  const rule = topLevelRules(src).find(([sel]) => sel.split(',').some((s) => s.trim() === selector))
  // `[\s\S]`, not `[^)]`: the inner `var(--color-positive)` closes a paren
  // before the percentage ever appears.
  const pct = rule?.[1].match(/color-mix\([\s\S]*?(\d+(?:\.\d+)?)%/)
  if (!pct) throw new Error(`${file} ${selector}: no color-mix percentage to read`)
  return Number(pct[1])
}

const WISH_DONE_TINT = washPercent('components/guide/wishlist/Wishlist.css', '.wish__done')
/** The credit-card list's ground: a wash of the accent over the chrome band. */
const CARDS_BODY_TINT = washPercent(
  'components/budget/CreditCardsSection/CreditCardsSection.css',
  '.credit-cards__body'
)
/** The sidebar's page-you-are-on chip: a wash of the sidebar accent. */
const SIDEBAR_ACTIVE_TINT = washPercent(
  'components/layout/Sidebar/Sidebar.css',
  '.sidebar__nav-item.active'
)

type RGBA = [number, number, number, number]

// ---------------------------------------------------------------- parsing

/** token maps per theme, plus the `:root` defaults every theme falls back to */
function loadThemes(): { themes: Map<string, Map<string, string>>; root: Map<string, string> } {
  const themes = new Map<string, Map<string, string>>()
  const root = new Map<string, string>()

  for (const file of readdirSync(THEMES_DIR).filter((f) => f.endsWith('.css'))) {
    const src = readFileSync(join(THEMES_DIR, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [selector, body] of topLevelRules(src)) {
      const targets: Map<string, string>[] = []
      for (const part of selector.split(',')) {
        const named = part.match(/\[data-theme="([^"]+)"\]\s*$/)
        if (named) {
          if (!themes.has(named[1])) themes.set(named[1], new Map())
          targets.push(themes.get(named[1])!)
        } else if (/^\s*:root(:not\([^)]*\))?\s*$/.test(part)) {
          targets.push(root)
        }
      }
      if (!targets.length) continue
      for (const decl of body.split(';')) {
        const at = decl.indexOf(':')
        if (at < 0) continue
        const name = decl.slice(0, at).trim()
        if (!name.startsWith('--')) continue
        const value = decl.slice(at + 1).trim()
        for (const t of targets) t.set(name, value)
      }
    }
  }
  return { themes, root }
}

const { themes, root } = loadThemes()

/** split on top-level commas only, so nested var()/color-mix() survive */
function splitTop(input: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of input) {
    if (ch === '(') depth++
    else if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      out.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

function parseHex(hex: string): RGBA | null {
  let h = hex.slice(1)
  if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('')
  if (h.length !== 6 && h.length !== 8) return null
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16)
  return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1]
}

function resolve(theme: string, value: string | undefined, depth = 0): RGBA | null {
  if (!value || depth > 12) return null
  const v = value.trim()
  if (v === 'transparent') return [0, 0, 0, 0]
  if (v === 'white') return [255, 255, 255, 1]
  if (v === 'black') return [0, 0, 0, 1]
  if (v.startsWith('#')) return parseHex(v)

  const varMatch = v.match(/^var\(\s*(--[\w-]+)\s*(?:,([\s\S]+))?\)$/)
  if (varMatch) {
    const direct = resolve(theme, lookup(theme, varMatch[1]), depth + 1)
    if (direct) return direct
    return varMatch[2] ? resolve(theme, varMatch[2], depth + 1) : null
  }

  const rgbMatch = v.match(/^rgba?\(([^)]*)\)$/)
  if (rgbMatch) {
    const parts = rgbMatch[1]
      .split(/[,\s/]+/)
      .filter(Boolean)
      .map(Number)
    if (parts.length < 3 || parts.some(Number.isNaN)) return null
    return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1]
  }

  const mixMatch = v.match(/^color-mix\(\s*in\s+srgb\s*,([\s\S]+)\)$/)
  if (mixMatch) {
    const args = splitTop(mixMatch[1])
    if (args.length !== 2) return null
    const parsed = args.map((arg) => {
      const pct = arg.match(/\s(\d+(?:\.\d+)?)%$/)
      return {
        color: pct ? arg.slice(0, pct.index).trim() : arg,
        weight: pct ? Number(pct[1]) : null,
      }
    })
    let [w1, w2] = [parsed[0].weight, parsed[1].weight]
    if (w1 === null && w2 === null) [w1, w2] = [50, 50]
    else if (w1 === null) w1 = 100 - (w2 as number)
    else if (w2 === null) w2 = 100 - w1
    const total = (w1 as number) + (w2 as number)
    if (total <= 0) return null
    const a = resolve(theme, parsed[0].color, depth + 1)
    const b = resolve(theme, parsed[1].color, depth + 1)
    if (!a || !b) return null
    const [f1, f2] = [(w1 as number) / total, (w2 as number) / total]
    const alpha = a[3] * f1 + b[3] * f2
    if (alpha === 0) return [0, 0, 0, 0]
    const chan = (i: number) => (a[i] * a[3] * f1 + b[i] * b[3] * f2) / alpha
    return [chan(0), chan(1), chan(2), alpha]
  }
  return null
}

function lookup(theme: string, token: string): string | undefined {
  return themes.get(theme)?.get(token) ?? root.get(token)
}

function token(theme: string, name: string): RGBA | null {
  return resolve(theme, lookup(theme, `--${name}`))
}

// ---------------------------------------------------------------- contrast

function channel(c: number): number {
  const s = c / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

function luminance([r, g, b]: RGBA): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

/** composite a possibly-translucent colour over an opaque backdrop */
function over(fg: RGBA, bg: RGBA): RGBA {
  return [
    fg[0] * fg[3] + bg[0] * (1 - fg[3]),
    fg[1] * fg[3] + bg[1] * (1 - fg[3]),
    fg[2] * fg[3] + bg[2] * (1 - fg[3]),
    1,
  ]
}

function contrast(fg: RGBA, bg: RGBA): number {
  const base = bg[3] < 1 ? over(bg, [255, 255, 255, 1]) : bg
  const top = luminance(over(fg, base))
  const bottom = luminance(base)
  const [hi, lo] = top > bottom ? [top, bottom] : [bottom, top]
  return (hi + 0.05) / (lo + 0.05)
}

/** HSL hue in degrees; NaN for a grey, which has none. */
function hue([r, g, b]: RGBA): number {
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  if (d === 0) return NaN
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return h * 60
}

/** How far apart two hues sit around the wheel, 0–180. */
function hueGap(a: RGBA, b: RGBA): number {
  const x = Math.abs(hue(a) - hue(b))
  return Math.min(x, 360 - x)
}

/** `color-mix(in srgb, colour pct%, transparent)` painted onto a surface */
function tint(colour: RGBA, surface: RGBA, pct: number): RGBA {
  const a = colour[3] * (pct / 100)
  return [
    colour[0] * a + surface[0] * (1 - a),
    colour[1] * a + surface[1] * (1 - a),
    colour[2] * a + surface[2] * (1 - a),
    1,
  ]
}

// ---------------------------------------------------------------- the contract

const SURFACES = [
  'bg-primary',
  'bg-secondary',
  'bg-tertiary',
  'bg-elevated',
  'bg-hover',
  'card-bg',
  'input-bg',
  'header-bg',
  // Toolbars, filter bars, sticky headers and every Collapsible header — a
  // role token, and a surface text genuinely lands on, missing here only by
  // omission.
  'surface-chrome',
]
/** surfaces a tinted badge or chip realistically sits on */
const TINT_BASES = ['bg-primary', 'bg-secondary', 'bg-tertiary']
const SEMANTIC = ['color-negative', 'color-positive', 'color-warning', 'color-info', 'color-accent']
const TAGS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink']

interface Check {
  label: string
  ratio: number
  min: number
}

function checksFor(theme: string): Check[] {
  const out: Check[] = []
  const add = (label: string, fg: RGBA | null, bg: RGBA | null, min: number) => {
    if (fg && bg) out.push({ label, ratio: contrast(fg, bg), min })
  }

  // body and semantic text, on every surface it can land on.
  // --color-accent-hover is here because it is used as a text colour too,
  // not only as a fill (TransactionRow, CategoryInspector).
  for (const fg of [
    'text-primary',
    'text-secondary',
    'text-muted',
    ...SEMANTIC,
    'color-accent-hover',
  ]) {
    for (const surface of SURFACES) {
      add(`${fg} on ${surface}`, token(theme, fg), token(theme, surface), AA_TEXT)
    }
  }

  // components/ui's tinted primitives (Badge, Banner): the tone's own label
  // and the banner's body text, on the one wash they share. TONE_TINT is
  // imported, so changing the wash changes what is checked.
  for (const tone of SEMANTIC) {
    const colour = token(theme, tone)
    for (const base of TINT_BASES) {
      const surface = token(theme, base)
      if (!colour || !surface) continue
      const wash = tint(colour, surface, TONE_TINT)
      add(`${tone} on its ui ${TONE_TINT}% wash over ${base}`, colour, wash, AA_TEXT)
      // Primary only: secondary text on the warmer washes sits at 4.3:1 in
      // some palettes, which is why a Banner's body is never secondary.
      add(
        `text-primary in a ${tone} ui banner over ${base}`,
        token(theme, 'text-primary'),
        wash,
        AA_TEXT
      )
    }
  }

  // a badge tinted from its own colour — the background moves toward the text
  for (const fg of [...SEMANTIC, 'text-muted']) {
    const colour = token(theme, fg)
    for (const base of TINT_BASES) {
      const surface = token(theme, base)
      if (colour && surface) {
        add(
          `${fg} on its ${BADGE_TINT}% tint over ${base}`,
          colour,
          tint(colour, surface, BADGE_TINT),
          AA_TEXT
        )
      }
    }
  }

  // tag chips carry the hue in the wash and the label in the body colour
  for (const tag of TAGS) {
    const colour = token(theme, `tag-${tag}`)
    for (const base of TINT_BASES) {
      const surface = token(theme, base)
      if (colour && surface) {
        add(
          `tag-${tag} chip label over ${base}`,
          token(theme, 'text-primary'),
          tint(colour, surface, CHIP_TINT),
          AA_TEXT
        )
      }
    }
  }

  // text printed on top of a solid themed fill (buttons, the selection bar)
  for (const fill of [
    'color-accent',
    'color-accent-hover',
    'color-warning',
    'color-negative',
    'color-positive',
  ]) {
    add(`text-inverse on ${fill}`, token(theme, 'text-inverse'), token(theme, fill), AA_TEXT)
    add(`bg-primary on ${fill}`, token(theme, 'bg-primary'), token(theme, fill), AA_TEXT)
  }

  // Derived badge tokens, resolved from the CSS rather than reconstructed, so
  // the real color-mix() percentage in the theme file is what gets measured.
  // They are translucent, so they have to be painted onto a surface first.
  for (const [fg, bg] of [
    ['color-info-text', 'color-info-bg'],
    ['color-negative', 'color-negative-bg'],
  ]) {
    const text = token(theme, fg)
    const wash = token(theme, bg)
    for (const base of TINT_BASES) {
      const surface = token(theme, base)
      if (text && wash && surface) {
        add(`${fg} on ${bg} over ${base}`, text, over(wash, surface), AA_TEXT)
      }
    }
  }

  // ── Register row states ──────────────────────────────────────────────
  // Each cleared state paints its own ground and prints the whole row on it:
  // payee, date, and the amount in --color-negative or --color-positive. The
  // reconciled hatch is measured at the STRIPE rather than the average —
  // half the row's pixels sit on the darker band, and text has to clear there.
  //
  // `unapproved` layers on any of these, so both halves are measured: a row
  // from a sync is unapproved until someone approves it, which makes the
  // modified half the common case rather than the edge case.
  //
  // Pending's ground was a 13% --text-primary wash and owed a per-theme
  // exception list: a wash drags the ground toward the text, and 14 light
  // variants landed between 4.04:1 and 4.49:1 on --text-muted. It is
  // --surface-raised now, a real step on each palette's grey ladder, and all
  // 40 clear 4.5:1 with no exception. Do not reintroduce a wash here without
  // bringing the list back with it.
  {
    const canvas = token(theme, 'bg-primary')
    const pendingGround = token(theme, 'row-pending-bg')
    const muted = token(theme, 'text-muted')
    const grounds: [string, RGBA | null][] = [
      ['uncleared', canvas],
      ['cleared', canvas],
      // the hatch band, not the flat ground
      ['reconciled', muted && canvas ? tint(muted, canvas, 10) : canvas],
      ['pending', pendingGround && canvas ? over(pendingGround, canvas) : canvas],
    ]
    for (const [state, ground] of grounds) {
      // reconciled gives its amount up to the row colour; unapproved takes it
      // back, so the coloured amount is measured on every ground either way.
      for (const fg of ['text-primary', 'text-muted', 'color-negative', 'color-positive']) {
        add(`${fg} on a ${state} row`, token(theme, fg), ground, AA_TEXT)
      }
    }
  }

  // the sidebar keeps its own dark background in every theme
  for (const fg of ['sidebar-text-primary', 'sidebar-text-secondary', 'sidebar-text-muted']) {
    add(`${fg} on sidebar-bg`, token(theme, fg), token(theme, 'sidebar-bg'), AA_TEXT)
  }

  // An account's attention dot, and the System entry's sync-fault dot: a
  // painted mark with no text, so the non-text bar. --color-warning was never
  // checked here, and in every light theme — which keeps a dark sidebar — it
  // failed, down to 1.10:1: the dot that says "look here" was invisible. The
  // sidebar reads --sidebar-warning instead (Sidebar.css sets the badge slots).
  const sidebarGround = token(theme, 'sidebar-bg')
  add('warning dot on sidebar-bg', token(theme, 'sidebar-warning'), sidebarGround, AA_NON_TEXT)
  add('approve dot on sidebar-bg', token(theme, 'sidebar-info'), sidebarGround, AA_NON_TEXT)
  add('pending dot on sidebar-bg', token(theme, 'sidebar-text-muted'), sidebarGround, AA_NON_TEXT)
  // The page you are on, and the logo: accent text on the sidebar. Never
  // checked until the colour pass, and failing in 19 of 20 light themes
  // (1.08:1 at worst) — a light page's accent on the dark sidebar. Those
  // themes set --sidebar-accent to their dark variant's accent.
  const sidebarAccent = token(theme, 'sidebar-accent')
  add('sidebar-accent on sidebar-bg', sidebarAccent, sidebarGround, AA_TEXT)
  add(
    `sidebar-accent on its ${SIDEBAR_ACTIVE_TINT}% wash (the page you are on)`,
    sidebarAccent,
    sidebarAccent && sidebarGround ? tint(sidebarAccent, sidebarGround, SIDEBAR_ACTIVE_TINT) : null,
    AA_TEXT
  )
  // The same dot on the Accounts page (also the phone's Accounts tab), which
  // sits on the raised surface and reads the page's own tokens.
  const raised = token(theme, 'surface-raised') ?? token(theme, 'bg-secondary')
  add('warning dot on the accounts page', token(theme, 'color-warning'), raised, AA_NON_TEXT)
  add('approve dot on the accounts page', token(theme, 'color-info'), raised, AA_NON_TEXT)
  add('pending dot on the accounts page', token(theme, 'text-muted'), raised, AA_NON_TEXT)

  // The account balance chip. Its wash is derived from the sidebar's own text
  // colour, which means it moves the background TOWARD the text — so the
  // label loses a little contrast for the sake of the chip being visible at
  // all, and that trade has to be measured rather than assumed. The negative
  // variant is a tint of --color-negative, which is not otherwise checked
  // against sidebar-bg anywhere.
  const sidebarBg = token(theme, 'sidebar-bg')
  const neutralChip =
    sidebarBg && token(theme, 'sidebar-text-primary')
      ? tint(token(theme, 'sidebar-text-primary')!, sidebarBg, BALANCE_CHIP_TINT)
      : null
  const label = token(theme, 'sidebar-text-primary')
  add('balance chip label, resting', label, neutralChip, AA_TEXT)
  add(
    'balance chip label, row hovered',
    label,
    sidebarBg && label ? tint(label, sidebarBg, BALANCE_CHIP_HOVER_TINT) : null,
    AA_TEXT
  )
  add(
    'balance chip label on the negative chip',
    label,
    sidebarBg && token(theme, 'color-negative')
      ? tint(token(theme, 'color-negative')!, sidebarBg, NEGATIVE_CHIP_TINT)
      : null,
    AA_TEXT
  )

  // The wishlist prints semantic colours at 10–13px in places the suite could
  // not see. The Done button is --color-positive on a wash OF that colour —
  // the thinnest pairing in the app — and it sits on two grounds: the sunken
  // well for an ordinary card, the raised surface for a hero card (a step
  // LIGHTER in light themes, so the tighter one). The percentage is read out
  // of Wishlist.css rather than repeated here. The history row's "still in
  // Bike" prompt is --color-warning on the sunken well. Same shape of miss as
  // --color-negative failing on --sidebar-bg in 19 of 40 themes.
  const positive = token(theme, 'color-positive')
  for (const ground of ['surface-sunken', 'surface-raised'] as const) {
    const surface = token(theme, ground) ?? token(theme, 'bg-secondary')
    add(
      `wishlist Done label on its positive wash over ${ground}`,
      positive,
      surface && positive ? tint(positive, surface, WISH_DONE_TINT) : null,
      AA_TEXT
    )
  }
  const wishWell = token(theme, 'surface-sunken') ?? token(theme, 'bg-secondary')
  add('wishlist "reachable now" on the well', positive, wishWell, AA_TEXT)
  // The chat's action card is a sunken well too, and its "See it in the
  // wishlist" link is the accent at 12px on it (ActionCard.css).
  add('chat action link on the well', token(theme, 'color-accent'), wishWell, AA_TEXT)
  add(
    'wishlist "still in Bike" prompt on the well',
    token(theme, 'color-warning'),
    wishWell,
    AA_TEXT
  )

  // A card's line and its opened figures print "overspent" in red and "to
  // categorize" / "not covered" in the warning colour at 11–13px, on the card
  // list's accent wash rather than on the chrome band it washes.
  const chrome = token(theme, 'surface-chrome')
  const accent = token(theme, 'color-accent')
  const cardList = chrome && accent ? tint(accent, chrome, CARDS_BODY_TINT) : null
  for (const fg of ['color-warning', 'color-negative']) {
    add(`${fg} on the credit-card list`, token(theme, fg), cardList, AA_TEXT)
    // The bill chip on a card's line prints "Due in 4 days" amber and "Past
    // due" red, 10px, on its own --surface-raised fill — a ground SURFACES
    // does not list. The app-wide banner uses the same two on
    // --surface-chrome, which SURFACES covers.
    add(
      `${fg} bill chip on surface-raised`,
      token(theme, fg),
      token(theme, 'surface-raised'),
      AA_TEXT
    )
  }

  add(
    'input-border on input-bg',
    token(theme, 'input-border'),
    token(theme, 'input-bg'),
    AA_NON_TEXT
  )
  // The transaction editor's Outflow and Inflow boxes draw their border in
  // their direction's colour (TransactionEditor.css), so those are input
  // borders too.
  for (const fg of ['color-negative', 'color-positive']) {
    add(
      `${fg} amount-box border on input-bg`,
      token(theme, fg),
      token(theme, 'input-bg'),
      AA_NON_TEXT
    )
  }

  // A receipt check outlines the date or amount box it points at in the
  // warning colour — the outline is the cue, so the non-text bar on the
  // box's own ground. (The note naming the field is a Banner's body text
  // now, held by the Banner checks above: the tone colours the box, not the
  // words.)
  add(
    'receipt check outline on input-bg',
    token(theme, 'color-warning'),
    token(theme, 'input-bg'),
    AA_NON_TEXT
  )

  // The volatility chart's two whiskers, one per background: mean→min is
  // drawn INSIDE the bar fill (--chart-neutral = --color-info), mean→max on
  // the raised section surface. One stroke served both and vanished on the
  // fill in every theme. Non-text 3:1 — they are graphics, and the first
  // pair actually clears 4.5 wherever color-info passes its own text check
  // (contrast is symmetric), but the floor pinned here is the graphic one.
  add(
    'volatility low whisker on its bar fill',
    token(theme, 'bg-primary'),
    token(theme, 'color-info'),
    AA_NON_TEXT
  )
  add(
    'volatility high whisker on the raised surface',
    token(theme, 'text-primary'),
    token(theme, 'surface-raised'),
    AA_NON_TEXT
  )
  return out
}

const THEME_NAMES = [...themes.keys()].sort()

// ---------------------------------------------------------------- surfaces

/**
 * The surface ladder. Sections were invisible because cards painted
 * themselves the canvas colour and, in the themes that did step up, the step
 * was 3-4 pt of lightness with a border the same colour as the next surface.
 * These floors are the picked contract (surface picker, 2026-08-25: an 8-pt
 * lightness step, hairlines mixed 14% toward the text colour) measured on the
 * generated ladders and floored — WCAG ratios compress near white, so a light
 * theme scores lower for the same visual step and gets its own floors.
 *
 * Every number below fails against the ladders that shipped before this
 * contract: Desert Dark's step measured 1.13, and the light themes' hairline
 * (--border-subtle on white) measured 1.06.
 */
const SURFACE_STEP_MIN = { dark: 1.18, light: 1.08 } // canvas -> raised
// raised -> overlay. Overlays carry --shadow-lg and a scrim, so this floor only
// guards direction and non-zero; the text colours cap how far the overlay can
// go (Phosphor's text-muted tops out at +9 pt) and win over a bigger step.
const OVERLAY_STEP_MIN = { dark: 1.03 }
const EDGE_MIN = { dark: 1.34, light: 1.23 } // hairline on the raised surface it outlines
const EDGE_STRONG_MIN = { dark: 1.6, light: 1.45 } // strong rule on the canvas

function surfaceChecksFor(theme: string): Check[] {
  const out: Check[] = []
  const canvas = token(theme, 'surface-canvas')
  const raised = token(theme, 'surface-raised')
  const overlay = token(theme, 'surface-overlay')
  const edge = token(theme, 'edge')
  const strong = token(theme, 'edge-strong')
  if (!canvas || !raised || !overlay || !edge || !strong) return out
  const mode = luminance(canvas) < 0.5 ? 'dark' : 'light'
  out.push({
    label: `${mode}: canvas -> raised step`,
    ratio: contrast(canvas, raised),
    min: SURFACE_STEP_MIN[mode],
  })
  if (mode === 'dark') {
    out.push({
      label: 'dark: raised -> overlay step',
      ratio: contrast(raised, overlay),
      min: OVERLAY_STEP_MIN.dark,
    })
  }
  out.push({
    label: `${mode}: hairline (--edge) on raised`,
    ratio: contrast(edge, raised),
    min: EDGE_MIN[mode],
  })
  out.push({
    label: `${mode}: strong edge on canvas`,
    ratio: contrast(strong, canvas),
    min: EDGE_STRONG_MIN[mode],
  })
  return out
}

describe('theme palettes', () => {
  it('finds every shipped theme', () => {
    expect(THEME_NAMES.length).toBeGreaterThanOrEqual(40)
  })

  it('declares no malformed colour values', () => {
    const bad: string[] = []
    for (const file of readdirSync(THEMES_DIR).filter((f) => f.endsWith('.css'))) {
      const src = readFileSync(join(THEMES_DIR, file), 'utf8')
      for (const [, name, hex] of src.matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]+)/g)) {
        if (![3, 4, 6, 8].includes(hex.length - 1)) bad.push(`${file} ${name}: ${hex}`)
      }
    }
    expect(bad).toEqual([])
  })

  it.each(THEME_NAMES)('%s steps its surfaces apart', (theme) => {
    const canvas = token(theme, 'surface-canvas')
    const raised = token(theme, 'surface-raised')
    const overlay = token(theme, 'surface-overlay')
    expect(canvas && raised && overlay).toBeTruthy()
    // Direction is universal: a raised surface is LIGHTER than the canvas in
    // every theme, including phosphor-light (dark-on-dark by design). This is
    // the check the four inverted ladders (Catppuccin, Gruvbox, Nord, Nord
    // Aurora) failed before they were re-tuned.
    expect(luminance(raised!)).toBeGreaterThan(luminance(canvas!))
    expect(luminance(overlay!)).toBeGreaterThanOrEqual(luminance(raised!))
    const checks = surfaceChecksFor(theme)
    expect(checks.length).toBeGreaterThanOrEqual(3)
    const failures = checks
      .filter((c) => c.ratio < c.min)
      .map((c) => `${c.label} — ${c.ratio.toFixed(2)}:1 (needs ${c.min}:1)`)
    expect(failures).toEqual([])
  })

  // An account's dot is amber for rows to file and info for rows to approve,
  // and both are filled discs of one size: hue is all that tells them apart.
  // The accent was the first candidate and is amber in Cozy, Desert, Gruvbox,
  // Kodachrome and Phosphor — it would have drawn the same dot for both.
  it.each(THEME_NAMES)('%s tells the file dot from the approve dot', (theme) => {
    const grounds: [string, string, string][] = [
      ['sidebar', 'sidebar-warning', 'sidebar-info'],
      ['accounts page', 'color-warning', 'color-info'],
    ]
    for (const [where, warn, info] of grounds) {
      const gap = hueGap(token(theme, warn)!, token(theme, info)!)
      expect(gap, `${where}: ${warn} vs ${info}`).toBeGreaterThanOrEqual(DOT_HUE_GAP)
    }
  })

  it.each(THEME_NAMES)('%s meets WCAG AA', (theme) => {
    const checks = checksFor(theme)
    // guards the resolver: a silent parse failure would drop pairs and pass
    expect(checks.length).toBeGreaterThan(80)
    const failures = checks
      .filter((c) => c.ratio < c.min)
      .map((c) => `${c.label} — ${c.ratio.toFixed(2)}:1 (needs ${c.min}:1)`)
    expect(failures).toEqual([])
  })
})
