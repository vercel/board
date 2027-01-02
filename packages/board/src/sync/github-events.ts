// What GitHub's webhooks are on the board, read from the webhook alone: no adapter, no token, and
// nothing asked of GitHub. `github()` reads PRs, reviews, issues, and CI with it, and
// `githubEvents` is the whole of it for `connector()`.
import { slug, tagOf } from './tags.ts'
import { extractMentions, replaceMentions } from '../contract/mentions.ts'
import { MESSAGE_TEXT_MAX, toStorable } from '../contract/schemas.ts'
import type { ExternalAuthor, ExternalEvent } from '../contract/external.ts'
import type { ConnectDelivery } from './connect.ts'

export type User = { login?: string; id?: number; type?: string; avatar_url?: string }

export const author = (user: User | undefined): ExternalAuthor => ({
  id: `github:user:${user?.id ?? 'unknown'}`,
  handle: user?.login ?? 'unknown',
  name: user?.login ?? 'unknown',
  avatar: user?.avatar_url ?? null,
  isBot: user?.type === 'Bot',
})


type Label = { name?: string }
export type Item = { labels?: Label[]; assignees?: User[] }

/** A PR's or issue's current labels and assignees, as board labels. */
export function tagsOf(item: Item): Record<string, string> {
  const tags = [
    ...(item.labels ?? []).map((label) => tagOf('tag', label.name)),
    ...(item.assignees ?? []).map((user) => tagOf('assignee', user.login)),
  ]
  return Object.fromEntries(tags.filter((tag) => tag !== null))
}

/** Actions that change only labels and assignees, which every PR and issue event reconciles. */
const TAG_ACTIONS = ['labeled', 'unlabeled', 'assigned', 'unassigned']

/**
 * The label key prefixes the mirror owns on a GitHub root: keys under them that GitHub doesn't have are unset.
 * A prefix is owned only when the payload carries its array, so a trimmed payload doesn't unset every key.
 */
export function ownedBy(item: Item): string[] {
  return [...(Array.isArray(item.labels) ? ['tag.'] : []), ...(Array.isArray(item.assignees) ? ['assignee.'] : [])]
}

type Lifecycle = Omit<Extract<ExternalEvent, { kind: 'lifecycle' }>, 'kind' | 'channel' | 'thread' | 'author'>

/** A PR as its webhooks carry it: under `pull_request`, with `merged` on a `pull_request` event and only `merged_at` on a review's. */
type Pull = {
  number: number
  title: string
  html_url: string
  user?: User
  state?: string
  draft?: boolean
  merged?: boolean
  merged_at?: string | null
  head?: { sha?: string }
  updated_at?: string
}

/**
 * What every event about a PR says of it beside its own news: when GitHub last changed it, which its
 * writes go by, and who opened it, whom a root the event makes is by.
 */
const aboutPull = (pr: Pull) => ({ ...(pr.updated_at ? { updated: pr.updated_at } : {}), ...(pr.user ? { rootAuthor: author(pr.user) } : {}) })

/**
 * The commit a PR is at, which its CI results under `ci.<repo ID>-<number>.` belong to: an event that moves `head`
 * to it takes off the results of any other commit, whichever event that is and whenever the push itself comes.
 */
const atCommit = (body: Record<string, unknown>, pr: Pull) => {
  const repo = (body.repository as { id?: unknown } | undefined)?.id
  return pr.head?.sha && typeof repo === 'number' ? { version: { key: 'head', value: pr.head.sha, prefixes: [ciPrefix(repo, pr.number)], current: true as const } } : {}
}

/** Where a PR stands, as its webhook says it: `draft`, `open`, `merged`, or `closed`. */
const pullState = (pr: Pull) => (pr.state === 'closed' ? ((pr.merged ?? Boolean(pr.merged_at)) ? 'merged' : 'closed') : pr.draft ? 'draft' : 'open')

/** What a PR is and where it stands, as every webhook that carries it says: its labels and assignees are added beside. */
const pullLabels = (body: Record<string, unknown>, pr: Pull): Record<string, string> => ({
  pr: `${(body.repository as { full_name: string }).full_name}#${pr.number}`,
  // The commit the PR is at, so a watcher can tell which commit it judged and notice when that's no longer it.
  ...(pr.head?.sha ? { head: pr.head.sha } : {}),
  state: pullState(pr),
})

