import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { readUnlessStalled, Stalled } from '../src/cli/download.ts'

const open: Array<() => void> = []
afterEach(() => {
  for (const close of open.splice(0)) close()
})

/** Downloads from a real server that answers with `answer`. */
async function download(answer: (response: ServerResponse) => void, limit: number) {
  const server = createServer((_, response) => answer(response))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  open.push(() => {
    server.closeAllConnections()
    server.close()
  })
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return readUnlessStalled((signal) => fetch(url, { signal }), limit)
}

describe('readUnlessStalled', () => {
  it('gives up on a server that never answers', async () => {
    await expect(download(() => {}, 200)).rejects.toBeInstanceOf(Stalled)
  })

  it('gives up on a file that stops partway, and closes the connection', async () => {
    let closed: () => void
    const hungUp = new Promise<void>((resolve) => (closed = resolve))
    await expect(
      download((response) => {
        response.on('close', () => closed())
        response.writeHead(200, { 'content-length': '1000' })
        response.write('partial')
      }, 200),
    ).rejects.toBeInstanceOf(Stalled)
    await hungUp
  })

  it('finishes a file that keeps arriving for longer than the limit', async () => {
    const started = Date.now()
    const { data } = await download((response) => {
      let sent = 0
      const timer = setInterval(() => {
        response.write(String(sent++))
        if (sent === 8) {
          clearInterval(timer)
          response.end()
        }
      }, 200)
    }, 1000)
    expect(Date.now() - started).toBeGreaterThan(1000)
    expect(new TextDecoder().decode(data)).toBe('01234567')
  })
})
