import toast from 'react-hot-toast'
import { useSettings, useUpdateSetting } from '../../api/settings'
import { apiErrorMessage } from '../../api/client'

/**
 * The household's settings as the server serves them, and the one way a
 * settings section writes one.
 *
 * The server serves every setting, defaults included, so a section shows what
 * is in force and keeps no fallback of its own; and it is the server that
 * says whether a value is acceptable, so a refusal is shown in its words.
 */
export function useServedSettings() {
  const { data: settings } = useSettings()
  const updateSetting = useUpdateSetting()
  const value = (key: string) => settings?.find((s) => s.key === key)?.value ?? ''
  const isOn = (key: string) => value(key) === 'true'
  /** A write-only setting is served as saved or not, never its value. */
  const isSet = (key: string) => settings?.find((s) => s.key === key)?.is_set === true

  /** Resolves to whether it was saved. */
  async function save(key: string, next: string): Promise<boolean> {
    try {
      await updateSetting.mutateAsync({ key, value: next })
      return true
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Save failed'))
      return false
    }
  }

  return {
    value,
    isOn,
    isSet,
    save,
    toggle: (key: string) => save(key, isOn(key) ? 'false' : 'true'),
    /** Not until the served values are in — a switch would otherwise show
     *  "off" for a moment over a setting that is on — nor mid-save. */
    busy: !settings || updateSetting.isPending,
  }
}
