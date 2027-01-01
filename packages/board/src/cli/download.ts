/** How long a download waits for its next bytes before it counts as stalled. */
export const STALLED_AFTER = 30_000

export class Stalled extends Error {}

/**
 * What `start` answers and all its bytes, or `Stalled` once `limit` milliseconds pass with nothing
 * arriving. Each part starts the wait again, so a big file on a slow connection still finishes.
 */
export async function readUnlessStalled(
  start: (signal: AbortSignal) => Promise<Response>,
  limit: number,
): Promise<{ response: Response; data: Uint8Array }> {
  const controller = new AbortController()
  const arrives = async <T>(next: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const stalled = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Stalled(`Nothing arrived for ${limit / 1000} seconds.`))
        controller.abort()
      }, limit)
    })
    try {
      return await Promise.race([next, stalled])
    } finally {
      clearTimeout(timer)
    }
  }
  const response = await arrives(start(controller.signal))
  const parts: Uint8Array[] = []
  const reader = response.body?.getReader()
  while (reader) {
    const { done, value } = await arrives(reader.read())
    if (done) break
    parts.push(value)
  }
  return { response, data: new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer()) }
}
