import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useTurnChanges } from './use-turn-changes.ts'

describe('useTurnChanges', () => {
  it('answers no changes for a pane that has no conversation and has loaded nothing', () => {
    // Both sides of the comparison inside the hook were `undefined` here, which used to read the absent load.
    const { result } = renderHook(() => useTurnChanges(undefined))

    expect(result.current.size).toBe(0)
  })

  it('answers the same for a null thread as for an absent one', () => {
    const { result } = renderHook(() => useTurnChanges(null))

    expect(result.current.size).toBe(0)
  })
})
