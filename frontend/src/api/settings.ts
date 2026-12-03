import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from './client'
import { ROOT } from './queryKeys'

export interface AppSetting {
  key: string
  value: string | null
  /** Whether a stored override exists (vs env/default) */
  is_overridden?: boolean | null
  default_value?: string | null
  /** Write-only settings (a token): whether one is saved. Their value is
   *  never served, so `value` is empty. */
  is_set?: boolean | null
  /** Prompt settings only: the {placeholders} the template may use, served
   *  from the backend's one registry. */
  placeholders?: string[] | null
}

export async function fetchSettings(): Promise<AppSetting[]> {
  const { data } = await apiClient.get<AppSetting[]>('/settings')
  return data
}

export function useSettings() {
  return useQuery({
    queryKey: [ROOT.settings],
    queryFn: fetchSettings,
    staleTime: 60_000,
    // app_settings is a global singleton shared by every device in the
    // household, and the app-wide default is refetchOnWindowFocus: false —
    // without these, a change made on the phone never appears on a desktop
    // Settings page that is already open (and vice versa).
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  })
}

export function useUpdateSetting() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ key, value }: { key: string; value: string }) =>
      apiClient.put<AppSetting>(`/settings/${key}`, { value }).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.settings] })
      // /ai/status derives from settings (model, host, resolved receipt
      // model) and caches for 5 minutes — a model change must show up in the
      // "receipts are scanned by" line immediately, not five minutes later.
      qc.invalidateQueries({ queryKey: [ROOT.aiStatus] })
      // /auth/me serves the voice in force, which is the household's for
      // anyone who has not picked their own.
      qc.invalidateQueries({ queryKey: [ROOT.currentUser] })
    },
  })
}

/** Remove a stored override — the setting reverts to its default. */
export function useResetSetting() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (key: string) =>
      apiClient.delete<AppSetting>(`/settings/${key}`).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.settings] })
      qc.invalidateQueries({ queryKey: [ROOT.aiStatus] })
    },
  })
}
