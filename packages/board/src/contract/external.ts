// Platform-side shapes: where a message came from, what it links to, and events as sync
// normalizes them. Plain zod, so a handle on any backend can use them without loading A2.
import { z } from 'zod'
import { Attachment, MessageId, MESSAGE_TEXT_MAX } from './schemas.ts'


/**
 * An external thread or channel, prefixed with its sync key:
 * `slack:C0123ABC` (a channel), `slack:C0123ABC:1727.1234` (a thread),
 * `github:acme/web:12` (a PR thread).
 */
export const ExternalTarget = z.string().min(3).max(300)

/** Where a message came from on a platform. `thread` is grouped (GitHub review threads fold into their PR). */
export const Origin = z.object({
  channel: ExternalTarget.optional(),
  thread: ExternalTarget,
  /** The exact platform thread, when it differs from `thread`. */
  subthread: ExternalTarget.nullable(),
  message: z.string().min(1).max(300),
  context: z.string().max(300).nullable(),
})

/** A file on a linked message: its name, and where it lives on its platform. */
export const LinkFile = z.object({ name: z.string().min(1).max(1000), url: z.string().max(4000).nullable() })

/** What a linked message said, as the board saw it when the link arrived. */
export const LinkSnapshot = z.object({
  author: z.string().min(1).max(256),
  text: z.string().max(MESSAGE_TEXT_MAX),
  /** When it was written, if the platform said. */
  createdAt: z.string().max(64).nullable(),
  /**
   * Its files, each linked where it lives. One sync could fetch is copied too: an `attachment`,
   * read like a message's own, wherever the message that links it is read.
   */
  files: z.array(LinkFile.extend({ attachment: Attachment.optional() })).max(20),
})
export type LinkSnapshot = z.infer<typeof LinkSnapshot>

/**
 * A platform message linked from a message (a Slack permalink): the board message
 * it was synced to, if any, and a snapshot of it, or why the board couldn't read it.
 */
export const Link = z.object({
  url: z.string().min(1).max(4000),
  message: MessageId.nullable(),
  snapshot: LinkSnapshot.nullable(),
  /** Why there's no snapshot: `not_in_channel`, `channel_not_found`. */
  unavailable: z.string().max(300).nullable(),
})
export type Link = z.infer<typeof Link>
/** Why a link has no snapshot once whoever posted it took its preview away on the platform. */
export const PREVIEW_REMOVED = 'preview_removed'
export const LINKS_PER_MESSAGE_MAX = 10
/** The most platform users one message introduces to the board by mentioning them. */
export const MENTIONED_PER_MESSAGE_MAX = 50

export type Origin = z.infer<typeof Origin>

export const ExternalAuthor = z.object({
  /** The platform principal, e.g. `slack:user:U0456`. */
  id: z.string().min(1),
  handle: z.string().min(1),
  name: z.string().min(1),
  avatar: z.string().nullable(),
  isBot: z.boolean(),
  /**
   * Who they are on the board, as the sync that names them says: a person's actor ID
   * (`vercel:user:u_abc123`). Each event says it anew, so one without it says they're no one.
   */
  person: z.string().min(1).max(256).refine((id) => !id.includes('+'), 'a person is a principal, never one of its profiles').optional(),
})

/**
 * A file on a platform message, as Chat SDK describes it: enough for the
 * platform's adapter to fetch it later (`rehydrateAttachment`), never the bytes.
 */
export const ExternalFile = z.object({
  type: z.enum(['image', 'file', 'video', 'audio']),
  name: z.string().max(1000).optional(),
  mimeType: z.string().max(255).optional(),
  size: z.number().int().nonnegative().optional(),
  url: z.string().max(4000).optional(),
  fetchMetadata: z.record(z.string(), z.string().max(4000)).optional(),
})
export type ExternalFile = z.infer<typeof ExternalFile>

/**
 * A platform message a platform message links to, at intake: where it lives
 * (`thread`, with the sync key prefix, and `message`), and what it said when the
 * platform sent that along (Slack's unfurl).
 */
/**
 * What a linked message said, as a platform sent it: a file may say how to fetch it (`source`),
 * for the board to copy when the link lands.
 */
