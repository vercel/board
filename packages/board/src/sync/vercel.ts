// `@vercel/board/sync-vercel`: Vercel's own events, as its webhooks send them, onto a board.
import { z } from 'zod'
import { sha256 } from '../client/ids.ts'
import type { ExternalAuthor, ExternalFile } from '../contract/external.ts'
import { LABEL_VALUE_MAX, NewLabelValue } from '../contract/schemas.ts'
import { envelope, eventSchema } from './events.ts'
import type { SyncFn } from './fn.ts'
import { SyncProvider, type Receive, type ResolvedTarget, type SyncContext } from './provider.ts'

/** A webhook delivery's body, as Vercel sends it: the event's ID and type, and what it's about. */
export const VercelWebhook = z.looseObject({
  id: z.string().min(1),
  type: z.string().min(1),
  createdAt: z.number().optional(),
  payload: z.looseObject({}).optional(),
})
export type VercelWebhook = z.infer<typeof VercelWebhook>

const [messageEvent] = eventSchema('vercel', 'event').options
/**
 * A Vercel event on its way in: `name` is the webhook's type (`deployment.error`), `raw` the
 * delivery, and `labels` what it is about, which its message carries. `raw` is null for one too big
 * for the board's inbox to keep, and its `name` is then `vercel`: what it says is still its
 * message's text, and what it is about its labels.
 */
export const VercelEvent = messageEvent.extend({ name: z.string().min(1), raw: VercelWebhook.nullable() })
export type VercelEvent = z.infer<typeof VercelEvent>

export type VercelOptions = {
  /**
   * The webhook's secret, which signs each delivery (`x-vercel-signature`), or a check of your own
   * for requests something in front of the board already verified.
   */
  secret: string | ((request: Request) => boolean | Promise<boolean>)
  /**
   * The platform channel a delivery is in, which the sync function routes by. By default its
   * project's ID, or `team` for an event with none. A delivery lands once in a channel, however
   * often it is sent, and one sent in two channels lands in both.
   */
  channel?: (request: Request, delivery: VercelWebhook) => string
  /**
   * Whether each event's message carries the delivery, as Vercel sent it, as a file: `event.json`.
   * Without it, a message is the line that says what happened and its link, and nothing else of
   * the payload. A function says it of each delivery, as `channel` does.
   */
  raw?: boolean | ((request: Request, delivery: VercelWebhook) => boolean)
}

type Payload = {
  name?: unknown
  target?: unknown
  projectName?: unknown
  projectSlug?: unknown
  previousName?: unknown
  project?: { id?: unknown; name?: unknown }
  deployment?: { id?: unknown; name?: unknown; url?: unknown; inspectorUrl?: unknown; target?: unknown; customEnvironmentId?: unknown; meta?: Record<string, unknown> }
  flag?: { slug?: unknown }
  segment?: { slug?: unknown }
  domain?: { name?: unknown }
  from?: { projectId?: unknown }
  to?: { projectId?: unknown }
  next?: { domain?: unknown; renew?: unknown }
  zone?: unknown
  changes?: unknown
  cert?: { cns?: unknown }
  dnsNames?: unknown
  errorReason?: unknown
  fromDeploymentUrl?: unknown
  toDeploymentUrl?: unknown
  status?: unknown
  severity?: unknown
  groupId?: unknown
  alerts?: unknown
  links?: { deployment?: unknown; project?: unknown; observability?: unknown }
}

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)
const payloadOf = (delivery: VercelWebhook) => (delivery.payload ?? {}) as Payload

/**
 * The project an event is about: a delivery says it as `payload.project.id`, on every event that
 * has one. A domain's events have none: a domain is the team's.
 */
const projectOf = (payload: Payload): string | null => text(payload.project?.id)

/**
 * The environment a deployment goes to, when its event says, which a delivery calls its `target`:
 * `production` or `staging`, or with a target of
 * `null`, an environment of the team's own, by its ID, which is all the event has of it, and
 * otherwise `preview`. A promoted deployment's event has no target, and it is production's: that's
 * what promoting one does. Null for an event that doesn't say, as a check run's doesn't.
 */
