import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

/**
 * `npm run lint` is a CI gate. It was `continue-on-error` against a red
 * baseline of 41 errors, which meant any rule added to it enforced nothing.
 *
 * Rather than block this on clearing that backlog, the two legacy families are
 * warnings — visible and counted, not fatal — and everything else is an error.
 * The warning count is the debt; it should go down, never up.
 */
const LEGACY_WARNINGS = {
  // 22 set-state-in-effect, 6 refs, 2 exhaustive-deps.
  //
  // rules-of-hooks is NOT among them: it is a correctness rule, not a style
  // one — a component whose hook count changes between renders is broken, not
  // untidy. Its single violation (PayeesPage guarded on budgetId above a
  // useMemo) is fixed, so it stays an error and cannot come back.
  'react-hooks/set-state-in-effect': 'warn',
  'react-hooks/refs': 'warn',
  'react-hooks/exhaustive-deps': 'warn',
  // 7 files export a helper beside a component; only affects Fast Refresh.
  'react-refresh/only-export-components': 'warn',
}

/**
 * `parseFloat` is correct for a canonical decimal string the server sent and
 * wrong for anything a person typed: `parseFloat("1,234.56")` is 1, and
 * `parseFloat("1.234,56")` is 1.234 — both separator conventions
 * `utils/money.ts` explicitly supports. Paired with `|| 0` it silently books
 * zero, which is how a recurring transaction and two target forms came to
 * write $0.00 for a typed amount they could not read.
 *
 * The rule's value is that it makes the author say which kind of string they
 * hold: `parseAmountInput` for a keystroke, `parseApiDecimal` for a server
 * value. It is deliberately not scoped away from the files that legitimately
 * parse server strings — those were given the named helper instead.
 *
 * `Number(...)` is not restricted: `Number(x ?? 0)` over server decimals is
 * everywhere and legitimate, so banning it would be pure noise.
 */
const NO_BARE_PARSE_FLOAT = {
  selector: "CallExpression[callee.name='parseFloat']",
  message:
    'parseFloat misreads typed amounts (1,234.56 → 1). Use parseAmountInput for user input, ' +
    'parseApiDecimal for canonical server strings (both in utils/money), or expressionToCents.',
}

/**
 * `ChartTooltip` used to default its `formatter` to a hard-coded
 * ``$${v.toLocaleString('en-US', ...)}``. Eighteen of its nineteen call sites
 * passed nothing and so inherited three bugs each: the budget's currency and
 * number format ignored, privacy mode defeated (its purpose is that "sign and
 * digits hidden, so overspending can't be inferred"), and — on the two charts
 * whose series are not money — a percentage and a month count rendered as
 * dollars.
 *
 * The default is gone and the prop is required, so TypeScript already catches
 * a missing one. This says why, in the error, at the moment someone reaches
 * for a default again.
 */
const NO_UNFORMATTED_CHART_TOOLTIP = {
  selector: "JSXOpeningElement[name.name='ChartTooltip']:not(:has(JSXAttribute[name.name='formatter']))",
  message:
    'ChartTooltip needs an explicit formatter. Pass formatMoney from useFormatters() for money ' +
    '(it honours currency, number format and privacy mode), or a unit-specific formatter for ' +
    'anything that is not money — a percentage or a month count rendered as dollars is the bug ' +
    'the old default caused.',
}

/**
 * A numeric chart axis with no `tickFormatter` prints raw numbers: no
 * currency, no number format and, above all, no privacy mask. The Emergency
 * Fund chart's money axis shipped that way beside a masked tooltip and masked
 * cards, so its gridlines read the fund to within one line while every figure
 * on the page said $••••. Spread `useMoneyAxis()` for money — it carries the
 * formatter and the phone width — or pass a formatter for the axis's own unit.
 * A category axis prints names and is exempt; recharts' XAxis is a category
 * axis unless it says `type="number"`.
 */
const NO_UNFORMATTED_NUMERIC_AXIS = [
  {
    selector:
      "JSXOpeningElement[name.name='YAxis']:not(:has(JSXAttribute[name.name='tickFormatter'])):not(:has(JSXSpreadAttribute)):not(:has(JSXAttribute[name.name='type'][value.value='category']))",
    message:
      'A numeric YAxis needs a tickFormatter. Spread useMoneyAxis() for money (currency, number ' +
      'format and privacy mode), or pass a formatter for the axis’s own unit.',
  },
  {
    selector:
      "JSXOpeningElement[name.name='XAxis']:has(JSXAttribute[name.name='type'][value.value='number']):not(:has(JSXAttribute[name.name='tickFormatter'])):not(:has(JSXSpreadAttribute))",
    message:
      'A numeric XAxis needs a tickFormatter. Pass useMoneyAxis().tickFormatter for money, or a ' +
      'formatter for the axis’s own unit.',
  },
]