export const ExternalSnapshot = LinkSnapshot.extend({ files: z.array(LinkFile.extend({ source: ExternalFile.optional() })).max(20) })
export type ExternalSnapshot = z.infer<typeof ExternalSnapshot>

export const ExternalLink = z.object({
  url: z.string().min(1).max(4000),
  thread: ExternalTarget,
  message: z.string().min(1).max(300),
  snapshot: ExternalSnapshot.nullable(),
  /** Whoever posted the link took its preview away on the platform: the board drops its snapshot, and reads none itself. */
  previewRemoved: z.boolean().optional(),
})
export type ExternalLink = z.infer<typeof ExternalLink>

export const ExternalLocation = z.object({ channel: ExternalTarget, thread: ExternalTarget, subthread: ExternalTarget.nullable() })

/** A platform user a text mentions. Who they are on the board is said of an author alone. */
export const MentionedUser = ExternalAuthor.omit({ person: true })

/**
 * When the platform last changed what an event says (GitHub's `updated_at`), as an ISO time. Events
 * can come out of order, so a write is skipped when what it changes was last written from a newer
 * one: the board keeps that time in the message's `updated` label. An event with none is applied.
 */
const Updated = z.string().max(64).optional()

/** A platform event, normalized at intake. Thread IDs are external IDs with the sync key prefix. */
export const ExternalEvent = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('message'),
    ...ExternalLocation.shape,
    message: z.string(),
    isRoot: z.boolean(),
    text: z.string(),
    context: z.string().nullable(),
    author: ExternalAuthor,
    /** Files on the message, fetched when it lands on the board. Older events have none. */
    files: z.array(ExternalFile).max(20).optional(),
    /** Platform messages it links to. Older events have none. */
    links: z.array(ExternalLink).max(LINKS_PER_MESSAGE_MAX).optional(),
    /** The platform's users its text mentions, each written there as `@[<their id>]`. Older events have none. */
    mentioned: z.array(MentionedUser).max(MENTIONED_PER_MESSAGE_MAX).optional(),
    updated: Updated,
  }),
  z.object({
    kind: z.literal('edited'),
    ...ExternalLocation.shape,
    message: z.string(),
    text: z.string(),
    author: ExternalAuthor,
    links: z.array(ExternalLink).max(LINKS_PER_MESSAGE_MAX).optional(),
    /** Only the links changed (the platform sent what they say), so `text` isn't news. */
    linksOnly: z.boolean().optional(),
    /** As a message's: who its text now mentions. */
    mentioned: z.array(MentionedUser).max(MENTIONED_PER_MESSAGE_MAX).optional(),
    /**
     * An edit older than the one the message was last edited from is skipped. With a time, the
     * platform can send an edit before its message: one for a message the board hasn't seen lands it,
     * with this text, so the message, when it comes, lands nothing.
     */
    updated: Updated,
    /** As a message's, for an edit that lands it. */
    context: z.string().nullable().optional(),
  }),
  z.object({
    kind: z.literal('deleted'),
    ...ExternalLocation.shape,
    message: z.string(),
    /**
     * As an edit's. With a time, a delete of a message the board hasn't seen posts nothing: it adds
     * the message's ID to its root's `sync.deleted`, so the message, when it comes, never lands.
     */
    updated: Updated,
  }),
  z.object({
    kind: z.literal('reaction'),
    ...ExternalLocation.shape,
    message: z.string(),
    emoji: z.string(),
    added: z.boolean(),
    author: ExternalAuthor,
  }),
  z.object({
    /** A platform lifecycle event: a PR opening, closing, being reviewed. */
    kind: z.literal('lifecycle'),
    ...ExternalLocation.omit({ subthread: true }).shape,
    type: z.string(),
    title: z.string(),
    url: z.string().nullable(),
    /** What the PR or issue says, under its title and link on a root it opens or retitles. */
    body: z.string().nullable().optional(),
    labels: z.record(z.string(), z.string()),
    /**
     * Labels the root gets only under a key it has none for: what an event says of its PR or issue
     * in passing (a review's PR is open), which a root it opens starts with, and which never
     * overwrites what the board already has from the event that said it first.
     */
    defaults: z.record(z.string(), z.string()).optional(),
    unset: z.array(z.string()),
    /** Key prefixes the platform owns on the root, e.g. `tag.`: keys under them that aren't in `labels` are unset. */
    owns: z.array(z.string()).optional(),
    /**
     * Labels under `prefixes` belong to one version of the thread, which the root's `key` label names: a
     * PR's CI results are its commit's, and `head` says which commit the PR is at. The root keeps which
     * `value` each was written for in `sync.<prefix>`. An event that sets `key` to `value` (`current`)
     * unsets every label under the prefixes written for another value, whichever event it is, so a push
     * that came late still finds the last commit's results gone. One that writes under them (`current`
     * unset) writes for `value`, and takes off none written for another.
     */
    version: z
      .object({ key: z.string(), value: z.string().min(1).max(64), prefixes: z.array(z.string().min(1)).max(20), current: z.literal(true).optional() })
      .optional(),
    /** A reply to add to the thread, e.g. "merged by julian". */
    reply: z.string().nullable(),
    /** Create the root if the board hasn't seen this thread. */
    createRoot: z.boolean(),
    /**
     * The thread's title or body changed on the platform: a root that came from it says the new one,
     * unless its `updated.title` is newer. A root keeps that time from the rename it last said, or from
     * the event that made it.
     */
    retitled: z.boolean().optional(),
    /**
     * When the PR or issue was last changed as this event tells it, kept in the root's `updated`. An
     * event says all of the labels it carries as they are then, so one older than the root's `updated`
     * changes none of them, and still posts its reply: the newer one said them all.
     */
    updated: Updated,
    /**
     * The event carries only part of its thread (a comment's issue has no draft and no head): what it
     * says applies unless it's older than the root's `updated`, which it leaves as it is, so an older
     * event that carries the rest still lands after it.
     */
    partial: z.literal(true).optional(),
    /**
     * Something on the thread with a time of its own, as a review is: the root's labels under `keys`
     * go by its time, kept in the root's `updated.<name>` label, and not by `updated`. So a review
     * that came late still says its verdict when no newer review did, however the PR changed since.
     * On a `partial` event it's something every whole event says too, as a comment on a closed PR says its
     * `state`: it goes by `updated` as well, and a whole event older than `updated.<name>` leaves the label.
     */
    part: z
      .object({
        name: z.string().regex(/^[a-z0-9]+$/).max(20),
        updated: z.string().max(64),
        keys: z.array(z.string()).max(20),
        /**
         * Which one it is on the platform (a review's ID), kept in the root's `<name>.id` label beside
         * the keys it wrote, so that taking it back takes back only what it wrote.
         */
        id: z.string().max(64).optional(),
        /**
         * The part `id` is taken back, as a dismissed review is: its keys and `<name>.id` are unset only
         * while the root's `<name>.id` is still `id`, so a newer part's stay. The root adds `id` to
         * `<name>.dismissed` (space-separated, newest last, the oldest dropped to fit a label value), so the
         * part, should it come after, writes nothing.
         */
        dismissed: z.literal(true).optional(),
      })
      .optional(),
    author: ExternalAuthor,
    /** Who a root this event makes is by, where that's not who did it: a PR's author, on a root a review opens. */
    rootAuthor: ExternalAuthor.optional(),
  }),
])

export type ExternalEvent = z.infer<typeof ExternalEvent>
export type ExternalAuthor = z.infer<typeof ExternalAuthor>

/** `slack:C0123ABC:1727.1234` is a thread; `slack:C0123ABC` and `github:owner/repo` are channels. */
export const isThreadTarget = (target: string) => target.slice(target.indexOf(':') + 1).includes(':')

/** `slack:C0123ABC:1727.1` → `slack:C0123ABC`; `github:o/r:12` → `github:o/r`. */
export const channelOf = (externalThread: string) => {
  const at = externalThread.indexOf(':')
  const rest = externalThread.slice(at + 1)
  const colon = rest.indexOf(':')
  return colon === -1 ? externalThread : externalThread.slice(0, at + 1 + colon)
}

/**
 * One key for a platform message in a platform thread. The thread's own `|` and `\` are escaped, so
 * its end is the first bare `|`: (`a`, `b|c`) and (`a|b`, `c`) are two keys.
 */
export const externalMessageKey = (thread: string, message: string) => `${thread.replace(/[\\|]/g, '\\$&')}|${message}`