function targetOf(type: string, payload: Payload): string | null {
  if (type === 'deployment.promoted') return 'production'
  const says = 'target' in payload ? payload.target : payload.deployment && 'target' in payload.deployment ? payload.deployment.target : undefined
  return says === undefined ? null : (text(says) ?? text(payload.deployment?.customEnvironmentId) ?? 'preview')
}

/** The branch a deployment was made from, when its Git provider said. */
function branchOf({ deployment }: Payload): string | null {
  const meta = deployment?.meta ?? {}
  return text(meta.githubCommitRef) ?? text(meta.gitlabCommitRef) ?? text(meta.bitbucketCommitRef)
}

/** What a line keeps of a commit's subject: one longer is cut, so a message's link always has room. */
const SUBJECT_MAX = 100

/**
 * The commit a deployment was made from, as `git log --oneline` says one: the start of its SHA and
 * its message's first line. It lands as code: whoever wrote the commit wrote those words, not
 * Vercel, so a link or a mention in them is text and reaches nobody. A backtick would end the
 * code, so one lands as an apostrophe.
 */
function commitOf({ deployment }: Payload): string | null {
  const meta = deployment?.meta ?? {}
  const sha = text(meta.githubCommitSha) ?? text(meta.gitlabCommitSha) ?? text(meta.bitbucketCommitSha)
  if (!sha) return null
  const subject = (text(meta.githubCommitMessage) ?? text(meta.gitlabCommitMessage) ?? text(meta.bitbucketCommitMessage) ?? '').split('\n')[0]!.trim().replaceAll('`', "'")
  const cut = subject.length > SUBJECT_MAX ? `${subject.slice(0, SUBJECT_MAX - 1)}…` : subject
  return `\`${cut ? `${sha.slice(0, 7)} ${cut}` : sha.slice(0, 7)}\``
}

/** Up to three names in a line, and how many more there are. */
function listed(names: unknown): string | null {
  const all = Array.isArray(names) ? names.filter((name): name is string => text(name) !== null) : []
  if (all.length === 0) return null
  return all.length > 3 ? `${all.slice(0, 3).join(', ')} and ${all.length - 3} more` : all.join(', ')
}

/** What an event is about, beyond its type and its project: each is a label on its message. */
type About = Partial<Record<'environment' | 'branch' | 'domain' | 'flag' | 'segment', string | null>>

/**
 * What an event says, as a person reads it: its line, the link that opens what it is about, and
 * what it is about, which names its thread and labels its message. Null where the payload doesn't
 * hold what the line needs: the event then lands by its type.
 */
type Told = { line: string; more?: string | null; url?: string | null; subject?: string | null; about?: About }
type Tell = (payload: Payload, type: string) => Told | null

/**
 * A deployment's event: `<project>: <environment> deployment <what happened> (<branch>)`, its commit
 * under it, in the deployment's own thread. A thread ends when its deployment does, so a branch
 * that lives for years never makes one that does too: a branch's deployments are found by its label.
 */
const deployment =
  (happened: string): Tell =>
  (payload, type) => {
    const name = text(payload.name) ?? text(payload.deployment?.name)
    const target = targetOf(type, payload)
    if (!name || !target) return null
    const branch = branchOf(payload)
    const id = text(payload.deployment?.id)
    const host = text(payload.deployment?.url)
    return {
      line: `${name}: ${target} deployment ${happened}${branch ? ` (${branch})` : ''}`,
      more: commitOf(payload),
      // Its checks' events carry no link to the dashboard, and a deleted deployment has nowhere to open.
      url: text(payload.links?.deployment) ?? text(payload.deployment?.inspectorUrl) ?? (type.startsWith('deployment.checks.') && host ? `https://${host}` : null),
      subject: id ? `deployment:${id}` : null,
      about: { environment: target, branch },
    }
  }

