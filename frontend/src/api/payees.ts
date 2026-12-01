import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from './client'
import type { BulkActionResult, Payee } from '../types'
import { ROOT } from './queryKeys'
import { reportBulkFailures } from './reportBulkFailures'
import { fromCents } from '../utils/money'

export interface PayeeWithCount extends Payee {
  transaction_count: number
  /** ISO date of the payee's most recent transaction, null if never used */
  last_used: string | null
  /** Live scheduled transactions naming this payee. Served — a payee with no
   *  transactions yet may be the one a schedule is about to post under, and
   *  the client has no other way to know (`get_all_with_counts`). */
  scheduled_count: number
}

export interface NearbyPayee {
  id: string
  name: string
  default_category_id: string | null
  distance_m: number
  visit_count: number
  last_date: string
}

export function useNearbyPayees(
  budgetId: string | null,
  coords: { latitude: number; longitude: number } | null
) {
  return useQuery({
    queryKey: [ROOT.nearbyPayees, budgetId, coords?.latitude, coords?.longitude],
    queryFn: async () => {
      const { data } = await apiClient.get<NearbyPayee[]>(`/${budgetId}/payees/nearby`, {
        params: { lat: coords!.latitude, lng: coords!.longitude },
      })
      return data
    },
    enabled: !!budgetId && !!coords,
    staleTime: 60_000,
  })
}

/**
 * The category Save would file a new row to for this payee and signed amount
 * (backend `TransactionService.guess_category_for` — the same function the
 * create path calls). Null when the server would leave it blank. Disabled
 * until all three inputs are present.
 */
export function usePayeeCategoryGuess(
  budgetId: string | null,
  payeeId: string | null,
  cents: number | null
) {
  return useQuery({
    queryKey: [ROOT.payeeCategoryGuess, budgetId, payeeId, cents],
    queryFn: async () => {
      const { data } = await apiClient.get<{ category_id: string | null }>(
        `/${budgetId}/payees/${payeeId}/category-guess`,
        { params: { amount: fromCents(cents!).toFixed(2) } }
      )
      return data.category_id
    },
    enabled: !!budgetId && !!payeeId && cents !== null,
    staleTime: 30_000,
  })
}

export function usePayees(budgetId: string | null) {
  return useQuery({
    queryKey: [ROOT.payees, budgetId],
    queryFn: async () => {
      const { data } = await apiClient.get<PayeeWithCount[]>(`/${budgetId}/payees`)
      return data
    },
    enabled: !!budgetId,
    staleTime: 60_000,
  })
}

export function useCreatePayee(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (name: string) =>
      apiClient.post<Payee>(`/${budgetId}/payees`, { name }).then((r) => r.data),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [ROOT.payees, budgetId] }),
  })
}

export function useUpdatePayee(budgetId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      id,
      ...body
    }: {
      id: string
      name?: string
      default_category_id?: string
      mapping_samples?: string[]
      match_pattern?: string | null
    }) => apiClient.patch<Payee>(`/payees/${id}`, body).then((r) => r.data),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [ROOT.payees, budgetId] }),
  })
}

export function useDeletePayee(budgetId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/payees/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.payees, budgetId] })
      qc.invalidateQueries({ queryKey: [ROOT.transactions] })
    },
  })
}

/**
 * Delete several payees as one undoable step. The result carries the
 * change-log batch for the toast's Undo, and each payee the server would not
 * delete (a transfer payee, one already gone) is reported, not swallowed.
 */
export function useBulkDeletePayees(budgetId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (payeeIds: string[]) => {
      const { data } = await apiClient.post<BulkActionResult>(`/${budgetId}/payees/bulk-delete`, {
        payee_ids: payeeIds,
      })
      return data
    },
    onSuccess: (result) => {
      reportBulkFailures(result, 'deleted')
      qc.invalidateQueries({ queryKey: [ROOT.payees, budgetId] })
      qc.invalidateQueries({ queryKey: [ROOT.transactions] })
    },
  })
}

export function useMergePayee(budgetId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ sourceId, targetId }: { sourceId: string; targetId: string }) => {
      const { data } = await apiClient.post<{ change_id: string }>(`/payees/${sourceId}/merge`, {
        target_id: targetId,
      })
      return data
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.payees, budgetId] })
      qc.invalidateQueries({ queryKey: [ROOT.transactions] })
    },
  })
}

export interface DuplicatePayeeEntry {
  id: string
  name: string
  transaction_count: number
}

export interface DuplicatePayeeGroup {
  payees: DuplicatePayeeEntry[]
  similarity: number
}

export function useFetchPayeeDuplicates(budgetId: string | null) {
  return useMutation({
    mutationFn: async (threshold: number) => {
      if (!budgetId) throw new Error('No budget selected')
      const { data } = await apiClient.get<DuplicatePayeeGroup[]>(
        `/${budgetId}/payees/duplicates`,
        {
          params: { threshold },
        }
      )
      return data
    },
  })
}