/**
 * A money axis spreads `useMoneyAxis()` (hooks/useMoneyAxis.ts): the formatter,
 * the compact phone tick and the width, once. Five report charts carried
 * their own ``${sym}${Math.round(v / 1000)}k`` — two gridlines both read
 * "$2k", and 2.4M read "$2400k" — two more printed ``${sym}${v}`` unrounded,
 * and the paydown and payoff charts wrote `(v) => formatMoney(v)` with their
 * own width, so a phone got full-precision ticks in an 85px gutter. This
 * refuses a tick formatter that does money itself: one that is `formatMoney`,
 * or an inline function naming it or a currency symbol, writing a currency
 * sign, or dividing by 1000.
 */
const NO_HAND_ROLLED_MONEY_AXIS = [
  {
    selector: "JSXAttribute[name.name='tickFormatter'] > JSXExpressionContainer > Identifier[name='formatMoney']",
    message: 'A money axis spreads useMoneyAxis() — it adds the phone’s compact tick and width.',
  },
  {
    selector:
      "JSXAttribute[name.name='tickFormatter'] > JSXExpressionContainer > :function :matches(Identifier[name=/^(formatMoney|getCurrencySymbol|currencySymbol|sym)$/], TemplateElement[value.raw=/[$€£¥]/], BinaryExpression[operator='/'][right.value=1000])",
    message:
      'A hand-rolled money tick formatter. Spread useMoneyAxis() (hooks/useMoneyAxis.ts): one ' +
      'formatter, the compact phone tick, the width and the privacy mask.',
  },
]

/**
 * `toISOString()` is UTC, so slicing a date out of it names the wrong day for
 * most of the world for part of every day: tomorrow every evening west of
 * Greenwich, yesterday after midnight east of it. The AI chat told the server
 * it was tomorrow every night after 8 in New York; an opening balance left
 * undated was booked a day late; a test computing "today" this way failed
 * every evening. Applied to tests too, for that last reason.
 */
const NO_UTC_DATE_SLICE = {
  selector:
    "CallExpression[callee.property.name='slice'][callee.object.callee.property.name='toISOString']",
  message:
    'toISOString() is UTC: sliced to a date it is tomorrow every evening west of Greenwich. Use ' +
    'toISODate(d), today() or currentMonthStart() from utils/dates.',
}

/**
 * Overlay geometry has now been consolidated twice. The first round collapsed
 * five copies into `utils/anchoredPosition.ts`; by the second, three more
 * surfaces were again running off the bottom of the screen — ContextMenu
 * clamping against `const menuHeight = 280`, two callers subtracting a magic
 * 160 from their anchor, and a tooltip with its own EDGE constant, its own
 * clamp and its own flip.
 *
 * Every one of those started with a component measuring the window for itself.
 * So that is what is banned: read the viewport and the trigger through
 * `useAnchoredPosition`, which measures the VISUAL viewport (a raised keyboard
 * shrinks it and leaves `innerHeight` unchanged) and the panel's real height.
 *
 * Scoped to the two modules that own the rule plus `useAppViewport`, which
 * publishes the insets everything else reads as CSS custom properties.
 */
const NO_HAND_ROLLED_VIEWPORT_MATH = [
  {
    selector: "MemberExpression[property.name='getBoundingClientRect']",
    message:
      'Measuring a trigger by hand is how overlays end up off-screen. Use useAnchoredPosition ' +
      '(hooks/useAnchoredPosition.ts) — it measures the trigger, the panel and the visual viewport.',
  },
  {
    selector:
      "MemberExpression[object.name='window'][property.name=/^inner(Width|Height)$/]",
    message:
      'window.innerHeight is the LAYOUT viewport: on iOS a raised keyboard leaves it unchanged, ' +
      'so a panel sized to it opens under the keyboard. Use useAnchoredPosition, or the ' +
      '--vvh / --vv-bottom custom properties useAppViewport publishes.',
  },
]

/**
 * A report's month and day labels come from `useFormatters()` —
 * `formatMonthShort`, `formatDayMonth`, `formatMonth`, `formatDate` — never
 * `toLocaleDateString`. Savings, Subscriptions, Cost of Living and Cash
 * Projection each wrote `new Date(month).toLocaleDateString('en-US', …)`:
 * a date-only string parses as UTC midnight, so west of Greenwich every label
 * read one month early and January read "Dec 25", and 'en-US' ignored the
 * budget's date-format setting. The chart data builders render under jsdom
 * at zero size, so no test sees an axis label; this is the guard. Scoped to
 * the reports, where the copies were.
 */
