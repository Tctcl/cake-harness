import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApprovalCard } from './approval-card.tsx'

const CARD = {
  tool: 'bash',
  arguments: '{"command":"git push origin main"}',
  reason: 'pushes to a remote',
}

interface Call {
  readonly url: string
  readonly method: string
  readonly body: unknown
}

const stubFetch = (fail = false): Call[] => {
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    })

    return Promise.resolve(
      fail
        ? { ok: false, status: 409, json: () => Promise.resolve({ error: { code: 'APPROVAL_ALREADY_DECIDED', message: 'this tool call is no longer waiting for a decision' } }) }
        : { ok: true, status: 200, json: () => Promise.resolve({ approved: true, decision: 'once' }) },
    )
  }))

  return calls
}

afterEach(() => vi.unstubAllGlobals())

describe('the approval card', () => {
  it('says which tool waits, what it would run, and why it stopped', () => {
    stubFetch()
    render(<ApprovalCard threadId="thread-1" callId="call-1" card={CARD} />)

    expect(screen.getByRole('region', { name: 'Approval needed for bash' })).toBeInTheDocument()
    expect(screen.getByText('bash is waiting for your approval')).toBeInTheDocument()
    expect(screen.getByText('Stopped because it pushes to a remote.')).toBeInTheDocument()
    expect(screen.getByText('{"command":"git push origin main"}')).toBeInTheDocument()
  })

  it('approves one call at its own route, and says so', async () => {
    const calls = stubFetch()
    render(<ApprovalCard threadId="thread-1" callId="call-1" card={CARD} />)

    fireEvent.click(screen.getByRole('button', { name: 'Approve once' }))

    await waitFor(() => expect(screen.getByText('Approved. The call is running.')).toBeInTheDocument())
    expect(calls).toEqual([
      { url: '/threads/thread-1/approvals/call-1', method: 'POST', body: { decision: 'once' } },
    ])
  })

  it('approves the tool for the rest of the conversation', async () => {
    const calls = stubFetch()
    render(<ApprovalCard threadId="thread-1" callId="call-1" card={CARD} />)

    fireEvent.click(screen.getByRole('button', { name: 'Approve for this conversation' }))

    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]?.body).toEqual({ decision: 'conversation' })
  })

  it('sends the reason with a deny, because that is what the model reads', async () => {
    const calls = stubFetch()
    render(<ApprovalCard threadId="thread-1" callId="call-1" card={CARD} />)

    fireEvent.change(screen.getByLabelText('Reason for denying'), { target: { value: 'push it yourself' } })
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }))

    await waitFor(() => expect(screen.getByText('Denied. The model reads your reason.')).toBeInTheDocument())
    expect(calls[0]?.body).toEqual({ decision: 'deny', reason: 'push it yourself' })
  })

  it('can deny without a reason, and offers no second answer after one lands', async () => {
    const calls = stubFetch()
    render(<ApprovalCard threadId="thread-1" callId="call-1" card={CARD} />)

    fireEvent.click(screen.getByRole('button', { name: 'Deny' }))

    await waitFor(() => expect(screen.getByText('Denied. The model reads your reason.')).toBeInTheDocument())
    expect(calls[0]?.body).toEqual({ decision: 'deny' })
    expect(screen.getByRole('button', { name: 'Approve once' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Approve for this conversation' })).toBeDisabled()
  })

  it('shows why the backend refused the answer instead of pretending it landed', async () => {
    stubFetch(true)
    render(<ApprovalCard threadId="thread-1" callId="call-1" card={CARD} />)

    fireEvent.click(screen.getByRole('button', { name: 'Approve once' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('this tool call is no longer waiting for a decision')
    expect(screen.getByRole('button', { name: 'Approve once' })).toBeEnabled()
  })
})
