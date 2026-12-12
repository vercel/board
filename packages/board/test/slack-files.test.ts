import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { createSlackAdapter } from '@chat-adapter/slack'
import { slack, slackFileName, type SlackClient } from '../src/sync/slack.ts'
import { channels } from '../src/sync/fn.ts'

/**
 * The real Slack adapter, single-workspace like the software factory (an async
 * bot token, as Vercel Connect gives it), downloading through a fake transport.
 */
function slackWith(served: Uint8Array, extra: Record<string, unknown> = {}) {
  const requests: { url: string; authorization: string | undefined }[] = []
  const adapter = createSlackAdapter({
    signingSecret: 'secret',
    botToken: async () => 'xoxb-test',
    ...extra,
    fileTransport: async (url: URL, _signal: AbortSignal, headers: Record<string, string>) => {
      requests.push({ url: url.href, authorization: headers.authorization })
      return Object.assign(Readable.from([Buffer.from(served)]), {
        statusCode: 200,
        headers: { 'content-type': 'image/png', 'content-length': String(served.byteLength) },
      })
    },
  } as Parameters<typeof createSlackAdapter>[0])
  const provider = slack({ adapter, client: async () => ({ conversations: { list: async () => ({}), info: async () => ({}), join: async () => ({}) } }) }, channels({}))
  return { provider, requests }
}

describe('files from Slack', () => {
  it('downloads a file with the bot token in a single-workspace app, though Slack says which team it came from', async () => {
    const png = new Uint8Array([137, 80, 78, 71])
    const { provider, requests } = slackWith(png)
    // What a Slack message event carries: the file's private URL and the event's team.
    const url = 'https://files.slack.com/files-pri/T1-F1/shot.png'
    const data = await provider.fetchFile({ type: 'image', name: 'shot.png', mimeType: 'image/png', size: 4, url, fetchMetadata: { url, teamId: 'T1' } })
    expect(data && [...data]).toEqual([...png])
    expect(requests).toEqual([{ url, authorization: 'Bearer xoxb-test' }])
  })

  it('keeps the team on a file in an app that also installs through OAuth, so each team uses its own token', async () => {
    const { provider, requests } = slackWith(new Uint8Array([1]), { clientId: 'client', clientSecret: 'shh' })
    const url = 'https://files.slack.com/files-pri/T2-F2/other.png'
    await expect(provider.fetchFile({ type: 'image', name: 'other.png', url, fetchMetadata: { url, teamId: 'T2' } })).rejects.toThrow(/Installation not found for team T2/)
    expect(requests).toEqual([]) // never sent with the default bot token
  })
})

describe('files to Slack', () => {
  it('names a text file so Slack previews it instead of offering a binary download', () => {
    expect(slackFileName('deepsec.log', 'text/plain')).toBe('deepsec.log.txt')
    expect(slackFileName('events.ndjson', 'application/x-ndjson')).toBe('events.ndjson.txt')
    expect(slackFileName('Makefile', 'text/plain')).toBe('Makefile.txt')
    expect(slackFileName('test-run.txt', 'text/plain')).toBe('test-run.txt')
    expect(slackFileName('README.MD', 'text/markdown')).toBe('README.MD')
    expect(slackFileName('data.json', 'application/json')).toBe('data.json')
    expect(slackFileName('shot.png', 'image/png')).toBe('shot.png')
    expect(slackFileName('blob.bin', 'application/octet-stream')).toBe('blob.bin')
    expect(slackFileName('unknown.log')).toBe('unknown.log')
  })
})