/** Maps a raw `pull_request`, `pull_request_review`, or `issues` webhook to a lifecycle event. */
export function lifecycle(name: string, body: Record<string, unknown>): { lifecycle: Lifecycle; number: number; user: User } | null {
  const action = String(body.action ?? '')
  const sender = body.sender as User | undefined
  if (name === 'pull_request') {
    const pr = body.pull_request as Pull
    const sha = pr.head?.sha
    const base = { title: `PR #${pr.number}: ${pr.title}`, url: pr.html_url, unset: [] as string[], ...aboutPull(pr), ...atCommit(body, pr) }
    // Every action carries the whole PR, so each says where it stands, its head, labels, and assignees: an older one that
    // comes after it changes none of them. Its title is the root's only from a rename, which goes by a clock of its own.
    const now = { number: pr.number, user: sender ?? {}, labels: pullLabels(body, action === 'closed' ? { state: 'closed', ...pr } : pr) }
    const about = (type: string, more: { reply?: string; createRoot?: boolean; retitled?: true } = {}) =>
      ({ number: now.number, user: now.user, lifecycle: { ...base, type, labels: now.labels, reply: more.reply ?? null, createRoot: more.createRoot ?? false, ...(more.retitled ? { retitled: true } : {}) } })
    if (TAG_ACTIONS.includes(action)) return about(`pr.${action}`)
    switch (action) {
      case 'opened':
        return about('pr.opened', { createRoot: true })
      // A new title is the root's; an edit to only the description isn't on the board.
      case 'edited':
        if (!(body.changes as { title?: unknown } | undefined)?.title) return null
        return about('pr.edited', { retitled: true })
      // New commits: with no reply, since GitHub's own timeline already lists the pushes. Its new `head` takes off the
      // last commit's CI results, as any newer event's that says it would.
      case 'synchronize':
        if (!sha) return null
        return about('pr.synchronized', { createRoot: true })
      case 'ready_for_review':
        return about('pr.ready', { createRoot: true })
      case 'converted_to_draft':
        return about('pr.draft')
      // A draft closed and reopened is still a draft.
      case 'reopened':
        return about('pr.reopened', { reply: `reopened by ${sender?.login ?? 'someone'}`, createRoot: true })
      case 'closed':
        return about('pr.closed', { reply: `${pr.merged ? 'merged' : 'closed'} by ${sender?.login ?? 'someone'}`, createRoot: true })
      default:
        return null
    }
  }
  if (name === 'pull_request_review') {
    const pr = body.pull_request as Pull
    const review = body.review as { id?: number; user?: User; state?: string; body?: string | null; submitted_at?: string | null }
    const state = String(review.state ?? '').toLowerCase()
    const verdict = state === 'approved' ? 'approved' : state === 'changes_requested' ? 'changes requested' : null
    // The verdict on the root is the latest verdict's, whatever the PR did since: it goes by when its review was submitted,
    // and it is that review's, by its ID, so dismissing an older review leaves it. A review with no verdict moves none.
    const id = typeof review.id === 'number' ? String(review.id) : undefined
    const keys = ['review', 'review.by']
    // A review's webhook carries the whole PR too: it says all of it, as a `pull_request` one does.
    const base = { title: `PR #${pr.number}: ${pr.title}`, url: pr.html_url, ...aboutPull(pr), ...atCommit(body, pr) }
    const now = pullLabels(body, pr)
    // A dismissal takes back the verdict only while it's still the dismissed review's. One that comes before its review
    // opens the thread, so that the review, when it comes, finds it was dismissed.
    if (action === 'dismissed')
      return {
        number: pr.number,
        user: sender ?? {},
        lifecycle: {
          ...base,
          // Without its review's ID, which GitHub always sends, a dismissal can't tell whose verdict is on the root: it takes back whichever is.
          ...(id === undefined ? {} : { part: { name: 'review', updated: review.submitted_at ?? '', keys, id, dismissed: true as const } }),
          type: 'review.dismissed',
          labels: now,
          unset: keys,
          reply: null,
          createRoot: true,
        },
      }
    if (action !== 'submitted') return null
    const reviewer = review.user ?? sender
    const text = [verdict ? `${verdict} by ${reviewer?.login ?? 'someone'}` : null, review.body || null].filter(Boolean).join('\n\n')
    if (!text) return null
    return {
      number: pr.number,
      user: sender ?? {},
      lifecycle: {
        ...base,
        ...(verdict && review.submitted_at ? { part: { name: 'review', updated: review.submitted_at, keys: [...keys, 'review.id'], ...(id === undefined ? {} : { id }) } } : {}),
        type: 'review.submitted',
        labels: { ...now, ...(verdict ? { review: state, ...(reviewer?.login ? { 'review.by': reviewer.login } : {}) } : {}) },
        // A verdict replaces all of the last one's: who gave it and which review it was too, said or not.
        unset: verdict ? ['review.by', 'review.id'] : [],
        reply: text,
        createRoot: true,
      },
    }
  }
  if (name === 'issues') {
    const issue = body.issue as { number: number; title: string; html_url: string; state?: string; updated_at?: string }
    const base = { title: `Issue #${issue.number}: ${issue.title}`, url: issue.html_url, unset: [] as string[], ...(issue.updated_at ? { updated: issue.updated_at } : {}) }
    // As a PR's: every action carries the whole issue, so each says where it stands and its labels and assignees.
    const labels = { issue: `${(body.repository as { full_name: string }).full_name}#${issue.number}`, state: (issue.state ?? (action === 'closed' ? 'closed' : 'open')) === 'closed' ? 'closed' : 'open' }
    const about = (type: string, reply: string | null, createRoot: boolean, retitled = false) =>
      ({ number: issue.number, user: sender ?? {}, lifecycle: { ...base, type, labels, reply, createRoot, ...(retitled ? { retitled: true } : {}) } })
    if (TAG_ACTIONS.includes(action)) return about(`issue.${action}`, null, false)
    if (action === 'opened') return about('issue.opened', null, true)
    if (action === 'edited' && (body.changes as { title?: unknown } | undefined)?.title) return about('issue.edited', null, false, true)
    if (action === 'closed') return about('issue.closed', `closed by ${sender?.login ?? 'someone'}`, false)
    if (action === 'reopened') return about('issue.reopened', `reopened by ${sender?.login ?? 'someone'}`, true)
  }
  return null
}

