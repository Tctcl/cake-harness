import { ConversationIdle } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'
import type { Conversation, InputSubmissionDraft, Submission } from '@earendil-works/pi-durable'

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
export const steerSubmission = (text: string): InputSubmissionDraft => ({
  type: 'input',
  content: text,
  whenBusy: 'steer',
  whenIdle: 'reject',
})

/**
 * Admit one message: as a steer while a run is working, as an ordinary turn carrying its reminder otherwise. Durable
 * refuses a steer of an idle conversation with `ConversationIdle` before it writes anything, so the fallback cannot lose
 * or duplicate the message. Every other failure propagates unchanged.
 */
export const submitOrSteer = async (
  conversation: Pick<Conversation, 'submit'>,
  input: string,
  reminder: string | undefined,
  context: Context,
): Promise<Submission> => {
  try {
    return await conversation.submit(steerSubmission(input), context)
  } catch (error) {
    if (!(error instanceof ConversationIdle)) throw error

    return await conversation.submit(turnSubmission(input, reminder), context)
  }
}
