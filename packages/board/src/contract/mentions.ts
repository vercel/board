import { findBlocks } from './blocks.ts'
import { leads } from './profiles.ts'
const FENCED_CODE = /```[\s\S]*?```/g
const INLINE_CODE = /`[^`\n]*`/g
const NAME = '[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?'
// `@ada`, `@julian/claude`, and `@julian/claude/812`, a profile's name being a path; never part of
// an email or a longer token. A colon ends one when it's punctuation (`@ada: can you look?`), and
// not when it joins it to more (`@slack:U0456`).
const MENTION = new RegExp(
  `(?<![\\w@.-])@(${NAME}(?:/${NAME})*)(?!:\\S|[a-z0-9_/-]|\\.(?=[a-z0-9]))`,
  'gi',
)
// `@[slack:T0123:U0456]` names an exact actor. One left open (`@[slack:T0123`) names nobody and
// matches too, with nothing in its second group: taken whole, a text of openers is read once, not
// once for each of them.
const EXACT = /(?<![\w@.-])@\[([^\]\s]+)(\]?)/g

/** `prose` with each exact mention blanked out, so nothing inside one reads as a handle. */
const withoutExact = (prose: string): string =>
  prose.indexOf('@[') < 0 ? prose : prose.replace(EXACT, (match, _actor, closed) => (closed ? ' '.repeat(match.length) : match))

/**
 * Blanks out code so mentions inside it never count. A block's fence is code whatever it's fenced
 * with and whatever its JSON holds, so nothing that reads or rewrites mentions touches its data.
 */
function proseOnly(text: string): string {
  // Code is only ever backticked or a json# block: skip each scan when its marker is absent.
  let prose = text.indexOf('`') < 0 ? text : text.replace(FENCED_CODE, (match) => ' '.repeat(match.length)).replace(INLINE_CODE, (match) => ' '.repeat(match.length))
  if (text.includes('json#'))
    for (const { start, end } of findBlocks(text)) prose = `${prose.slice(0, start)}${' '.repeat(end - start)}${prose.slice(end)}`
  return prose
}

export type MentionToken =
  | { kind: 'handle'; handle: string }
  | { kind: 'actor'; actor: string }

/** Mentions in prose order, deduplicated. Handles are lowercased. */
export function extractMentions(text: string): MentionToken[] {
  if (text.indexOf('@') < 0) return []
  const prose = proseOnly(text)
  const found: { index: number; token: MentionToken; key: string }[] = []
  if (prose.indexOf('@[') >= 0) {
    for (const match of prose.matchAll(EXACT)) {
      const actor = match[1]
      if (actor !== undefined && match[2])
        found.push({
          index: match.index,
          token: { kind: 'actor', actor },
          key: `actor:${actor}`,
        })
    }
  }
  const cleaned = withoutExact(prose)
  if (cleaned.indexOf('@') >= 0) {
    for (const match of cleaned.matchAll(MENTION)) {
      const handle = match[1]?.toLowerCase()
      if (handle !== undefined)
        found.push({
          index: match.index,
          token: { kind: 'handle', handle },
          key: `handle:${handle}`,
        })
    }
  }
  if (found.length <= 1) return found.map(({ token }) => token)
  found.sort((a, b) => a.index - b.index)
  const seen = new Set<string>()
  return found.filter(({ key }) => !seen.has(key) && seen.add(key)).map(({ token }) => token)
}

/** An email, as `@[ada@vercel.com]` names one: no actor ID has an `@` without a `:`. */
export const isEmail = (value: string) => /^[^\s@:]+@[^\s@:]+$/.test(value)

/**
 * The actors `text` mentions by ID (`@[actor-id]`), in order and each once: who a message is
 * written to, as an inbox takes it. A handle as typed and an email name no actor, and nothing in
 * code or in a block's data counts.
 */
export const mentionedActors = (text: string): string[] => {
  if (text.indexOf('@[') < 0) return []
  return extractMentions(text).flatMap((token) => (token.kind === 'actor' && !isEmail(token.actor) ? [token.actor] : []))
}

/** A mention as filters match it: an actor ID (it has a colon) as written, anything else (a handle, an email) lowercased. */
export const mentionTerm = (name: string): string => (name.includes(':') ? name : name.toLowerCase())

/** What `text` mentions, as filters match it: each `@handle` and `@[…]`, as `mentionTerm` has it. */
export const mentionTerms = (text: string): string[] => {
  if (text.indexOf('@') < 0) return []
  const tokens = extractMentions(text)
  if (tokens.length === 0) return []
  if (tokens.length === 1) {
    const token = tokens[0]!
    return [mentionTerm(token.kind === 'handle' ? token.handle : token.actor)]
  }
  const terms = new Set<string>()
  for (const token of tokens) terms.add(mentionTerm(token.kind === 'handle' ? token.handle : token.actor))
  return [...terms]
}

/** What `--mentions me` matches: the caller's actor ID and handle, where it has one, and none of their profiles. */
export const meTerms = (me: { id: string; handle?: string | null | undefined }): string[] => [me.id, ...(me.handle ? [mentionTerm(me.handle)] : [])]

/** What a `--mentions` filter matches: these terms, and any term under one of these prefixes. */
export type MentionMatch = { terms: readonly string[]; prefixes: readonly string[] }

/**
 * Whether `text` mentions what a `--mentions` filter matches. A term is under a prefix as an author is
 * (`leads`): under a profile are only the profiles its name leads, so a platform user's ID is under
 * none, whatever its sync key holds.
 */
