import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useTestAIConnection, useOllamaModels } from '../../api/ai'
import { useSettings, useUpdateSetting } from '../../api/settings'
import { AIModelSettings } from './AIModelSettings'
import { AIActionSettings } from './AIActionSettings'
import { AIAssistantSettings } from './AIAssistantSettings'
import { AIMemorySettings } from './AIMemorySettings'
import { AIWebSettings } from './AIWebSettings'
import { AIAdvancedSettings } from './AIAdvancedSettings'
import { AIPromptSettings } from './AIPromptSettings'
import { AICoachSettings } from './AICoachSettings'
import { AI_SETTINGS_TABS, resolveAITab, type AISettingsTab } from './aiSettingsTabs'
import './AISettingsPanel.css'
import { SettingsToggle } from './SettingsToggle/SettingsToggle'

/**
 * The AI section's body, in the order a person sets it up: switch it on, point it
 * at Ollama, choose models, tune the assistant, and only then the knobs
 * most households never touch. Each group has a title, because one long
 * column of rows hid the model overrides well enough that people asked
 * where they were.
 */
export function AISettingsPanel() {
  const { data: appSettings } = useSettings()
  const updateSetting = useUpdateSetting()
  const testConnection = useTestAIConnection()
  const { refetch: refetchModels } = useOllamaModels()

  const aiEnabled = appSettings?.find((s) => s.key === 'ai_enabled')?.value === 'true'
  const ollamaHost = appSettings?.find((s) => s.key === 'ollama_host')?.value ?? ''

  const [editHost, setEditHost] = useState('')
  const [editing, setEditing] = useState(false)
  const [retentionDraft, setRetentionDraft] = useState<string | null>(null)
  // A link can name a tab (`aiSettingsHref('assistant')`); it holds until a
  // tab is picked here, which drops it from the address.
  const [searchParams, setSearchParams] = useSearchParams()
  const linked = searchParams.get('tab')
  const [picked, setPicked] = useState<AISettingsTab | null>(null)
  const tab = picked ?? resolveAITab(linked)
  const active = AI_SETTINGS_TABS.find((t) => t.id === tab) ?? AI_SETTINGS_TABS[0]
  function setTab(id: AISettingsTab) {
    setPicked(id)
    if (linked) setSearchParams({}, { replace: true })
  }

  const retentionDays =
    appSettings?.find((s) => s.key === 'ai_activity_retention_days')?.value ?? '30'
  // Shows the server value until typed in; the draft wins until saved.
  const editRetention = retentionDraft ?? retentionDays
  const retentionValid = /^\d+$/.test(editRetention)

  async function saveRetention() {
    await updateSetting.mutateAsync({
      key: 'ai_activity_retention_days',
      value: String(parseInt(editRetention, 10)),
    })
    setRetentionDraft(null)
    toast.success('Saved')
  }

  async function toggleEnabled() {
    const newValue = aiEnabled ? 'false' : 'true'
    await updateSetting.mutateAsync({ key: 'ai_enabled', value: newValue })
    if (newValue === 'true') {
      const result = await testConnection.mutateAsync()
      if (result.available) {
        toast.success('AI connected')
        refetchModels()
      } else {
        toast.error('AI enabled but Ollama not reachable — check the host')
      }
    }
  }

  async function saveHost() {
    if (!editHost.trim()) return
    await updateSetting.mutateAsync({ key: 'ollama_host', value: editHost.trim() })
    setEditing(false)
    const result = await testConnection.mutateAsync()
    if (result.available) {
      toast.success('Connected to Ollama')
      refetchModels()
    } else {
      toast.error('Could not connect to Ollama at this host')
    }
  }

  async function handleTestConnection() {
    const result = await testConnection.mutateAsync()
    if (result.available) {
      toast.success('Connected to Ollama')
      refetchModels()
    } else {
      toast.error('Could not connect — is Ollama running?')
    }
  }

  // The section's title and the nav carry the connection badge (see
  // AIStatusBadge); the body is the settings themselves.
  return (
    <>
      <SettingsToggle
        label="Enable AI features"
        desc="Receipt scanning, category suggestions, natural-language entry, and the budget assistant. Everything runs on your own Ollama server."
        checked={aiEnabled}
        disabled={updateSetting.isPending}
        onChange={() => void toggleEnabled()}
      />

      {aiEnabled && (
        <>
          <nav className="ai-tabs" aria-label="AI settings">
            {AI_SETTINGS_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`ai-tabs__tab ${t.id === tab ? 'ai-tabs__tab--active' : ''}`}
                aria-current={t.id === tab ? 'page' : undefined}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </nav>
          <p className="ai-tabs__blurb">{active.blurb}</p>

          {/* Every tab stays mounted, the inactive ones hidden: a prompt being
              edited in one must survive a look at another. */}
          <div hidden={tab !== 'connection'}>
            <div className="settings-row">
              <div className="ai-panel__host">
                <label className="settings-row__label" htmlFor="ai-host">
                  Ollama host
                </label>
                {!editing ? (
                  <div className="settings-row__desc">{ollamaHost || 'http://localhost:11434'}</div>
                ) : (
                  <input
                    id="ai-host"
                    type="text"
                    className="settings-input"
                    value={editHost}
                    onChange={(e) => setEditHost(e.target.value)}
                    placeholder="http://localhost:11434"
                    autoFocus
                  />
                )}
              </div>
              {!editing ? (
                <div className="ai-panel__actions">
                  <button
                    className="settings-btn settings-btn--secondary"
                    onClick={() => {
                      // Seeded when editing starts, not synced by an effect.
                      setEditHost(ollamaHost)
                      setEditing(true)
                    }}
                  >
                    Edit
                  </button>
                  <button
                    className="settings-btn settings-btn--secondary"
                    onClick={handleTestConnection}
                    disabled={testConnection.isPending}
                  >
                    {testConnection.isPending ? 'Testing…' : 'Test connection'}
                  </button>
                </div>
              ) : (
                <div className="ai-panel__actions">
                  <button className="settings-btn settings-btn--primary" onClick={saveHost}>
                    Save
                  </button>
                  <button
                    className="settings-btn settings-btn--secondary"
                    onClick={() => {
                      setEditing(false)
                      setEditHost(ollamaHost)
                    }}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>

            <AIModelSettings />
            <AIAdvancedSettings />
          </div>

          <div hidden={tab !== 'assistant'}>
            <AIAssistantSettings />
            <AIActionSettings />
            <AIMemorySettings />
            <AIWebSettings />
            <AIPromptSettings group="assistant" />
          </div>

          <div hidden={tab !== 'coach'}>
            <AICoachSettings />
          </div>

          <div hidden={tab !== 'receipts'}>
            <AIPromptSettings group="receipts" />
          </div>

          <div hidden={tab !== 'activity'}>
            <div className="settings-subsection">
              <div className="settings-subsection__title">Activity log</div>
              <div className="settings-row">
                <div>
                  <label className="settings-row__label" htmlFor="ai-retention">
                    Keep finished entries for
                  </label>
                  <div className="settings-row__desc">
                    Scans, model calls and their stored prompts older than this are cleaned up
                    nightly. 0 keeps them forever. Transactions, receipt images and chat history are
                    never touched.
                  </div>
                </div>
                <div className="ai-panel__actions">
                  <input
                    id="ai-retention"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    className="settings-input ai-panel__retention-input"
                    value={editRetention}
                    onChange={(e) => setRetentionDraft(e.target.value)}
                  />
                  <span className="ai-panel__retention-unit">days</span>
                  <button
                    className="settings-btn settings-btn--secondary"
                    onClick={() => void saveRetention()}
                    disabled={!retentionValid || updateSetting.isPending}
                  >
                    Save
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </>
  )
}
