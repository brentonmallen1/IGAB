import toast from 'react-hot-toast'
import { useDeleteConversation } from '../../../api/aiChat'
import { apiErrorMessage } from '../../../api/client'
import { confirmAsync } from '../../../stores/confirmStore'
import { useUIStore } from '../../../stores/uiStore'

/**
 * Delete a conversation, asking first: the one way to do it, from the chat
 * list in the panel and from AI Activity → Chats alike. Any tab still showing
 * it closes. Resolves true when it was deleted.
 */
export function useDeleteChat(budgetId: string | null) {
  const remove = useDeleteConversation(budgetId)
  const closeTabs = useUIStore((s) => s.closeChatConversation)

  return async function deleteChat(conversationId: string, title: string): Promise<boolean> {
    const ok = await confirmAsync({
      title: `Delete “${title}”?`,
      message: 'The messages are removed. The model calls behind them stay in Model calls.',
      confirmLabel: 'Delete',
      destructive: true,
    })
    if (!ok) return false
    try {
      await remove.mutateAsync(conversationId)
    } catch (err) {
      toast.error(apiErrorMessage(err, 'The chat could not be deleted.'))
      return false
    }
    closeTabs(conversationId)
    return true
  }
}
