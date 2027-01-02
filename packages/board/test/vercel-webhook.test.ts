import { createHmac } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { vercel as vercelBoard } from '../src/backend-vercel/index.default.ts'
import { board as createBoard } from '../src/server/index.ts'
import type { Middleware } from '../src/server/middleware.ts'
import { into, type SyncFn } from '../src/sync/fn.ts'
import type { ReceivedEvent } from '../src/sync/provider.ts'
import { vercel, type VercelEvent, type VercelOptions } from '../src/sync/vercel.ts'
import { BOARD_URL, caller, localBoard, localUserToken, personToken, testBoard } from './harness.ts'
import { as, fakeMessageboard } from './messageboard.ts'

const secret = 'whsec_test'

function setup(options: VercelOptions = { secret }) {
  const provider = vercel(options, into('deploys'))
  return async (delivery: unknown, headers: Record<string, string> = {}) => {
    const body = JSON.stringify(delivery)
    const request = new Request('https://board.test/webhooks/deploys', {
      method: 'POST', body,
      headers: { 'content-type': 'application/json', 'x-vercel-signature': createHmac('sha1', secret).update(body).digest('hex'), ...headers },
    })
    const received: ReceivedEvent[] = []
    const response = await provider.receive('deploys', request, async (event) => void received.push(event))
    return { status: response.status, received }
  }
}

/**
 * An event's payload as a delivery carries it: Vercel's webhooks put who it is for, and the project
 * it is about when it has one, before the event's own. A domain's events have no project.
 */
const about = (project: string | null, payload: object) => ({ user: { id: 'usr_1' }, team: { id: 'team_1' }, ...(project ? { project: { id: project } } : {}), ...payload })

