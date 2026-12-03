import { useState, type ChangeEvent } from 'react'
import { useCheckWebLoader } from '../../api/ai'
import { apiErrorMessage } from '../../api/client'
import { SettingsToggle } from './SettingsToggle/SettingsToggle'
import { useServedSettings } from './useServedSettings'
import './AISettings.css'

const KEY = 'ai_web_enabled'
const BROWSER_KEY = 'ai_web_browser_enabled'
const BROWSER_ADDRESS_KEY = 'ai_web_browser_address'
const BROWSER_TOKEN_KEY = 'ai_web_browser_token'
const SCREENSHOTS_KEY = 'ai_web_screenshots'
/** Served as set or not, never their value (`settings_service.WRITE_ONLY`). */
const WRITE_ONLY: ReadonlySet<string> = new Set([BROWSER_TOKEN_KEY])
const PROXY_KEY = 'ai_web_flaresolverr_enabled'
const PROXY_HOST_KEY = 'ai_web_flaresolverr_host'
const PROXY_PORT_KEY = 'ai_web_flaresolverr_port'

type Served = ReturnType<typeof useServedSettings>

/**
 * Typed-in values not yet saved. Null until typed in: each field shows the
 * served value, and a local edit wins until it is saved.
 */
function useDrafts({ value, save }: Served, writeOnly: ReadonlySet<string>) {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  return {
    field: (key: string) => drafts[key] ?? value(key),
    edit: (key: string) => (e: ChangeEvent<HTMLInputElement>) =>
      setDrafts((d) => ({ ...d, [key]: e.target.value })),
    dirty: (keys: string[]) => keys.some((k) => k in drafts),
    /** One after the other, and a draft is dropped only once it is saved, so
     *  a refused value is still there to correct. Resolves to whether all
     *  were saved. */
    async saveAll(keys: string[]): Promise<boolean> {
      let all = true
      for (const key of keys) {
        if (!(key in drafts)) continue
        const next = drafts[key].trim()
        // A write-only field shows blank whatever is saved: blank there is
        // "leave it", and forgetting it is its own button.
        if (writeOnly.has(key) && !next) {
          setDrafts(({ [key]: _, ...rest }) => rest)
          continue
        }
        if (await save(key, next)) {
          setDrafts(({ [key]: _, ...rest }) => rest)
        } else {
          all = false
        }
      }
      return all
    },
  }
}

/** Loads a known page through one loader alone and says how it went. */
function LoaderTest({
  via,
  before,
}: {
  via: 'browser' | 'flaresolverr'
  before: () => Promise<boolean>
}) {
  const check = useCheckWebLoader()
  const result = check.data
  return (
    <div className="ai-web-loaders__test">
      <button
        className="settings-btn settings-btn--secondary"
        onClick={() => void before().then((saved) => saved && check.mutate(via))}
        disabled={check.isPending}
      >
        {check.isPending ? 'Testing…' : 'Test'}
      </button>
      <span role="status">
        {check.isError && (
          <span className="ai-web-loaders__fail">
            {apiErrorMessage(check.error, 'Test failed')}
          </span>
        )}
        {result?.ok && (
          <span className="ai-web-loaders__ok">
            Loaded “{result.title}” in {result.seconds} s
          </span>
        )}
        {result && !result.ok && <span className="ai-web-loaders__fail">{result.message}</span>}
      </span>
    </div>
  )
}

/**
 * Whether the assistant may open a link someone pasted into the chat, and
 * the ways a page may be loaded.
 *
 * Off as shipped: it is the one thing the chat does that leaves the house.
 * Which links it will open, and the order the loaders are tried in, are the
 * server's rules and are only described here.
 */