/** A domain's event, in the domain's thread. */
const domain =
  (says: (name: string, payload: Payload) => string, named: (payload: Payload) => unknown = (payload) => payload.domain?.name): Tell =>
  (payload) => {
    const name = text(named(payload))
    return name ? { line: says(name, payload), subject: `domain:${name}`, about: { domain: name } } : null
  }

/** A certificate's event, in the thread of the first domain it is for. */
const certificate =
  (says: string, named: (payload: Payload) => unknown): Tell =>
  (payload) => {
    const names = listed(named(payload))
    const first = Array.isArray(named(payload)) ? text((named(payload) as unknown[])[0]) : null
    return names && first ? { line: `certificate ${says} ${names}`, subject: `domain:${first}`, about: { domain: first } } : null
  }

/** A project's event, by the project's name where the payload has it and its ID where it doesn't, in the project's thread. */
const project =
  (says: (name: string, payload: Payload) => string): Tell =>
  (payload) => {
    const name = text(payload.project?.name) ?? text(payload.projectName) ?? projectOf(payload)
    return name ? { line: says(name, payload), url: text(payload.links?.project) } : null
  }

/** A flag's or a segment's event, in a thread of its own. */
const flag =
  (kind: 'flag' | 'segment', happened: string): Tell =>
  (payload) => {
    const slug = text(payload[kind]?.slug)
    if (!slug) return null
    const owner = projectOf(payload)
    return { line: `${kind === 'flag' ? 'flag' : 'flag segment'} ${slug} ${happened}`, subject: `${kind}:${owner ?? 'team'}:${slug}`, about: { [kind]: slug } }
  }

/**
 * A check run's event, which Vercel sends whoever runs the check: its payload has IDs and no
 * names, so the line says the deployment's. It lands in that deployment's thread.
 */
const checkRun =
  (happened: string): Tell =>
  (payload) => {
    const of = text(payload.deployment?.id)
    return of ? { line: `a check ${happened} on deployment ${of}`, subject: `deployment:${of}` } : null
  }

/** How many DNS records an event says were created, updated, and deleted. */
function changed(changes: unknown): string | null {
  if (!Array.isArray(changes)) return null
  const counts = (['created', 'updated', 'deleted'] as const)
    .map((action) => [changes.filter((change) => (change as { action?: unknown } | null)?.action === action).length, action] as const)
    .filter(([count]) => count > 0)
  return counts.length ? counts.map(([count, action]) => `${count} ${action}`).join(', ') : null
}

/** An alert: its first rule's title, how many more fired with it, and how severe the group is, in the alert's own thread, where its updates and its end land too. */
const alert: Tell = (payload) => {
  const alerts = Array.isArray(payload.alerts) ? payload.alerts : []
  const title = text((alerts[0] as { title?: unknown } | undefined)?.title)
  if (!title) return null
  const name = text(payload.projectSlug) ?? projectOf(payload)
  const more = alerts.length > 1 ? ` and ${alerts.length - 1} more` : ''
  const severity = text(payload.severity)
  const group = text(payload.groupId)
  return {
    line: `${name ? `${name}: ` : ''}${payload.status === 'resolved' ? 'alert resolved' : `alert${severity ? ` (${severity})` : ''}`}: ${title}${more}`,
    url: text(payload.links?.observability),
    subject: group ? `alert:${group}` : null,
  }
}