/**
 * A PR's CI labels, `ci.<repo ID>-<number>.`: a board thread can join several PRs, even in other
 * repos, and each PR's results and pushes touch only its own. Two numbers keep it short and
 * unambiguous, where a repo's name can be long and hold the separators.
 */
const ciPrefix = (repo: number, number: number) => `ci.${repo}-${number}.`

/** Conclusions that mean a workflow failed. `cancelled` usually means a newer push superseded it. */
const FAILED = ['failure', 'timed_out', 'startup_failure']
/** Who CI results are posted as: GitHub Actions' bot, so they don't read as the person who pushed. */
const ACTIONS: User = { login: 'github-actions[bot]', id: 41898282, type: 'Bot' }

type WorkflowRun = {
  name?: string
  /** `.github/workflows/check.yml`: unique in its repo, where two workflows' names needn't be. */
  path?: string
  conclusion?: string | null
  head_sha?: string
  html_url?: string
  pull_requests?: { number: number; head?: { sha?: string } }[]
}

/**
 * Maps a completed `workflow_run` to a lifecycle event on each PR it ran for, at the commit the PR
 * is at: a failure replies and sets `ci.<repo ID>-<number>.<workflow file>=<conclusion>`, a pass unsets it. A fork's PRs
 * aren't in `pull_requests`, so their runs reach no thread.
 */
export function workflowRun(body: Record<string, unknown>): { lifecycle: Lifecycle; number: number; user: User }[] {
  if (body.action !== 'completed') return []
  const run = body.workflow_run as WorkflowRun | undefined
  const { full_name: repo, id } = (body.repository ?? {}) as { full_name?: string; id?: number }
  if (!run?.name || !run.path || !run.head_sha || !run.conclusion || !repo || typeof id !== 'number') return []
  const file = run.path.slice(run.path.lastIndexOf('/') + 1).replace(/\.ya?ml$/, '')
  if (!slug(file)) return []
  const failed = FAILED.includes(run.conclusion)
  if (!failed && run.conclusion !== 'success') return []
  return (run.pull_requests ?? [])
    .filter((pr) => pr.head?.sha === run.head_sha)
    .map((pr) => {
      const key = `${ciPrefix(id, pr.number)}${slug(file)}`.slice(0, 64)
      const verdict = run.conclusion === 'failure' ? 'failed' : run.conclusion!.replace('_', ' ')
      return {
        number: pr.number,
        user: ACTIONS,
        lifecycle: {
          type: failed ? 'ci.failed' : 'ci.passed',
          title: `PR #${pr.number}`,
          url: `https://github.com/${repo}/pull/${pr.number}`,
          labels: failed ? { [key]: run.conclusion! } : {},
          unset: failed ? [] : [key],
          // The result is its commit's: one that comes before the push to it stays when the push comes.
          version: { key: 'head', value: run.head_sha!, prefixes: [ciPrefix(id, pr.number)] },
          reply: failed ? `${run.name} ${verdict} on ${repo.slice(repo.indexOf('/') + 1)}#${pr.number} at ${run.head_sha!.slice(0, 7)}${run.html_url ? `: ${run.html_url}` : ''}` : null,
          createRoot: false,
        },
      }
    })
}

