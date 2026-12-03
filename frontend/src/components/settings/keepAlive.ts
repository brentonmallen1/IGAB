/**
 * How long Ollama keeps a model loaded after a request: the labels for the
 * choices `backend/src/igab/ai/keep_alive.py` allows. The server validates
 * the value; this only names each one. Both test suites check the list
 * against `shared/ai_keep_alive.json`.
 */
export const KEEP_ALIVE_SETTING = 'ai_keep_alive'

export const KEEP_ALIVE_DEFAULT = '30m'

export const KEEP_ALIVE_CHOICES: { value: string; label: string }[] = [
  { value: '5m', label: '5 minutes' },
  { value: '30m', label: '30 minutes' },
  { value: '1h', label: '1 hour' },
  { value: '-1', label: 'Until Ollama restarts' },
]
