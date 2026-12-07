import { createHmac } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { blocksIn } from '../src/contract/blocks.ts'
import { into } from '../src/sync/fn.ts'
import type { ReceivedEvent } from '../src/sync/provider.ts'
import { vercel, type VercelOptions } from '../src/sync/vercel.ts'
import { BOARD_URL, caller, personToken, testBoard } from './harness.ts'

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
    deployment: { id: `dpl_${id}`, name: 'web', url: 'web-abc.vercel.app', meta: { githubCommitRef: branch } },
    links: { deployment: `https://vercel.com/acme/web/dpl_${id}`, project: 'https://vercel.com/acme/web' },
  },
})

it("lands a delivery as a message from Vercel: a line to read, its link, and the payload as a block", async () => {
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
  const text = event.kind === 'message' ? event.text : ''
  expect(text.split('\n').slice(0, 2)).toEqual(['web: production deployment failed (main)', 'https://vercel.com/acme/web/dpl_evt_1'])
  expect(blocksIn(text)).toEqual([{ schema: 'vercel.deployment.error', version: 1, data: failed.payload }])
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
  expect(await about('flag.updated', { flag: { id: 'flag_1', slug: 'new-nav', projectId: 'prj_web' } })).toEqual(['deploys:prj_web', 'deploys:prj_web:project:prj_web'])
  expect(await about('flag.segment.created', { segment: { id: 'seg_1', slug: 'staff', projectId: 'prj_docs' } })).toEqual(['deploys:prj_docs', 'deploys:prj_docs:project:prj_docs'])
  expect(await about('deployment.checkrun.start', { checkRun: { id: 'run_1', projectId: 'prj_web' }, deployment: { id: 'dpl_1' }, project: { id: 'prj_web' } })).toEqual(['deploys:prj_web', 'deploys:prj_web:project:prj_web'])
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
  expect(failed!.text.split('\n')[1]).toBe('https://vercel.com/acme/web/dpl_evt_1')
  expect(fixed).toMatchObject({ re: failed!.id, author: { name: 'Vercel', platform: 'vercel' } })
  // Another branch's is a thread of its own.
  expect(other!.re).toBeNull()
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

it('leaves a payload the message has no room for off it, and still says what happened', async () => {
  const send = setup()
  const big = deployment('deployment.error', 'evt_1')
  const { received } = await send({ ...big, payload: { ...big.payload, deployment: { ...big.payload.deployment, meta: { githubCommitRef: 'main', githubCommitMessage: 'x'.repeat(12_000) } } } })
  const { event } = received[0]!
  expect(event.kind === 'message' && event.text).toBe('web: production deployment failed (main)\nhttps://vercel.com/acme/web/dpl_evt_1')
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
