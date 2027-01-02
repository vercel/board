import { describe, expect, it } from 'vitest'
import { routes } from '../src/api/routes.ts'
import type { BackendRoute } from '../src/server/backend.ts'
import { BOARD_ROUTES, createRouter, METHODS } from '../src/server/routing.ts'

const backend = (method: 'GET' | 'POST', path: string): BackendRoute => ({
  method,
  path,
  handle: async () => new Response(),
})

describe('the route trie', () => {
  it('serves every route at its own method and path, under any mount', () => {
    const route = createRouter([])
    const names = [...BOARD_ROUTES, ...METHODS.filter((name) => name !== 'discovery')]
    for (const name of names) {
      const definition = routes[name]!
      const filled = definition.path.replace(/:(\w+)/g, (_, param: string) => `v-${param}`)
      const path = `/api/board${filled}`
      const match = route(definition.method, path)
      expect(match?.target, `${definition.method} ${path}`).toEqual({
        kind: (BOARD_ROUTES as readonly string[]).includes(name) ? 'board' : 'protocol',
        name,
      })
      expect(match?.base).toBe('/api/board')
      expect(match?.root).toBeUndefined()
    }
  })

  it('decodes path parameters, ignores a trailing slash, and refuses a malformed escape', () => {
    const route = createRouter([])

    expect(route('GET', '/api/board/messages/hello%20world')).toMatchObject({
      target: { kind: 'protocol', name: 'message' },
      base: '/api/board',
      param: 'hello world',
      params: { id: 'hello world' },
    })
    expect(route('POST', '/api/board/messages/a%2Fb/edit/')).toMatchObject({
      target: { kind: 'protocol', name: 'edit' },
      base: '/api/board',
      param: 'a/b',
      params: { id: 'a/b' },
    })
    expect(route('GET', '/api/board/messages/%E0%A4')).toBeNull()
    expect(route('GET', '/api/board/messages/1')).toMatchObject({ param: '1', params: { id: '1' } })
    // A param segment cannot swallow a literal tail: GET has no route ending in /edit.
    expect(route('GET', '/api/board/messages/1/edit')).toMatchObject({
      target: { kind: 'protocol', name: 'discovery' },
      base: '/api/board/messages/1/edit',
      root: true,
    })
    expect(route('POST', '/api/board/messages/1/edit/extra')).toBeNull()
  })

  it('matches a route at any mount without a base path, and falls back to discovery on any GET', () => {
    const route = createRouter([])

    expect(route('GET', '/some/prefix/messages/7')).toMatchObject({
      target: { kind: 'protocol', name: 'message' },
      base: '/some/prefix',
      param: '7',
      params: { id: '7' },
    })
    expect(route('GET', '/some/prefix/unknown/path')).toMatchObject({
      target: { kind: 'protocol', name: 'discovery' },
      base: '/some/prefix/unknown/path',
      root: true,
    })
    expect(route('GET', '/')).toMatchObject({ target: { kind: 'protocol', name: 'discovery' }, base: '', root: true })
    expect(route('POST', '/some/prefix/unknown')).toBeNull()
    // No leading slash: a suffix route never starts mid-segment.
    expect(route('POST', 'messages/7/edit')).toBeNull()
  })

  it('answers discovery only at the mount itself when a base path is set', () => {
    const route = createRouter([], '/api/board/')

    expect(route('GET', '/api/board')).toMatchObject({ target: { kind: 'protocol', name: 'discovery' }, base: '/api/board', root: true })
    expect(route('GET', '/api/board/')).toMatchObject({ target: { kind: 'protocol', name: 'discovery' }, base: '/api/board', root: true })
    expect(route('POST', '/api/board')).toBeNull()
    expect(route('GET', '/other/board/me')).toBeNull()
    expect(route('GET', '/api/board/unknown')).toBeNull()
    expect(route('GET', '/api/board/me')).toMatchObject({ target: { kind: 'protocol', name: 'me' }, base: '/api/board', param: null, params: {} })
  })

  it('lets a backend route take its protocol path, and picks the most specific match', () => {
    const override = backend('GET', '/messages/:id')
    const literal = backend('GET', '/custom/lit/:id')
    const param = backend('GET', '/custom/:kind/:id')
    const route = createRouter([override, literal, param], '/api/board')

    expect(route('GET', '/api/board/messages/9')).toMatchObject({ target: { kind: 'backend', route: override }, param: '9', params: { id: '9' } })
    expect(route('GET', '/api/board/messages')).toMatchObject({ target: { kind: 'protocol', name: 'channelMessages' } })
    expect(route('GET', '/api/board/custom/lit/42')).toMatchObject({ target: { kind: 'backend', route: literal }, param: '42', params: { id: '42' } })
    expect(route('GET', '/api/board/custom/other/42')).toMatchObject({
      target: { kind: 'backend', route: param },
      param: 'other',
      params: { kind: 'other', id: '42' },
    })
  })

  it('keeps the route table order when two routes match the same shape', () => {
    const first = backend('GET', '/same/:a')
    const second = backend('GET', '/same/:a')
    const route = createRouter([first, second], '/api/board')

    expect(route('GET', '/api/board/same/x')).toMatchObject({ target: { kind: 'backend', route: first } })
  })
})