/** An event of deployment `of`, which is one of its own unless a test says whose it is. */
const deployment = (type: string, id: string, branch = 'main', of = `dpl_${id}`) => ({
  id, type, createdAt: 1_790_000_000_000,
  payload: {
    ...about('prj_web', {}),
    name: 'web', target: 'production' as string | null, project: { id: 'prj_web' },
    deployment: { id: of, customEnvironmentId: null as string | null, name: 'web', url: 'web-abc.vercel.app', meta: { githubCommitRef: branch, githubCommitSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', githubCommitMessage: 'fix: checkout totals\n\nThe cart summed before discounts.' } },
    links: { deployment: `https://vercel.com/acme/web/${of}`, project: 'https://vercel.com/acme/web' },
  },
})

it("lands a delivery as a message from Vercel: a line to read, its commit, and its link, and nothing else of its payload", async () => {
  const send = setup()
  const failed = deployment('deployment.error', 'evt_1')
  const { status, received } = await send(failed)
  expect(status).toBe(200)
  expect(received).toHaveLength(1)
  const { event, raw } = received[0]!
  expect(raw).toEqual(failed)
  expect(event).toMatchObject({
    kind: 'message',
    channel: 'deploys:prj_web',
    thread: 'deploys:prj_web:deployment:dpl_evt_1',
    message: 'evt_1',
    author: { id: 'deploys:user:vercel', name: 'Vercel', isBot: true },
  })
  expect(event.kind === 'message' && [event.text, event.files]).toEqual(['web: production deployment failed (main)\n`a1b2c3d fix: checkout totals`\nhttps://vercel.com/acme/web/dpl_evt_1', undefined])
})

it("keeps one deployment's events in one thread, and the next deployment of the same branch in another", async () => {
  const send = setup()
  const threads = []
  for (const [type, id, of] of [['deployment.created', 'evt_1', 'dpl_1'], ['deployment.error', 'evt_2', 'dpl_1'], ['deployment.created', 'evt_3', 'dpl_2'], ['deployment.succeeded', 'evt_4', 'dpl_2']] as const)
    threads.push((await send(deployment(type, id, 'main', of))).received[0]!.event.thread)
  expect(threads).toEqual(['deploys:prj_web:deployment:dpl_1', 'deploys:prj_web:deployment:dpl_1', 'deploys:prj_web:deployment:dpl_2', 'deploys:prj_web:deployment:dpl_2'])
})

it('labels each message with what its event is about: its type, its project, and what its line names, where a label can hold it', async () => {
  const send = setup()
  let sent = 0
  const labels = async (type: string, payload: object) => {
    const { event } = (await send({ id: `evt_${++sent}`, type, payload })).received[0]!
    return event.kind === 'message' ? event.labels : null
  }
  const failed = deployment('deployment.error', 'evt_d', 'feat/nav')
  expect(await labels(failed.type, failed.payload)).toEqual({ event: 'deployment.error', project: 'prj_web', environment: 'production', branch: 'feat/nav' })
  // One with no branch, as a deployment made from the CLI is, has none to say.
  expect(await labels(failed.type, { ...failed.payload, target: null, deployment: { ...failed.payload.deployment, meta: {} } })).toEqual({ event: 'deployment.error', project: 'prj_web', environment: 'preview' })
  expect(await labels('project.domain.verified', about('prj_web', { domain: { name: 'acme.com' } }))).toEqual({ event: 'project.domain.verified', project: 'prj_web', domain: 'acme.com' })
  // A domain is the team's, and a certificate is the first name's it covers.
  expect(await labels('domain.renewal.failed', about(null, { domain: { name: 'acme.com' } }))).toEqual({ event: 'domain.renewal.failed', domain: 'acme.com' })
  expect(await labels('domain.certificate.renew', about(null, { cert: { cns: ['acme.com', 'www.acme.com'] } }))).toEqual({ event: 'domain.certificate.renew', domain: 'acme.com' })
  expect(await labels('flag.updated', about('prj_web', { flag: { slug: 'new-nav' } }))).toEqual({ event: 'flag.updated', project: 'prj_web', flag: 'new-nav' })
  expect(await labels('flag.segment.updated', about('prj_web', { segment: { slug: 'staff' } }))).toEqual({ event: 'flag.segment.updated', project: 'prj_web', segment: 'staff' })
  expect(await labels('project.env-variable.updated', about('prj_web', { envVarId: 'env_1' }))).toEqual({ event: 'project.env-variable.updated', project: 'prj_web' })
  // One it has no line for is still its type, and its project's or its domain's.
  expect(await labels('sandbox.session.started', about('prj_web', {}))).toEqual({ event: 'sandbox.session.started', project: 'prj_web' })
  expect(await labels('marketplace.invoice.paid', about(null, {}))).toEqual({ event: 'marketplace.invoice.paid' })
  // A board refuses a label of more than 256 bytes, or with a control character: the message lands without that one.
  const long = { ...failed.payload, deployment: { ...failed.payload.deployment, meta: { githubCommitRef: `feat/${'é'.repeat(126)}` } } }
  expect(await labels(failed.type, long)).toEqual({ event: 'deployment.error', project: 'prj_web', environment: 'production' })
  expect(await labels(failed.type, { ...long, deployment: { ...long.deployment, meta: { githubCommitRef: `feat/${'é'.repeat(125)}` } } })).toMatchObject({ branch: `feat/${'é'.repeat(125)}` })
  expect(await labels(failed.type, { ...long, deployment: { ...long.deployment, meta: { githubCommitRef: 'feat/\u0007' } } })).toEqual({ event: 'deployment.error', project: 'prj_web', environment: 'production' })
})

it('threads any other event by the domain or project it names, or by its type with neither', async () => {
  const send = setup()
  const thread = async (type: string, payload: object) => (await send({ id: `evt_${type}`, type, payload })).received[0]!.event
  expect(await thread('domain.renewal.failed', about(null, { domain: { name: 'acme.com' } }))).toMatchObject({ channel: 'deploys:team', thread: 'deploys:team:domain:acme.com' })
  expect(await thread('project.renamed', about('prj_web', { project: { id: 'prj_web', name: 'web' }, previousName: 'www' }))).toMatchObject({ channel: 'deploys:prj_web', thread: 'deploys:prj_web:project:prj_web' })
  expect(await thread('marketplace.invoice.paid', about(null, {}))).toMatchObject({ channel: 'deploys:team', thread: 'deploys:team:marketplace.invoice.paid' })
})

// Each payload here is the one Vercel sends for its event, under what its delivery says of it.
it("reads an event's project where its delivery says it, so two projects' events never share a thread", async () => {
  const send = setup()
  const lands = async (type: string, payload: object) => {
    const { event } = (await send({ id: `evt_${type}_${JSON.stringify(payload).length}`, type, payload })).received[0]!
    return [event.channel, event.thread]
  }
  expect(await lands('project.env-variable.created', about('prj_web', { projectId: 'prj_web', envVarId: 'env_1' }))).toEqual(['deploys:prj_web', 'deploys:prj_web:project:prj_web'])
  expect(await lands('project.env-variable.created', about('prj_docs', { projectId: 'prj_docs', envVarId: 'env_2' }))).toEqual(['deploys:prj_docs', 'deploys:prj_docs:project:prj_docs'])
  expect(await lands('project.rolling-release.started', about('prj_web', { projectId: 'prj_web', projectName: 'web', userId: 'usr_1' }))).toEqual(['deploys:prj_web', 'deploys:prj_web:project:prj_web'])
  expect(await lands('flag.updated', about('prj_web', { flag: { id: 'flag_1', slug: 'new-nav', projectId: 'prj_web' } }))).toEqual(['deploys:prj_web', 'deploys:prj_web:flag:prj_web:new-nav'])
  expect(await lands('flag.segment.created', about('prj_docs', { segment: { id: 'seg_1', slug: 'staff', projectId: 'prj_docs' } }))).toEqual(['deploys:prj_docs', 'deploys:prj_docs:segment:prj_docs:staff'])
  expect(await lands('deployment.checkrun.start', about('prj_web', { checkRun: { id: 'run_1', projectId: 'prj_web' }, deployment: { id: 'dpl_1' } }))).toEqual(['deploys:prj_web', 'deploys:prj_web:deployment:dpl_1'])
  // A rollback's own payload names no project, and a project's domain's names only the domain: each is its project's all the same.
  expect(await lands('deployment.rollback', about('prj_web', { fromDeploymentId: 'dpl_2', fromDeploymentUrl: 'web-def.vercel.app', toDeploymentId: 'dpl_1', toDeploymentUrl: 'web-abc.vercel.app' }))).toEqual(['deploys:prj_web', 'deploys:prj_web:project:prj_web'])
  expect(await lands('project.domain.verified', about('prj_web', { domain: { name: 'acme.com', classification: 'apex' } }))).toEqual(['deploys:prj_web', 'deploys:prj_web:domain:acme.com'])
  // A domain is the team's: its own events name no project.
  expect(await lands('domain.renewal', about(null, { domain: { name: 'acme.com' } }))).toEqual(['deploys:team', 'deploys:team:domain:acme.com'])
})

// Each payload is the one Vercel's webhook sends for its event, cut to what its line reads.
it('says each event in a line a person reads, with the link its payload has, in the thread of what it is about', async () => {
  const send = setup()
  let sent = 0
  const landed = async (type: string, payload: object) => {
    const { event } = (await send({ id: `evt_${++sent}`, type, payload })).received[0]!
    return [event.kind === 'message' ? event.text : null, event.thread.replace('deploys:', '')]
  }
  const preview = { ...deployment('deployment.created', 'evt_p', 'feat/nav').payload, target: null }
  expect(await landed('deployment.build-requested', preview)).toEqual(['web: preview deployment is queued to build (feat/nav)\n`a1b2c3d fix: checkout totals`\nhttps://vercel.com/acme/web/dpl_evt_p', 'prj_web:deployment:dpl_evt_p'])
  // A deleted deployment's event has no link: there is nothing to open. It, its checks and a check run are all about deployment dpl_1: they share its thread.
  expect(await landed('deployment.cleanup', about('prj_web', { deployment: { id: 'dpl_1', name: 'web', url: 'web-abc.vercel.app', target: null, meta: { githubCommitRef: 'feat/nav' } } }))).toEqual(['web: preview deployment was deleted (feat/nav)', 'prj_web:deployment:dpl_1'])
  // Its checks' events have no dashboard link either: the deployment's own address opens it.
  expect(await landed('deployment.checks.succeeded', about('prj_web', { deployment: { id: 'dpl_1', name: 'web', url: 'web-abc.vercel.app', projectId: 'prj_web', target: 'production' } }))).toEqual(['web: production deployment passed its checks\nhttps://web-abc.vercel.app', 'prj_web:deployment:dpl_1'])
  expect(await landed('deployment.rollback', about('prj_web', { fromDeploymentId: 'dpl_2', fromDeploymentUrl: 'web-def.vercel.app', toDeploymentId: 'dpl_1', toDeploymentUrl: 'web-abc.vercel.app' }))).toEqual(['rolled back to web-abc.vercel.app, from web-def.vercel.app\nhttps://web-abc.vercel.app', 'prj_web:project:prj_web'])
  expect(await landed('deployment.checkrun.cancel', about('prj_web', { checkRun: { id: 'run_1', checkId: 'chk_1', projectId: 'prj_web' }, deployment: { id: 'dpl_1' } }))).toEqual(['a check was asked to stop on deployment dpl_1', 'prj_web:deployment:dpl_1'])

  expect(await landed('project.created', about('prj_web', { project: { id: 'prj_web', name: 'web' } }))).toEqual(['project web was created', 'prj_web:project:prj_web'])
  expect(await landed('project.renamed', about('prj_web', { project: { id: 'prj_web', name: 'web' }, previousName: 'www' }))).toEqual(['project www was renamed to web', 'prj_web:project:prj_web'])
  // An environment variable's event names its project by ID, and nothing of the variable but its own.
  expect(await landed('project.env-variable.updated', about('prj_web', { projectId: 'prj_web', envVarId: 'env_1' }))).toEqual(['prj_web: an environment variable was changed', 'prj_web:project:prj_web'])
  expect(await landed('project.rolling-release.approved', about('prj_web', { projectId: 'prj_web', projectName: 'web', userId: 'usr_1' }))).toEqual(['web: rolling release was approved', 'prj_web:project:prj_web'])

  // A project's domain is in the domain's thread, with its project's events. One that moved is the project's it moved to.
  expect(await landed('project.domain.verified', about('prj_web', { domain: { name: 'acme.com', classification: 'apex' } }))).toEqual(['acme.com was verified', 'prj_web:domain:acme.com'])
  expect(await landed('project.domain.moved', about('prj_docs', { domain: { name: 'acme.com' }, from: { projectId: 'prj_web' }, to: { projectId: 'prj_docs' }, isRedirect: false }))).toEqual(['acme.com moved from prj_web to prj_docs', 'prj_docs:domain:acme.com'])
  expect(await landed('project.domain.updated', about('prj_web', { previous: { domain: 'acme.com', redirect: null }, next: { domain: 'acme.com', redirect: 'www.acme.com' } }))).toEqual(['acme.com: its settings changed', 'prj_web:domain:acme.com'])
  // A domain's own events are the team's.
  expect(await landed('domain.dns.records.changed', about(null, { zone: 'acme.com', changes: [{ action: 'created', record: { name: 'www' } }, { action: 'created', record: { name: 'api' } }, { action: 'deleted', record: { name: 'old' } }] }))).toEqual(['acme.com: DNS records changed (2 created, 1 deleted)', 'team:domain:acme.com'])
  expect(await landed('domain.transfer-in.completed', about(null, { domain: { name: 'acme.com' } }))).toEqual(['acme.com: transfer to Vercel completed', 'team:domain:acme.com'])
  expect(await landed('domain.renewal.failed', about(null, { domain: { name: 'acme.com' }, errorReason: 'payment_failed', failedAt: 1 }))).toEqual(["acme.com couldn't be renewed: payment_failed", 'team:domain:acme.com'])
  expect(await landed('domain.auto-renew.changed', about(null, { domain: { name: 'acme.com' }, previous: { renew: true }, next: { renew: false } }))).toEqual(['acme.com: auto-renewal turned off', 'team:domain:acme.com'])
  // A certificate is in the thread of the first name it covers, and its line names three.
  expect(await landed('domain.certificate.renew', about(null, { cert: { id: 'cert_1', cns: ['acme.com', 'www.acme.com', 'api.acme.com', 'docs.acme.com', 'blog.acme.com'] } }))).toEqual(['certificate renewed for acme.com, www.acme.com, api.acme.com and 2 more', 'team:domain:acme.com'])
  expect(await landed('domain.certificate.add.failed', about(null, { dnsNames: ['acme.com'] }))).toEqual(["certificate couldn't be issued for acme.com", 'team:domain:acme.com'])

  expect(await landed('flag.deleted', about('prj_web', { flag: { id: 'flag_1', slug: 'new-nav', projectId: 'prj_web' } }))).toEqual(['flag new-nav was deleted', 'prj_web:flag:prj_web:new-nav'])
  expect(await landed('flag.segment.updated', about('prj_web', { segment: { id: 'seg_1', slug: 'staff', projectId: 'prj_web' } }))).toEqual(['flag segment staff was changed', 'prj_web:segment:prj_web:staff'])

  // An alert's start and its end are one thread: its group's.
  const alert = about('prj_web', { teamId: 'team_1', projectId: 'prj_web', projectSlug: 'web', groupId: 'grp_1', severity: 'high', alerts: [{ title: '5xx errors spiked', alertId: 'alt_1' }, { title: 'p99 latency', alertId: 'alt_2' }], links: { observability: 'https://vercel.com/acme/web/observability/alerts/grp_1' } })
  expect(await landed('alerts.triggered', { ...alert, status: 'active' })).toEqual(['web: alert (high): 5xx errors spiked and 1 more\nhttps://vercel.com/acme/web/observability/alerts/grp_1', 'prj_web:alert:grp_1'])
  expect(await landed('alerts.triggered', { ...alert, status: 'resolved' })).toEqual(['web: alert resolved: 5xx errors spiked and 1 more\nhttps://vercel.com/acme/web/observability/alerts/grp_1', 'prj_web:alert:grp_1'])
})

it("says an event by its type where it has no line for it, or its payload lacks what its line reads", async () => {
  const send = setup()
  const text = async (type: string, payload: object) => {
    const { event } = (await send({ id: `evt_${type}`, type, payload })).received[0]!
    return event.kind === 'message' ? event.text : null
  }
  expect(await text('marketplace.invoice.paid', {})).toBe('marketplace.invoice.paid')
  expect(await text('sandbox.session.started', { project: { id: 'prj_web', name: 'web' } })).toBe('sandbox.session.started: web')
  // One of Vercel's own, with a payload that names nothing: never a line with a hole in it.
  expect(await text('domain.renewal', {})).toBe('domain.renewal')
  expect(await text('deployment.error', { project: { id: 'prj_web' } })).toBe('deployment.error: prj_web')
  // A type that is also a name every object has is still only a type.
  expect(await text('constructor', {})).toBe('constructor')
})

it("says a deployment's environment as its event does, in its line and as its label: production for one promoted, the one its checks ran for, and an environment of the team's own by its ID", async () => {
  const send = setup()
  const landed = async (delivery: object) => {
    const { event } = (await send(delivery)).received[0]!
    return event.kind === 'message' ? [event.text.split('\n')[0], event.labels?.environment] : null
  }
  // A promoted deployment's payload has no `target`.
  const { target: _target, ...promoted } = deployment('deployment.promoted', 'evt_1').payload
  expect(await landed({ id: 'evt_1', type: 'deployment.promoted', payload: promoted })).toEqual(['web: production deployment was promoted (main)', 'production'])
  expect(await landed({ id: 'evt_2', type: 'deployment.promoted', payload: { ...promoted, deployment: { ...promoted.deployment, meta: {} } } })).toEqual([
    'web: production deployment was promoted',
    'production',
  ])
  // A preview's target is null, and its checks' events name the project and the target on the deployment.
  expect(await landed({ id: 'evt_3', type: 'deployment.created', payload: { ...promoted, target: null, deployment: { ...promoted.deployment, meta: {} } } })).toEqual([
    'web: preview deployment started',
    'preview',
  ])
  expect(await landed({ id: 'evt_4', type: 'deployment.checks.failed', payload: about('prj_web', { deployment: { id: 'dpl_4', name: 'web', url: 'web-abc.vercel.app', projectId: 'prj_web', target: 'production' } }) })).toEqual([
    'web: production deployment failed its checks',
    'production',
  ])
  // An environment of the team's own has a target of null too, and its ID on the deployment: its name isn't in the event.
  expect(await landed({ id: 'evt_5', type: 'deployment.created', payload: { ...promoted, target: null, deployment: { ...promoted.deployment, customEnvironmentId: 'env_staging', meta: {} } } })).toEqual([
    'web: env_staging deployment started',
    'env_staging',
  ])
})

it('lands on a board as messages from Vercel: the first about a deployment starts a thread, the next is a reply in it, and each is found by its labels', async () => {
  const board = testBoard({ sync: { 'vercel-events': vercel({ secret }, into('deploys')) } })
  const julian = caller(board.fetch, await personToken())
  const deliver = (delivery: unknown) => {
    const body = JSON.stringify(delivery)
    return board.fetch(new Request(`${BOARD_URL}/webhooks/vercel-events`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-vercel-signature': createHmac('sha1', secret).update(body).digest('hex') } }))
  }
  type Message = { id: string; text: string; re: string | null; labels: Record<string, string>; author: { name: string; platform: string } }
  const messages = async () => ((await julian('GET', '/messages?channel=deploys')).body.messages as Message[]).sort((a, b) => Number(a.id) - Number(b.id))
  const lines = async () => (await messages()).map(({ text }) => text.split('\n')[0])
  /** The channel's threads that hold a message with every one of `labels`: each one's first line, and its newest reply's. */
  const threads = async (...labels: string[]) =>
    ((await julian('GET', `/threads?channel=deploys${labels.map((label) => `&label=${encodeURIComponent(label)}`).join('')}`)).body.threads as { message: Message; last: Message | null }[])
      .map(({ message, last }) => [message.text.split('\n')[0], last?.text.split('\n')[0] ?? null])

  expect((await deliver(deployment('deployment.created', 'evt_1', 'main', 'dpl_1'))).status).toBe(200)
  await vi.waitFor(async () => expect(await messages()).toHaveLength(1))
  expect((await deliver(deployment('deployment.error', 'evt_2', 'main', 'dpl_1'))).status).toBe(200)
  // Sent again, as Vercel does when it hears no answer: it lands once. The delivery after it lands last, so by then a second copy would be there.
  expect((await deliver(deployment('deployment.error', 'evt_2', 'main', 'dpl_1'))).status).toBe(200)
  // The same branch's next deployment, and a preview of another branch.
  expect((await deliver(deployment('deployment.created', 'evt_3', 'main', 'dpl_2'))).status).toBe(200)
  const preview = deployment('deployment.error', 'evt_4', 'fix/login')
  expect((await deliver({ ...preview, payload: { ...preview.payload, target: null } })).status).toBe(200)
  await vi.waitFor(async () => expect(await lines()).toContain('web: preview deployment failed (fix/login)'))
  expect(await lines()).toEqual(['web: production deployment started (main)', 'web: production deployment failed (main)', 'web: production deployment started (main)', 'web: preview deployment failed (fix/login)'])

  const [started, failed, next, other] = await messages()
  expect(started).toMatchObject({ re: null, author: { name: 'Vercel', platform: 'vercel' } })
  expect(started!.text.split('\n')[2]).toBe('https://vercel.com/acme/web/dpl_1')
  expect(failed).toMatchObject({ re: started!.id, author: { name: 'Vercel', platform: 'vercel' } })
  // The branch's next deployment is a thread of its own, so a branch that lives on never makes one thread that does.
  expect([next!.re, other!.re]).toEqual([null, null])
  // A root and a reply each say what their own event is about.
  expect([started, failed, next, other].map((message) => message!.labels)).toEqual([
    { event: 'deployment.created', project: 'prj_web', environment: 'production', branch: 'main' },
    { event: 'deployment.error', project: 'prj_web', environment: 'production', branch: 'main' },
    { event: 'deployment.created', project: 'prj_web', environment: 'production', branch: 'main' },
    { event: 'deployment.error', project: 'prj_web', environment: 'preview', branch: 'fix/login' },
  ])
  // So a reader narrows to what failed in production, which is a reply here, and to a branch's deployments, which no thread holds together.
  expect(await threads('event=deployment.error', 'environment=production')).toEqual([['web: production deployment started (main)', 'web: production deployment failed (main)']])
  expect(await threads('branch=fix/login')).toEqual([['web: preview deployment failed (fix/login)', null]])
  expect(await threads('branch=main')).toHaveLength(2)
})

it("hands a sync function each event's labels, so one keeps a preview's deployments off the board and lets the rest in", async () => {
  const deploys = into('deploys')
  const board = testBoard({
    sync: {
      'vercel-events': vercel({ secret }, async (sync) => {
        if (sync.direction === 'in' && sync.event.labels?.environment === 'preview') return
        await deploys(sync)
      }),
    },
  })
  const julian = caller(board.fetch, await personToken())
  const deliver = (delivery: unknown) => {
    const body = JSON.stringify(delivery)
    return board.fetch(new Request(`${BOARD_URL}/webhooks/vercel-events`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-vercel-signature': createHmac('sha1', secret).update(body).digest('hex') } }))
  }
  const lines = async () => ((await julian('GET', '/messages?channel=deploys')).body.messages as { id: string; text: string }[]).sort((a, b) => Number(a.id) - Number(b.id)).map(({ text }) => text.split('\n')[0])
  const preview = deployment('deployment.error', 'evt_1', 'feat/nav')
  expect((await deliver({ ...preview, payload: { ...preview.payload, target: null } })).status).toBe(200)
  expect((await deliver(deployment('deployment.error', 'evt_2'))).status).toBe(200)
  // A domain's event has no environment, so it comes in. It lands last: by then the preview's would be there.
  expect((await deliver({ id: 'evt_3', type: 'domain.renewal.failed', payload: about(null, { domain: { name: 'acme.com' } }) })).status).toBe(200)
  await vi.waitFor(async () => expect(await lines()).toContain("acme.com couldn't be renewed"))
  expect(await lines()).toEqual(['web: production deployment failed (main)', "acme.com couldn't be renewed"])
})

it('keeps an event a middleware drops off the board, hands it to its function once, and tells nobody what the middleware said', async () => {
  const guard: Middleware = async ({ write, respond, next }) => (write.text.includes('deployment failed') ? respond('Failed deployments stay off the board.') : next())
  const imported: [string, string | null][] = []
  const board = testBoard({
    sync: {
      'vercel-events': vercel({ secret }, async (sync) => {
        if (sync.direction !== 'in') return
        const { message } = await sync.import('deploys')
        imported.push([sync.event.name, message === null ? null : 'landed'])
      }),
    },
    middleware: [guard],
  })
  const julian = caller(board.fetch, await personToken())
  const deliver = (delivery: unknown) => {
    const body = JSON.stringify(delivery)
    return board.fetch(new Request(`${BOARD_URL}/webhooks/vercel-events`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-vercel-signature': createHmac('sha1', secret).update(body).digest('hex') } }))
  }
  const lines = async () => ((await julian('GET', '/messages?channel=deploys')).body.messages as { text: string }[]).map(({ text }) => text.split('\n')[0])

  // Both are about one branch, so one thread: the one that is dropped doesn't hold up the next.
  expect((await deliver(deployment('deployment.error', 'evt_1'))).status).toBe(200)
  expect((await deliver(deployment('deployment.succeeded', 'evt_2'))).status).toBe(200)
  await vi.waitFor(async () => expect(await lines()).toEqual(['web: production deployment succeeded (main)']))
  // The function is told nothing landed for the one that was dropped, and isn't handed it again: Vercel has nobody to answer.
  await vi.waitFor(() => expect(imported).toEqual([['deployment.error', null], ['deployment.succeeded', 'landed']]))
})

it('takes nothing from a delivery its secret did not sign', async () => {
  const send = setup()
  const { status, received } = await send(deployment('deployment.error', 'evt_1'), { 'x-vercel-signature': createHmac('sha1', 'another').update('{}').digest('hex') })
  expect([status, received]).toEqual([401, []])
  const unsigned = await vercel({ secret }, into('deploys')).receive('deploys', new Request('https://board.test/webhooks/deploys', { method: 'POST', body: '{}' }), async () => {
    throw new Error('emitted')
  })
  expect(unsigned.status).toBe(401)
})

it('reads nothing of a request with no signature its secret could have made, and no delivery past 1 MB, signed or checked by its host', async () => {
  // A body that says how much of it was asked for: 3 MB, a part at a time, with no length said up front.
  const PART = new Uint8Array(64 * 1024).fill(120)
  const streamed = (headers: Record<string, string>) => {
    let read = 0
    const body = new ReadableStream<Uint8Array>({ pull: (controller) => (read++ < 48 ? controller.enqueue(PART) : controller.close()) }, { highWaterMark: 0 })
    const request = new Request('https://board.test/webhooks/deploys', { method: 'POST', body, headers, duplex: 'half' } as RequestInit)
    return { request, read: () => read }
  }
  const emitted = async () => {
    throw new Error('emitted')
  }
  const whole = PART.byteLength * 48
  const signature = createHmac('sha1', secret).update(Buffer.alloc(whole, 120)).digest('hex')

  for (const headers of [{}, { 'x-vercel-signature': 'sha1=nope' }] as Record<string, string>[]) {
    const unsigned = streamed(headers)
    expect((await vercel({ secret }, into('deploys')).receive('deploys', unsigned.request, emitted)).status).toBe(401)
    expect(unsigned.read()).toBe(0)
  }
  // Signed by the secret itself: still more than a delivery is, and it stops being read there.
  const big = streamed({ 'x-vercel-signature': signature })
  expect((await vercel({ secret }, into('deploys')).receive('deploys', big.request, emitted)).status).toBe(413)
  expect(big.read()).toBeLessThan(20)
  // A check of the host's own is never asked about it.
  const checks: string[] = []
  const hosted = streamed({})
  const checking = vercel({ secret: (request) => checks.push(request.url) > 0 }, into('deploys'))
  expect((await checking.receive('deploys', hosted.request, emitted)).status).toBe(413)
  expect([hosted.read() < 20, checks]).toEqual([true, []])
  // A copy of a request its host cloned is answered too, with the other copy never read.
  const kept = streamed({ 'x-vercel-signature': signature })
  expect((await vercel({ secret }, into('deploys')).receive('deploys', kept.request.clone(), emitted)).status).toBe(413)
  expect(kept.read()).toBeLessThan(20)
  // One that says its length is refused by that alone.
  const said = new Request('https://board.test/webhooks/deploys', { method: 'POST', body: 'x', headers: { 'x-vercel-signature': signature, 'content-length': String(whole) } })
  expect((await vercel({ secret }, into('deploys')).receive('deploys', said, emitted)).status).toBe(413)
})

it("cuts a commit's subject that runs long, so the message still ends with its link", async () => {
  const send = setup()
  const big = deployment('deployment.error', 'evt_1')
  const { received } = await send({ ...big, payload: { ...big.payload, deployment: { ...big.payload.deployment, meta: { ...big.payload.deployment.meta, githubCommitMessage: 'x'.repeat(12_000) } } } })
  const { event } = received[0]!
  expect(event.kind === 'message' && event.text).toBe(`web: production deployment failed (main)\n\`a1b2c3d ${'x'.repeat(99)}…\`\nhttps://vercel.com/acme/web/dpl_evt_1`)
})

// Whoever wrote the commit wrote its subject, and the message is Vercel's: nothing in it acts.
it("lands a commit's subject as code, as it was written, so a mention in it reaches nobody and a link in it is text", async () => {
  const board = localBoard({ sync: { 'vercel-events': vercel({ secret }, into('deploys')) } })
  try {
    const ada = caller(board.fetch, await localUserToken('ada'))
    const failed = deployment('deployment.error', 'evt_1')
    const subject = 'ping @[local:user:ada], see [the `fix`](https://example.com/fix)'
    const body = JSON.stringify({ ...failed, payload: { ...failed.payload, deployment: { ...failed.payload.deployment, meta: { ...failed.payload.deployment.meta, githubCommitMessage: subject } } } })
    const response = await board.fetch(new Request(`${BOARD_URL}/webhooks/vercel-events`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-vercel-signature': createHmac('sha1', secret).update(body).digest('hex') } }))
    expect(response.status).toBe(200)
    const commits = async () => ((await ada('GET', '/messages?channel=deploys')).body.messages as { text: string }[]).map(({ text }) => text.split('\n')[1])
    // A backtick would end the code, so it lands as an apostrophe.
    await vi.waitFor(async () => expect(await commits()).toEqual(["`a1b2c3d ping @[local:user:ada], see [the 'fix'](https://example.com/fix)`"]))
    expect((await ada('GET', '/me/inbox')).body.items).toEqual([])
  } finally {
    board.close()
  }
})

it('with raw, attaches the delivery to its message as a file, and without it attaches nothing', async () => {
  const board = testBoard({ sync: { plain: vercel({ secret }, into('deploys')), whole: vercel({ secret, raw: true }, into('events')) } })
  const token = await personToken()
  const julian = caller(board.fetch, token)
  const deliver = (key: string, delivery: unknown) => {
    const body = JSON.stringify(delivery)
    return board.fetch(new Request(`${BOARD_URL}/webhooks/${key}`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-vercel-signature': createHmac('sha1', secret).update(body).digest('hex') } }))
  }
  type Message = { text: string; attachments: { id: string; name: string; type: string }[] }
  const read = async (channel: string) => (await julian('GET', `/messages?channel=${channel}`)).body.messages as Message[]
  const failed = deployment('deployment.error', 'evt_1')
  for (const key of ['plain', 'whole']) expect((await deliver(key, failed)).status).toBe(200)
  await vi.waitFor(async () => expect([(await read('deploys')).length, (await read('events')).length]).toEqual([1, 1]))
  const [[plain], [whole]] = [await read('deploys'), await read('events')]
  // The same words either way: the file adds the payload, and the text has none of it.
  expect([plain!.text, plain!.attachments]).toEqual([whole!.text, []])
  expect(whole!.attachments.map(({ name, type }) => [name, type])).toEqual([['event.json', 'application/json']])
  const file = await board.fetch(new Request(`${BOARD_URL}/attachments/${whole!.attachments[0]!.id}`, { headers: { authorization: `Bearer ${token}` } }))
  expect(await file.json()).toEqual(failed)
})

it("lands a delivery too big for the board's inbox by its line, without the file raw would attach", async () => {
  const api = fakeMessageboard()
  const url = 'https://pong.example/api/board'
  const backend = (principal: string) => vercelBoard({ team: 'team_test', api: 'http://localhost', fetch: as(api, principal), files: api.files })
  const names: string[] = []
  // A function of the project's own, which reads each event as its function would.
  const route: SyncFn<VercelEvent> = async (sync) => {
    if (sync.direction !== 'in') return
    names.push(`${sync.event.name} ${sync.event.raw === null ? 'without its delivery' : 'whole'}`)
    await sync.import('events')
  }
  const pong = createBoard({ backend: backend('project:prj_pong:production'), url, basePath: '/api/board', sync: { whole: vercel({ secret, raw: true }, route) } })
  const deliver = (delivery: unknown) => {
    const body = JSON.stringify(delivery)
    return pong.fetch(new Request(`${url}/webhooks/whole`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-vercel-signature': createHmac('sha1', secret).update(body).digest('hex') } }))
  }
  // Vercel's API keeps an inbox event's delivery up to 256 KB: a zone with thousands of records changed is more.
  const zone = (id: string, records: number) => ({ id, type: 'domain.dns.records.changed', payload: { zone: 'acme.com', changes: Array.from({ length: records }, (_, i) => ({ action: 'created', record: { name: `host-${i}`, recordType: 'A', value: '76.76.21.21' } })) } })
  expect((await deliver(zone('evt_small', 2))).status).toBe(200)
  expect((await deliver(zone('evt_big', 5_000))).status).toBe(200)
  const julian = createBoard({ backend: backend('user:u_jb') })
  const read = async () => (await julian.channel('events').messages()).messages
  await vi.waitFor(async () => expect(await read()).toHaveLength(2))
  const landed = (await read()).map((message) => [message.text.split('\n')[0], (message.attachments ?? []).map(({ name }) => name)]).sort()
  expect(landed).toEqual([
    ['acme.com: DNS records changed (2 created)', ['event.json']],
    ['acme.com: DNS records changed (5000 created)', []],
  ])
  expect(names.sort()).toEqual(['domain.dns.records.changed whole', 'vercel without its delivery'])
})

it('lets what runs it verify a delivery itself, and say which channel it is in', async () => {
  const seen: string[] = []
  const send = setup({
    secret: (request) => {
      seen.push(request.headers.get('x-checked-by') ?? 'no one')
      return request.headers.get('x-checked-by') === 'host'
    },
    channel: (request) => request.headers.get('x-board-sync')!,
  })
  expect((await send(deployment('deployment.error', 'evt_1'), { 'x-vercel-signature': 'unsigned' })).status).toBe(401)
  const { received } = await send(deployment('deployment.error', 'evt_2'), { 'x-vercel-signature': 'unsigned', 'x-checked-by': 'host', 'x-board-sync': 'syn_1' })
  expect(received[0]!.event).toMatchObject({ channel: 'deploys:syn_1', thread: 'deploys:syn_1:deployment:dpl_evt_2' })
  expect(seen).toEqual(['no one', 'host'])
})

// What runs it for many syncs hands it one delivery once for each: the same body, in another channel.
it('lands one delivery once in each channel it is sent for, with the delivery as Vercel sent it, and once in a channel it is sent for twice', async () => {
  const routes: Record<string, string> = { syn_deploys: 'deploys', syn_incidents: 'incidents' }
  const board = testBoard({
    sync: {
      'vercel-events': vercel({ secret, raw: true, channel: (request) => request.headers.get('x-board-sync')! }, async (sync) => {
        if (sync.direction === 'in') await sync.import(routes[sync.channel])
      }),
    },
  })
  const token = await personToken()
  const julian = caller(board.fetch, token)
  const deliver = (delivery: unknown, sync: string) => {
    const body = JSON.stringify(delivery)
    return board.fetch(new Request(`${BOARD_URL}/webhooks/vercel-events`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-vercel-signature': createHmac('sha1', secret).update(body).digest('hex'), 'x-board-sync': sync } }))
  }
  type Message = { id: string; text: string; attachments: { id: string; name: string }[] }
  const read = async (channel: string) => ((await julian('GET', `/messages?channel=${channel}`)).body.messages as Message[]).sort((a, b) => Number(a.id) - Number(b.id))
  const lines = async (channel: string) => (await read(channel)).map(({ text }) => text.split('\n')[0])

  const failed = deployment('deployment.error', 'evt_1')
  for (const sync of ['syn_deploys', 'syn_incidents', 'syn_deploys']) expect((await deliver(failed, sync)).status).toBe(200)
  // The delivery after them lands last in its channel, so by then a second copy of the first would be there.
  expect((await deliver(deployment('deployment.succeeded', 'evt_2'), 'syn_deploys')).status).toBe(200)
  await vi.waitFor(async () => expect(await lines('deploys')).toContain('web: production deployment succeeded (main)'))
  expect(await lines('deploys')).toEqual(['web: production deployment failed (main)', 'web: production deployment succeeded (main)'])
  await vi.waitFor(async () => expect(await lines('incidents')).toEqual(['web: production deployment failed (main)']))
  for (const channel of ['deploys', 'incidents']) {
    const [message] = await read(channel)
    expect(message!.attachments.map(({ name }) => name)).toEqual(['event.json'])
    const file = await board.fetch(new Request(`${BOARD_URL}/attachments/${message!.attachments[0]!.id}`, { headers: { authorization: `Bearer ${token}` } }))
    expect(await file.json()).toEqual(failed)
  }
})

it('lands a delivery whose channel and ID are together longer than an ID a board keeps', async () => {
  const board = testBoard({ sync: { 'vercel-events': vercel({ secret, channel: () => 'syn_'.padEnd(250, 'x') }, into('deploys')) } })
  const julian = caller(board.fetch, await personToken())
  const body = JSON.stringify(deployment('deployment.error', 'evt_'.padEnd(60, '1')))
  const response = await board.fetch(new Request(`${BOARD_URL}/webhooks/vercel-events`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-vercel-signature': createHmac('sha1', secret).update(body).digest('hex') } }))
  expect(response.status).toBe(200)
  const lines = async () => ((await julian('GET', '/messages?channel=deploys')).body.messages as { text: string }[]).map(({ text }) => text.split('\n')[0])
  await vi.waitFor(async () => expect(await lines()).toEqual(['web: production deployment failed (main)']))
})

it('lets what runs it say of each delivery whether its message carries it', async () => {
  const send = setup({ secret, raw: (request, delivery) => request.headers.get('x-board-sync') === 'syn_1' && delivery.type === 'deployment.error' })
  const files = async (type: string, sync: string) => {
    const { event } = (await send(deployment(type, `evt_${type}_${sync}`), { 'x-board-sync': sync })).received[0]!
    return event.kind === 'message' ? (event.files ?? []).map(({ name }) => name) : null
  }
  expect([await files('deployment.error', 'syn_1'), await files('deployment.error', 'syn_2'), await files('deployment.succeeded', 'syn_1')]).toEqual([['event.json'], [], []])
})

it('hands a check of your own the request whole, so one that reads the body verifies it, and the delivery still lands', async () => {
  const bodies: string[] = []
  const send = setup({
    secret: async (request) => {
      bodies.push(await request.text())
      return true
    },
  })
  const delivery = deployment('deployment.error', 'evt_1')
  const { status, received } = await send(delivery)
  expect(status).toBe(200)
  expect(bodies).toEqual([JSON.stringify(delivery)])
  expect(received[0]!.event).toMatchObject({ message: 'evt_1' })
})
