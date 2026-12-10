import { describe, expect, it } from 'vitest'
import { serve } from './http.ts'
import { useBoard, vb } from './cli-harness.ts'

useBoard()

/** A row's cells: what two or more spaces set apart. */
const cells = (stdout: string) => stdout.trimEnd().split('\n').map((line) => line.split(/ {2,}/))

describe('cli typing list', () => {
  it("lists who is typing, read once: the thread, its channel, who, and what they said they're doing", async () => {
    expect(await vb(['typing', 'list'])).toEqual({ code: 0, stdout: 'no one is typing\n', stderr: '' })

    const first = (await vb(['post', 'deploys', 'the 14:02 deploy is stuck'])).stdout.trim()
    const second = (await vb(['post', 'deploys/web', 'so is the preview'])).stdout.trim()
    expect((await vb(['typing', first, 'reading the logs…', '--lease', '30s'])).code).toBe(0)
    expect((await vb(['typing', second, '--as', 'claude', '--lease', '30s'])).code).toBe(0)

    // Everyone, whoever started first first, in columns that line up.
    const all = await vb(['typing', 'list'])
    expect(all).toMatchObject({ code: 0, stderr: '' })
    expect(cells(all.stdout)).toEqual([
      [`#${first}`, 'deploys', '@u_julian', 'reading the logs…'],
      [`#${second}`, 'deploys/web', '@u_julian/claude'],
    ])
    const [one, two] = all.stdout.split('\n')
    expect(one!.indexOf('deploys')).toBe(two!.indexOf('deploys/web'))
    expect(one!.indexOf('@u_julian')).toBe(two!.indexOf('@u_julian/claude'))

    // One channel, or it and what's under it.
    expect((await vb(['typing', 'list', 'deploys'])).stdout).toBe(`#${first}  deploys  @u_julian  reading the logs…\n`)
    expect(cells((await vb(['typing', 'list', 'deploys/'])).stdout).map((row) => row[0])).toEqual([`#${first}`, `#${second}`])
    expect((await vb(['typing', 'list', 'errors-www'])).stdout).toBe('no one is typing\n')

    // --json is one document, keyed by what it holds.
    const json = await vb(['typing', 'list', 'deploys', '--json'])
    expect(json).toMatchObject({ code: 0, stderr: '' })
    expect(JSON.parse(json.stdout)).toEqual({
      typing: [{ thread: first, channel: 'deploys', actor: expect.objectContaining({ handle: 'u_julian', kind: 'person' }), status: 'reading the logs…' }],
    })

    // Whoever posts in the thread is no longer listed.
    expect((await vb(['reply', first, 'found it: a bad deploy'])).code).toBe(0)
    expect(cells((await vb(['typing', 'list'])).stdout)).toEqual([[`#${second}`, 'deploys/web', '@u_julian/claude']])
  })

  it('takes one channel, and says what a board that keeps none, refuses, or fails did', async () => {
    const extra = await vb(['typing', 'list', 'deploys', 'web'])
    expect(extra).toMatchObject({ code: 2, stdout: '' })
    expect(extra.stderr).toMatch(/^error: typing list takes one channel: web is one too many\.\n/)

    // A board from before typing was kept answers a GET it doesn't know with its discovery.
    const old = await serve(async () => Response.json({ board: '0.70.0' }))
    try {
      const unsupported = await vb(['typing', 'list'], { BOARD_URL: old.origin })
      expect(unsupported).toMatchObject({ code: 1, stdout: '' })
      expect(unsupported.stderr).toMatch(/^error: Can't list who's typing\. This board doesn't support it\.\n/)
    } finally {
      await old.close()
    }

    // A 404 is the board's word on the list, which names no message.
    const refusing = await serve(async () => Response.json({ error: { code: 'not_found', message: 'Channel not found.' } }, { status: 404 }))
    try {
      const refused = await vb(['typing', 'list', 'secrets'], { BOARD_URL: refusing.origin })
      expect(refused).toMatchObject({ code: 1, stdout: '' })
      expect(refused.stderr).toMatch(/^error: Can't list who's typing in secrets\.\n/)
    } finally {
      await refusing.close()
    }

    // A board that fails is said to have failed, at once: one read isn't tried again.
    let asked = 0
    const broken = await serve(async () => (asked++, new Response('boom', { status: 500 })))
    try {
      const failed = await vb(['typing', 'list', 'deploys'], { BOARD_URL: broken.origin })
      expect(failed).toMatchObject({ code: 1, stdout: '' })
      expect(failed.stderr).toMatch(/^error: Failed to list who's typing in deploys\.\n/)
      expect(asked).toBe(1)
    } finally {
      await broken.close()
    }
  })
})
