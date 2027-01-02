/**
 * Plain-language definitions for the finance vocabulary IGAB uses.
 *
 * Two audiences share this file: someone reading the roadmap who hits a term
 * they do not know, and someone anywhere in the app who presses a help icon.
 * Both want the same thing — a short answer, immediately, without leaving what
 * they were doing.
 *
 * ── Editing rules ───────────────────────────────────────────────────────────
 * 1. `short` is one line and must stand alone. It is what shows in a tooltip,
 *    and for most readers it is the only part that gets read.
 * 2. `body` is two to four sentences. Not an article.
 * 3. `inIgab` is the part no general glossary can offer — where this concept
 *    lives in this app. Include it whenever there is a real answer; omit it
 *    rather than writing something vague.
 * 4. `related` builds the browse path. Link generously; the terms people need
 *    next are usually the ones sitting beside the one they looked up.
 *
 * Some copy here deliberately mirrors wording already written for users in
 * `backend/src/igab/domain/account_types.py` and the activity-class reasons in
 * `backend/src/igab/domain/activity_class.py`. Those are the canonical
 * explanations of how IGAB itself classifies money — if they change, change
 * these to match rather than letting the two drift.
 */

import { AT_MEANS_BAND_PCT, MEANS_TREND_POOL_MONTHS } from '../components/reports/livingMeans'
import type { GuideLinkTarget } from '../utils/guideLinks'

/** Every glossary id, as a literal tuple.
 *
 * Declared separately from GLOSSARY so `GlossaryId` is a union of the actual
 * ids rather than `string`. That is what makes a term reference from the
 * roadmap a compile error when it points at nothing. `content.test.ts` checks
 * the other direction — an id here with no entry below. */
export const GLOSSARY_IDS = [
  'zero-based-budgeting',
  'archived-envelope',
  'to-be-assigned',
  'target',
  'emergency-fund',
  'sinking-fund',
  'apr',
  'apy',
  'principal',
  'minimum-payment',
  'amortization',
  'high-interest-debt',
  'avalanche',
  'snowball',
  'employer-match',
  'vesting',
  '401k',
  'ira',
  'roth',
  'traditional',
  'hsa',
  '529',
  'taxable-account',
  'savings-rate',
  'living-within-means',
  'compounding',
  'pending',
  'uncleared',
  'cleared',
  'reconciled',
  'essential-expenses',
  'cost-of-living',
  'discretionary',
  'dispensable',
  'fifty-thirty-twenty',
  'cooling-off',
  'set-aside',
  'card-envelope',
  'spare',
  'uncovered',
  'credit-overspending',
  'carried-balance',
  'card-payment',
  'refused-card-inflow',
  'credit-utilization',
  'balance-transfer',
  'closing-a-card',
] as const

export type GlossaryId = (typeof GLOSSARY_IDS)[number]

/** What a term is about, for readers who arrive at the glossary with a
 *  situation rather than a word. A term can sit under more than one. */
export const GLOSSARY_TOPICS = [
  { id: 'credit-card', label: 'Credit cards' },
  { id: 'budgeting', label: 'Budgeting' },
  { id: 'debt', label: 'Debt' },
  { id: 'saving', label: 'Saving' },
  { id: 'investing', label: 'Investing' },
  { id: 'transactions', label: 'Transactions' },
] as const

export type GlossaryTopic = (typeof GLOSSARY_TOPICS)[number]['id']

/** Topic membership, declared once rather than scattered across the entries.
 *
 * `content.test.ts` holds every id to at least one topic, so a term added
 * without one fails rather than quietly becoming unreachable from the filter.
 */
export const TOPIC_MEMBERS: Record<GlossaryTopic, GlossaryId[]> = {
  'credit-card': [
    'set-aside',
    'card-envelope',
    'spare',
    'uncovered',
    'credit-overspending',
    'carried-balance',
    'card-payment',
    'refused-card-inflow',
    'credit-utilization',
    'balance-transfer',
    'closing-a-card',
    'minimum-payment',
    'apr',
  ],
  budgeting: [
    'zero-based-budgeting',
    'to-be-assigned',
    'target',
    'archived-envelope',
    'sinking-fund',
    'essential-expenses',
    'cost-of-living',
    'discretionary',
    'dispensable',
    'fifty-thirty-twenty',
    'living-within-means',
    'cooling-off',
    'credit-overspending',
    'set-aside',
  ],
  debt: [
    'apr',
    'principal',
    'minimum-payment',
    'amortization',
    'high-interest-debt',
    'avalanche',
    'snowball',
    'carried-balance',
    'balance-transfer',
    'uncovered',
  ],
  saving: ['emergency-fund', 'sinking-fund', 'savings-rate', 'apy', 'compounding', 'hsa', '529'],
  investing: [
    'employer-match',
    'vesting',
    '401k',
    'ira',
    'roth',
    'traditional',
    'taxable-account',
    'compounding',
    'hsa',
    '529',
  ],
  transactions: ['pending', 'uncleared', 'cleared', 'reconciled', 'card-payment'],
}

