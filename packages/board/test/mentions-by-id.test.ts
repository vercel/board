import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSlackAdapter } from '@chat-adapter/slack'
import { slack, type SlackClient } from '../src/sync/slack.ts'
import { github, repos } from '../src/sync/github.ts'
import { channels, mirror, render } from '../src/sync/fn.ts'
import { fakePlatform } from './sync-fixtures.ts'
import { BOARD_URL, caller, personToken, testBoard } from './harness.ts'
import { board as boardOn } from '../src/server/index.ts'
import { vercel } from '../src/backend-vercel/index.default.ts'
import { as, fakeMessageboard } from './messageboard.ts'

afterEach(() => vi.restoreAllMocks())

const config = { botToken: 'xoxb-test', botUserId: 'U_BOT', signingSecret: 'test-secret' }

/** The real Slack adapter, with Slack's Web API answering from here: `sent` is the text of each message Slack was asked to post, and `senders` the name each was to show. */
function slackApi() {
  const sent: unknown[] = []
  const senders: unknown[] = []
  vi.spyOn(Object.getPrototypeOf(createSlackAdapter(config).webClient), 'apiCall').mockImplementation(async (method: unknown, options: unknown) => {
    const given = (options ?? {}) as { markdown_text?: string; text?: string; username?: string }
    if (method === 'auth.test') return { ok: true, user_id: 'U_BOT', bot_id: 'B_BOT', team_id: 'T1' }
    if (method === 'chat.postMessage') {
      sent.push(given.markdown_text ?? given.text)
      senders.push(given.username)
      return { ok: true, ts: `900.${sent.length}`, channel: 'C1' }
    }
    throw new Error(`Unexpected Slack API call: ${method}`)
  })
  return { adapter: createSlackAdapter(config), sent, senders }
}

describe('a mention of a platform user the board has never met', () => {
  it("reaches Slack as its own mention from the user's ID alone, under the key of the sync that posts it", async () => {
    const { adapter, sent } = slackApi()
    const board = testBoard({ sync: { 'slack-eu': slack({ adapter }, channels({ C1: mirror('firehose') })) } })
    const julian = caller(board.fetch, await personToken('julian'), {})
    // No one by these IDs has written or been mentioned here: Grace is Slack's, through this board's sync.
    const text = 'cc @[slack-eu:user:U_GRACE], not @[slack:user:U_OTHER] or @[github:user:42]'
    expect((await julian('POST', '/messages', { channel: 'firehose', text })).status).toBe(201)
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toContain('cc <@U_GRACE>, not @[slack:user:U_OTHER] or @[github:user:42]')
  })

  it("never lets what isn't a user's ID into Slack's own markup", async () => {
    const { adapter, sent } = slackApi()
    const board = testBoard({ sync: { slack: slack({ adapter }, channels({ C1: mirror('firehose') })) } })
    const julian = caller(board.fetch, await personToken('julian'), {})
    const text = 'cc @[slack:user:U1><!channel] and @[slack:user:u_lower]'
    expect((await julian('POST', '/messages', { channel: 'firehose', text })).status).toBe(201)
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toContain('cc @[slack:user:U1><!channel] and @[slack:user:u_lower]')
  })

  it('stays as written on a platform that mentions by more than an ID, as GitHub does by login', async () => {
    const hub = fakePlatform('github')
    const board = testBoard({ sync: { github: github({ adapter: hub.adapter }, repos({ 'acme/web': mirror('prs') })) } })
    const julian = caller(board.fetch, await personToken('julian'), {})
    await board.fetch(new Request(`${BOARD_URL}/webhooks/github`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-github-delivery': 'd1' },
      body: JSON.stringify({ action: 'opened', repository: { full_name: 'acme/web' }, sender: { id: 42, login: 'ada' }, pull_request: { number: 7, title: 'Add sync', html_url: 'https://github.com/acme/web/pull/7', user: { id: 42, login: 'ada' }, draft: false, merged: false, state: 'open', body: '' } }),
    }))
    await vi.waitFor(async () => expect((await julian('GET', '/messages?channel=prs')).body.messages).toHaveLength(1))
    const [opened] = (await julian('GET', '/messages?channel=prs')).body.messages as { id: string }[]
    expect((await julian('POST', '/messages', { re: opened!.id, text: 'over to @[github:user:999]' })).status).toBe(201)
    await vi.waitFor(() => expect(hub.posts).toHaveLength(1))
    expect(JSON.parse(hub.posts[0]!.text).markdown).toContain('over to @[github:user:999]')
  })
})

