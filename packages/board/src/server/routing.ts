import { z } from 'zod'
import { routes } from '../api/routes.ts'
import type { Method } from '../api/protocol.ts'
import { ATTACHMENT_BYTES_MAX } from '../contract/schemas.ts'
import { VERSION } from '../version.ts'
import type { BackendRoute } from './backend.ts'
import { badRequest, HttpError } from './errors.ts'

/** board()'s own routes: the files it serves, and a sync entry's webhook, which runs where board() does. */
export const BOARD_ROUTES = ['avatar', 'openapi', 'webhook'] as const
export type BoardRoute = (typeof BOARD_ROUTES)[number]

/** What a request is for: one of board()'s own routes, a protocol method, or one of the backend's routes. */
export type Target = { kind: 'board'; name: BoardRoute } | { kind: 'protocol'; name: Method } | { kind: 'backend'; route: BackendRoute }

/** `params` by name, from the path's `:name` segments; `param` is the first, for a backend's own routes. */
export type Match = {
  target: Target
  base: string
  param: string | null
  params: Record<string, string>
  /** At the mount itself: discovery. Any unknown GET lands here too, so it teaches no mount. */
  root?: true
}

/** A route's path split into parts: a literal segment, or `null` for a `:param` segment. */
type Part = string | null

type Pattern = {
  method: string
  target: Target
  parts: readonly Part[]
  /** Index in `parts` of each param segment, in order. */
  paramAt: readonly number[]
  names: readonly string[]
  segments: number
  literals: number
  own: boolean
  /** Original order, the last tie-breaker: the route table's order, as the regex list sorted stably. */
  order: number
}

type TrieNode = {
  lit: Map<string, TrieNode> | null
  param: TrieNode | null
  ends: Map<string, Pattern> | null
}

const EMPTY_PARAMS: Readonly<Record<string, string>> = Object.freeze({})

/** Whether route `a` is more specific than `b`, as the patterns were sorted: segments, literals, own, order. */
const moreSpecific = (a: Pattern, b: Pattern) =>
  a.segments !== b.segments
    ? a.segments > b.segments
    : a.literals !== b.literals
      ? a.literals > b.literals
      : a.own !== b.own
        ? a.own
        : a.order < b.order

/** Every protocol method, by the route it's served at. */
export const METHODS: readonly Method[] = [
  'discovery', 'me', 'inboxItems', 'inboxEvents', 'addInboxItem', 'removeInboxItem', 'markInboxItem', 'snoozeInboxItem', 'follow', 'unfollow', 'follows', 'channels', 'createChannel', 'renameChannel', 'actors', 'channelMessages', 'threads', 'message', 'post', 'posted', 'edit', 'delete', 'react', 'label',
  'schedule', 'schedules', 'updateSchedule', 'cancelSchedule',
  'createSync', 'syncs', 'removeSync',
  'tasks', 'createTask', 'createTasks', 'createdTasks', 'claimReadyTask', 'claimTask', 'renewTask', 'releaseTask', 'completeTask', 'failTask', 'blockTask', 'unblockTask', 'reopenTask', 'assignTask', 'setTaskNeeds', 'cancelTask',
  'grants', 'createGrant', 'createGrants', 'updateGrant', 'explain', 'revokeGrant', 'schemas', 'schema', 'createSchema', 'upload', 'attachment', 'uploadStart', 'uploadFinish', 'watchers', 'register', 'matches', 'ack', 'events',
  'syncImport', 'syncReceipt', 'syncThread', 'syncFind', 'syncCopies', 'inboxPush', 'inboxNext', 'inboxAck', 'inbox',
  'typing', 'listTyping', 'readSource', 'joinSource', 'synced', 'linked',
]

/** The task methods: a backend that keeps no tasks answers each with 501 `no_tasks`. */
export const TASK_METHODS = METHODS.filter((name) => name === 'tasks' || name.includes('Task'))

function compile(method: string, path: string, target: Target, own: boolean, order: number): Pattern {
  const raw = path.split('/').filter(Boolean)
  const parts: Part[] = []
  const paramAt: number[] = []
  const names: string[] = []
  let literals = 0
  for (const part of raw) {
    if (part.startsWith(':')) {
      paramAt.push(parts.length)
      names.push(part.slice(1))
      parts.push(null)
    } else {
      literals++
      parts.push(part)
    }
  }
  return { method, target, parts, paramAt, names, segments: parts.length, literals, own, order }
}

const newNode = (): TrieNode => ({ lit: null, param: null, ends: null })

/** Visits the reversed-segment trie, keeping the most specific pattern for `method` whose depth is within [minDepth, maxDepth]. */
function findPattern(root: TrieNode, method: string, segments: readonly string[], minDepth: number, maxDepth: number): { pattern: Pattern; depth: number } | null {
  let best: Pattern | null = null
  let bestDepth = 0
  const len = segments.length
  const visit = (node: TrieNode, at: number): void => {
    if (node.ends !== null) {
      const end = node.ends.get(method)
      if (end !== undefined) {
        const depth = len - 1 - at
        if (depth >= minDepth && depth <= maxDepth && (best === null || moreSpecific(end, best))) {
          best = end
          bestDepth = depth
        }
      }
    }
    if (at < 0) return
    const seg = segments[at]!
    if (seg === '') return
    if (node.lit !== null) {
      const lit = node.lit.get(seg)
      if (lit !== undefined) visit(lit, at - 1)
    }
    if (node.param !== null) visit(node.param, at - 1)
  }
  visit(root, len - 1)
  return best === null ? null : { pattern: best, depth: bestDepth }
}

