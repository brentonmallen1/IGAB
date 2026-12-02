import { useState } from 'react'
import { SettingsToggle } from './SettingsToggle/SettingsToggle'
import { useServedSettings } from './useServedSettings'
import './AISettings.css'

const KEY = 'ai_web_enabled'
const PROXY_KEY = 'ai_web_flaresolverr_enabled'
const PROXY_HOST_KEY = 'ai_web_flaresolverr_host'
const PROXY_PORT_KEY = 'ai_web_flaresolverr_port'

/**
 * Whether the assistant may open a link someone pasted into the chat.
 *
 * Off as shipped: it is the one thing the chat does that leaves the house.
 * Which links it will open is the server's rule and is only described here.
 */
export function AIWebSettings() {
  const { value, isOn, save, toggle, busy } = useServedSettings()
  // Null until typed in: each field shows the served value, and a local edit
  // wins until it is saved.
  const [hostDraft, setHostDraft] = useState<string | null>(null)
  const [portDraft, setPortDraft] = useState<string | null>(null)
  const host = hostDraft ?? value(PROXY_HOST_KEY)
  const port = portDraft ?? value(PROXY_PORT_KEY)

  async function saveProxy() {
    // One after the other, and a draft is dropped only once it is saved, so
    // a refused host is still there to correct.
    if (hostDraft !== null && (await save(PROXY_HOST_KEY, hostDraft.trim()))) setHostDraft(null)
    if (portDraft !== null && (await save(PROXY_PORT_KEY, portDraft.trim()))) setPortDraft(null)
  }

  return (
    <div className="settings-subsection">
      <div className="settings-subsection__title">Links pasted into the chat</div>
      <SettingsToggle
        label="Let the assistant read a pasted link"
        desc="Off, a link is just text. On, the assistant can open a link someone pasted into the chat and read the page: its title, its description, a price if the page states one. Only pasted links; it cannot search, and it will not open an address on your own network. The site sees a request from this server, with nothing about you or your budget in it."
        checked={isOn(KEY)}
        disabled={busy}
        onChange={() => void toggle(KEY)}
      />

      {isOn(KEY) && (
        <>
          <SettingsToggle
            label="Load pages through FlareSolverr"
            desc="For sites that turn a plain request away. Uses a FlareSolverr you already run; if it is down or cannot load the page, the assistant asks the site directly, and failing that says it could not read the page. FlareSolverr is a browser of its own: it follows a page’s redirects and runs its scripts itself, so the rule about addresses on your own network is checked before and after it, not during."
            checked={isOn(PROXY_KEY)}
            disabled={busy}
            onChange={() => void toggle(PROXY_KEY)}
          />
          {isOn(PROXY_KEY) && (
            <div className="settings-row">
              <div>
                <label className="settings-row__label" htmlFor="ai-web-proxy-host">
                  FlareSolverr address
                </label>
                <div className="settings-row__desc">
                  The host name or IP address alone, and the port it listens on.
                  {!value(PROXY_HOST_KEY) && ' Until a host is set, pages are loaded directly.'}
                </div>
              </div>
              <div className="ai-settings__inline">
                <input
                  id="ai-web-proxy-host"
                  type="text"
                  className="settings-input"
                  value={host}
                  placeholder="flaresolverr.lan"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setHostDraft(e.target.value)}
                />
                <input
                  aria-label="FlareSolverr port"
                  type="text"
                  inputMode="numeric"
                  className="settings-input ai-settings__port"
                  value={port}
                  onChange={(e) => setPortDraft(e.target.value)}
                />
                <button
                  className="settings-btn settings-btn--secondary"
                  onClick={() => void saveProxy()}
                  disabled={(hostDraft === null && portDraft === null) || busy}
                >
                  Save
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