const NO_LOCALE_DATE_LABEL = {
  selector: "CallExpression[callee.property.name='toLocaleDateString']",
  message:
    'Report date labels come from useFormatters() (formatMonthShort, formatDayMonth, ' +
    'formatMonth, formatDate): toLocaleDateString on a date-only string reads UTC midnight, ' +
    'a month early west of Greenwich, and ignores the budget’s date format.',
}

/**
 * Money is written by `useFormatters().formatMoney` (or `formatMoneyWithOptions`
 * in a pure module that is handed no formatter). The transaction editor's
 * possible-duplicate list wrote ``$${n.toFixed(2)}`` and the YNAB mapping
 * step its own `Intl.NumberFormat('en-US')`: dollars in a euro budget, no
 * grouping or the wrong grouping, "-$0.00" for a zero, and every figure in
 * full with privacy mode on. A template that puts a literal `$` straight
 * before an interpolation is a hand-rolled currency figure; there is no
 * other reason to write one.
 */
const NO_HAND_ROLLED_MONEY = [
  {
    // `tail=false`: a quasi that ends in `$` and has an interpolation after
    // it. A regex's end anchor (`^${x}$`) is the tail, and is left alone.
    selector: 'TemplateElement[tail=false][value.raw=/\\$$/]',
    message:
      'A literal $ before an interpolation is hand-formatted money. Use useFormatters().formatMoney ' +
      '(currency, number format, privacy mode), or formatMoneyWithOptions in a pure module.',
  },
  {
    selector: "NewExpression[callee.object.name='Intl'][callee.property.name='NumberFormat']",
    message:
      'Format money with useFormatters().formatMoney (or formatMoneyWithOptions in utils/money): ' +
      'Intl ignores the budget’s number format and privacy mode.',
  },
]

/** Every file's restricted syntax. A later block that sets the rule REPLACES
 * it, so a block that adds a selector spreads this rather than respelling it. */
/**
 * A mutation's own `onSuccess`/`onSettled` fires its cache refresh; it does
 * not hand the refresh's promise back to TanStack Query. Returned (or
 * awaited), the mutation stays pending until every invalidated query has
 * refetched, and so does everything waiting on it — `await mutateAsync(...)`
 * and a call site's own `onSuccess`, which is where editors close and
 * dialogs dismiss. Editing one transaction invalidates eighteen query
 * groups; the editor sat open until the slowest of them came back.
 *
 * The rule is `void invalidate...(...)`. Every call site was read when this
 * went in: closing, toasting, clearing a selection or navigating away needs
 * the server's answer, not the refetch. The exception is creating a budget —
 * each caller navigates straight into it, and `seedBudgetsCache` says why
 * that waits — and it is marked where it is, with a disable comment.
 */
const REFRESH_CALL =
  ":matches([callee.name=/^invalidate/], [callee.property.name=/^(invalidateQueries|refetchQueries|resetQueries)$/], [callee.object.name='Promise'], [callee.property.name='then'])"
const MUTATION_CALLBACK =
  "CallExpression[callee.name='useMutation'] Property[key.name=/^on(Success|Settled)$/] > :function"
const NO_AWAITED_INVALIDATION = [
  `${MUTATION_CALLBACK} > CallExpression.body${REFRESH_CALL}`,
  `${MUTATION_CALLBACK} ReturnStatement > CallExpression.argument${REFRESH_CALL}`,
  `${MUTATION_CALLBACK} AwaitExpression > CallExpression.argument${REFRESH_CALL}`,
].map((selector) => ({
  selector,
  message:
    'Fire the refresh with `void`: returned or awaited from a mutation callback, it keeps ' +
    'mutateAsync (and the call site’s onSuccess) waiting for every refetch.',
}))

const RESTRICTED_SYNTAX = [
  ...NO_AWAITED_INVALIDATION,
  NO_BARE_PARSE_FLOAT,
  NO_UNFORMATTED_CHART_TOOLTIP,
  ...NO_UNFORMATTED_NUMERIC_AXIS,
  ...NO_HAND_ROLLED_MONEY_AXIS,
  NO_UTC_DATE_SLICE,
  ...NO_HAND_ROLLED_VIEWPORT_MATH,
  ...NO_HAND_ROLLED_MONEY,
]

