import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { invalidateMembership } from './budgetMembers'
import { apiClient } from './client'
import { ROOT } from './queryKeys'

export interface ManagedUser {
  id: string
  email: string
  display_name: string | null
  is_admin: boolean
  is_active: boolean
  /** Credential owned by ADMIN_PASSWORD — no in-app reset/deactivate. */
  is_env_admin: boolean
  /** Whether you may grant or remove this account's admin rights. The
   *  server's verdict (`users.admin_rights_locked`), never worked out here. */
  can_change_admin: boolean
}

export function useUsers() {
  return useQuery({
    queryKey: [ROOT.users],
    queryFn: async () => {
      const { data } = await apiClient.get<ManagedUser[]>('/users')
      return data
    },
  })
}

export function useCreateUser() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: {
      email: string
      password: string
      display_name?: string | null
      /** Budgets they can use from their first sign-in; each must be yours. */
      budget_ids?: string[]
    }) => apiClient.post<ManagedUser>('/users', body).then((r) => r.data),
    onSuccess: (_user, { budget_ids }) => {
      void qc.invalidateQueries({ queryKey: [ROOT.users] })
      if (budget_ids?.length) invalidateMembership(qc, budget_ids)
    },
  })
}

export function useUpdateUser() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      id,
      ...body
    }: {
      id: string
      display_name?: string | null
      is_active?: boolean
      /** Admin password reset. */
      password?: string
      /** Grant or remove administrator rights. */
      is_admin?: boolean
    }) => apiClient.patch<ManagedUser>(`/users/${id}`, body).then((r) => r.data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [ROOT.users] })
      // Renaming yourself: the sidebar and the chat both say who you are.
      void qc.invalidateQueries({ queryKey: [ROOT.currentUser] })
    },
  })
}