describe('a message with images, to Slack', () => {
  const julian = { name: 'Julián Benegas', avatar: 'https://cdn.example.com/julian.png' }
  const png = { data: new Uint8Array([1, 2, 3]), filename: 'count.png', mimeType: 'image/png' }
  const invalidBlocks = () => Object.assign(new Error('An API error occurred: invalid_blocks'), { data: { error: 'invalid_blocks' } })

  /** The real Slack adapter, kept off the network: board's own client is a fake, which refuses a layout `refusals` times, and so is the adapter's post. */
  function slackShowing({
    scopes = ['files:write', 'channels:history', 'chat:write.customize'],
    refusals = 0,
    upload,
    read,
    existing = [],
  }: { scopes?: string[]; refusals?: number; upload?: () => Promise<never>; read?: () => Promise<never>; existing?: Record<string, unknown>[] } = {}) {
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
    adapter.editMessage = async (threadId, id, message) => {
      viaAdapter.push(message)
      return { id, threadId, raw: {} }
    }
    const uploads: unknown[] = []
    const posted: Record<string, unknown>[] = []
    const updates: unknown[] = []
    const deleted: string[] = []
    let left = refusals
    const client = {
      conversations: { list: async () => ({}), info: async () => ({}), replies: read ?? (async ({ ts }: { ts: string }) => ({ messages: existing.filter((m) => m.ts === ts) })) },
      files: {
        delete: async ({ file }: { file: string }) => {
          deleted.push(file)
          return {}
        },
        uploadV2:
          upload ??
          (async (args: { file_uploads: { file: Buffer; filename: string }[] }) => {
            uploads.push(args)
            return { files: [{ files: args.file_uploads.map((f) => ({ id: `F_${f.filename}` })) }] }
          }),
      },
      chat: {
        postMessage: async (args: Record<string, unknown>) => {
          posted.push(args)
          if (args.blocks && left-- > 0) throw invalidBlocks()
          return { ts: '1700000000.000400' }
        },
        update: async (args: unknown) => {
          updates.push(args)
          return {}
        },
      },
      auth: { test: async () => ({ response_metadata: { scopes } }) },
    }
    const provider = slack({ adapter, client: async () => client as SlackClient }, channels({}))
    return { provider, uploads, posted, updates, deleted, viaAdapter }
  }

  it("shows its images in the message itself, under its author's name", async () => {
    const { provider, uploads, posted, deleted, viaAdapter } = slackShowing()
    const sent = await provider.post('C1', 'channel', { markdown: `**${julian.name}**: i liked the count here`, as: julian, files: [png] })
    // The upload is shared nowhere: no channel, no comment.
    expect(uploads).toEqual([{ file_uploads: [{ file: Buffer.from([1, 2, 3]), filename: 'count.png' }] }])
    expect(posted).toEqual([
      {
        channel: 'C1',
        text: 'i liked the count here',
        blocks: [
          { type: 'markdown', text: 'i liked the count here' },
          { type: 'image', slack_file: { id: 'F_count.png' }, alt_text: 'count.png' },
        ],
        unfurl_links: false,
        unfurl_media: false,
        username: julian.name,
        icon_url: julian.avatar,
      },
    ])
    expect(viaAdapter).toEqual([])
    expect(deleted).toEqual([])
    expect(sent).toEqual({ thread: 'C1:1700000000.000400', message: '1700000000.000400', files: ['F_count.png'] })
  })

  it("shows them as the app, label and all, where the app can't name a sender", async () => {
    const { provider, posted } = slackShowing({ scopes: ['files:write', 'groups:history'] })
    await provider.post('C1', 'channel', { markdown: `**${julian.name}**: shipped`, as: julian, files: [png] })
    expect(posted).toHaveLength(1)
    expect(posted[0]).not.toHaveProperty('username')
    expect(posted[0]!.blocks).toEqual([
      { type: 'markdown', text: `**${julian.name}**: shipped` },
      { type: 'image', slack_file: { id: 'F_count.png' }, alt_text: 'count.png' },
    ])
  })

  it('shows a root of images alone under its author, with their names for a notification to say', async () => {
    const { provider, posted } = slackShowing()
    const sent = await provider.post('C1', 'channel', { markdown: `**${julian.name}**: `, as: julian, files: [png, { ...png, filename: 'after.gif', mimeType: 'image/gif' }] })
    expect(posted).toEqual([
      expect.objectContaining({
        username: julian.name,
        text: 'count.png, after.gif',
        blocks: [
          { type: 'image', slack_file: { id: 'F_count.png' }, alt_text: 'count.png' },
          { type: 'image', slack_file: { id: 'F_after.gif' }, alt_text: 'after.gif' },
        ],
      }),
    ])
    expect(sent.files).toEqual(['F_count.png', 'F_after.gif'])
  })

  it("posts the text alone under its author's name, its files left to follow, when one of them is no image Slack shows in a message", async () => {
    const { provider, uploads, posted } = slackShowing()
    const sent = await provider.post('C1', 'channel', { markdown: `**${julian.name}**: before and after`, as: julian, files: [png, { data: new Uint8Array([4]), filename: 'after.mp4', mimeType: 'video/mp4' }] })
    expect(uploads).toEqual([])
    expect(posted).toEqual([expect.objectContaining({ channel: 'C1', markdown_text: 'before and after', username: julian.name })])
    expect(posted[0]).not.toHaveProperty('blocks')
    expect(sent).not.toHaveProperty('files')
  })

  it("posts the text alone, its files left to follow, where the app can't read the message back, which an edit has to", async () => {
    const { provider, uploads, posted } = slackShowing({ scopes: ['files:write', 'chat:write.customize'] })
    const sent = await provider.post('C1', 'channel', { markdown: `**${julian.name}**: shipped`, as: julian, files: [png] })
    expect(uploads).toEqual([])
    expect(posted).toEqual([expect.objectContaining({ channel: 'C1', markdown_text: 'shipped', username: julian.name })])
    expect(posted[0]).not.toHaveProperty('blocks')
    expect(sent).not.toHaveProperty('files')
  })

  it("shows a reply's images in the reply itself, under its author's name, in the thread it answers", async () => {
    const { provider, uploads, posted, viaAdapter } = slackShowing()
    const sent = await provider.post('C1:1700000000.000100', 'thread', { markdown: `**${julian.name}**: see after`, as: julian, files: [png] })
    expect(uploads).toEqual([{ file_uploads: [{ file: Buffer.from([1, 2, 3]), filename: 'count.png' }] }])
    expect(posted).toEqual([
      {
        channel: 'C1',
        thread_ts: '1700000000.000100',
        text: 'see after',
        blocks: [
          { type: 'markdown', text: 'see after' },
          { type: 'image', slack_file: { id: 'F_count.png' }, alt_text: 'count.png' },
        ],
        unfurl_links: false,
        unfurl_media: false,
        username: julian.name,
        icon_url: julian.avatar,
      },
    ])
    // Nothing else goes into the thread: no upload of the adapter's, as the app.
    expect(viaAdapter).toEqual([])
    // The reply is in the thread it answers, not one of its own.
    expect(sent).toEqual({ thread: 'C1:1700000000.000100', message: '1700000000.000400', files: ['F_count.png'] })
  })

  it("posts a reply's text alone under its author's name, its files left to follow, when one of them is no image Slack shows in a message", async () => {
    const { provider, uploads, posted, viaAdapter } = slackShowing()
    const sent = await provider.post('C1:1700000000.000100', 'thread', { markdown: `**${julian.name}**: before and after`, as: julian, files: [png, { data: new Uint8Array([4]), filename: 'after.mp4', mimeType: 'video/mp4' }] })
    expect(uploads).toEqual([])
    expect(posted).toEqual([expect.objectContaining({ channel: 'C1', thread_ts: '1700000000.000100', markdown_text: 'before and after', username: julian.name })])
    expect(posted[0]).not.toHaveProperty('blocks')
    // No file went with the text, and the delivery names none: the board uploads them after it.
    expect(viaAdapter).toEqual([])
    expect(sent).not.toHaveProperty('files')
  })

  it('asks Slack again for a layout it refuses right behind the upload, and posts once', async () => {
    const { provider, posted, deleted } = slackShowing({ refusals: 1 })
    const sent = await provider.post('C1', 'channel', { markdown: 'shipped', files: [png] })
    expect(posted).toHaveLength(2)
    expect(posted[1]).toEqual(posted[0])
    expect(deleted).toEqual([])
    expect(sent).toEqual({ thread: 'C1:1700000000.000400', message: '1700000000.000400', files: ['F_count.png'] })
  })

  it("takes its uploads back and posts the text alone, its files left to follow, when Slack won't take the layout", async () => {
    vi.useFakeTimers()
    try {
      const { provider, posted, deleted, viaAdapter } = slackShowing({ scopes: ['files:write', 'channels:history'], refusals: Infinity })
      const posting = provider.post('C1', 'channel', { markdown: 'shipped', files: [png] })
      await vi.advanceTimersByTimeAsync(10_000)
      const sent = await posting
      expect(posted.every((post) => post.blocks)).toBe(true)
      expect(deleted).toEqual(['F_count.png'])
      expect(viaAdapter).toEqual([{ markdown: 'shipped' }])
      expect(sent).not.toHaveProperty('files')
    } finally {
      vi.useRealTimers()
    }
  })

  it('posts nothing when Slack refuses the upload, which the board reads as Slack refusing files', async () => {
    const refused = Object.assign(new Error('missing_scope'), { data: { error: 'missing_scope' } })
    const { provider, posted, viaAdapter } = slackShowing({
      upload: async () => {
        throw refused
      },
    })
    await expect(provider.post('C1', 'channel', { markdown: 'shipped', files: [png] })).rejects.toBe(refused)
    expect(posted).toEqual([])
    expect(viaAdapter).toEqual([])
    expect(provider.refusesFiles(refused)).toBe(true)
  })

  it("sends a root's images again with an edit, which Slack would drop from a message whose edit left them out", async () => {
    // As Slack answers a message with a layout: its text as rich text, and each file's ID with more after a dot.
    const root = {
      ts: '1700000000.000400',
      username: julian.name,
      blocks: [
        { type: 'rich_text', elements: [] },
        { type: 'image', slack_file: { id: 'F_count.png.yekoRi9g' }, image_url: 'https://files.slack.com/files-pri/T1-F1/count.png', alt_text: 'count.png' },
      ],
    }
    const { provider, updates, viaAdapter } = slackShowing({ existing: [root] })
    await provider.edit('C1:1700000000.000400', '1700000000.000400', { markdown: `**${julian.name}**: i like the count here`, as: julian })
    expect(updates).toEqual([
      {
        channel: 'C1',
        ts: '1700000000.000400',
        text: 'i like the count here',
        blocks: [
          { type: 'markdown', text: 'i like the count here' },
          { type: 'image', slack_file: { id: 'F_count' }, alt_text: 'count.png' },
        ],
      },
    ])
    expect(viaAdapter).toEqual([])
  })

  it("changes nothing on an edit to a root Slack couldn't be asked about, which could drop the images it shows", async () => {
    const { provider, updates, viaAdapter } = slackShowing({
      read: async () => {
        throw new Error('socket hang up')
      },
    })
    await expect(provider.edit('C1:1700000000.000400', '1700000000.000400', { markdown: `**${julian.name}**: shipped`, as: julian })).rejects.toThrow()
    expect(updates).toEqual([])
    expect(viaAdapter).toEqual([])
  })

  it("edits a root through the adapter where Slack says the app doesn't read that channel, so it shows no images there", async () => {
    const { provider, updates, viaAdapter } = slackShowing({
      read: async () => {
        throw Object.assign(new Error('missing_scope'), { data: { error: 'missing_scope', needed: 'groups:history' } })
      },
    })
    await provider.edit('C1:1700000000.000400', '1700000000.000400', { markdown: `**${julian.name}**: shipped`, as: julian })
    expect(updates).toEqual([])
    expect(viaAdapter).toEqual([{ markdown: `**${julian.name}**: shipped` }])
  })

  it('edits a root without images through the adapter', async () => {
    const { provider, updates, viaAdapter } = slackShowing({ existing: [{ ts: '1700000000.000400', username: julian.name }] })
    await provider.edit('C1:1700000000.000400', '1700000000.000400', { markdown: `**${julian.name}**: shipped`, as: julian })
    expect(updates).toEqual([])
    expect(viaAdapter).toEqual([{ markdown: 'shipped' }])
  })

  it("sends a reply's images again with an edit, shown as the app where it can't name a sender", async () => {
    const reply = {
      ts: '1700000000.000500',
      thread_ts: '1700000000.000100',
      blocks: [
        { type: 'rich_text', elements: [] },
        { type: 'image', slack_file: { id: 'F_count.png.yekoRi9g' }, image_url: 'https://files.slack.com/files-pri/T1-F1/count.png', alt_text: 'count.png' },
      ],
    }
    const { provider, updates, viaAdapter } = slackShowing({ scopes: ['files:write', 'channels:history'], existing: [reply] })
    await provider.edit('C1:1700000000.000100', '1700000000.000500', { markdown: `**${julian.name}**: see the count`, as: julian })
    expect(updates).toEqual([
      {
        channel: 'C1',
        ts: '1700000000.000500',
        text: `*${julian.name}*: see the count`,
        blocks: [
          { type: 'markdown', text: `**${julian.name}**: see the count` },
          { type: 'image', slack_file: { id: 'F_count' }, alt_text: 'count.png' },
        ],
      },
    ])
    expect(viaAdapter).toEqual([])
  })

  it("changes nothing on an edit to a reply Slack couldn't be asked about, which could drop the images it shows", async () => {
    const { provider, updates, viaAdapter } = slackShowing({
      read: async () => {
        throw new Error('socket hang up')
      },
    })
    await expect(provider.edit('C1:1700000000.000100', '1700000000.000500', { markdown: `**${julian.name}**: shipped`, as: julian })).rejects.toThrow()
    expect(updates).toEqual([])
    expect(viaAdapter).toEqual([])
  })
})
