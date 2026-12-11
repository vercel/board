import { createHmac } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { createSlackAdapter } from '@chat-adapter/slack'
import { slack } from '../src/sync/slack.ts'
import { channels } from '../src/sync/fn.ts'
import { BOARD_URL, caller, personToken, testBoard } from './harness.ts'

afterEach(() => vi.restoreAllMocks())

type Kept = { id: string; text: string }

/** Slack's own people, as `users.info` answers for them. Slack won't say who U_GONE is. */
const USERS: Record<string, object> = {
  USLACKBOT: { id: 'USLACKBOT', name: 'slackbot', real_name: 'Slackbot', profile: { real_name: 'Slackbot', image_72: 'https://avatars.test/slackbot.png' } },
  U_ADA: { id: 'U_ADA', name: 'ada', real_name: 'Ada Lovelace', profile: { display_name: 'ada', real_name: 'Ada Lovelace', image_72: 'https://avatars.test/ada.png' } },
  U_GRACE: { id: 'U_GRACE', name: 'grace', real_name: 'Grace Hopper', profile: { display_name: 'grace', real_name: 'Grace Hopper', image_72: 'https://avatars.test/grace.png' } },
}

/**
 * A huddle's message as Slack posts one in a channel: by Slackbot, with no text, the call in `room`.
 * `ended` is when it ended, in seconds, and Slack stamps the message as edited then.
 */
const huddle = (ts: string, room: { people: string[]; started: number; ended?: number }) => ({
  type: 'message', subtype: 'huddle_thread', user: 'USLACKBOT', text: '', ts, no_notifications: true,
  blocks: [{ type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'A huddle started' }] }] }],
  ...(room.ended ? { edited: { user: 'USLACKBOT', ts: `${room.ended}.000000` } } : {}),
  room: {
    id: 'R1', created_by: room.people[0], date_start: room.started, date_end: room.ended ?? 0, has_ended: room.ended !== undefined,
    participants: room.ended ? [] : room.people, participant_history: room.people, call_family: 'huddle', is_dm_call: false,
  },
})

/**
 * A board that mirrors Slack's C1 as `dev` through the real Slack adapter, with Slack's Web API
 * answering from here. `sends` delivers a signed webhook of an event in C1, `root` is the
 * channel's one thread as the board has it, and `asked` is each user Slack was asked about.
 */
async function mirrored() {
  const config = { botToken: 'xoxb-test', botUserId: 'U_BOT', signingSecret: 'test-secret' }
  const missing = (code: string) => Promise.reject(Object.assign(new Error(code), { data: { error: code } }))
  const asked: string[] = []
  vi.spyOn(Object.getPrototypeOf(createSlackAdapter(config).webClient), 'apiCall').mockImplementation(async (method: unknown, options: unknown) => {
    const user = (options as { user?: string } | undefined)?.user ?? ''
    if (method === 'users.info') asked.push(user)
    if (method === 'users.info') return USERS[user] ? { ok: true, user: USERS[user] } : missing('user_not_found')
    if (method === 'auth.test') return { ok: true, user_id: 'U_BOT', bot_id: 'B_BOT', team_id: 'T1' }
    if (method === 'conversations.replies') return { ok: true, messages: [] }
    throw new Error(`Unexpected Slack API call: ${method}`)
  })
  const board = testBoard({ sync: { slack: slack({ adapter: createSlackAdapter(config) }, channels({ C1: 'dev' })) } })
  let sent = 0
  const sends = async (event: Record<string, unknown>) => {
    const timestamp = String(Math.floor(Date.now() / 1000))
    const body = JSON.stringify({ type: 'event_callback', team_id: 'T1', event_id: `Ev${++sent}`, event: { channel: 'C1', channel_type: 'channel', team: 'T1', ...event } })
    const signature = createHmac('sha256', 'test-secret').update(`v0:${timestamp}:${body}`).digest('hex')
    const response = await board.fetch(new Request(`${BOARD_URL}/webhooks/slack`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-slack-request-timestamp': timestamp, 'x-slack-signature': `v0=${signature}` } }))
    expect(response.status).toBe(200)
  }
  /** Slack's word that a message changed: what it is now, and what it was. */
  const changes = (now: { ts: string }, before: object) =>
    sends({ type: 'message', subtype: 'message_changed', hidden: true, ts: `${now.ts}9`, event_ts: `${now.ts}9`, message: now, previous_message: before })
  const julian = await caller(board.fetch, await personToken('julian'), {})
  const root = async () => ((await julian('GET', '/messages?channel=dev')).body.messages as Kept[])[0]
  return { sends, changes, root, asked }
}

it("reads a huddle that's running as Slack's own words for it", async () => {
  const { sends, root } = await mirrored()
  await sends(huddle('100.1', { people: ['U_ADA'], started: 1000 }))
  await vi.waitFor(async () => expect((await root())?.text).toBe('A huddle started'))
})

// Their names as text: a mention (`@[slack:user:U_ADA]`) would tell them something, and being in a call isn't that.
it('says a huddle happened once it ends: how long it ran, and who was in it, by name', async () => {
  const { sends, changes, root } = await mirrored()
  const running = huddle('200.1', { people: ['U_ADA', 'U_GRACE'], started: 1000 })
  await sends(running)
  await vi.waitFor(async () => expect((await root())?.text).toBe('A huddle started'))

  // It ends 18 minutes and 5 seconds after it started.
  await changes(huddle('200.1', { people: ['U_ADA', 'U_GRACE'], started: 1000, ended: 2085 }), running)
  await vi.waitFor(async () => expect((await root())?.text).toBe('A huddle happened · 18 min · Ada Lovelace, Grace Hopper'))
})

it("counts the people in a huddle Slack won't name", async () => {
  const { sends, root } = await mirrored()
  await sends(huddle('300.1', { people: ['U_ADA', 'U_GONE', 'U_LEFT'], started: 1000, ended: 5000 }))
  await vi.waitFor(async () => expect((await root())?.text).toBe('A huddle happened · 1 h 7 min · Ada Lovelace and 2 others'))
})

// Only Slack says who was in a huddle, in what it sends with one. A person's text names no one, whatever it carries.
it("leaves a person's message that reads like a huddle's as they wrote it, and asks Slack about no one in it", async () => {
  const { sends, root, asked } = await mirrored()
  // Their own words, with a user's ID set off by characters from Unicode's private use area.
  await sends({ type: 'message', user: 'U_ADA', ts: '400.1', text: 'A huddle happened · 18 min · \uF8F4U_GRACE\uF8F5' })
  await vi.waitFor(async () => expect((await root())?.text).toContain('A huddle happened · 18 min'))
  expect((await root())?.text).not.toContain('Grace Hopper')
  expect(asked).toEqual(['U_ADA'])
})