describe('a board with more actors than a page of them lists', () => {
  it('names one past the first hundred by handle in Slack, mentioned and as the sender', async () => {
    const { adapter, sent, senders } = slackApi()
    const board = testBoard({ sync: { slack: slack({ adapter }, channels({ C1: mirror('firehose') })) } })
    const token = await personToken('julian')
    const as = (profile: string) => caller(board.fetch, token, { 'x-board-profile': profile })
    // An actor is whoever wrote: a hundred profiles whose handles come before zed's, each in a channel no sync posts from.
    for (let n = 0; n < 100; n++) expect((await as(`a${n}`)('POST', '/messages', { channel: 'lobby', text: 'hi' })).status).toBe(201)
    const zed = as('zed')
    expect((await zed('POST', '/messages', { channel: 'lobby', text: 'hi' })).status).toBe(201)
    const id = (await zed('GET', '/me')).body.actor as string

    expect((await as('a0')('POST', '/messages', { channel: 'firehose', text: `over to @[${id}]` })).status).toBe(201)
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toBe('**a0 via julian**: over to zed')

    expect((await zed('POST', '/messages', { channel: 'firehose', text: 'on it' })).status).toBe(201)
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect([senders[1], sent[1]]).toEqual([undefined, '**zed via julian**: on it'])
  })

  it('names a profile under another in Slack, which no page lists, as the board does: by the profile above it', async () => {
    const { adapter, sent } = slackApi()
    const board = testBoard({ sync: { slack: slack({ adapter }, channels({ C1: mirror('firehose') })) } })
    const token = await personToken('julian')
    const as = (profile: string) => caller(board.fetch, token, { 'x-board-profile': profile })
    const under = as('claude/812')
    expect((await under('POST', '/messages', { channel: 'lobby', text: 'hi' })).status).toBe(201)
    const id = (await under('GET', '/me')).body.actor as string

    expect((await as('claude')('POST', '/messages', { channel: 'firehose', text: `over to @[${id}]` })).status).toBe(201)
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toBe('**claude via julian**: over to claude')

    expect((await under('POST', '/messages', { channel: 'firehose', text: 'on it' })).status).toBe(201)
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toBe('**claude via julian**: on it')
  })
})

describe('a renderer that mentions someone the message never names', () => {
  it('has them by name in Slack, as anyone its text mentions', async () => {
    const { adapter, sent } = slackApi()
    // A root says who owns it, from a label: no one its author wrote in.
    const owned = render(({ message, label }) => `**${label}**: ${message.text}${message.labels.owner ? `, owned by @[${message.labels.owner}]` : ''}`, channels({ C1: mirror('firehose') }))
    const board = testBoard({ sync: { slack: slack({ adapter }, owned) } })
    const token = await personToken('julian')
    const as = (profile: string) => caller(board.fetch, token, { 'x-board-profile': profile })
    const zed = as('zed')
    expect((await zed('POST', '/messages', { channel: 'lobby', text: 'hi' })).status).toBe(201)
    const id = (await zed('GET', '/me')).body.actor as string

    expect((await as('claude')('POST', '/messages', { channel: 'firehose', text: 'ship it', labels: { owner: id } })).status).toBe(201)
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toBe('**claude via julian**: ship it, owned by zed')
  })
})

describe('a Slack channel read on demand', () => {
  it('shows each user a message mentions by their ID, under the sync key, as an import brings one in', async () => {
    const web = {
      conversations: {
        list: async () => ({ channels: [{ id: 'CKIT', name: 'kit', is_member: true }] }),
        info: async () => ({ channel: { id: 'CKIT', name: 'kit', is_member: true } }),
        history: async () => ({ messages: [{ ts: '1791389583.493629', user: 'U_ADA', text: 'cc <@U_GRACE> and <@U_KAI|kai>, see `code`' }], has_more: false }),
      },
      users: { info: async ({ user }: { user: string }) => ({ user: { id: user, real_name: 'Ada Lovelace' } }) },
    }
    const read = async (key: string) => {
      const board = testBoard({ sync: { [key]: slack({ adapter: createSlackAdapter(config), client: async () => web as unknown as SlackClient }, channels({ C1: 'firehose' })) } })
      const answer = await caller(board.fetch, await personToken())('GET', `/sources/${key}/read?target=CKIT`)
      expect(answer.status).toBe(200)
      return (answer.body.messages as { text: string }[]).map((message) => message.text)
    }
    expect(await read('slack')).toEqual(['cc @[slack:user:U_GRACE] and @[slack:user:U_KAI], see `code`'])
    expect(await read('slack-eu')).toEqual(['cc @[slack-eu:user:U_GRACE] and @[slack-eu:user:U_KAI], see `code`'])
  })
})