function matched(pattern: Pattern, base: string, segments: readonly string[], depth: number): Match | null {
  const { names, paramAt } = pattern
  if (names.length === 0) return { target: pattern.target, base, param: null, params: EMPTY_PARAMS }
  const params: Record<string, string> = {}
  const start = segments.length - depth
  let first: string | null = null
  for (let i = 0; i < names.length; i++) {
    let value: string
    try {
      value = decodeURIComponent(segments[start + paramAt[i]!]!)
    } catch {
      return null
    }
    if (i === 0) first = value
    params[names[i]!] = value
  }
  return { target: pattern.target, base, param: first, params }
}

/**
 * The routes a board answers, most specific first: each is matched as a suffix of the request's
 * path, so `/api/board/messages/12` is `GET /messages/:id` under `/api/board`. A backend's own
 * route at a protocol path takes its place. Discovery is the mount itself.
 *
 * A compiled reversed-segment trie: no regular expressions are built or run per request.
 */
export function createRouter(backendRoutes: readonly BackendRoute[], basePath?: string) {
  const all: Pattern[] = []
  let order = 0
  for (const name of BOARD_ROUTES) all.push(compile(routes[name].method, routes[name].path, { kind: 'board', name }, false, order++))
  for (const name of METHODS) if (name !== 'discovery') all.push(compile(routes[name].method, routes[name].path, { kind: 'protocol', name }, false, order++))
  for (const route of backendRoutes) all.push(compile(route.method, route.path, { kind: 'backend', route }, true, order++))

  const root = newNode()
  for (const pattern of all) {
    let node = root
    const { parts } = pattern
    for (let i = parts.length - 1; i >= 0; i--) {
      const part = parts[i]
      if (part === null) {
        if (node.param === null) node.param = newNode()
        node = node.param
      } else {
        const lit = (node.lit ??= new Map())
        let next = lit.get(part)
        if (next === undefined) lit.set(part, (next = newNode()))
        node = next
      }
    }
    const ends = (node.ends ??= new Map())
    const existing = ends.get(pattern.method)
    // Same node and method: the same shape, so own (then order) decides which one the regex list picked.
    if (existing === undefined || moreSpecific(pattern, existing)) ends.set(pattern.method, pattern)
  }

  const strip = basePath === undefined ? undefined : basePath.replace(/\/+$/, '')
  const stripSlash = strip === undefined ? undefined : `${strip}/`
  const discovery = (base: string): Match => ({ target: { kind: 'protocol', name: 'discovery' }, base, param: null, params: EMPTY_PARAMS, root: true })

  return function route(method: string, pathname: string): Match | null {
    const path = pathname.length > 1 && pathname.charCodeAt(pathname.length - 1) === 47 ? pathname.replace(/\/+$/, '') : pathname
    if (strip !== undefined) {
      if (path !== strip && !path.startsWith(stripSlash!)) return null
      const rest = path.slice(strip.length) || '/'
      if (rest === '/') return method === 'GET' ? discovery(strip) : null
      const segments = rest.split('/')
      const depth = segments.length - 1
      const hit = findPattern(root, method, segments, depth, depth)
      return hit === null ? null : matched(hit.pattern, strip, segments, hit.depth)
    }
    const segments = path.split('/')
    const maxDepth = segments.length - 1
    const hit = findPattern(root, method, segments, 0, maxDepth)
    if (hit !== null) {
      const start = segments.length - hit.depth
      return matched(hit.pattern, segments.slice(0, start).join('/'), segments, hit.depth)
    }
    return method === 'GET' ? discovery(path === '/' ? '' : path) : null
  }
}

export function queryObject(url: URL): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  for (const key of new Set(url.searchParams.keys())) {
    const values = url.searchParams.getAll(key)
    out[key] = values.length > 1 ? values : values[0]!
  }
  return out
}

export async function readJson(request: Request): Promise<unknown> {
  const text = await request.text()
  if (text.trim() === '') return undefined
  try {
    return JSON.parse(text)
  } catch {
    throw badRequest('request body is not valid JSON')
  }
}

const tooLarge = () => new HttpError(413, 'too_large', `attachments are at most ${ATTACHMENT_BYTES_MAX / 1024 / 1024} MB`)

/** The body, refused as soon as it's past `max`: with or without a `content-length`, it never reads more. */
export async function readCapped(request: Request, max: number): Promise<Uint8Array> {
  if (Number(request.headers.get('content-length') ?? 0) > max) throw tooLarge()
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength
    if (size > max) throw tooLarge()
    chunks.push(chunk)
  }
  const body = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    body.set(chunk, at)
    at += chunk.byteLength
  }
  return body
}

export function openapi() {
  const paths: Record<string, Record<string, unknown>> = {}
  for (const [name, definition] of Object.entries(routes)) {
    const path = definition.path.replace(/:(\w+)/g, '{$1}')
    const operation: Record<string, unknown> = { operationId: name }
    if ('query' in definition) operation['x-query-schema'] = z.toJSONSchema(definition.query, { io: 'input' })
    if ('body' in definition)
      operation.requestBody = {
        content: { 'application/json': { schema: z.toJSONSchema(definition.body, { io: 'input' }) } },
      }
    ;(paths[path] ??= {})[definition.method.toLowerCase()] = operation
  }
  return { openapi: '3.1.0', info: { title: 'board', version: VERSION }, paths }
}