/** What each of Vercel's events says. One with no entry here, or whose payload doesn't hold what its line needs, lands by its type. */
const TELLS: Record<string, Tell> = {
  'deployment.created': deployment('started'),
  'deployment.build-requested': deployment('is queued to build'),
  'deployment.succeeded': deployment('succeeded'),
  'deployment.ready': deployment('is ready'),
  'deployment.error': deployment('failed'),
  'deployment.canceled': deployment('was canceled'),
  'deployment.blocked': deployment('was blocked'),
  'deployment.promoted': deployment('was promoted'),
  'deployment.cleanup': deployment('was deleted'),
  'deployment.checks.failed': deployment('failed its checks'),
  'deployment.checks.succeeded': deployment('passed its checks'),
  'deployment.checkrun.start': checkRun('was asked to run'),
  'deployment.checkrun.cancel': checkRun('was asked to stop'),
  'deployment.rollback': (payload) => {
    const to = text(payload.toDeploymentUrl)
    const from = text(payload.fromDeploymentUrl)
    return to ? { line: `rolled back to ${to}${from ? `, from ${from}` : ''}`, url: `https://${to}` } : null
  },

  'project.created': project((name) => `project ${name} was created`),
  'project.removed': project((name) => `project ${name} was removed`),
  'project.renamed': project((name, { previousName }) => (text(previousName) ? `project ${text(previousName)} was renamed to ${name}` : `project ${name} was renamed`)),
  'project.env-variable.created': project((name) => `${name}: an environment variable was added`),
  'project.env-variable.updated': project((name) => `${name}: an environment variable was changed`),
  'project.env-variable.deleted': project((name) => `${name}: an environment variable was removed`),
  'project.rolling-release.started': project((name) => `${name}: rolling release started`),
  'project.rolling-release.approved': project((name) => `${name}: rolling release was approved`),
  'project.rolling-release.completed': project((name) => `${name}: rolling release completed`),
  'project.rolling-release.aborted': project((name) => `${name}: rolling release was aborted`),

  'project.domain.created': domain((name) => `${name} was added to a project`),
  'project.domain.deleted': domain((name) => `${name} was removed from its project`),
  'project.domain.verified': domain((name) => `${name} was verified`),
  'project.domain.unverified': domain((name) => `${name} is no longer verified`),
  'project.domain.updated': domain((name) => `${name}: its settings changed`, (payload) => payload.next?.domain),
  'project.domain.moved': domain((name, { from, to }) => (text(from?.projectId) && text(to?.projectId) ? `${name} moved from ${text(from?.projectId)} to ${text(to?.projectId)}` : `${name} moved to another project`)),

  'domain.dns.records.changed': domain((name, { changes }) => `${name}: DNS records changed${changed(changes) ? ` (${changed(changes)})` : ''}`, (payload) => payload.zone),
  'domain.transfer-in.started': domain((name) => `${name}: transfer to Vercel started`),
  'domain.transfer-in.completed': domain((name) => `${name}: transfer to Vercel completed`),
  'domain.transfer-in.failed': domain((name) => `${name}: transfer to Vercel failed`),
  'domain.renewal': domain((name) => `${name} was renewed`),
  'domain.renewal.failed': domain((name, { errorReason }) => `${name} couldn't be renewed${text(errorReason) ? `: ${text(errorReason)}` : ''}`),
  'domain.auto-renew.changed': domain((name, { next }) => `${name}: auto-renewal turned ${next?.renew === true ? 'on' : 'off'}`),
  'domain.certificate.add': certificate('issued for', (payload) => payload.cert?.cns),
  'domain.certificate.renew': certificate('renewed for', (payload) => payload.cert?.cns),
  'domain.certificate.deleted': certificate('deleted for', (payload) => payload.cert?.cns),
  'domain.certificate.add.failed': certificate("couldn't be issued for", (payload) => payload.dnsNames),
  'domain.certificate.renew.failed': certificate("couldn't be renewed for", (payload) => payload.dnsNames),

  'alerts.triggered': alert,

  'flag.created': flag('flag', 'was created'),
  'flag.updated': flag('flag', 'was changed'),
  'flag.deleted': flag('flag', 'was deleted'),
  'flag.segment.created': flag('segment', 'was created'),
  'flag.segment.updated': flag('segment', 'was changed'),
  'flag.segment.deleted': flag('segment', 'was deleted'),
}

/** Whether a label can hold a value: Vercel's board keeps one of up to 256 bytes, with no control character. */
const fits = (value: string | null | undefined): value is string => typeof value === 'string' && NewLabelValue.safeParse(value).success && new TextEncoder().encode(value).byteLength <= LABEL_VALUE_MAX

