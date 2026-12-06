import { useState } from 'react'
import { ChevronDown, ChevronUp, RotateCcw } from 'lucide-react'
import toast from 'react-hot-toast'
import { useResetSetting, useSettings, useUpdateSetting } from '../../api/settings'
import './AISettings.css'
import { Button, Field, Textarea } from '../ui'

// Labels and where each prompt runs — copy about the UI, so it lives with the
// UI. Which placeholders a prompt takes is served with the setting, from the
// backend's one registry.
/** Which settings tab a prompt is edited in: what it is the voice of. */
export type PromptGroup = 'receipts' | 'assistant' | 'coach'

const PROMPT_TASKS: Array<{ key: string; label: string; usage: string; group: PromptGroup }> = [
  {
    key: 'ai_prompt_receipt_gate',
    label: 'Receipt gate (is this a receipt?)',
    usage:
      'Runs first on every receipt photo — from Quick Add or the transaction editor’s Receipt tab — and decides whether the image is a receipt at all before the expensive read.',
    group: 'receipts',
  },
  {
    key: 'ai_prompt_receipt_extract',
    label: 'Receipt extraction',
    usage:
      'Reads a receipt photo into a draft transaction — payee, total, date, category, line items and a suggested split — once the gate has passed.',
    group: 'receipts',
  },
  {
    key: 'ai_prompt_nl_parse',
    label: 'Natural-language entry',
    usage:
      'Turns a typed or dictated sentence into a draft transaction: the natural-language entry in Quick Add and in the transaction editor.',
    group: 'receipts',
  },
  {
    key: 'ai_prompt_suggest_category',
    label: 'Category suggestion',
    usage: 'Answers the AI Suggest button beside the category field in the transaction editor.',
    group: 'receipts',
  },
  {
    key: 'ai_prompt_suggest_regex',
    label: 'Match pattern suggestion',
    usage:
      'Answers the AI button beside a payee’s match pattern — in the Payees page editor and the merge dialog — with up to three candidate patterns, tightest first.',
    group: 'receipts',
  },
  {
    key: 'ai_prompt_chat_system',
    label: 'The assistant’s instructions',
    usage:
      'What the chat is told before every conversation. Who is asking, their personality, what it may change and the rules that keep its figures honest are added whatever this says.',
    group: 'assistant',
  },
  {
    key: 'ai_prompt_coach',
    label: 'The coach’s opening',
    usage:
      'How the assistant carries itself when someone is weighing a purchase. {name} is who is asking. Never giving a verdict, quoting figures only as the app works them out, and never sending anyone to a professional are added whatever this says.',
    group: 'coach',
  },
  {
    key: 'ai_prompt_coach_questions',
    label: 'Questions it draws on',
    usage:
      'Ideas, one per line, that the coach picks from and puts in its own words, at most a few per conversation. Lines starting with # are headings. Leave it empty for the shipped list.',
    group: 'coach',
  },
]

function PromptCard({ taskKey, label, usage }: { taskKey: string; label: string; usage: string }) {
  const { data: settings } = useSettings()
  const updateSetting = useUpdateSetting()
  const resetSetting = useResetSetting()
  const setting = settings?.find((s) => s.key === taskKey)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)

  const value = draft ?? setting?.value ?? ''
  const placeholders = setting?.placeholders ?? []
  const isOverridden = setting?.is_overridden === true
  const dirty = draft !== null && draft !== (setting?.value ?? '')

  async function handleSave() {
    if (draft === null) return
    await updateSetting.mutateAsync({ key: taskKey, value: draft })
    setDraft(null)
    toast.success('Prompt saved')
  }

  // Two ways back to the shipped prompt: throw away an unsaved edit, or
  // delete a saved override. Either way the default text is what remains.
  async function handleRevert() {
    if (isOverridden) {
      await resetSetting.mutateAsync(taskKey)
      toast.success('Reverted to default')
    }
    setDraft(null)
  }

  return (
    <div className="ai-prompt-card">
      <button
        type="button"
        className="ai-prompt-card__header"
        data-raw-control="row"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        <span className="ai-prompt-card__heading">
          <span className="ai-prompt-card__label">{label}</span>
          {/* Where it runs, visible without opening the card — a prompt you
              cannot place is one you will not dare to edit. */}
          <span className="ai-prompt-card__usage">{usage}</span>
        </span>
        {isOverridden && <span className="ai-prompt-card__edited">edited</span>}
      </button>
      {open && (
        <div className="ai-prompt-card__body">
          <div className="ai-prompt-card__placeholders">
            Placeholders:{' '}
            {placeholders.length === 0 ? (
              <em>none</em>
            ) : (
              placeholders.map((p) => <code key={p}>{p}</code>)
            )}
          </div>
          {/* The card's header already names it. */}
          <Field label={label} hideLabel>
            <Textarea
              className="ai-settings__json ai-prompt-card__textarea"
              value={value}
              onChange={(e) => setDraft(e.target.value)}
              rows={10}
              spellCheck={false}
            />
          </Field>
          <div className="ai-settings__json-actions">
            <Button
              onClick={() => void handleRevert()}
              disabled={(!isOverridden && !dirty) || resetSetting.isPending}
              title={
                isOverridden
                  ? 'Delete your override and use the shipped prompt'
                  : 'Discard unsaved edits'
              }
            >
              <RotateCcw size={12} />
              {isOverridden ? 'Revert to default' : 'Discard changes'}
            </Button>
            <Button
              variant="primary"
              onClick={() => void handleSave()}
              disabled={!dirty || updateSetting.isPending}
            >
              Save
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * The prompts behind each AI task, viewable and editable. Only overrides are
 * stored — reverting deletes the override and the shipped default returns
 * (including future improvements to it).
 */
export function AIPromptSettings({ group }: { group: PromptGroup }) {
  return (
    <div className="ai-settings">
      {group === 'receipts' && (
        <div className="settings-row">
          <div>
            <div className="settings-row__label">Prompts</div>
            <div className="settings-row__desc">
              Tune what the model is asked for each task; each card says where that task runs.
              Broken placeholders fall back to the default prompt rather than breaking the feature.
            </div>
          </div>
        </div>
      )}
      {PROMPT_TASKS.filter((t) => t.group === group).map((t) => (
        <PromptCard key={t.key} taskKey={t.key} label={t.label} usage={t.usage} />
      ))}
    </div>
  )
}