type Repo = { id?: number; full_name?: string }
type Comment = { id?: number; body?: string | null; user?: User; path?: string; line?: number | null; updated_at?: string }
/** A PR or an issue as a webhook carries it: under `pull_request`, or under `issue`, which is the PR itself for a comment on a PR. */
type Subject = Item & {
  number?: number
  title?: string
  html_url?: string
  user?: User
  state?: string
  draft?: boolean
  merged?: boolean
  /** Set on a merged PR where GitHub sends no `merged`: on a webhook's PR, and under `pull_request` on a PR's issue. */
  merged_at?: string | null
  pull_request?: { merged_at?: string | null }
  updated_at?: string
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/** GitHub's webhook, as a connector's delivery kept it: nothing for a body that isn't one. */
function payloadOf(body: string): Record<string, unknown> {
  try {
    const payload: unknown = JSON.parse(body)
    return isObject(payload) ? payload : {}
  } catch {
    return {}
  }
}

/** A PR's, a review's, or an issue's webhook as a lifecycle event, with the labels and assignees it carries reconciled. */
export function itemLifecycle(name: string, body: Record<string, unknown>): { lifecycle: Lifecycle; number: number; user: User } | null {
  const found = lifecycle(name, body)
  if (!found) return null
  // Every PR and issue event carries all of its labels and assignees, so each one reconciles whichever it has.
  const item = (body.pull_request ?? body.issue) as Item | undefined
  if (item) Object.assign(found.lifecycle, { labels: { ...tagsOf(item), ...found.lifecycle.labels }, owns: [...ownedBy(item), ...(found.lifecycle.owns ?? [])] })
  return found
}

/**
 * The PR or issue a comment is on, as the comment's webhook says it: the root of a thread the
 * board doesn't have yet, and what its labels are now for one it has.
 */
function commentedOn(subject: Subject & { number: number }, pull: boolean, repo: string): Lifecycle {
  const merged = subject.merged ?? Boolean(subject.merged_at ?? subject.pull_request?.merged_at)
  // A comment's issue says no `draft`, so one that isn't closed only starts a root: it never moves one. A closed one says
  // all there is to say, and moves the root by a clock of its own, so a close whose event was lost still lands.
  const state = subject.state === 'closed' ? (pull && merged ? 'merged' : 'closed') : pull && subject.draft ? 'draft' : 'open'
  const closed = subject.state === 'closed' ? subject.updated_at : undefined
  return {
    type: pull ? 'pr.commented' : 'issue.commented',
    title: `${pull ? 'PR' : 'Issue'} #${subject.number}: ${subject.title ?? ''}`.trim(),
    url: subject.html_url ?? `https://github.com/${repo}/${pull ? 'pull' : 'issues'}/${subject.number}`,
    labels: { ...tagsOf(subject), [pull ? 'pr' : 'issue']: `${repo}#${subject.number}`, ...(closed ? { state } : {}) },
    ...(closed ? { part: { name: 'state', updated: closed, keys: ['state'] } } : { defaults: { state } }),
    unset: [],
    owns: ownedBy(subject),
    // It doesn't carry all of the PR (a comment's issue has no draft and no head), so it moves no clock: an older
    // event that says the rest still lands after it.
    ...(subject.updated_at ? { updated: subject.updated_at, partial: true as const } : {}),
    reply: null,
    createRoot: true,
  }
}

/**
 * GitHub's text with each mention a board would read in it (`@julian/claude`, `@[vercel:user:u_1]`)
 * broken by a word joiner after its `@`, so it reads the same and mentions no one. Anyone who can
 * write on a repo, or open a PR on a public one, writes this text: none of it is a board user's word,
 * and a mention would put it in an agent's inbox and wake it. Code is left as written, since no
 * mention counts in it, unless that can't be relied on: breaking one mention can leave another that
 * was inside it, and a text cut to fit a message can lose the end of its code. Every `@` is broken then.
 */
export function inert(written: string): string {
  // As the board stores it: what that drops from between an `@` and a name would join them after this.
  const text = toStorable(written)
  const broken = replaceMentions(text, (_token, mention) => `@\u2060${mention.slice(1)}`)
  return broken.length <= INERT_WHOLE_MAX && extractMentions(broken).length === 0 ? broken : text.replaceAll('@', '@\u2060')
}

/** The longest text that's never cut when it lands, with room for the link a root's title has under it. */
const INERT_WHOLE_MAX = MESSAGE_TEXT_MAX - 1000

/** An event with the text GitHub gave it made inert: its title, its reply, and its message's text. */
function inertEvent(event: ExternalEvent): ExternalEvent {
  switch (event.kind) {
    case 'lifecycle':
      return { ...event, title: inert(event.title), ...(event.body ? { body: inert(event.body) } : {}), reply: event.reply === null ? null : inert(event.reply) }
    case 'message':
    case 'edited':
      return { ...event, text: inert(event.text) }
    default:
      return event
  }
}

/**
 * What a GitHub webhook is on the board, for `connector()`'s `read`: each PR and each issue a
 * thread, opened by whichever of its events comes first, with its comments, its reviews, and its
 * changes as replies, by whoever did them on GitHub. It reads the webhook alone, so it asks GitHub
 * nothing and needs no token. An event about no PR or issue (a push, a star) is none.
 */
export function githubEvents(delivery: ConnectDelivery, channel: string): ExternalEvent[] {
  return eventsOf(delivery, channel).map(inertEvent)
}

function eventsOf(delivery: ConnectDelivery, channel: string): ExternalEvent[] {
  const body = payloadOf(delivery.body)
  const repo = body.repository as Repo | undefined
  if (typeof repo?.id !== 'number' || !repo.full_name) return []
  // A thread goes by its repo's ID and its number there, which PRs and issues share. So a repo
  // that is renamed keeps its threads, and one that takes its old name gets none of them.
  const at = (number: number) => ({ channel, thread: `${channel}:${repo.id}:${number}` })
  switch (delivery.name) {
    case 'pull_request':
    case 'pull_request_review':
    case 'issues': {
      if (!isObject(delivery.name === 'issues' ? body.issue : body.pull_request)) return []
      const found = itemLifecycle(delivery.name, body)
      return found ? [{ kind: 'lifecycle', ...at(found.number), author: author(found.user), ...found.lifecycle }] : []
    }
    case 'workflow_run':
      return workflowRun(body).map((found) => ({ kind: 'lifecycle', ...at(found.number), author: author(found.user), ...found.lifecycle }))
    case 'issue_comment':
    case 'pull_request_review_comment': {
      const review = delivery.name === 'pull_request_review_comment'
      const comment = body.comment as Comment | undefined
      const subject = (review ? body.pull_request : body.issue) as Subject | undefined
      if (typeof comment?.id !== 'number' || typeof subject?.number !== 'number') return []
      // Each comment goes by its own time, so an edit is never dropped because its PR changed since.
      const where = { ...at(subject.number), subthread: null, ...(comment.updated_at ? { updated: comment.updated_at } : {}) }
      const message = String(comment.id)
      const text = typeof comment.body === 'string' ? comment.body.trim() : ''
      // A comment on a line of code says which.
      const context = review && comment.path ? (comment.line ? `${comment.path}:${comment.line}` : comment.path) : null
      // A PR or issue that opened before its events came here gets its root from what the comment says of it. An edit
      // and a delete carry it as a new comment does, since either can come before its comment and its PR's every event.
      const root: ExternalEvent = { kind: 'lifecycle', ...at(subject.number), author: author(subject.user), ...commentedOn({ ...subject, number: subject.number }, review || isObject(subject.pull_request), repo.full_name) }
      switch (body.action) {
        case 'created':
          return text ? [root, { kind: 'message', ...where, message, isRoot: false, text, context, author: author(comment.user) }] : []
        case 'edited':
          // An edit can come before its comment, which it then lands: it says all a comment does.
          return text ? [root, { kind: 'edited', ...where, message, text, context, author: author(comment.user) }] : []
        case 'deleted':
          return [root, { kind: 'deleted', ...where, message }]
        default:
          return []
      }
    }
    default:
      return []
  }
}
