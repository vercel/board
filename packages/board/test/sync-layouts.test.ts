import { describe, expect, it } from 'vitest'
import { createSlackAdapter } from '@chat-adapter/slack'
import { Actions, Card, CardText, LinkButton } from 'chat'
import { slack, slackBody, slackLayout, type SlackBlock, type SlackClient } from '../src/sync/slack.ts'
import { github } from '../src/sync/github.ts'
import { linear } from '../src/sync/linear.ts'
import { chatSdk } from '../src/sync/chat-sdk.ts'
import { channels, render } from '../src/sync/fn.ts'
import { fakePlatform } from './sync-fixtures.ts'

const thread = 'C1:1700000000.000100'
const header = { type: 'header', text: { type: 'plain_text', text: 'Deploy' } }
const open = { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Open' }, url: 'https://acme.dev' }] }

/** The real Slack adapter, kept off the network: board's own client is a fake, and so are the adapter's post and edit. */
function slackWith(scopes: string[], refuses: { post?: string; update?: string } = {}) {
  const adapter = createSlackAdapter({ signingSecret: 'secret', botToken: 'xoxb-test' })
  const internals = adapter as unknown as { initialize(chat: unknown): Promise<void>; chat: unknown }
  internals.initialize = async function (chat) {
    internals.chat = chat
  }
  const viaAdapter: unknown[] = []
  adapter.postMessage = async (threadId, message) => {
    viaAdapter.push(message)
    return { id: '1700000000.000300', threadId, raw: {} }
  }
  const editsViaAdapter: { ts: string; message: unknown }[] = []
  adapter.editMessage = async (threadId, id, message) => {
    editsViaAdapter.push({ ts: id, message })
    return { id, threadId, raw: {} }
  }
  // Slack's Web API client throws what Slack answered, under `data`.
  const refusal = (error: string) => Object.assign(new Error(error), { data: { error } })
  const posted: Record<string, unknown>[] = []
  const updated: Record<string, unknown>[] = []
  const client: SlackClient = {
    conversations: { list: async () => ({}), info: async () => ({}), replies: async () => ({ messages: [] }) },
    chat: {
      postMessage: async (args) => {
        if (refuses.post) throw refusal(refuses.post)
        posted.push(args)
        return { ts: '1700000000.000200' }
      },
      update: async (args) => {
        if (refuses.update) throw refusal(refuses.update)
        updated.push(args)
      },
    },
    auth: { test: async () => ({ response_metadata: { scopes } }) },
  }
  const provider = slack({ adapter, client: async () => client }, channels({}))
  return { provider, posted, updated, viaAdapter, editsViaAdapter }
}

describe("a renderer's layout in Slack", () => {
  const layout = slackLayout([header, slackBody, open])
  const markdown = '**Ada**: acme-agents is **ready**'

  it("is the message: its blocks, the markdown where slackBody is, and the markdown in plain words as the notification's", async () => {
    const { provider, posted, viaAdapter } = slackWith(['chat:write'])
    const sent = await provider.post(thread, 'thread', { markdown, layout })
    expect(posted).toEqual([
      {
        channel: 'C1',
        thread_ts: '1700000000.000100',
        text: '*Ada*: acme-agents is *ready*',
        blocks: [header, { type: 'markdown', text: markdown }, open],
        unfurl_links: false,
        unfurl_media: false,
      },
    ])
    expect(viaAdapter).toEqual([])
    expect(sent).toEqual({ thread, message: '1700000000.000200' })
  })

  it("goes out under its author's name, the label left out of the body and the notification", async () => {
    const { provider, posted } = slackWith(['chat:write', 'chat:write.customize'])
    await provider.post(thread, 'thread', { markdown, layout, as: { name: 'Ada', avatar: null } })
    expect(posted).toEqual([expect.objectContaining({ username: 'Ada', text: 'acme-agents is *ready*', blocks: [header, { type: 'markdown', text: 'acme-agents is **ready**' }, open] })])
  })

  it('shows its blocks alone without slackBody, the markdown still its notification', async () => {
    const { provider, posted } = slackWith(['chat:write'])
    await provider.post('C1', 'channel', { markdown, layout: slackLayout([header, open]) })
    expect(posted).toEqual([expect.objectContaining({ text: '*Ada*: acme-agents is *ready*', blocks: [header, open] })])
  })

  it('is sent again, in place, on an edit', async () => {
    const { provider, updated, editsViaAdapter } = slackWith(['chat:write'])
    await provider.edit(thread, '1700000000.000200', { markdown: '**Ada**: acme-agents failed', layout })
    expect(updated).toEqual([
      { channel: 'C1', ts: '1700000000.000200', text: '*Ada*: acme-agents failed', blocks: [header, { type: 'markdown', text: '**Ada**: acme-agents failed' }, open] },
    ])
    expect(editsViaAdapter).toEqual([])
  })

  it("goes out as its markdown, on the same message, when Slack won't take it", async () => {
    for (const refusal of ['invalid_blocks', 'invalid_blocks_format', 'msg_blocks_too_long', 'block_mismatch']) {
      const { provider, posted, updated, viaAdapter, editsViaAdapter } = slackWith(['chat:write'], { post: refusal, update: refusal })
      const sent = await provider.post(thread, 'thread', { markdown, layout })
      await provider.edit(thread, '1700000000.000200', { markdown, layout })
      expect([refusal, posted, updated]).toEqual([refusal, [], []])
      // The adapter's message is the one that went out, and the edit is to the message that's there.
      expect([viaAdapter, sent]).toEqual([[{ markdown }], { thread, message: '1700000000.000300' }])
      expect(editsViaAdapter).toEqual([{ ts: '1700000000.000200', message: { markdown } }])
    }
  })

  it('fails the delivery when Slack refuses for another reason', async () => {
    const { provider, viaAdapter, editsViaAdapter } = slackWith(['chat:write'], { post: 'channel_not_found', update: 'message_not_found' })
    await expect(provider.post(thread, 'thread', { markdown, layout })).rejects.toThrow('channel_not_found')
    await expect(provider.edit(thread, '1700000000.000200', { markdown, layout })).rejects.toThrow('message_not_found')
    expect([viaAdapter, editsViaAdapter]).toEqual([[], []])
  })

  it('goes out as markdown with files, which follow its text', async () => {
    const { provider, posted, viaAdapter } = slackWith(['chat:write'])
    const sent = await provider.post(thread, 'thread', { markdown, layout, files: [{ data: Buffer.from('x'), filename: 'a.txt' }] })
    expect(posted).toEqual([])
    expect(viaAdapter).toEqual([{ markdown }])
    expect(sent).not.toHaveProperty('files')
  })

  it('goes out as markdown when it has more than Slack takes', async () => {
    const tooMany = slackWith(['chat:write'])
    await tooMany.provider.post(thread, 'thread', { markdown, layout: slackLayout([...Array.from({ length: 50 }, () => header), slackBody]) })
    const tooLong = slackWith(['chat:write'])
    await tooLong.provider.post(thread, 'thread', { markdown: 'word '.repeat(2500), layout })
    expect([tooMany.posted, tooMany.viaAdapter]).toEqual([[], [{ markdown }]])
    expect(tooLong.posted).toEqual([])
  })

  it("makes another platform's broadcasts inert in every string it shows, and keeps a board author's", async () => {
    const shouting = slackLayout([{ type: 'section', text: { type: 'mrkdwn', text: '<!channel> look' }, fields: [{ type: 'mrkdwn', text: '<!subteam^S1>' }] }, slackBody])
    const { provider, posted } = slackWith(['chat:write'])
    await provider.post(thread, 'thread', { markdown: '<!here> too', layout: shouting, external: true })
    await provider.post(thread, 'thread', { markdown: '<!here> too', layout: shouting })
    expect(posted.map((post) => post.blocks)).toEqual([
      [{ type: 'section', text: { type: 'mrkdwn', text: '<⁠!channel> look' }, fields: [{ type: 'mrkdwn', text: '<⁠!subteam^S1>' }] }, { type: 'markdown', text: '<⁠!here> too' }],
      [{ type: 'section', text: { type: 'mrkdwn', text: '<!channel> look' }, fields: [{ type: 'mrkdwn', text: '<!subteam^S1>' }] }, { type: 'markdown', text: '<!here> too' }],
    ])
  })

  it("gives a markdown block's HTML the hygiene the message's markdown gets", async () => {
    const { provider, posted } = slackWith(['chat:write'])
    await provider.post(thread, 'thread', { markdown, layout: slackLayout([{ type: 'markdown', text: 'built <b>acme</b><br>in 3s' }]) })
    expect(posted[0]!.blocks).toEqual([{ type: 'markdown', text: 'built **acme**\nin 3s' }])
  })

  it("takes a Chat SDK card, as the blocks Slack's adapter makes of it", async () => {
    const { provider, posted } = slackWith(['chat:write'])
    const card = Card({ title: 'Deploy', children: [CardText('acme-agents is ready'), Actions([LinkButton({ url: 'https://acme.dev', label: 'Open' })])] })
    await provider.post(thread, 'thread', { markdown, layout: slackLayout([card, slackBody]) })
    expect(posted[0]!.blocks).toEqual([
      { type: 'header', text: { type: 'plain_text', text: 'Deploy', emoji: true } },
      { type: 'section', text: { type: 'mrkdwn', text: 'acme-agents is ready' } },
      { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Open', emoji: true }, action_id: 'link-https://acme.dev', url: 'https://acme.dev' }] },
      { type: 'markdown', text: markdown },
    ] satisfies SlackBlock[])
  })
})

describe("a renderer's card on chatSdk()", () => {
  const card = Card({ title: 'Deploy', children: [CardText('acme-agents is ready')] })

  it('is posted and edited as the card, with the markdown as its fallback text', async () => {
    const discord = fakePlatform('discord')
    const provider = chatSdk({ adapter: discord.adapter }, channels({}))
    await provider.post('C1:100', 'thread', { markdown: 'acme-agents is ready', layout: card })
    await provider.edit('C1:100', 'm1', { markdown: 'acme-agents is ready', layout: card })
    expect(discord.posts.map((post) => JSON.parse(post.text))).toEqual([{ card, fallbackText: 'acme-agents is ready' }])
    expect(discord.edits.map((edit) => JSON.parse(edit.text))).toEqual([{ card, fallbackText: 'acme-agents is ready' }])
  })

  it('goes out as markdown with files', async () => {
    const discord = fakePlatform('discord')
    const provider = chatSdk({ adapter: discord.adapter }, channels({}))
    await provider.post('C1:100', 'thread', { markdown: 'proof', layout: card, files: [{ data: Buffer.from('x'), filename: 'a.txt' }] })
    expect(discord.posts.map((post) => JSON.parse(post.text))).toEqual([{ markdown: 'proof', files: [expect.objectContaining({ filename: 'a.txt' })] }])
  })
})

describe('which providers take a layout', () => {
  it("is checked when the sync function is given: each provider takes its own, and GitHub's and Linear's none", () => {
    const slackOwn = render(() => ({ markdown: 'ready', layout: slackLayout([slackBody]) }), channels({ '#deploys': 'deploys' }))
    const card = render(() => ({ markdown: 'ready', layout: Card({ title: 'Deploy' }) }), channels({}))
    const text = render(() => 'ready', channels({}))
    // Never called: what's checked is what compiles.
    const typed = () => [
      slack('slack/acme', slackOwn),
      slack('slack/acme', text),
      chatSdk({ adapter: fakePlatform('discord').adapter }, card),
      github('github/acme', text),
      linear('linear/acme', text),
      // @ts-expect-error GitHub takes markdown alone
      github('github/acme', slackOwn),
      // @ts-expect-error Linear takes markdown alone
      linear('linear/acme', card),
      // @ts-expect-error a card isn't Slack's layout until slackLayout(card) makes it one
      slack('slack/acme', card),
      // @ts-expect-error nor are Slack's blocks Chat SDK's card
      chatSdk({ adapter: fakePlatform('discord').adapter }, slackOwn),
      github('github/acme', channels({
        // @ts-expect-error a renderer a sync function passes deliver is checked too
        '#prs': (sync) => sync.direction === 'out' && sync.deliver({ render: () => ({ markdown: 'ready', layout: [] }) }),
      })),
    ]
    expect(typed).toBeTypeOf('function')
  })
})
