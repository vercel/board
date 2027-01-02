import type { MessageView } from '@vercel/board'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initialState } from '../inspector/store.ts'
import { Needs, StateMark } from '../inspector/task.tsx'
import { Header } from '../inspector/ui.tsx'

// What a view's header and a task's state say on the inspector's page, rendered as the page renders them.

/** The header's title, as it reads. */
const title = (given: string) => renderToStaticMarkup(<Header title={given} />).match(/<span class="title">([^<]*)/)?.[1]

afterEach(() => vi.unstubAllGlobals())

describe("a label on the inspector's page", () => {
  it("starts a view's name with a capital, a page of your own included, and leaves a channel's as it is", () => {
    expect(title('Tasks')).toBe('Tasks')
    expect(title('home')).toBe('Home')
    expect(title('#web')).toBe('#web')
  })

  it("starts a task's state with a capital where it's shown, and keeps the board's word for its class", () => {
    const mark = renderToStaticMarkup(<StateMark state="claimed" />)
    expect(mark).toMatch(/^<span class="task-state claimed">/)
    expect(mark).toMatch(/>Claimed<\/span>$/)
  })

  it("names a task another waits for by its first line, and by its ID until the page has it", () => {
    vi.stubGlobal('location', { origin: 'http://localhost:4747', host: 'localhost:4747', pathname: '/tasks', search: '' })
    const loaded = { id: 'msg_loaded', channel: 'web', re: null, text: '\n## **Ship** the `login` fix\nmore', labels: {}, reactions: [], attachments: [] } as unknown as MessageView
    const html = renderToStaticMarkup(<Needs ids={['msg_loaded', 'msg_unloaded']} state={{ ...initialState, messages: { msg_loaded: loaded } }} />)
    const needs = [...html.matchAll(/title="([^"]*)"[^>]*>(?:<[^>]+>)*([^<]*)/g)].map(([, title, shown]) => ({ title, shown }))
    expect(needs).toEqual([
      { title: '#msg_loaded', shown: 'Ship the login fix' },
      { title: '#msg_unloaded', shown: '#msg_unloaded' },
    ])
  })
})
