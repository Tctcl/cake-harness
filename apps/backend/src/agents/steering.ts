import { ConversationIdle } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'
import type { Conversation, InputEntry, InputSubmissionDraft, Submission } from '@earendil-works/pi-durable'

import { turnSubmission } from './turn-reminder.js'

/**
 * The submission a message becomes when the agent is already working: a steer. Durable places it at the run's next
 * boundary — after the tool round it is waiting on, before the request that follows — so the person corrects a run in
 * flight instead of queueing behind the answer it has not given yet.
 *
 * A steer carries no reminder: the model already has the reminder of the turn it is running, and this input is that same
 * turn being steered. `whenIdle: "reject"` leaves "is a run in flight" to durable, which decides it in the same commit as
 * the admission; without it a message that arrives just as the run answers would be steered into nothing.
 */
export const steerSubmission = (text: string, entry?: InputEntry): InputSubmissionDraft => ({
  type: 'input',
  content: text,
  whenBusy: 'steer',
  whenIdle: 'reject',
  ...(entry === undefined ? {} : { entry }),
})

/**
 * Submit the busy draft, and retry with the idle one when durable says the conversation has no run to join. It refuses
 * before writing anything, so a fallback can neither lose nor duplicate the message. Every other failure propagates.
 */
const submitAtNextBoundary = async (
  conversation: Pick<Conversation, 'submit'>,
  drafts: { readonly busy: InputSubmissionDraft; readonly idle: InputSubmissionDraft },
  context: Context,
): Promise<Submission> => {
  try {
    return await conversation.submit(drafts.busy, context)
  } catch (error) {
    if (!(error instanceof ConversationIdle)) throw error

    return await conversation.submit(drafts.idle, context)
  }
}

/**
 * Admit one message from the person: as a steer while a run is working, as an ordinary turn carrying its reminder
 * otherwise. `snapshot` is the store commit the reminder's change summary starts from, recorded with the entry so the
 * next turn reports what happened after it — a steer carries none of that, and the next turn has already read it.
 */
export const submitOrSteer = async (
  conversation: Pick<Conversation, 'submit'>,
  input: string,
  reminder: string | undefined,
  context: Context,
  basis?: string,
  snapshot?: string,
  /** Set when the message was not typed by the person, so the transcript can say where it came from. */
  from?: InputEntry,
): Promise<Submission> =>
  submitAtNextBoundary(
    conversation,
    {
      busy: steerSubmission(input, from),
      idle: turnSubmission(input, reminder, basis, snapshot, from),
    },
    context,
  )

/**
 * Admit a message Cake wrote itself, such as a finished background job: a steer into a run in flight, or a turn that
 * starts one when the conversation is idle. It carries the entry that says where it came from and never a reminder —
 * nobody typed it, and the turn it joins already has its own.
 */
export const submitNotice = async (
  conversation: Pick<Conversation, 'submit'>,
  text: string,
  entry: InputEntry,
  context: Context,
): Promise<Submission> =>
  submitAtNextBoundary(
    conversation,
    { busy: steerSubmission(text, entry), idle: { type: 'input', content: text, entry } },
    context,
  )