const TOPICS_BY_ID = new Map<GlossaryId, GlossaryTopic[]>()
for (const [topic, ids] of Object.entries(TOPIC_MEMBERS) as [GlossaryTopic, GlossaryId[]][]) {
  for (const id of ids) TOPICS_BY_ID.set(id, [...(TOPICS_BY_ID.get(id) ?? []), topic])
}

/** The topics a term belongs to, in `GLOSSARY_TOPICS` order. */
export function topicsOf(id: GlossaryId): GlossaryTopic[] {
  return TOPICS_BY_ID.get(id) ?? []
}

export interface GlossaryEntry {
  id: GlossaryId
  term: string
  /** Extra search terms — abbreviations, plurals, the phrasing people type. */
  aliases?: string[]
  /** One line. Stands alone. */
  short: string
  /** Two to four sentences. */
  body: string
  /** Where this lives in IGAB, when there is a concrete answer. */
  inIgab?: string
  related?: GlossaryId[]
  region?: 'us'
  /** Guide tabs (and sections) that show this concept at work, linked beside
   *  the entry. */
  guideLinks?: GuideLinkTarget[]
}

export const GLOSSARY: GlossaryEntry[] = [
  {
    id: 'credit-utilization',
    term: 'Credit utilization',
    aliases: ['utilization', 'utilisation', 'credit usage', 'limit'],
    short:
      'A card\u2019s balance as a share of its limit, and the fastest lever on a credit score.',
    body: 'Scoring models read how much of your available credit you are using, card by card and overall. Under about 30% is treated as comfortable; over half reads as strain. It is measured on the balance the issuer reports, usually the statement balance, so paying before the statement closes lowers what the bureaus see.',
    inIgab:
      'Set a card\u2019s limit on its liability page and IGAB shows the utilization beside its terms; the Guide\u2019s checkup names any card over 30% or 50%.',
    related: ['balance-transfer', 'closing-a-card', 'apr'],
  },
  {
    id: 'balance-transfer',
    term: 'Balance transfer',
    aliases: ['0% card', 'promotional rate', 'transfer fee'],
    short: 'Moving a card balance to another card with a low promotional rate, for a fee.',
    body: 'A transfer charges a fee up front \u2014 usually 3\u20135% of the amount \u2014 in exchange for a low or 0% rate for a fixed number of months. It saves money only when the interest avoided during the promo is larger than the fee, and only if the balance is paid down before the promo ends; what is left is charged at the card\u2019s ordinary rate afterwards.',
    inIgab:
      'The Guide\u2019s balance-transfer calculator compares staying put with transferring, on your payment, including the fee and what is left when the promo expires.',
    related: ['credit-utilization', 'apr', 'high-interest-debt'],
  },
  {
    id: 'closing-a-card',
    term: 'Closing a card',
    aliases: ['close a card', 'cancel a card', 'keep a card open'],
    short: 'Usually worse for the score than keeping a paid-off card open.',
    body: 'Closing a card removes its limit from your total available credit, which raises utilization on everything else, and can shorten the average age of your accounts. A paid-off card with no annual fee is generally worth keeping open with one small recurring charge on it, so the issuer does not close it for inactivity. Close a card when it carries a fee you no longer need, or when having it open is what keeps you spending.',
    inIgab:
      'The account hygiene panel points out an open card with nothing posted for three months, and the Guide\u2019s credit-score tool keeps the scores you type in.',
    related: ['credit-utilization'],
  },
  {
    id: 'archived-envelope',
    term: 'Archived envelope',
    aliases: ['archive', 'archived category', 'hidden category', 'hide a category'],
    short: 'A category you have finished with, kept for its history but out of the budget.',
    body: 'Archiving takes an envelope off the budget without losing anything: its past spending still counts in every report, and every transaction stays filed where it was. What it stops is new use — nothing can be budgeted into it or filed to it. Deleting is the other choice, and it is the one that gives up the grouping of that spending.',
    inIgab:
      'See archived, at the top of the Budget page, lists them with their history and anything still in them. An envelope has to be emptied before it can be archived, because an archived one is not drawn on the budget and money left in it would be out of reach. Hiding a category in a saved view is a different thing entirely — that only changes what that one view shows.',
    related: ['zero-based-budgeting', 'to-be-assigned'],
  },
  {
    id: 'zero-based-budgeting',
    term: 'Zero-based budgeting',
    aliases: ['zero based', 'envelope budgeting', 'envelopes'],
    short: 'Assign every incoming pound or dollar to a category until none is left over.',
    body: 'Rather than tracking spending against a forecast, you assign all the money you actually have to specific categories. When nothing is left unassigned, the budget balances — not because you spent nothing, but because every amount has a purpose.',
    inIgab:
      'The Budget page is this. Money arrives in Ready to Assign, and you distribute it into categories until Ready to Assign reaches zero.',
    related: ['to-be-assigned', 'target', 'sinking-fund'],
  },
  {
    id: 'to-be-assigned',
    term: 'Ready to Assign',
    // "To Be Assigned" was this figure's name in half the app until it was
    // settled on one; anyone who learned that word should still find it.
    aliases: ['tba', 'to be assigned', 'unassigned'],
    short: 'Money you have received but have not yet given a job.',
    body: 'Income lands here first. From there you move it into categories. A positive balance means there is money still waiting on a decision; a negative one means you have assigned more than you actually have.',
    inIgab:
      'Shown at the top of the Budget page, with a drawer for assigning it and for covering overspent categories.',
    related: ['zero-based-budgeting', 'target'],
  },
  {
    id: 'target',
    term: 'Target',
    aliases: ['goal', 'category target'],
    short: 'The amount a category needs, and by when.',
    body: 'A target turns an intention into something the budget can check. It can mean a monthly amount, a balance to reach by a date, or a sum needed for spending in the month.',
    inIgab:
      'Set on any category. The budget then shows whether that category is funded, underfunded or overfunded for the month.',
    related: ['sinking-fund', 'zero-based-budgeting'],
  },
  {
    id: 'emergency-fund',
    term: 'Emergency fund',
    aliases: ['rainy day fund', 'buffer', 'ef'],
    short: 'Money set aside for genuine surprises, kept somewhere you can reach immediately.',
    body: 'Its job is to absorb the unexpected — a repair, a medical bill, a lost job — so that a bad month does not become debt. The roadmap builds it in two passes: a small starter buffer early, then three to six months of expenses once expensive debt is cleared. Speed of access matters more than the interest rate it earns.',
    inIgab:
      'Chosen, not guessed. Tag the envelopes that hold it Emergency fund, mark any off-budget savings account that holds it Counts toward emergency fund, and add any amount you keep elsewhere. Every surface that quotes the fund says what it counted.',
    related: ['sinking-fund', 'savings-rate'],
    guideLinks: [{ tab: 'aside', anchor: 'emergency-fund' }],
  },
  {
    id: 'essential-expenses',
    term: 'Essential expenses',
    aliases: ['essentials', 'lean month', 'bare-bones budget'],
    short: 'What a month costs if you cut everything you could do without.',
    body: 'Housing, groceries, utilities, transport to work, insurance, minimum debt payments, medical needs — the spending that continues whatever else stops. It is the figure an emergency fund is measured against: three months of essentials, not three months of everything.',
    inIgab:
      'Tag the categories you could not do without as Essential. The Essentials report, the Overview card and the Guide’s emergency-fund target all read that one figure, and the checkup states your emergency fund in months of it. It is the narrower of two tiers — see Cost of living for the wider one and the gap between them.',
    related: ['emergency-fund', 'target', 'cost-of-living'],
  },
  {
    id: 'cost-of-living',
    term: 'Cost of living',
    aliases: ['non-discretionary', 'committed spending', 'fixed costs'],
    short: 'Everything that leaves your account whether or not you feel like it.',
    body: 'Wider than essentials and containing them. Rent and utilities are both; a streaming subscription, a gym membership and a storage unit are cost of living but not essential — you pay them every month and you would cancel them in a genuine emergency. Debt payments belong here too. The gap between the two tiers is the useful part: it is what a lean month could shed, which is a different question from what you spend.',
    inIgab:
      'Tag a category Cost of living for the wider tier, Essential for the narrower one; Essential counts in both. Debt principal joins cost of living by its activity class, so a loan needs no tag at all. Income Split shows it as Needs plus the committed part of Wants, against take-home.',
    related: ['essential-expenses', 'discretionary', 'emergency-fund'],
  },
  {
    id: 'discretionary',
    term: 'Discretionary spending',
    aliases: ['discretionary', 'wants', 'optional spending'],
    short:
      'Spending outside cost of living: what you chose to spend once the committed bills are paid.',
    body: 'The rest of your spending once cost of living is set aside — dining out, hobbies, shopping, a trip. It is not the same as committed-but-not-essential: that is the part of cost of living that is committed but sheddable, like a subscription or a gym membership, while discretionary sits outside both tiers and can change next month without cancelling anything. Savings, debt payments and transfers are neither.',
    inIgab:
      'Spending in any category tagged neither Essential nor Cost of living, net of refunds. Income Split shows it as the chosen part of Wants, category by category, with uncategorized spending on its own line until it is filed.',
    related: [
      'cost-of-living',
      'essential-expenses',
      'cooling-off',
      'fifty-thirty-twenty',
      'dispensable',
    ],
  },
  {
    id: 'dispensable',
    term: 'Dispensable',
    aliases: ['could do without', 'small purchases', 'latte factor', 'impulse spending'],
    short: 'Spending you could do without: coffee, takeout, small buys.',
    body: 'Each purchase is small enough to forget, which is why they add up unnoticed: four coffees a week is a bill nobody signed up for. Seeing the total over a month, and against the month before, is often enough to change the habit. It is a narrower, chosen set — not every want, only the envelopes you pick.',
    inIgab:
      'Tag the envelopes that hold it Dispensable. The Dispensable report lists their spending by month, purchase, payee and category, net of refunds, beside what those envelopes were assigned and still had available. An envelope saving up for a larger purchase is not over when it makes it. The tag changes nothing else: Income Split, the runway and every other report ignore it.',
    related: ['discretionary', 'cooling-off'],
  },
  {
    id: 'fifty-thirty-twenty',
    term: '50/30/20 rule',
    aliases: ['50 30 20', '50-30-20', 'needs wants savings', 'income split'],
    short:
      'A rule of thumb for take-home pay: half to needs, under a third to wants, a fifth to saving.',
    body: '50% to needs — housing, groceries, insurance, the minimum on each debt; 30% to wants — everything you could cut; 20% to saving and paying down debt. It is a yardstick, not a grade: where you live decides a lot of the first number, and a household in an expensive city can be doing everything right at 60%. Which gap you have is the useful part, because each one points somewhere different.',
    inIgab:
      'Income Split reads it from your tags: needs are what you tag Essential, wants are all other spending, and saving is what the Savings Rate counts plus debt payments outside Essential. The rule counts only a debt’s minimum as a need; Income Split follows your tags and shows that reading beside it.',
    related: ['essential-expenses', 'discretionary', 'savings-rate'],
  },
  {
    id: 'cooling-off',
    term: 'Cool-off',
    aliases: ['cooling-off period', 'waiting period', '30-day rule'],
    short: 'A deliberate wait between wanting something and buying it.',
    body: 'Most impulse purchases do not survive a month on a list. A cool-off is that month, made explicit: the thing sits on the list, nothing is bought or set aside for it, and at the end you decide — buy it or let it go — with the urgency gone. The friction is the feature — an impulse that survives it was never an impulse.',
    inIgab:
      'Every item on the wishlist gets one: the household’s default (30 days unless you change it in Settings → Guide), or its own when you add it. Until it passes, the item says how many days are left; after, how long ago it ended. The Wishlist report counts what you let go and what you bought only after waiting.',
    related: ['discretionary'],
  },
  {
    id: 'sinking-fund',
    term: 'Sinking fund',
    short: 'An envelope you fill a little each month for a large, predictable expense.',
    body: 'Car insurance, property tax, holidays and annual renewals are all knowable in advance. Saving a twelfth each month turns a yearly shock into an ordinary monthly line. Unlike an emergency fund, a sinking fund is for something you already know is coming.',
    inIgab:
      'A category tagged Long-term expense, ideally with a target. It is never savings and never the emergency fund: the bill counts as spending when you pay it, and the Savings report lists it under Sinking funds.',
    related: ['emergency-fund', 'target'],
    guideLinks: [{ tab: 'aside', anchor: 'sinking-funds' }],
  },
  {
    id: 'apr',
    term: 'APR',
    aliases: ['annual percentage rate', 'interest rate'],
    short: 'The yearly cost of borrowing money, as a percentage of what you owe.',
    body: 'A higher APR means the debt grows faster when it is not paid off. It is the single most useful number for deciding which debt to attack first. APR is distinct from APY, which describes what savings earn.',
    inIgab: 'Stored on each liability record, and used for payoff projections and amortization.',
    related: ['apy', 'principal', 'high-interest-debt', 'minimum-payment'],
  },
  {
    id: 'apy',
    term: 'APY',
    aliases: ['annual percentage yield'],
    short: 'What savings earn in a year, including the effect of compounding.',
    body: 'The counterpart to APR. Comparing the APY on savings against the APR on a debt is the arithmetic behind "should I pay this off or save it?" — if the debt costs more than the savings earn, paying it down wins.',
    related: ['apr', 'compounding'],
  },
  {
    id: 'principal',
    term: 'Principal',
    short: 'The amount you actually owe, separate from the interest charged on it.',
    body: 'A loan payment is usually split between interest and principal. Only the principal portion reduces the debt; the interest portion is the cost of having borrowed. Early in a long loan, most of each payment goes to interest.',
    inIgab:
      'Money moved to a tracked debt account counts as paying down debt rather than as spending, so it stays out of your spending reports.',
    related: ['apr', 'minimum-payment', 'amortization'],
  },
  {
    id: 'minimum-payment',
    term: 'Minimum payment',
    short: 'The smallest amount a lender will accept in a given month without penalising you.',
    body: 'Paying only the minimum on a high-rate debt can mean the balance barely moves, because most of the payment covers interest. On some cards a minimum payment is close enough to the monthly interest that the debt never clears.',
    inIgab:
      "Held on a liability as a RULE rather than a snapshot: either a fixed amount, or a percentage of the balance with a dollar floor (\u201c2% or $35, whichever is greater\u201d), optionally plus the month's interest. That matters because a percentage falls as the balance does \u2014 a projection built from the figure on one statement pays the debt off sooner and cheaper than it really goes. The payoff projections use the rule, and flag a minimum that would never clear the debt.",
    related: ['apr', 'principal', 'amortization'],
  },
  {
    id: 'amortization',
    term: 'Amortization',
    aliases: ['amortisation', 'payoff schedule'],
    short: 'The month-by-month schedule of how a loan gets paid off.',
    body: 'Each row splits a payment into interest and principal and shows the balance falling. It is how you can tell what a loan will actually cost over its life, and how much an extra payment would change that.',
    inIgab: 'Available on any liability with a rate and a minimum payment.',
    related: ['principal', 'minimum-payment', 'apr'],
  },
  {
    id: 'high-interest-debt',
    term: 'High-interest debt',
    short: 'Debt above roughly 10% APR — usually credit cards, store cards and payday loans.',
    body: 'The threshold is a rule of thumb. The reasoning behind it: clearing a debt is a guaranteed return equal to its interest rate, and a guaranteed 10% is very hard to beat reliably by investing instead.',
    related: ['apr', 'avalanche', 'snowball'],
  },
  {
    id: 'avalanche',
    term: 'Avalanche method',
    aliases: ['debt avalanche', 'highest interest first'],
    short:
      'Pay minimums on everything, then put every spare pound or dollar at the highest interest rate.',
    body: 'Mathematically this costs the least in total interest and usually clears all debt soonest. Its weakness is motivational: if your highest-rate debt is also your largest, it can be a long time before anything visibly disappears.',
    related: ['snowball', 'high-interest-debt', 'apr'],
  },
  {
    id: 'snowball',
    term: 'Snowball method',
    aliases: ['debt snowball', 'smallest balance first'],
    short:
      'Pay minimums on everything, then put every spare pound or dollar at the smallest balance.',
    body: 'This costs slightly more in interest than avalanche, but clears individual debts sooner. Each debt that closes frees up its payment and gives visible proof of progress, which measurably helps people keep going. The method you actually stick with beats the one that is optimal on paper.',
    related: ['avalanche', 'high-interest-debt'],
  },
  {
    id: 'employer-match',
    term: 'Employer match',
    aliases: ['company match', '401k match'],
    short: 'Money your employer adds to your retirement account when you contribute.',
    body: 'A typical arrangement matches some percentage of your pay — for example, 50% of the first 6% you contribute. Because the match lands immediately, it is effectively an instant return that no other step on the roadmap matches. Contributing less than the full match leaves that money unclaimed.',
    related: ['vesting', '401k'],
    region: 'us',
  },
  {
    id: 'vesting',
    term: 'Vesting',
    short: 'How long you must stay with an employer before matched money is fully yours.',
    body: 'Your own contributions are always yours. Employer contributions may vest gradually over several years, or all at once on a set date. Leaving before you are vested can mean forfeiting some of the match.',
    related: ['employer-match', '401k'],
    region: 'us',
  },
  {
    id: '401k',
    term: '401(k) / 403(b)',
    aliases: ['401k', '403b', 'workplace retirement plan'],
    short: 'A retirement account offered through an employer, funded straight from payroll.',
    body: 'Contributions come out before the money reaches your bank account, which removes the monthly decision entirely. Employer matching, where offered, is attached to these plans. Contribution limits are set annually and change most years.',
    inIgab:
      'Usually tracked as an off-budget Investment account: it counts toward net worth, but is not spendable envelope money.',
    related: ['employer-match', 'ira', 'taxable-account'],
    region: 'us',
  },
  {
    id: 'ira',
    term: 'IRA',
    aliases: ['individual retirement account'],
    short: 'A retirement account you open yourself, independent of any employer.',
    body: 'Comes in Roth and Traditional forms, which differ in when the money is taxed. Contribution limits are lower than a workplace plan and change most years. Anyone with earned income can generally use one, subject to income rules.',
    inIgab: 'Usually an off-budget Investment account.',
    related: ['roth', 'traditional', '401k'],
    region: 'us',
  },
  {
    id: 'roth',
    term: 'Roth',
    short: 'You pay tax on the money now; qualified withdrawals later are untaxed.',
    body: 'Broadly suits people who expect to be in a higher tax bracket later than they are today, which often means earlier in a career. Because the tax is already settled, the balance you see is closer to what you can actually spend.',
    related: ['traditional', 'ira'],
    region: 'us',
  },
  {
    id: 'traditional',
    term: 'Traditional',
    short: 'You get the tax break now; withdrawals in retirement are taxed.',
    body: 'The mirror image of a Roth. Broadly suits people whose tax bracket is high now and likely lower in retirement. The headline balance overstates what you can spend, because tax is still owed on it.',
    related: ['roth', 'ira'],
    region: 'us',
  },
  {
    id: 'hsa',
    term: 'HSA',
    aliases: ['health savings account'],
    short: 'A medical savings account attached to a high-deductible health plan.',
    body: 'Unusual in that contributions, growth and qualified medical withdrawals are all untaxed. Not every HSA can be invested — some providers hold the balance as cash only. Unspent money carries over year to year rather than expiring.',
    inIgab: 'Often tracked as two paired accounts — a cash side and an invested side.',
    related: ['401k', 'ira'],
    region: 'us',
  },
  {
    id: '529',
    term: '529 plan',
    aliases: ['college savings plan', 'education savings'],
    short: 'A tax-advantaged account for education costs.',
    body: 'Growth is untaxed when the money goes toward qualifying education expenses. The roadmap places it after your own retirement is on track, on the reasoning that education can be borrowed for and retirement cannot.',
    related: ['ira', 'taxable-account'],
    region: 'us',
  },
  {
    id: 'taxable-account',
    term: 'Taxable brokerage account',
    aliases: ['brokerage', 'taxable'],
    short: 'An ordinary investment account with no contribution limits and no withdrawal rules.',
    body: 'You give up the tax treatment that makes retirement accounts worth filling first, which is why it appears last on the roadmap. In exchange you get full access at any age, which matters for goals that arrive before retirement.',
    inIgab: 'An off-budget Investment account.',
    related: ['401k', 'ira'],
  },
  {
    id: 'savings-rate',
    term: 'Savings rate',
    short: 'The share of your income that you save rather than spend.',
    body: 'The single most useful summary of whether a budget is working over time. The roadmap targets 15% of pre-tax income for retirement specifically, which is a narrower measure than your overall savings rate.',
    inIgab:
      'Computed in the Savings Rate report as saved ÷ income, where saved is money moved into savings plus what Savings envelopes that count while money is in the budget came to hold. In the budget means money held in your on-budget accounts; leaving the budget means moving it to an off-budget account or paying it somewhere IGAB doesn’t track. On-budget only, so investment growth is never counted as money you saved. Money moved to a tracked account counts only when that account counts as savings, so buying a car is not saving and selling one is income.',
    related: ['compounding', 'emergency-fund', 'living-within-means'],
    guideLinks: [{ tab: 'money' }, { tab: 'aside', anchor: 'savings-modes' }],
  },
  {
    id: 'living-within-means',
    term: 'Living within your means',
    aliases: ['means', 'paycheck to paycheck', 'means trend', 'spending less than you earn'],
    short: 'Spending less than comes in, month after month.',
    body: 'The plainest test of a budget: does what you earn cover what living costs, with some left over? One month says little — a yearly bill or a three-paycheck month swings it — so the trend over a year is what shows whether you are moving away from paycheck to paycheck.',
    inIgab: `Your Means on the Overview compares take-home income with spending plus debt payments; within ${AT_MEANS_BAND_PCT}% either way reads as at your means. The Means trend card pools the last ${MEANS_TREND_POOL_MONTHS} complete months and shows the last twelve. Money moved to savings is not an outflow.`,
    related: ['savings-rate', 'essential-expenses'],
    guideLinks: [{ tab: 'aside', anchor: 'means-trend' }],
  },
  {
    id: 'compounding',
    term: 'Compounding',
    short: 'Growth earning further growth, so the balance accelerates over time.',
    body: 'The reason starting early matters more than contributing heavily later — early money has the most time to compound. It works identically against you on debt, which is why high-rate balances grow so quickly when left unpaid.',
    related: ['apy', 'savings-rate', 'apr'],
  },
  {
    id: 'pending',
    term: 'Pending',
    aliases: ['authorization hold', 'auth hold', 'pending transaction'],
    short: 'The bank reports a hold that has not posted yet. Provisional, and not counted.',
    body: 'When you pay by card the bank first records an authorization for an estimated amount; the final charge posts days later and can differ (a tip, a fuel hold). Until it posts, nothing has actually moved.',
    inIgab:
      'Rows the bank sync brings in as pending show a clock and are left out of every balance. When the same record posts, the row clears in place; if the posted amount differs from something you entered yourself, it is offered for review rather than changed silently.',
    related: ['uncleared', 'cleared', 'reconciled'],
  },
  {
    id: 'uncleared',
    term: 'Uncleared',
    aliases: ['unconfirmed'],
    short:
      'You entered it and the money has moved in your ledger; the bank has not confirmed it yet.',
    body: 'An uncleared transaction is a real one you recorded before the bank did. It counts toward your balance because you know you spent it; it simply has not been matched to a bank record yet.',
    inIgab:
      'The empty circle in the register. Clicking it marks the row cleared by hand; a bank sync that finds the matching record clears it for you.',
    related: ['pending', 'cleared', 'reconciled'],
  },
  {
    id: 'cleared',
    term: 'Cleared',
    short: 'The bank agrees this transaction happened, at this amount.',
    body: 'Cleared means confirmed: either the bank record matched, or you ticked it yourself while checking against a statement. Cleared rows are what a reconciliation compares to the bank balance.',
    inIgab:
      'The filled check in the register. The cleared balance shown on an account is the sum of these rows.',
    related: ['uncleared', 'reconciled', 'pending'],
  },
  {
    id: 'reconciled',
    term: 'Reconciled',
    aliases: ['locked'],
    short:
      'Checked against a bank statement and locked. The money cannot change; the bookkeeping can.',
    body: 'Reconciling an account is agreeing that its cleared balance equals what the bank says on a date. Every cleared transaction up to that date is then locked, so the agreement stays true.',
    inIgab:
      'The lock in the register. A reconciled row keeps its amount, date and account fixed, but you can still edit its category, payee, memo and split lines through Edit… in the row menu; Unlock returns it to cleared.',
    related: ['cleared', 'uncleared', 'pending'],
  },
  {
    id: 'set-aside',
    term: 'Set aside',
    // "Ready to pay" was this column's label until it was renamed; anyone who
    // learned that word should still find the term.
    aliases: ['ready to pay', 'card payment reserve', 'card reserve'],
    short: "Money committed to a credit card's bill — the card's own envelope.",
    body: "Spend on a card from a funded envelope and the cash does not leave your bank: the card fronted it. That money is spoken for, so it moves out of the envelope and into the card's envelope, where it waits for the bill. Assigning to the card adds to it. Paying the card spends it; so does a refund the envelope had nothing reserved for, or moving money back out. Below zero the card is overspent, like any envelope: assign to it that month, or the 1st covers it from Ready to Assign. Spending an envelope could not cover adds nothing — that becomes debt not covered instead.",
    inIgab:
      'The figure at the end of each card\u2019s line in the Credit cards section on the budget page, red when the card is overspent. It is a running total, not a target, so on a card you carry it sits far below the balance and that is the normal reading. Open the card to see what put it where it is.',
    related: ['card-envelope', 'uncovered', 'spare', 'card-payment', 'to-be-assigned'],
    guideLinks: [{ tab: 'cards' }],
  },
  {
    id: 'card-envelope',
    term: "The card's envelope",
    // The three names this envelope used to go by, so anyone who learned one
    // of them still finds it.
    aliases: ['payment category', 'set-aside envelope', 'card payment envelope'],
    short:
      'An ordinary envelope with a credit card\u2019s name on it, holding that card\u2019s Set aside.',
    body: 'Each credit card gets one envelope of its own. It is where Set aside lives, and it behaves like any other envelope: you can assign money to it, and you can move money back out of it. What makes it different is where the money goes — paying the card spends it, and nothing else does. You never file a transaction to it; card spending reaches it through the envelope that paid for the spending.',
    inIgab:
      'You do not see it in the category grid — each card is a line in the Credit cards section instead, because a card has a balance and an envelope does not. Open the card to change what is assigned to it; Release moves money back out.',
    related: ['set-aside', 'uncovered', 'card-payment'],
    guideLinks: [{ tab: 'cards' }],
  },
  {
    id: 'spare',
    term: 'Spare',
    aliases: ['over-reserved', 'surplus on a card'],
    short: 'Set aside above what the card owes.',
    body: 'A card always paid from funded envelopes never has unfunded debt for an assignment to retire, so money assigned to it accumulates rather than going anywhere. The amount beyond what the card owes is spare: no debt is relying on it, and releasing it costs the card nothing. Releasing more than the spare part is a different decision — that money was covering real debt, so the debt not covered rises by whatever you take past it.',
    inIgab:
      'A card\u2019s line in the Credit cards section says \u201c$X spare\u201d when there is any. Release, in the opened card, hands it back to Ready to Assign, which is where it came from.',
    related: ['set-aside', 'uncovered', 'to-be-assigned'],
    guideLinks: [{ tab: 'cards' }],
  },
  {
    id: 'uncovered',
    term: 'Not covered',
    // The column's old name, so anyone who learned it still finds the term.
    aliases: ['uncovered', 'uncovered debt'],
    short: 'What a card owes beyond the money set aside to pay it.',
    body: 'Card debt with nothing set aside behind it: overspending that rode onto the card, an old carried balance, or a purchase someone still owes you for. It is information, not an alarm — while it sits there nothing leaves your budget. Assigning to the card covers it dollar for dollar; paying it off without assigning first overspends the card.',
    inIgab:
      'A card\u2019s line says \u201c$X not covered\u201d, and the Credit cards band shows the total even when folded. Open the card to see what it owes and how much of that is covered.',
    related: ['set-aside', 'carried-balance', 'credit-overspending', 'refused-card-inflow'],
  },
  {
    id: 'credit-overspending',
    term: 'Credit overspending',
    short: 'Overspending a category on a credit card — it becomes card debt, not a budget charge.',
    body: 'When a category ends a month negative and the spending was on a card, the shortfall rides onto the card as debt not covered instead of coming out of Ready to Assign. The category resets to zero at the month boundary; the debt stays visible on the card until money is assigned to it. Cash overspending is different — real money left, so it settles from Ready to Assign.',
    inIgab:
      "A red category funded by card swipes becomes debt on the card, not covered, at month end. Cover Overspending funds it like any other red — the money lands in the card's set-aside and retires that debt rather than staying in the envelope to spend. The Credit cards band says how much rode on this month; opening a card lists which envelopes rode onto it.",
    related: ['uncovered', 'set-aside', 'to-be-assigned'],
  },
  {
    id: 'carried-balance',
    term: 'Carried balance',
    aliases: ['revolving balance', 'carrying a balance'],
    short: 'Card debt rolled from month to month instead of paid in full.',
    body: "A balance you carry accrues interest at the card's APR, which is what makes card debt expensive. In envelope terms it is spending that was never backed by budgeted cash, so it shows on the card as debt not covered rather than inside any category. Paying it down is a budget line like any other: assign what you can afford to the card each month.",
    inIgab:
      "Shows as the card's debt not covered — including the balance a newly linked card arrives with. The interest it costs, and any card fee, goes in Interest & fees, the envelope under the cards on the budget page: a synced interest charge is filed there for you, and you fund it like any bill. Set the card's APR and minimum payment on its liability page and the payoff planner includes it. If the card's minimum is a percentage of the balance, enter it that way rather than as this month's figure; see Minimum payment.",
    related: ['uncovered', 'high-interest-debt', 'minimum-payment', 'apr'],
  },
  {
    id: 'card-payment',
    term: 'Card payment',
    short:
      "A transfer from a cash account to a card — the only move that spends the card's reserve.",
    body: 'Record a payment as a transfer from checking or savings to the card. That drains Set aside and lowers the balance together. Pay more than is set aside and the card is overspent: assign the difference that month, or the 1st takes it from Ready to Assign. A plain deposit typed onto the card lowers the balance without touching the reserve — right when someone else paid the card company, wrong for your own payment.',
    inIgab:
      "Enter it as a transfer between the two accounts. A synced payment is paired for you when both accounts are connected and the two sides are unmistakable — same amount, a few days apart, nothing else it could be. When they are not, the Accounts page lists the pair so you can confirm it; until then the payment is not counted against the card's reserve.",
    related: ['set-aside', 'uncovered', 'cleared', 'refused-card-inflow'],
  },
  {
    id: 'refused-card-inflow',
    term: 'Refused card inflow',
    aliases: ['card inflow that paid down debt'],
    short: 'Money that arrived on a card and paid down debt instead of returning to an envelope.',
    body: 'An envelope only gets a card refund back if it put that money on the card in the first place. A refund of something bought before you started budgeting — or of spending that overspent and rode onto the card — reduces what you owe without releasing any reserved cash, so it pays down debt not covered rather than landing in an envelope you could spend from. Without this the same dollars would count twice: once as debt paid down, once as spendable money, with Ready to Assign quietly making up the difference.',
    inIgab:
      'Almost always zero. When it is not, the envelope shows the amount under its Available, so the figure is never lower than you can account for. A large one usually means a card payment was filed to a category instead of being recorded as a transfer.',
    related: ['uncovered', 'set-aside', 'card-payment'],
  },
]

const BY_ID = new Map(GLOSSARY.map((e) => [e.id, e]))

export function glossaryEntry(id: string): GlossaryEntry | undefined {
  return BY_ID.get(id as GlossaryId)
}

/** Substring match over term, aliases and the one-liner. */
export function searchGlossary(query: string, topic?: GlossaryTopic): GlossaryEntry[] {
  const q = query.trim().toLowerCase()
  const inTopic = topic ? GLOSSARY.filter((e) => topicsOf(e.id).includes(topic)) : GLOSSARY
  if (!q) return inTopic
  return inTopic.filter((e) =>
    [e.term, e.short, ...(e.aliases ?? [])].some((s) => s.toLowerCase().includes(q))
  )
}