/**
 * An event as it lands: its message's text, what it is about, which names its thread, and the
 * same as labels. The text is the line a person reads, then what it has to add and its link, each
 * on a line of its own, and nothing else of the payload: that is the file `raw` attaches. The
 * labels are for a filter: the event's type, its project's ID, and what its line names, each where
 * the event has it and a label can hold it. An event this has no line for says its type and the
 * domain or project it names, and is about that domain, that project, or with neither, its own type.
 */
function told(delivery: VercelWebhook): { text: string; subject: string; labels: Record<string, string> } {
  const payload = payloadOf(delivery)
  const tell = Object.hasOwn(TELLS, delivery.type) ? TELLS[delivery.type]!(payload, delivery.type) : null
  const named = text(payload.domain?.name)
  const owner = projectOf(payload)
  const subject = tell?.subject ?? (named ? `domain:${named}` : owner ? `project:${owner}` : delivery.type)
  const about = { event: delivery.type, project: owner, ...(tell ? tell.about : { domain: named }) }
  const says = Object.fromEntries(Object.entries(about).filter((entry): entry is [string, string] => fits(entry[1])))
  if (tell) return { text: [tell.line, tell.more ?? null, tell.url ?? null].filter((part) => part !== null).join('\n'), subject, labels: says }
  const of = named ?? text(payload.name) ?? text(payload.project?.name) ?? text(payload.projectName) ?? owner
  return { text: [of ? `${delivery.type}: ${of}` : delivery.type, text(payload.links?.project)].filter((part) => part !== null).join('\n'), subject, labels: says }
}

/** The delivery as the file a message carries: JSON, as Vercel sent it. */
const fileBody = (delivery: VercelWebhook) => new TextEncoder().encode(JSON.stringify(delivery, null, 2))

const author = (key: string): ExternalAuthor => ({ id: `${key}:user:vercel`, handle: 'vercel', name: 'Vercel', avatar: null, isBot: true })

/** The longest ID a board's inbox keeps an event under. */
const KEPT_MAX = 300

/**
 * What the inbox keeps a delivery under: its ID in its channel, so one sent again there is dropped,
 * and one sent in another channel lands there too. A hash of the two when they are longer than an
 * inbox keeps.
 */
async function keptAs(channel: string, id: string): Promise<string> {
  const kept = `${channel}:${id}`
  return kept.length <= KEPT_MAX ? kept : sha256(kept)
}

/** What a signature Vercel made looks like: an HMAC-SHA1, in hex. A request without one is refused before any of its body is read. */
const SIGNATURE = /^[0-9a-f]{40}$/

/** The most a delivery's body may be. Vercel's are a few kilobytes, and its API takes one up to this too. */
const BODY_MAX = 1024 * 1024

/** A request's body, read no further than `BODY_MAX`: null for one that is longer, whatever length it says it has. */
async function bodyOf(request: Request): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get('content-length') ?? 0) > BODY_MAX) return null
  const reader = request.body?.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (let read = await reader?.read(); read && !read.done; read = await reader!.read()) {
    size += read.value.byteLength
    if (size > BODY_MAX) {
      // Not waited for: a body its host cloned is done cancelling only when the other copy is read or cancelled too.
      void reader!.cancel().catch(() => {})
      return null
    }
    chunks.push(read.value)
  }
  const body = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    body.set(chunk, at)
    at += chunk.byteLength
  }
  return body
}

/** Whether `signature` is the HMAC-SHA1 of `body` under `secret`, as Vercel signs a delivery: compared in constant time. */
async function signed(secret: string, body: Uint8Array<ArrayBuffer>, signature: string): Promise<boolean> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
  const expected = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, body))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  if (expected.length !== signature.length) return false
  let different = 0
  for (let i = 0; i < expected.length; i++) different |= expected.charCodeAt(i) ^ signature.charCodeAt(i)
  return different === 0
}

