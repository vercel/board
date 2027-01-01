import { describe, expect, it, vi } from 'vitest'
import type { Renderer } from '../src/sync/provider.ts'
import type { SlackEvent } from '../src/sync/slack.ts'
import { channels, render, type SyncFn } from '../src/sync/fn.ts'
import { slack } from '../src/sync/slack.ts'
import { BOARD_URL, caller, personToken, testBoard } from './harness.ts'
import { fakePlatform } from './sync-fixtures.ts'

const settle = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms))

function webhookOf(board: ReturnType<typeof testBoard>) {
  return (key: string, body: unknown) =>
    board.fetch(
      new Request(`${BOARD_URL}/webhooks/${key}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
}

const read = async (call: ReturnType<typeof caller>, channel: string) =>
  (await call('GET', `/messages?channel=${encodeURIComponent(channel)}`)).body.messages as { id: number; text: string }[]

describe('sync guards', () => {
  it('never echoes a label re-render to the origin copy of an imported message', async () => {
    const s = fakePlatform('slack')
    const board = testBoard({
      sync: { slack: slack({ adapter: s.adapter }, render(({ message }) => `[${message.labels.state ?? '-'}] ${message.text}`, channels({ C1: 'firehose' }))) },
    })
    const julian = caller(board.fetch, await personToken())
    await webhookOf(board)('slack', { type: 'message', threadId: 'slack:C1:700', id: '700', text: 'hello from slack', user: 'U_ADA' })
    await vi.waitFor(async () => expect(await read(julian, 'firehose')).toHaveLength(1))
    const [root] = await read(julian, 'firehose')
    await julian('POST', `/messages/${root!.id}/labels`, { set: { state: 'open' } })
    await settle()
    expect(s.edits).toEqual([])
  })

  it('sends a noSync import changes only to the copy it came from', async () => {
    const s = fakePlatform('slack')
    const fn: SyncFn<SlackEvent> = async (sync) => {
      if (sync.direction === 'in') {
        const quiet = sync.event.kind === 'message' && 'text' in sync.event && sync.event.text === 'NO_SYNC_SECRET'
        await sync.import('firehose', quiet ? { noSync: true } : {})
      } else await sync.deliver()
    }
    const renderer: Renderer = ({ message }) => `[${message.labels.note ?? '-'}] ${message.text}`
    const board = testBoard({ sync: { slack: slack({ adapter: s.adapter }, channels({ C1: render(renderer, fn), C2: 'firehose' })) } })
    const webhook = webhookOf(board)
    const julian = caller(board.fetch, await personToken())
    await webhook('slack', { type: 'message', threadId: 'slack:C1:100', id: '100', text: 'root', user: 'U_ADA' })
    await vi.waitFor(async () => expect(await read(julian, 'firehose')).toHaveLength(1))
    await vi.waitFor(() => expect(s.channelPosts).toHaveLength(1)) // the root mirrored into C2
    const [root] = await read(julian, 'firehose')
    await webhook('slack', { type: 'message', threadId: 'slack:C1:100', id: '101', text: 'NO_SYNC_SECRET', user: 'U_ADA' })
    await vi.waitFor(async () => expect((await julian('GET', `/messages/${root!.id}`)).body.replies).toHaveLength(1))
    const reply = (await julian('GET', `/messages/${root!.id}`)).body.replies[0]
    expect(reply).toMatchObject({ noSync: true })
    await julian('POST', `/messages/${reply.id}/reactions`, { emoji: 'eyes' })
    await julian('POST', `/messages/${reply.id}/labels`, { set: { note: 'LEAK_LABEL' } })
    await vi.waitFor(() => expect(s.reactions).toEqual([{ threadId: 'slack:C1:100', messageId: '101', emoji: 'eyes', added: true }]))
    await settle()
    expect(s.posts).toEqual([]) // noSync kept it off C2
    expect(s.edits).toEqual([]) // a label re-render never echoes
  })

  it('re-renders a label change onto a mirrored copy under the same sync key', async () => {
    const s = fakePlatform('slack')
    const board = testBoard({
      sync: { slack: slack({ adapter: s.adapter }, render(({ message }) => `[${message.labels.state ?? '-'}] ${message.text}`, channels({ C1: 'firehose', C2: 'firehose' }))) },
    })
    const julian = caller(board.fetch, await personToken())
    await webhookOf(board)('slack', { type: 'message', threadId: 'slack:C1:700', id: '700', text: 'hello', user: 'U_ADA' })
    await vi.waitFor(async () => expect(await read(julian, 'firehose')).toHaveLength(1))
    await vi.waitFor(() => expect(s.channelPosts).toHaveLength(1))
    const [root] = await read(julian, 'firehose')
    await julian('POST', `/messages/${root!.id}/labels`, { set: { state: 'open' } })
    await vi.waitFor(() => expect(s.edits).toHaveLength(1))
    expect(s.edits[0]!.threadId).toContain('C2')
    expect(JSON.parse(s.edits[0]!.text).markdown).toBe('[open] hello')
  })

  it('sends a noSync import reactions to the platform it came from', async () => {
    const s = fakePlatform('slack')
    const fn: SyncFn<SlackEvent> = async (sync) => {
      if (sync.direction === 'in') {
        const quiet = sync.event.kind === 'message' && 'text' in sync.event && sync.event.text === 'inline'
        await sync.import('firehose', quiet ? { noSync: true } : {})
      } else await sync.deliver()
    }
    const board = testBoard({ sync: { slack: slack({ adapter: s.adapter }, fn) } })
    const webhook = webhookOf(board)
    const julian = caller(board.fetch, await personToken())
    await webhook('slack', { type: 'message', threadId: 'slack:C1:100', id: '100', text: 'root', user: 'U_ADA' })
    await vi.waitFor(async () => expect(await read(julian, 'firehose')).toHaveLength(1))
    const [root] = await read(julian, 'firehose')
    await webhook('slack', { type: 'message', threadId: 'slack:C1:100', id: '101', text: 'inline', user: 'U_ADA' })
    await vi.waitFor(async () => expect((await julian('GET', `/messages/${root!.id}`)).body.replies).toHaveLength(1))
    const reply = (await julian('GET', `/messages/${root!.id}`)).body.replies[0]
    await julian('POST', `/messages/${reply.id}/reactions`, { emoji: 'eyes' })
    await vi.waitFor(() => expect(s.reactions).toEqual([{ threadId: 'slack:C1:100', messageId: '101', emoji: 'eyes', added: true }]))
  })

  it('absorbs edits and reactions after a delete instead of dead-lettering the thread lane', async () => {
    const s = fakePlatform('slack')
    const board = testBoard({ sync: { slack: slack({ adapter: s.adapter }, channels({ C1: 'firehose' })) } })
    const webhook = webhookOf(board)
    const julian = caller(board.fetch, await personToken())
    await webhook('slack', { type: 'message', threadId: 'slack:C1:400', id: '400', text: 'original', user: 'U_ADA' })
    await vi.waitFor(async () => expect(await read(julian, 'firehose')).toHaveLength(1))
    const [root] = await read(julian, 'firehose')
    await webhook('slack', { type: 'delete', threadId: 'slack:C1:400', id: '400' })
    await vi.waitFor(async () => expect((await julian('GET', `/messages/${root!.id}`)).body.message.deleted).toBe(true))
    await webhook('slack', { type: 'edit', threadId: 'slack:C1:400', id: '400', text: 'edited after delete', user: 'U_ADA' })
    await webhook('slack', { type: 'reaction', threadId: 'slack:C1:400', messageId: '400', emoji: 'eyes', added: true, user: 'U_ADA' })
    await settle(80)
    await webhook('slack', { type: 'message', threadId: 'slack:C1:400', id: '401', text: 'later message in same thread', user: 'U_ADA' })
    await vi.waitFor(
      async () => {
        const replies = (await julian('GET', `/messages/${root!.id}`)).body.replies as { text: string }[]
        expect(replies.map((reply) => reply.text)).toContain('later message in same thread')
      },
      { timeout: 3000 },
    )
    expect((await julian('GET', `/messages/${root!.id}`)).body.message.deleted).toBe(true)
  })

  it('never copies a reply imported from C1 into C2 under the same sync key', async () => {
    const s = fakePlatform('slack')
    const board = testBoard({
      sync: { slack: slack({ adapter: s.adapter }, channels({ C1: 'firehose', C2: 'firehose' })) },
    })
    const webhook = webhookOf(board)
    const julian = caller(board.fetch, await personToken())
    await webhook('slack', { type: 'message', threadId: 'slack:C1:200', id: '200', text: 'root', user: 'U_ADA' })
    await vi.waitFor(async () => expect(await read(julian, 'firehose')).toHaveLength(1))
    await vi.waitFor(() => expect(s.channelPosts).toHaveLength(1)) // the root mirrored into C2
    const [root] = await read(julian, 'firehose')
    await webhook('slack', { type: 'message', threadId: 'slack:C1:200', id: '201', text: 'reply from C1', user: 'U_ADA' })
    await vi.waitFor(async () => expect((await julian('GET', `/messages/${root!.id}`)).body.replies).toHaveLength(1))
    await settle()
    expect(s.posts).toEqual([]) // the reply stays on C1 and is never copied to C2
  })
})
