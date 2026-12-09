import { createHmac } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { vercel as vercelBoard } from '../src/backend-vercel/index.default.ts'
import { board as createBoard } from '../src/server/index.ts'
import type { Middleware } from '../src/server/middleware.ts'
import { into, type SyncFn } from '../src/sync/fn.ts'
import type { ReceivedEvent } from '../src/sync/provider.ts'
import { vercel, type VercelEvent, type VercelOptions } from '../src/sync/vercel.ts'
import { BOARD_URL, caller, personToken, testBoard } from './harness.ts'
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

const deployment = (type: string, id: string, branch = 'main') => ({
  id, type, createdAt: 1_790_000_000_000,
  payload: {
    name: 'web', target: 'production', project: { id: 'prj_web' },
    deployment: { id: `dpl_${id}`, name: 'web', url: 'web-abc.vercel.app', meta: { githubCommitRef: branch, githubCommitSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', githubCommitMessage: 'fix: checkout totals\n\nThe cart summed before discounts.' } },
    links: { deployment: `https://vercel.com/acme/web/dpl_${id}`, project: 'https://vercel.com/acme/web' },
  },
})

it("lands a delivery as a message from Vercel: a line to read, its commit, and its link, and nothing else of its payload", async () => {
  const send = setup()
  const failed = deployment('deployment.error', 'evt_1')
  const { status, received } = await send(failed)
  expect(status).toBe(200)
  expect(received).toHaveLength(1)
  const { event, dedupe, raw } = received[0]!
  expect([dedupe, raw]).toEqual(['evt_1', failed])
  expect(event).toMatchObject({
    kind: 'message',
    channel: 'deploys:prj_web',
    thread: 'deploys:prj_web:deployment:prj_web:main',
    message: 'evt_1',
    author: { id: 'deploys:user:vercel', name: 'Vercel', isBot: true },
  })
  expect(event.kind === 'message' && [event.text, event.files]).toEqual(['web: production deployment failed (main)\na1b2c3d fix: checkout totals\nhttps://vercel.com/acme/web/dpl_evt_1', undefined])
})

it("keeps a project's deployments on one branch in one thread, and another branch's in another", async () => {
  const send = setup()
  const threads = []
  for (const [type, id, branch] of [['deployment.error', 'evt_1', 'main'], ['deployment.succeeded', 'evt_2', 'main'], ['deployment.error', 'evt_3', 'fix/login']] as const)
    threads.push((await send(deployment(type, id, branch))).received[0]!.event.thread)
  expect(threads).toEqual(['deploys:prj_web:deployment:prj_web:main', 'deploys:prj_web:deployment:prj_web:main', 'deploys:prj_web:deployment:prj_web:fix/login'])
})

it('threads any other event by the domain or project it names, or by its type with neither', async () => {
  const send = setup()
  const thread = async (type: string, payload: object) => (await send({ id: `evt_${type}`, type, payload })).received[0]!.event
  expect(await thread('domain.renewal.failed', { domain: { name: 'acme.com' } })).toMatchObject({ channel: 'deploys:team', thread: 'deploys:team:domain:acme.com' })
  expect(await thread('project.renamed', { project: { id: 'prj_web', name: 'web' }, previousName: 'www' })).toMatchObject({ channel: 'deploys:prj_web', thread: 'deploys:prj_web:project:prj_web' })
  expect(await thread('marketplace.invoice.paid', {})).toMatchObject({ channel: 'deploys:team', thread: 'deploys:team:marketplace.invoice.paid' })
})

// Each payload here is the one Vercel sends for its event: only a deployment's own events say `project.id`.
it("finds an event's project wherever its payload names it, so two projects' events never share a thread", async () => {
  const send = setup()
  const about = async (type: string, payload: object) => {
    const { event } = (await send({ id: `evt_${type}_${JSON.stringify(payload).length}`, type, payload })).received[0]!
    return [event.channel, event.thread]
  }
  expect(await about('project.env-variable.created', { projectId: 'prj_web', envVarId: 'env_1' })).toEqual(['deploys:prj_web', 'deploys:prj_web:project:prj_web'])
  expect(await about('project.env-variable.created', { projectId: 'prj_docs', envVarId: 'env_2' })).toEqual(['deploys:prj_docs', 'deploys:prj_docs:project:prj_docs'])
  expect(await about('project.rolling-release.started', { projectId: 'prj_web', projectName: 'web', userId: 'usr_1' })).toEqual(['deploys:prj_web', 'deploys:prj_web:project:prj_web'])
  expect(await about('flag.updated', { flag: { id: 'flag_1', slug: 'new-nav', projectId: 'prj_web' } })).toEqual(['deploys:prj_web', 'deploys:prj_web:flag:prj_web:new-nav'])
  expect(await about('flag.segment.created', { segment: { id: 'seg_1', slug: 'staff', projectId: 'prj_docs' } })).toEqual(['deploys:prj_docs', 'deploys:prj_docs:segment:prj_docs:staff'])
  // A check run's payload names its project on the run, and on `project` only when it has one.
  expect(await about('deployment.checkrun.start', { checkRun: { id: 'run_1', projectId: 'prj_web' }, deployment: { id: 'dpl_1' } })).toEqual(['deploys:prj_web', 'deploys:prj_web:checkrun:run_1'])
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
  expect(await landed('deployment.build-requested', preview)).toEqual(['web: preview deployment is queued to build (feat/nav)\na1b2c3d fix: checkout totals\nhttps://vercel.com/acme/web/dpl_evt_p', 'prj_web:deployment:prj_web:feat/nav'])
  // A deleted deployment's event has no link: there is nothing to open.
  expect(await landed('deployment.cleanup', { deployment: { id: 'dpl_1', name: 'web', url: 'web-abc.vercel.app', target: null, meta: { githubCommitRef: 'feat/nav' } }, project: { id: 'prj_web' } })).toEqual(['web: preview deployment was deleted (feat/nav)', 'prj_web:deployment:prj_web:feat/nav'])
  // Its checks' events have no dashboard link either: the deployment's own address opens it.
  expect(await landed('deployment.checks.succeeded', { deployment: { id: 'dpl_1', name: 'web', url: 'web-abc.vercel.app', projectId: 'prj_web', target: 'production' } })).toEqual(['web: production deployment passed its checks\nhttps://web-abc.vercel.app', 'prj_web:deployment:prj_web:production'])
  expect(await landed('deployment.rollback', { fromDeploymentId: 'dpl_2', fromDeploymentUrl: 'web-def.vercel.app', toDeploymentId: 'dpl_1', toDeploymentUrl: 'web-abc.vercel.app' })).toEqual(['rolled back to web-abc.vercel.app, from web-def.vercel.app\nhttps://web-abc.vercel.app', 'team:deployment.rollback'])
  expect(await landed('deployment.checkrun.cancel', { checkRun: { id: 'run_1', checkId: 'chk_1', projectId: 'prj_web' }, deployment: { id: 'dpl_1' }, project: { id: 'prj_web' } })).toEqual(['a check was asked to stop on deployment dpl_1', 'prj_web:checkrun:run_1'])

  expect(await landed('project.created', { project: { id: 'prj_web', name: 'web' } })).toEqual(['project web was created', 'prj_web:project:prj_web'])
  expect(await landed('project.renamed', { project: { id: 'prj_web', name: 'web' }, previousName: 'www' })).toEqual(['project www was renamed to web', 'prj_web:project:prj_web'])
  // An environment variable's event names its project by ID, and nothing of the variable but its own.
  expect(await landed('project.env-variable.updated', { projectId: 'prj_web', envVarId: 'env_1' })).toEqual(['prj_web: an environment variable was changed', 'prj_web:project:prj_web'])
  expect(await landed('project.rolling-release.approved', { projectId: 'prj_web', projectName: 'web', userId: 'usr_1' })).toEqual(['web: rolling release was approved', 'prj_web:project:prj_web'])

  expect(await landed('project.domain.verified', { domain: { name: 'acme.com', classification: 'apex' } })).toEqual(['acme.com was verified', 'team:domain:acme.com'])
  expect(await landed('project.domain.moved', { domain: { name: 'acme.com' }, from: { projectId: 'prj_web' }, to: { projectId: 'prj_docs' }, isRedirect: false })).toEqual(['acme.com moved from prj_web to prj_docs', 'team:domain:acme.com'])
  expect(await landed('project.domain.updated', { previous: { domain: 'acme.com', redirect: null }, next: { domain: 'acme.com', redirect: 'www.acme.com' } })).toEqual(['acme.com: its settings changed', 'team:domain:acme.com'])
  expect(await landed('domain.dns.records.changed', { zone: 'acme.com', changes: [{ action: 'created', record: { name: 'www' } }, { action: 'created', record: { name: 'api' } }, { action: 'deleted', record: { name: 'old' } }] })).toEqual(['acme.com: DNS records changed (2 created, 1 deleted)', 'team:domain:acme.com'])
  expect(await landed('domain.transfer-in.completed', { domain: { name: 'acme.com' } })).toEqual(['acme.com: transfer to Vercel completed', 'team:domain:acme.com'])
  expect(await landed('domain.renewal.failed', { domain: { name: 'acme.com' }, errorReason: 'payment_failed', failedAt: 1 })).toEqual(["acme.com couldn't be renewed: payment_failed", 'team:domain:acme.com'])
  expect(await landed('domain.auto-renew.changed', { domain: { name: 'acme.com' }, previous: { renew: true }, next: { renew: false } })).toEqual(['acme.com: auto-renewal turned off', 'team:domain:acme.com'])
  // A certificate is in the thread of the first name it covers, and its line names three.
  expect(await landed('domain.certificate.renew', { cert: { id: 'cert_1', cns: ['acme.com', 'www.acme.com', 'api.acme.com', 'docs.acme.com', 'blog.acme.com'] } })).toEqual(['certificate renewed for acme.com, www.acme.com, api.acme.com and 2 more', 'team:domain:acme.com'])
  expect(await landed('domain.certificate.add.failed', { dnsNames: ['acme.com'] })).toEqual(["certificate couldn't be issued for acme.com", 'team:domain:acme.com'])

  expect(await landed('flag.deleted', { flag: { id: 'flag_1', slug: 'new-nav', projectId: 'prj_web' } })).toEqual(['flag new-nav was deleted', 'prj_web:flag:prj_web:new-nav'])
  expect(await landed('flag.segment.updated', { segment: { id: 'seg_1', slug: 'staff', projectId: 'prj_web' } })).toEqual(['flag segment staff was changed', 'prj_web:segment:prj_web:staff'])

  // An alert's start and its end are one thread: its group's.
  const alert = { teamId: 'team_1', projectId: 'prj_web', projectSlug: 'web', groupId: 'grp_1', severity: 'high', alerts: [{ title: '5xx errors spiked', alertId: 'alt_1' }, { title: 'p99 latency', alertId: 'alt_2' }], links: { observability: 'https://vercel.com/acme/web/observability/alerts/grp_1' } }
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

it("says a deployment's target as its event does: production for one promoted, and the one its checks ran for", async () => {
  const send = setup()
  const landed = async (delivery: object) => {
    const { event } = (await send(delivery)).received[0]!
    return [event.kind === 'message' ? event.text.split('\n')[0] : null, event.thread]
  }
  // A promoted deployment's payload has no `target`.
  const { target: _target, ...promoted } = deployment('deployment.promoted', 'evt_1').payload
  expect(await landed({ id: 'evt_1', type: 'deployment.promoted', payload: promoted })).toEqual(['web: production deployment was promoted (main)', 'deploys:prj_web:deployment:prj_web:main'])
  expect(await landed({ id: 'evt_2', type: 'deployment.promoted', payload: { ...promoted, deployment: { ...promoted.deployment, meta: {} } } })).toEqual([
    'web: production deployment was promoted',
    'deploys:prj_web:deployment:prj_web:production',
  ])
  // A preview's target is null, and its checks' events name the project and the target on the deployment.
  expect(await landed({ id: 'evt_3', type: 'deployment.created', payload: { ...promoted, target: null, deployment: { ...promoted.deployment, meta: {} } } })).toEqual([
    'web: preview deployment started',
    'deploys:prj_web:deployment:prj_web:preview',
  ])
  expect(await landed({ id: 'evt_4', type: 'deployment.checks.failed', payload: { deployment: { id: 'dpl_4', name: 'web', url: 'web-abc.vercel.app', projectId: 'prj_web', target: 'production' } } })).toEqual([
    'web: production deployment failed its checks',
    'deploys:prj_web:deployment:prj_web:production',
  ])
})

it('lands on a board as messages from Vercel: the first about something starts a thread, and the next is a reply in it', async () => {
  const board = testBoard({ sync: { 'vercel-events': vercel({ secret }, into('deploys')) } })
  const julian = caller(board.fetch, await personToken())
  const deliver = (delivery: unknown) => {
    const body = JSON.stringify(delivery)
    return board.fetch(new Request(`${BOARD_URL}/webhooks/vercel-events`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-vercel-signature': createHmac('sha1', secret).update(body).digest('hex') } }))
  }
  type Message = { id: string; text: string; re: string | null; author: { name: string; platform: string } }
  const messages = async () => (await julian('GET', '/messages?channel=deploys')).body.messages as Message[]

  const lines = async () => (await messages()).sort((a, b) => Number(a.id) - Number(b.id)).map(({ text }) => text.split('\n')[0])

  expect((await deliver(deployment('deployment.error', 'evt_1'))).status).toBe(200)
  await vi.waitFor(async () => expect(await messages()).toHaveLength(1))
  expect((await deliver(deployment('deployment.succeeded', 'evt_2'))).status).toBe(200)
  // Sent again, as Vercel does when it hears no answer: it lands once. The delivery after it lands last, so by then a second copy would be there.
  expect((await deliver(deployment('deployment.succeeded', 'evt_2'))).status).toBe(200)
  expect((await deliver(deployment('deployment.error', 'evt_3', 'fix/login'))).status).toBe(200)
  await vi.waitFor(async () => expect(await lines()).toContain('web: production deployment failed (fix/login)'))
  expect(await lines()).toEqual(['web: production deployment failed (main)', 'web: production deployment succeeded (main)', 'web: production deployment failed (fix/login)'])

  const [failed, fixed, other] = (await messages()).sort((a, b) => Number(a.id) - Number(b.id))
  expect(failed).toMatchObject({ re: null, author: { name: 'Vercel', platform: 'vercel' } })
  expect(failed!.text.split('\n')[2]).toBe('https://vercel.com/acme/web/dpl_evt_1')
  expect(fixed).toMatchObject({ re: failed!.id, author: { name: 'Vercel', platform: 'vercel' } })
  // Another branch's is a thread of its own.
  expect(other!.re).toBeNull()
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
  expect(event.kind === 'message' && event.text).toBe(`web: production deployment failed (main)\na1b2c3d ${'x'.repeat(99)}…\nhttps://vercel.com/acme/web/dpl_evt_1`)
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
  expect(received[0]!.event).toMatchObject({ channel: 'deploys:syn_1', thread: 'deploys:syn_1:deployment:prj_web:main' })
  expect(seen).toEqual(['no one', 'host'])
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