describe("a board in Vercel's API, synced by a deployment", () => {
  const API = 'http://localhost'
  const PONG_URL = 'https://pong.example/api/board'
  type Api = ReturnType<typeof fakeMessageboard>
  /** A person's handle on the board, by their user ID. */
  const person = (api: Api, id: string) => boardOn({ backend: vercel({ team: 'team_test', api: API, fetch: as(api, `user:${id}`), files: api.files }) })

  it('is asked for the actors a message names, by ID, and never for its list of them', async () => {
    const api = fakeMessageboard()
    const inner = as(api, 'project:prj_pong:production')
    // What the deployment asks the API of the board's actors: each list, and each actor by ID.
    const lists: string[] = []
    const asked: string[] = []
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname.endsWith('/actors')) (url.searchParams.has('id') ? asked.push(...url.searchParams.getAll('id')) : lists.push(url.search))
      return inner(input, init)
    }) as typeof globalThis.fetch
    const s = fakePlatform('slack')
    /** The deployment, in an instance of its own: what one learned of the board's actors, another hasn't. */
    const instance = () => {
      const pong = boardOn({
        backend: vercel({ team: 'team_test', api: API, fetch, files: api.files }),
        url: PONG_URL,
        basePath: '/api/board',
        sync: { slack: slack({ adapter: s.adapter }, channels({ C1: 'general' })) },
      })
      return { wake: () => pong.fetch(new Request(`${PONG_URL}/wake`, { method: 'POST' })) }
    }
    // Others the board has, who write where no sync posts from.
    for (const profile of ['claude', 'codex', 'fx']) await person(api, 'u_val').as(profile).post('lobby', { text: 'hi' })
    const ada = person(api, 'u_jb')
    // The deployment's first request registers its sync: it delivers what's written from then on.
    const first = instance()
    await first.wake()

    // Longer than any actor's ID: Vercel's API refuses a read that names it, whoever else the read names.
    const long = 'x'.repeat(301)
    const root = await ada.post('general', { text: `over to @[vercel:user:u_val+claude], cc @[grace@acme.com] and @[${long}]` })
    await first.wake()
    await vi.waitFor(() => expect(s.channelPosts.map((post) => JSON.parse(post.text).markdown)).toEqual([`**Ada Lovelace**: over to claude, cc grace@acme.com and @[${long}]`]))
    expect(lists).toEqual([])
    // Besides itself: who wrote the message and who it mentions, and none of the others. An email is no actor's ID, and neither is that.
    expect([...new Set(asked)].filter((id) => !id.startsWith('vercel:project:prj_pong:production')).sort()).toEqual(['vercel:user:u_jb', 'vercel:user:u_val+claude'])

    // A reaction renders nothing, so an instance that never met who the message mentions doesn't ask.
    const before = asked.length
    await ada.react(root.id, 'eyes')
    await instance().wake()
    await vi.waitFor(() => expect(s.reactions).toHaveLength(1))
    expect([lists, asked.slice(before).includes('vercel:user:u_val+claude')]).toEqual([[], false])
  })

  it("mentions its own platform user natively by the short ID a message names them by, where that takes who they are: a login, on GitHub", async () => {
    const api = fakeMessageboard()
    const hub = fakePlatform('github')
    const pong = boardOn({
      backend: vercel({ team: 'team_test', api: API, fetch: as(api, 'project:prj_pong:production'), files: api.files }),
      url: PONG_URL,
      basePath: '/api/board',
      // It imports the repo's pull requests, and sends what's written in their threads back.
      sync: { github: github({ adapter: hub.adapter }, async (sync) => { await repos({ 'acme/web': 'prs' })(sync); if (sync.direction === 'out') await sync.deliver() }) },
    })
    await pong.fetch(new Request(`${PONG_URL}/webhooks/github`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-github-delivery': 'd1' },
      body: JSON.stringify({ action: 'opened', repository: { full_name: 'acme/web' }, sender: { id: 42, login: 'ada' }, pull_request: { number: 7, title: 'Add sync', html_url: 'https://github.com/acme/web/pull/7', draft: false, merged: false } }),
    }))
    const julian = person(api, 'u_jb')
    await vi.waitFor(async () => expect((await julian.channel('prs').messages()).messages).toHaveLength(1))
    const [opened] = (await julian.channel('prs').messages()).messages
    // On the board she's the deployment's profile of her, and the reply names her as GitHub does.
    expect(opened!.by.actor).toBe('vercel:project:prj_pong:production+github:user:42')
    await julian.reply(opened!.id, 'over to @[github:user:42]')
    await pong.fetch(new Request(`${PONG_URL}/wake`, { method: 'POST' }))
    await vi.waitFor(() => expect(hub.posts.map((post) => JSON.parse(post.text).markdown)).toEqual(['**Ada Lovelace**: over to @ada']))
  })
})
