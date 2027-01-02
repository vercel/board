import type { BoardEventView, MessageView } from '../api/routes.ts'
import { canonicalEmoji } from '../contract/emoji.ts'
import { own } from '../contract/own.ts'

/**
 * An event of a read of the feed's end, whose `message` is its message as it is now, with nothing that message no
 * longer carries. A label change keeps the values the message still has. An event whose whole point is gone is null,
 * to be left out: a reaction since removed, a delivery's failure since made good, a receipt on a message since
 * deleted, and a task's failure or hold since cleared, each with its reason. A task's result, and the reason it was
 * canceled, are there for good once they are.
 */
export function carried(event: BoardEventView): BoardEventView | null {
  const message = event.message as MessageView | undefined
  if (!message) return event
  const payload = event.payload as Record<string, unknown>
  switch (event.type) {
    case 'reaction.added':
    case 'reaction.removed': {
      // By its own keys alone, raw or canonical: folds store Chat SDK's names and older events may use Slack's aliases (+1),
      // while vercel() takes the API's keys as it answers them.
      const emoji = payload.emoji as string
      const actor = (payload.by as { actor?: string } | undefined)?.actor ?? ''
      const held = own(message.reactions, emoji)?.includes(actor) || own(message.reactions, canonicalEmoji(emoji))?.includes(actor)
      return held ? event : null
    }
    case 'message.synced':
    case 'message.files_synced':
      return message.deleted ? null : event
    case 'message.sync_failed':
      return own(message.undelivered, payload.target as string) === payload.error ? event : null
    case 'task.failed':
      // A failure is gone once the task left the failed state, even if a later state reused the reason string.
      return message.task?.state === 'failed' && message.task.reason === payload.reason ? event : null
    case 'task.blocked':
      return message.task?.blocked?.reason === payload.reason ? event : null
    case 'labels.changed': {
      const set = Object.fromEntries(Object.entries((payload.set ?? {}) as Record<string, string>).filter(([key, value]) => own(message.labels, key) === value))
      return { ...event, payload: { ...payload, set } } as BoardEventView
    }
    default:
      return event
  }
}
