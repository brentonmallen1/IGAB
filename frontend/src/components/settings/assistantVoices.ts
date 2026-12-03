/**
 * What each assistant voice is called, what choosing it means, and how it
 * would answer a few everyday questions, for the preview.
 *
 * The voices themselves are the server's (`ai/voice.py`), served with the
 * account as `assistant_voices`; the page lists what it is served, in that
 * order. This is only their wording, and sample answers written by hand to
 * show the register: a real answer is the model's, from the real budget.
 */
import { toneWording } from './coachTones'

interface VoiceWording {
  label: string
  desc: string
}

const VOICES: Record<string, VoiceWording> = {
  steady: { label: 'Steady', desc: 'Calm and to the point. No flourish.' },
  warm: { label: 'Warm', desc: 'Kind and encouraging. Notices how you feel.' },
  playful: { label: 'Playful', desc: 'Light and a little funny.' },
  dry: { label: 'Dry', desc: 'Deadpan, a bit sarcastic. Teases the situation, never you.' },
  cheer: { label: 'Cheerleader', desc: 'Upbeat. Celebrates the good calls.' },
  plain: { label: 'Plain', desc: 'Bare figures and options.' },
}

export function voiceWording(voice: string): VoiceWording {
  return VOICES[voice] ?? { label: voice, desc: '' }
}

export interface SampleQuestion {
  id: string
  /** The chip that picks it. */
  label: string
  question: string
  /** The figures the samples are about, said under the preview. */
  facts: string
}

export const SAMPLE_QUESTIONS: SampleQuestion[] = [
  {
    id: 'dinner',
    label: 'Dinner out',
    question: 'Can I do a $40 dinner out tonight?',
    facts: 'Dining Out is $21.40 over. Groceries has $187.20 with 8 days left.',
  },
  {
    id: 'tempted',
    label: 'Tempted',
    question: "I'm tempted by headphones, $249 on sale from $329.",
    facts: 'Fun Money has $180.00. Electronics has $310.00.',
  },
  {
    id: 'over',
    label: 'Why over?',
    question: 'Why is Dining Out over this month?',
    facts: 'Dining Out: $150.00 assigned, $171.40 spent.',
  },
]

/** One sample answer: the figures, the ways it could work, a question; and
 *  the one blunt line that says the figure that matters. */
interface Sample {
  figures: string
  ways: string
  question: string
  blunt: string
}

