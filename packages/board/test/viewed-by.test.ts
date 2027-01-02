import { describe, expect, it } from 'vitest'
import type { BoardEventView, MessageView } from '../src/api/routes.ts'
import { viewedBy, type Reader } from '../src/server/feed.ts'

const at = '2026-01-01T00:00:00.000Z'
const restricted = (readable: (channel: string) => boolean, channelOf: (id: number) => string | undefined) =>
  ({ access: { readsAll: false, readable, can: () => true }, channelOf }) as unknown as Reader

describe('viewedBy for a reader of some channels', () => {
  it('leaves a view with no links as it is, and hands a reader of every channel the same view', () => {
    const reader = restricted(() => false, () => undefined)
    const view = { cursor: '1', type: 'actor.seen', createdAt: at, payload: {}, message: { id: '1', links: [] } } as unknown as BoardEventView

    expect(viewedBy(view, reader)).toEqual(view)
    expect((viewedBy(view, reader) as { message?: unknown }).message).toEqual({ id: '1', links: [] })
    expect(viewedBy(view, { access: { readsAll: true }, channelOf: () => undefined } as unknown as Reader)).toBe(view)
    // An empty links array anywhere is the same as no links.
    const empty = { cursor: '1', type: 'message.posted', createdAt: at, payload: { links: [] }, message: { id: '1', links: [] }, before: { id: '1', links: [] } } as unknown as BoardEventView
    expect(viewedBy(empty, reader)).toEqual(empty)
  })

  it('answers a restricted reader with its own linked refs and hides the rest, without touching the original', () => {
    const reader = restricted((channel) => channel === 'dev', (id) => (id === 2 ? 'dev' : 'secret'))
    const view = {
      cursor: '1',
      type: 'reaction.added',
      createdAt: at,
      payload: { links: [{ url: 'a', message: '2', snapshot: null }, { url: 'b', message: '3', snapshot: { say: 'secret' } }] },
      message: { id: '1', links: [{ url: 'c', message: '2', snapshot: null }] },
    } as unknown as BoardEventView

    const shown = viewedBy(view, reader)
    const links = (shown.payload as { links: { url: string; message: string | null; snapshot: unknown; unavailable?: string }[] }).links
    expect(links[0]!.message).toBe('2')
    expect(links[1]!).toEqual({ url: 'b', message: null, snapshot: null, unavailable: 'not_readable' })
    expect((shown.message as MessageView).links[0]!.message).toBe('2')
    // The original view keeps every link it had.
    expect((view.payload as { links: { message: string | null }[] }).links[1]!.message).toBe('3')
    expect((view.message as MessageView).links[0]!.message).toBe('2')
  })
})