export function AIWebSettings() {
  const served = useServedSettings()
  const { value, isOn, isSet, save, toggle, busy } = served
  const drafts = useDrafts(served, WRITE_ONLY)
  const browserKeys = [BROWSER_ADDRESS_KEY, BROWSER_TOKEN_KEY]
  const proxyKeys = [PROXY_HOST_KEY, PROXY_PORT_KEY]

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
          <div className="settings-row">
            <div>
              <div className="settings-row__label">How pages are loaded</div>
              <div className="settings-row__desc">
                Tried in this order, skipping any that are off. A direct request is always the last
                resort, and if nothing loads the page the assistant says so and answers anyway.
              </div>
            </div>
          </div>
          <ol className="ai-web-loaders">
            <li className="ai-web-loaders__item">
              <SettingsToggle
                label="A headless browser (Obscura or Chrome)"
                desc="Runs the page like a real browser, so it gets past more bot checks. Every page and file it asks for is checked first, and any on your own network is blocked. A page’s scripts can still open a live connection the check does not see, so run it where it cannot reach your other services; Obscura refuses those addresses itself."
                checked={isOn(BROWSER_KEY)}
                disabled={busy}
                onChange={() => void toggle(BROWSER_KEY)}
              />
              {isOn(BROWSER_KEY) && (
                <div className="settings-row">
                  <div>
                    <label className="settings-row__label" htmlFor="ai-web-browser-address">
                      Browser address
                    </label>
                    <div className="settings-row__desc">
                      Its DevTools address: ws://obscura.lan:9222 for Obscura,
                      http://chrome.lan:9222 for Chrome. Obscura also needs the token it was started
                      with; it is kept on the server and never shown again.
                      {!value(BROWSER_ADDRESS_KEY) &&
                        ' Until an address is set, the browser is skipped.'}
                    </div>
                  </div>
                  <div className="ai-web-loaders__fields">
                    <input
                      id="ai-web-browser-address"
                      type="text"
                      className="settings-input"
                      value={drafts.field(BROWSER_ADDRESS_KEY)}
                      placeholder="ws://obscura.lan:9222"
                      autoComplete="off"
                      spellCheck={false}
                      onChange={drafts.edit(BROWSER_ADDRESS_KEY)}
                    />
                    <input
                      aria-label="Browser token"
                      type="password"
                      className="settings-input"
                      value={drafts.field(BROWSER_TOKEN_KEY)}
                      placeholder={
                        isSet(BROWSER_TOKEN_KEY) ? 'Token saved — type to replace' : 'Token, if any'
                      }
                      autoComplete="new-password"
                      onChange={drafts.edit(BROWSER_TOKEN_KEY)}
                    />
                    <div className="ai-settings__inline">
                      <button
                        className="settings-btn settings-btn--secondary"
                        onClick={() => void drafts.saveAll(browserKeys)}
                        disabled={!drafts.dirty(browserKeys) || busy}
                      >
                        Save
                      </button>
                      {isSet(BROWSER_TOKEN_KEY) && (
                        <button
                          className="settings-btn settings-btn--secondary"
                          onClick={() => void save(BROWSER_TOKEN_KEY, '')}
                          disabled={busy}
                        >
                          Forget token
                        </button>
                      )}
                      <LoaderTest via="browser" before={() => drafts.saveAll(browserKeys)} />
                    </div>
                  </div>
                </div>
              )}
              {isOn(BROWSER_KEY) && (
                <SettingsToggle
                  label="Keep a picture of each page read"
                  desc="A screenshot beside each price the browser reads, as a record of what the page said that day. Kept on this server with the attachments; each link keeps its latest readings, and older ones go with their pictures."
                  checked={isOn(SCREENSHOTS_KEY)}
                  disabled={busy}
                  onChange={() => void toggle(SCREENSHOTS_KEY)}
                />
              )}
            </li>

            <li className="ai-web-loaders__item">
              <SettingsToggle
                label="FlareSolverr"
                desc="For sites behind a Cloudflare check. Uses a FlareSolverr you already run. It is a browser of its own: it follows a page’s redirects and runs its scripts itself, so the rule about addresses on your own network is checked before and after it, not during."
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
                      {!value(PROXY_HOST_KEY) && ' Until a host is set, FlareSolverr is skipped.'}
                    </div>
                  </div>
                  <div className="ai-web-loaders__fields">
                    <div className="ai-settings__inline">
                      <input
                        id="ai-web-proxy-host"
                        type="text"
                        className="settings-input"
                        value={drafts.field(PROXY_HOST_KEY)}
                        placeholder="flaresolverr.lan"
                        autoComplete="off"
                        spellCheck={false}
                        onChange={drafts.edit(PROXY_HOST_KEY)}
                      />
                      <input
                        aria-label="FlareSolverr port"
                        type="text"
                        inputMode="numeric"
                        className="settings-input ai-settings__port"
                        value={drafts.field(PROXY_PORT_KEY)}
                        onChange={drafts.edit(PROXY_PORT_KEY)}
                      />
                    </div>
                    <div className="ai-settings__inline">
                      <button
                        className="settings-btn settings-btn--secondary"
                        onClick={() => void drafts.saveAll(proxyKeys)}
                        disabled={!drafts.dirty(proxyKeys) || busy}
                      >
                        Save
                      </button>
                      <LoaderTest via="flaresolverr" before={() => drafts.saveAll(proxyKeys)} />
                    </div>
                  </div>
                </div>
              )}
            </li>

            <li className="ai-web-loaders__item">
              <div className="settings-row">
                <div>
                  <div className="settings-row__label">Directly from this server</div>
                  <div className="settings-row__desc">
                    Always on. A plain request, with every address checked at each step.
                  </div>
                </div>
              </div>
            </li>
          </ol>
        </>
      )}
    </div>
  )
}