/**
 * Brings Vercel's events onto the board: `options` says how a delivery is verified, and `sync` what
 * each event does, like `into('deploys')`. Each lands as a message from Vercel that says what
 * happened, with its link, in one thread per thing it's about, labeled with what that is, and
 * `raw: true` attaches the delivery to it as a file. Nothing goes back: Vercel's events only come in.
 */
export function vercel(options: VercelOptions, sync: SyncFn<VercelEvent>): VercelProvider {
  return new VercelProvider(options, sync)
}

export class VercelProvider extends SyncProvider<VercelEvent> {
  private readonly config: VercelOptions

  constructor(options: VercelOptions, sync: SyncFn<VercelEvent>) {
    super({ platform: 'vercel' }, sync)
    this.config = options
  }

  async receive(key: string, request: Request, emit: Receive): Promise<Response> {
    const { secret } = this.config
    const signature = request.headers.get('x-vercel-signature') ?? ''
    // Anyone can reach this address, so nothing is read for a request that has no signature the secret could have made.
    if (typeof secret === 'string' && !SIGNATURE.test(signature)) return new Response('invalid signature', { status: 401 })
    const body = await bodyOf(request)
    if (body === null) return new Response(`a delivery is at most ${BODY_MAX / 1024 / 1024} MB`, { status: 413 })
    // Nothing of the body is parsed before the delivery is verified. A check of your own gets the request whole, with the body that was read.
    const verified = typeof secret === 'string' ? await signed(secret, body, signature) : await secret(new Request(request.url, { method: request.method, headers: request.headers, body }))
    if (!verified) return new Response('invalid signature', { status: 401 })
    let delivery: VercelWebhook
    try {
      delivery = VercelWebhook.parse(JSON.parse(new TextDecoder().decode(body)))
    } catch {
      return new Response('not a Vercel webhook delivery', { status: 400 })
    }
    const channel = `${key}:${this.config.channel?.(request, delivery) ?? projectOf(payloadOf(delivery)) ?? 'team'}`
    const { raw } = this.config
    const whole = typeof raw === 'function' ? raw(request, delivery) : raw === true
    const said = told(delivery)
    await emit({
      dedupe: await keptAs(channel, delivery.id),
      raw: delivery,
      event: {
        kind: 'message',
        channel,
        thread: `${channel}:${said.subject}`.slice(0, 300),
        subthread: null,
        message: delivery.id,
        isRoot: false,
        text: said.text,
        context: null,
        author: author(key),
        labels: said.labels,
        ...(whole ? { files: [{ type: 'file', name: 'event.json', mimeType: 'application/json', size: fileBody(delivery).byteLength } satisfies ExternalFile] } : {}),
      },
    })
    return new Response(null, { status: 200 })
  }

  /** The delivery, as the inbox kept it: the file a message of Vercel's carries. */
  override async fetchFile(_file: ExternalFile, raw?: unknown): Promise<Uint8Array | null> {
    const delivery = VercelWebhook.safeParse(raw)
    return delivery.success ? fileBody(delivery.data) : null
  }

  async resolveChannel(name: string): Promise<string> {
    return name
  }

  async resolveTarget(): Promise<ResolvedTarget> {
    throw new Error("Vercel's events only come in: a board thread syncs to none")
  }

  async post(): Promise<never> {
    throw new Error("Vercel's events only come in: nothing is sent back")
  }

  /** Nobody's told what a middleware responded to an import it dropped: Vercel's events only come in. */
  override async respond(): Promise<void> {}

  override event(context: SyncContext): VercelEvent {
    // An inbox may keep an event without a delivery too big for it: what it says is still its text.
    const kept = VercelWebhook.safeParse(context.raw)
    const raw = kept.success ? kept.data : null
    return VercelEvent.parse({ ...envelope(this.platform, context.key, context.event, raw, context.id), type: 'event', name: raw?.type ?? this.platform })
  }
}