const SAMPLES: Record<string, Record<string, Sample>> = {
  dinner: {
    steady: {
      figures: 'Dining Out is already $21.40 over, so $40 tonight would take it to -$61.40.',
      ways: 'Groceries could cover it and keep $147.20 for eight days, or tonight could be a night in.',
      question: 'Which matters more this week?',
      blunt:
        'Dining Out is already $21.40 over; tonight makes it -$61.40. Only Groceries could cover it, leaving $147.20.',
    },
    warm: {
      figures:
        'A dinner out sounds lovely after this week. Dining Out is already $21.40 over, though, so $40 more makes it -$61.40.',
      ways: 'Groceries could cover it and still have $147.20 for the next eight days.',
      question:
        'Is tonight about the food, or about getting out of the house? There might be a cheaper way to get the same night.',
      blunt:
        "I'll be straight with you: Dining Out is already $21.40 over, and tonight would make it -$61.40. Groceries is the only place it could come from, leaving $147.20.",
    },
    playful: {
      figures:
        "Dining Out has had a big month: it's $21.40 past the finish line, and tonight makes it -$61.40.",
      ways: 'Groceries is sitting on $187.20 and could pick up the tab, leaving $147.20.',
      question: 'So: chef tonight, or a table for two somewhere?',
      blunt:
        'Plot twist: Dining Out is already $21.40 over. Tonight makes it -$61.40, and Groceries ($147.20 after) would be paying.',
    },
    dry: {
      figures: 'Dining Out is $21.40 over. Ambitious. Another $40 makes it -$61.40.',
      ways: "Groceries could quietly absorb it and keep $147.20 for eight days of whatever's in the freezer.",
      question: 'Is the freezer really that bad?',
      blunt: 'Dining Out is $21.40 over. Tonight makes it -$61.40. Groceries pays, or nobody does.',
    },
    cheer: {
      figures:
        "You've kept Groceries in great shape, $187.20 with eight days to go! Dining Out is $21.40 over already, so tonight takes it to -$61.40.",
      ways: 'Move $40 from Groceries and you still have $147.20 there.',
      question: 'What would make tonight feel worth it?',
      blunt:
        "Straight up: Dining Out is $21.40 over, so tonight makes it -$61.40. Groceries can cover it and you'd still have $147.20!",
    },
    plain: {
      figures: 'Dining Out: -$21.40 now, -$61.40 after.',
      ways: 'Option: cover from Groceries ($187.20 → $147.20), or skip.',
      question: 'Worth it tonight?',
      blunt: 'Dining Out -$61.40 after. Groceries $147.20 if it covers.',
    },
  },
  tempted: {
    steady: {
      figures:
        '$249 from Fun Money would take it to -$69.00. Electronics has $310.00 and would keep $61.00.',
      ways: 'You could take it from Electronics, split it with Fun Money, or wait two weeks on the wishlist.',
      question: 'Would you want them at the full $329?',
      blunt: 'Fun Money alone would go to -$69.00. Electronics can take it and keep $61.00.',
    },
    warm: {
      figures:
        "Those are a good find, and $80 off is real money. Fun Money alone can't cover it, but Electronics has $310.00 and would keep $61.00.",
      ways: 'You could take it from Electronics, split it with your Fun Money, or put them on the wishlist for two weeks.',
      question: 'If they were back at $329, would you still want them?',
      blunt:
        "Honestly, Fun Money can't carry this one: it would be -$69.00. Electronics can, and keeps $61.00.",
    },
    playful: {
      figures:
        'Shiny! Fun Money would end at -$69.00, so it needs a sidekick: Electronics has $310.00 and keeps $61.00 after.',
      ways: 'Electronics alone, a Fun Money split, or two weeks on the wishlist to see if the itch lasts.',
      question: 'Would you still love them at full price?',
      blunt: 'Fun Money taps out at -$69.00. Electronics can handle it and keep $61.00.',
    },
    dry: {
      figures:
        "A sale. Of course. Fun Money can't afford them; it would sit at -$69.00. Electronics can, and keeps $61.00.",
      ways: 'Electronics, a split, or the wishlist, where impulses go to be reconsidered.',
      question: 'Would you pay $329?',
      blunt: 'Fun Money says no: -$69.00. Electronics says yes, with $61.00 to spare.',
    },
    cheer: {
      figures:
        'Love that you checked first! Electronics has $310.00, so these fit there and still leave $61.00.',
      ways: 'Take it from Electronics, split it, or park them on the wishlist for two weeks.',
      question: "What's got you excited about these?",
      blunt: 'Fun Money would hit -$69.00, but Electronics has you covered with $61.00 left!',
    },
    plain: {
      figures: 'Fun Money: $180.00 → -$69.00. Electronics: $310.00 → $61.00.',
      ways: 'Options: Electronics, split, or wishlist for two weeks.',
      question: 'Want them at $329?',
      blunt: 'Fun Money -$69.00. Electronics $61.00.',
    },
  },
  over: {
    steady: {
      figures: 'Dining Out had $150.00 and $171.40 has gone out, so it is $21.40 over.',
      ways: 'Three dinners in the last week made $113.10 of it. Groceries could cover the $21.40 and keep $165.80.',
      question: 'Want to cover it now, or leave it to next month?',
      blunt: 'Three dinners in the last week, $113.10 of the $171.40. That is the overspend.',
    },
    warm: {
      figures:
        "It's $21.40 over, and it happened mostly in one busy week: three dinners made $113.10 of it.",
      ways: 'Groceries could cover the $21.40 and still have $165.80.',
      question: 'Was that week an exception, or does $150 feel tight for how you eat out?',
      blunt: "It's mostly last week: three dinners came to $113.10 of the $171.40.",
    },
    playful: {
      figures:
        'Dining Out went $21.40 over, and the culprits are three dinners last week, $113.10 together.',
      ways: 'Groceries could cover it and keep $165.80.',
      question: 'Was it a celebration week?',
      blunt: 'Three dinners last week, $113.10. Case closed.',
    },
    dry: {
      figures: '$150.00 in, $171.40 out. Three dinners last week did most of the work: $113.10.',
      ways: 'Groceries can cover the $21.40 and keep $165.80.',
      question: 'Same again next month, or was that a one-off?',
      blunt: 'Three dinners last week. $113.10. Mystery solved.',
    },
    cheer: {
      figures: 'Only $21.40 over, very fixable! Three dinners last week made up $113.10 of it.',
      ways: 'Groceries can cover it and still keep $165.80.',
      question: 'Want to cover it now?',
      blunt: 'Easy one: three dinners last week, $113.10. Now you know!',
    },
    plain: {
      figures: 'Assigned $150.00, spent $171.40, over by $21.40.',
      ways: 'Cover from Groceries ($187.20 → $165.80).',
      question: 'Cover it?',
      blunt: '3 dinners last week: $113.10 of $171.40.',
    },
  },
}

/**
 * The sample answer in a voice at a directness: gentle says the figures, the
 * ways it could work and asks; balanced stops at the ways; blunt says the
 * one figure that matters. The same shape the coach's tones give a real
 * answer (`toneWording`).
 */
export function sampleAnswer(questionId: string, voice: string, tone: string): string {
  const sample = SAMPLES[questionId]?.[voice] ?? SAMPLES[questionId]?.warm
  if (!sample) return ''
  if (tone === 'blunt') return sample.blunt
  if (tone === 'balanced') return `${sample.figures}\n\n${sample.ways}`
  return `${sample.figures}\n\n${sample.ways}\n\n${sample.question}`
}

/** The directness line under the toggle: the coach's own wording. */
export function toneLine(tone: string): string {
  return toneWording(tone).desc
}
