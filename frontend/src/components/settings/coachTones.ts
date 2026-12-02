/**
 * What each coaching tone is called, and what choosing it means.
 *
 * The tones themselves are the server's (`ai/coach.py`), served with the
 * account as `coach_tones`; the page lists what it is served, in that order.
 * This is only their wording. A tone a newer server adds is shown by its own
 * name until it has one here.
 */

interface ToneWording {
  label: string
  desc: string
}

const TONES: Record<string, ToneWording> = {
  gentle: {
    label: 'Gentle',
    desc: 'Warm and unhurried. Gives you the figures, then asks one question at a time.',
  },
  balanced: {
    label: 'Balanced',
    desc: 'Plain and friendly. The figures first, and a question or two.',
  },
  blunt: {
    label: 'Blunt',
    desc: 'Leads with the figure that matters and says it straight. Few questions, if any.',
  },
}

export function toneWording(tone: string): ToneWording {
  return TONES[tone] ?? { label: tone, desc: '' }
}

/** Said under the setting, whatever the tone: the one thing none of them do. */
export const COACH_PROMISE =
  'Whichever you pick, it gives you the figures and leaves the decision to you. It never says whether you should buy something.'
