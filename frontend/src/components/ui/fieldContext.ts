import { createContext, useContext } from 'react'

export interface FieldIds {
  id: string
  describedBy: string | undefined
  invalid: boolean
}

export const FieldContext = createContext<FieldIds | null>(null)

/** The ids a control inside a <Field> wires itself to. Null outside one. */
export function useField(): FieldIds | null {
  return useContext(FieldContext)
}
