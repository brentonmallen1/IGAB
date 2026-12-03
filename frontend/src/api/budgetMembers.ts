import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { apiClient } from './client'
import { ROOT } from './queryKeys'

export interface BudgetMember {
  user_id: string
  email: string
  display_name: string | null
  role: 'owner' | 'member'
}

// One request per operation. The Sharing dialog (one budget, many people)
// and Users → Budget access (one person, many budgets) both go through these.
async function fetchMembers(budgetId: string): Promise<BudgetMember[]> {
  const { data } = await apiClient.get<BudgetMember[]>(`/${budgetId}/members`)
  return data
}

function addMember(budgetId: string, userId: string): Promise<BudgetMember> {
  return apiClient
    .post<BudgetMember>(`/${budgetId}/members`, { user_id: userId })
    .then((r) => r.data)
}

function removeMember(budgetId: string, userId: string): Promise<unknown> {
  return apiClient.delete(`/${budgetId}/members/${userId}`)
}

function membersQuery(budgetId: string) {
  return { queryKey: [ROOT.budgetMembers, budgetId], queryFn: () => fetchMembers(budgetId) }
}

function invalidateMembership(qc: QueryClient, budgetIds: string[]) {
  for (const id of budgetIds) void qc.invalidateQueries({ queryKey: [ROOT.budgetMembers, id] })
  void qc.invalidateQueries({ queryKey: [ROOT.budgets] })
}

export function useBudgetMembers(budgetId: string | null) {
  return useQuery({ ...membersQuery(budgetId ?? ''), enabled: !!budgetId })
}

/** The members of each budget in `budgetIds`, keyed by budget id. A budget
 *  still loading is absent from the map. */
export function useMembersOfBudgets(budgetIds: string[]): {
  byBudget: Record<string, BudgetMember[]>
  isLoading: boolean
} {
  return useQueries({
    queries: budgetIds.map((id) => membersQuery(id)),
    combine: (results) => {
      const byBudget: Record<string, BudgetMember[]> = {}
      results.forEach((r, i) => {
        if (r.data) byBudget[budgetIds[i]] = r.data
      })
      return { byBudget, isLoading: results.some((r) => r.isLoading) }
    },
  })
}

export function useAddBudgetMember(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (userId: string) => addMember(budgetId, userId),
    onSuccess: () => {
      invalidateMembership(qc, [budgetId])
    },
  })
}

export function useRemoveBudgetMember(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (userId: string) => removeMember(budgetId, userId),
    onSuccess: () => {
      invalidateMembership(qc, [budgetId])
    },
  })
}

/** Give one person some budgets and take others away. Runs one request per
 *  budget; whatever went through before a failure stays, and every budget
 *  touched is refetched either way so the panel shows what really happened. */
export function useChangeBudgetAccess() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      userId,
      add,
      remove,
    }: {
      userId: string
      add: string[]
      remove: string[]
    }) => {
      for (const id of add) await addMember(id, userId)
      for (const id of remove) await removeMember(id, userId)
    },
    onSettled: (_data, _err, { add, remove }) => {
      invalidateMembership(qc, [...add, ...remove])
    },
  })
}