export default defineConfig([
  globalIgnores(['dist', 'storybook-static']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    rules: {
      ...LEGACY_WARNINGS,
      // Underscore-prefixed placeholders in test mocks are deliberate.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      'no-restricted-syntax': ['error', ...RESTRICTED_SYNTAX],
    },
  },
  {
    files: ['src/components/reports/**/*.{ts,tsx}'],
    rules: { 'no-restricted-syntax': ['error', ...RESTRICTED_SYNTAX, NO_LOCALE_DATE_LABEL] },
  },
  {
    // Its two hand-rolled figures are rewritten on feat/dispensable-report,
    // which adds the signed form they need. Delete this block when it lands.
    files: ['src/pages/ActivityPage/changeDetails.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...RESTRICTED_SYNTAX.filter((r) => !NO_HAND_ROLLED_MONEY.includes(r)),
      ],
    },
  },
  {
    // The money layer itself. These are the implementations the rule points
    // at, and `utils/searchParser.ts` parses a search grammar rather than an
    // amount to store.
    files: ['src/utils/money.ts', 'src/utils/amountExpression.ts', 'src/utils/searchParser.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        NO_UTC_DATE_SLICE,
        ...NO_HAND_ROLLED_VIEWPORT_MATH,
        ...NO_HAND_ROLLED_MONEY,
      ],
    },
  },
  {
    // The geometry rule's own home, and the hook that publishes the viewport
    // insets it reads. These are the implementations the ban points at.
    //
    // Beside them, four files that measure an element for something that is
    // not overlay placement — the ban is about *anchoring a floating panel*,
    // and these have no panel:
    //   useMeasuredSize    offsets one sticky row by the height of another,
    //                      and lets Ready to Assign render by the room it is
    //                      given — neither of which CSS can express.
    //   useChartHeight     caps a chart on short phones; charts are not
    //                      re-measured on keyboard show/hide, so the layout
    //                      viewport is the right one and its comment says so.
    //   RoadmapMap         converts a wheel event to a point inside a
    //                      pan/zoom canvas.
    //   TransactionTable   computes the virtualiser's scroll margin.
    //   useViewportDiagnostics reads every raw viewport number to DISPLAY it
    //                      on Settings → Mobile; it positions nothing.
    files: [
      'src/hooks/useAnchoredPosition.ts',
      'src/hooks/useAppViewport.ts',
      'src/hooks/useViewportDiagnostics.ts',
      'src/hooks/useMeasuredSize.ts',
      'src/hooks/useChartHeight.ts',
      'src/components/guide/RoadmapMap.tsx',
      'src/components/transactions/TransactionTable/TransactionTable.tsx',
    ],
    rules: { 'no-restricted-syntax': ['error', NO_BARE_PARSE_FLOAT, NO_UTC_DATE_SLICE] },
  },
  {
    // Storybook's preview is configuration that happens to hold a component
    // (the theme frame); it is never hot-swapped as an app module.
    files: ['.storybook/**/*.{ts,tsx}'],
    rules: { 'react-refresh/only-export-components': 'off' },
  },
  {
    // Tests stub the viewport to state a case; that is the point of them.
    files: ['**/*.test.ts', '**/*.test.tsx'],
    rules: { 'no-restricted-syntax': ['error', NO_BARE_PARSE_FLOAT, NO_UTC_DATE_SLICE] },
  },
  {
    // ── Readability budget, .ts ONLY ────────────────────────────────────────
    // Deliberately not applied to .tsx. The `complexity` rule counts every
    // `&&` and ternary in JSX, so a component that renders a lot of optional
    // bits scores enormously without being hard to follow — CategoryRow.tsx
    // reads 76, TransactionEditor.tsx 172. Gating that would push JSX into
    // wrapper components to satisfy a number, which is churn, not clarity.
    // A .tsx file's real budget is its LENGTH, and that lives in
    // `scripts/check-size.py` alongside the Python one.
    //
    // On .ts — the pure modules where the rules actually live — the numbers
    // mean what they say, and there are only 11 violations across 6 files.
    files: ['src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      complexity: ['error', 15],
      'max-lines-per-function': [
        'error',
        { max: 150, skipBlankLines: true, skipComments: true },
      ],
    },
  },
  {
    // The debt list for the block above — `warn`, following the same pattern
    // as LEGACY_WARNINGS: the count is the debt and should go down, never up.
    // searchParser.ts is six of the eleven on its own; it parses a search
    // grammar, and a hand-written parser is the one place a high branch count
    // is the honest shape rather than a mess.
    files: [
      'src/utils/searchParser.ts',
      'src/api/transactions.ts',
      'src/components/guide/flowLayout.ts',
      'src/components/guide/tools/payoffRows.ts',
      'src/components/reports/charts/sankeyView.ts',
      'src/stores/uiStore.ts',
    ],
    rules: {
      complexity: ['warn', 15],
      'max-lines-per-function': [
        'warn',
        { max: 150, skipBlankLines: true, skipComments: true },
      ],
    },
  },
])