export const mentionsIn = (text: string, match: MentionMatch): boolean => {
  if (text.indexOf('@') < 0 || (match.terms.length === 0 && match.prefixes.length === 0)) return false
  for (const term of mentionTerms(text)) {
    if (match.terms.includes(term)) return true
    for (const prefix of match.prefixes) if (leads(prefix, term)) return true
  }
  return false
}

/** Whether `text` mentions the caller, as `--mentions me` matches. */
export const mentionsMe = (text: string, me: { id: string; handle: string }): boolean => mentionsIn(text, { terms: meTerms(me), prefixes: [] })

/**
 * Rewrites each mention in prose with `replace`, which also gets the mention as
 * written; one it returns null for stays as written.
 * Code is left alone, as in `extractMentions`.
 */
export function replaceMentions(text: string, replace: (token: MentionToken, written: string) => string | null): string {
  if (text.indexOf('@') < 0) return text
  const prose = proseOnly(text)
  const found: { index: number; length: number; token: MentionToken }[] = []
  if (prose.indexOf('@[') >= 0)
    for (const match of prose.matchAll(EXACT))
      if (match[2]) found.push({ index: match.index, length: match[0].length, token: { kind: 'actor', actor: match[1]! } })
  const cleaned = withoutExact(prose)
  if (cleaned.indexOf('@') >= 0)
    for (const match of cleaned.matchAll(MENTION))
      found.push({ index: match.index, length: match[0].length, token: { kind: 'handle', handle: match[1]!.toLowerCase() } })
  if (found.length === 0) return text
  if (found.length > 1) found.sort((a, b) => a.index - b.index)
  let out = ''
  let at = 0
  for (const { index, length, token } of found) {
    const written = text.slice(index, index + length)
    out += text.slice(at, index) + (replace(token, written) ?? written)
    at = index + length
  }
  return out + text.slice(at)
}

/** An actor as a write's answer names them. */
export type MentionedActor = { id: string; handle: string; name: string }

/**
 * What became of an `@handle` a write typed. With `actor`, it named that one actor and the text now
 * has `@[actor-id]` in its place. With `actor: null`, it's still in the text as typed, a mention of
 * no one: `candidates` is who it could have meant, the several who have that handle, or for a handle
 * with no `/`, whoever has it under a name (`support/malte` for `@malte`).
 */
export type Mentioned = { written: string; actor: MentionedActor | null; candidates: MentionedActor[] }

/**
 * The name a handle holds after its owner's `/`, for one with a single `/`: `claude` of
 * `julian/claude`, whom a bare `@claude` could mean. Null for a handle with no owner, and for one
 * with more under it than a name.
 */
export function nameUnderOwner(handle: string): string | null {
  const slash = handle.indexOf('/')
  const name = handle.slice(slash + 1)
  return slash === -1 || name === '' || name.includes('/') ? null : name
}

/** An actor ID as `@[…]` can hold it: no space and no `]`. */
const HOLDABLE = /^[^\]\s]+$/

/**
 * Settles the `@handle`s in a text among `actors`, whoever its writer can see: each becomes
 * `@[actor-id]` when exactly one of them has that handle, in full, and stays as typed otherwise.
 * Of several who have it, `prefer` may pick one: board passes the one who wrote in the thread. A
 * handle no one has in full names no one, even when someone has it under a name: `@malte` isn't
 * `support/malte`, whom a project could import to take the name, so they're only a candidate.
 * `@[…]` is exact already, and is left alone.
 */
/**
 * Who goes by each handle, built once per settle so each typed handle is a lookup, not a scan of
 * every actor. `full` holds actors by their whole lowercased handle; `under` holds those with a
 * `/` under the name after their first `/`, for a bare `@name` to find as a candidate.
 */
function actorIndex(actors: readonly MentionedActor[]): { full: Map<string, MentionedActor[]>; under: Map<string, MentionedActor[]> } {
  const full = new Map<string, MentionedActor[]>()
  const under = new Map<string, MentionedActor[]>()
  for (const actor of actors) {
    if (!HOLDABLE.test(actor.id)) continue
    const handle = actor.handle.toLowerCase()
    const list = full.get(handle)
    if (list) list.push(actor)
    else full.set(handle, [actor])
    const slash = handle.indexOf('/')
    const name = slash === -1 ? '' : handle.slice(slash + 1)
    if (slash !== -1 && name !== '' && !name.includes('/')) {
      const named = under.get(name)
      if (named) named.push(actor)
      else under.set(name, [actor])
    }
  }
  return { full, under }
}

export function settleMentions(
  text: string,
  actors: readonly MentionedActor[],
  prefer: (candidates: readonly MentionedActor[]) => MentionedActor | null = () => null,
): { text: string; mentions: Mentioned[] } {
  const found = new Map<string, Mentioned>()
  let index: ReturnType<typeof actorIndex> | null = null
  const settled = replaceMentions(text, (token, written) => {
    if (token.kind !== 'handle') return null
    let mention = found.get(token.handle)
    if (!mention) {
      const byHandle = index ?? (index = actorIndex(actors))
      const full = byHandle.full.get(token.handle) ?? []
      const actor = full.length === 1 ? full[0]! : full.length > 1 ? prefer(full) : null
      const under = full.length > 0 || token.handle.includes('/') ? full : (byHandle.under.get(token.handle) ?? [])
      mention = { written, actor, candidates: actor ? [] : under }
      found.set(token.handle, mention)
    }
    return mention.actor ? `@[${mention.actor.id}]` : null
  })
  return { text: settled, mentions: [...found.values()] }
}
