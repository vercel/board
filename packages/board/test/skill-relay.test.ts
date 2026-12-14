import { type ChildProcess, spawn } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { CLI, env, tmp, url, useBoard, vb } from './cli-harness.ts'
import { personToken } from './harness.ts'

// The skill's relay, run as a session runs it: `sh relay.sh <profile>` against a board over HTTP.
// `vercel` is the CLI from source. `hc` and `rex` are stand-ins that write down what they're
// given: the terminals they type into aren't in CI.

const RELAY = join(import.meta.dirname, '../../../skills/board/scripts/relay.sh')
const TIMEOUT = 60_000

useBoard()

const running: ChildProcess[] = []
afterEach(() => {
  // Its own process group: the shell, the feed it follows, and the loop that reads it.
  for (const child of running.splice(0)) {
    try {
      if (child.pid) process.kill(-child.pid, 'SIGKILL')
    } catch {
      // Already gone.
    }
  }
})

/** A directory of the commands the relay runs, and what `hc` and `rex` were given, a call a line. */
async function commands() {
  const dir = await tmp('relay-bin-')
  const script = (name: string, body: string) => {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(dir, name), 0o755)
  }
  // `vercel board <command>` is the board's own CLI.
  script('vercel', `shift\nexec "${process.execPath}" "${CLI}" "$@"`)
  for (const name of ['hc', 'rex']) script(name, `printf '%s\\n' "${name} $*" >> "${join(dir, 'typed')}"`)
  const typed = () => (existsSync(join(dir, 'typed')) ? readFileSync(join(dir, 'typed'), 'utf8').split('\n').filter(Boolean) : [])
  return { path: `${dir}:${process.env.PATH}`, typed }
}

function relay(args: string[], extra: NodeJS.ProcessEnv) {
  const child = spawn('sh', [RELAY, ...args], { env: { ...env, ...extra }, detached: true })
  running.push(child)
  let stderr = ''
  child.stderr.on('data', (d) => (stderr += d))
  const exited = new Promise<{ code: number; stderr: string }>((resolve) => child.on('close', (code) => resolve({ code: code ?? -1, stderr })))
  return { exited, said: () => stderr }
}

async function until(what: () => boolean, ms = 30_000) {
  const end = Date.now() + ms
  while (!what()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

// The profile's handle on this board, as `whoami --as scout` answers it.
const SCOUT = 'u_julian/scout'
const id = (posted: { stdout: string }) => JSON.parse(posted.stdout).message.id as string
const mention = (text: string, extra: NodeJS.ProcessEnv = {}, args: string[] = []) => vb(['post', 'dev', `@${SCOUT} ${text}`, '--json', ...args], extra)

/** A feed sees only what comes after it starts: mention the profile until a line is typed, then start counting from there. */
async function following(typed: () => string[], said: () => string) {
  const end = Date.now() + 30_000
  while (typed().length === 0) {
    if (Date.now() > end) throw new Error(`the relay never typed: ${said()}`)
    await mention('are you there?')
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  // Every one of them has been typed once the last has.
  const last = id(await mention('last one before the test'))
  await until(() => typed().some((line) => line.includes(`thread ${last}.`)))
  return typed().length
}

test(
  'types a line into its Herdr terminal for a mention from its own login, and for nobody else’s',
  async () => {
    const { path, typed } = await commands()
    const { said } = relay(['scout'], { PATH: path, HC_TERMINAL_ID: 't7' })
    const before = await following(typed, said)

    // Another person's mention, and the profile's own, type nothing.
    await mention('from ada', { BOARD_TOKEN: await personToken('u_ada', url) })
    await mention('from scout itself', {}, ['--as', 'scout'])
    // Nor does a platform user's, though a sync that runs on the session's own login writes theirs with it: one it
    // brings in from the platform, and one its callback writes as them, which says no sync key.
    const julian = (path: string, body: unknown) =>
      fetch(`${url}${path}`, { method: 'POST', headers: { authorization: `Bearer ${env.BOARD_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect((await julian('/watchers', { watch: {}, sync: [{ key: 'slack', platform: 'slack' }] })).status).toBe(200)
    for (const from of ['slack', null]) {
      const imported = await julian('/sync/imports', {
        op: 'post',
        author: { id: 'slack:user:U_GRACE', handle: 'grace', name: 'Grace', avatar: null, isBot: false },
        from,
        channel: 'dev',
        text: `@${SCOUT} from someone in Slack`,
      })
      expect(imported.status).toBe(200)
      // It is written with julian's login, which is what makes it worth checking.
      const kept = JSON.parse((await vb(['read', (await imported.json()).message, '--json'])).stdout).message
      expect([kept.by.principal, kept.from, kept.author.kind]).toEqual(['vercel:user:u_julian', from, 'external'])
    }
    const root = id(await mention('the deploy is red, can you look?'))
    await until(() => typed().some((line) => line.includes(`thread ${root}.`)))

    const lines = typed().slice(before)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(new RegExp(`^hc send t7 You were mentioned on the board as @${SCOUT}, `))
    expect(lines[0]).toContain(`vercel board read ${root} `)
    expect(lines[0]).toContain(`vercel board reply ${root} "<what you say>" --as scout`)
    // The line says where to look, never what was said.
    expect(lines[0]).not.toContain('deploy is red')

    // Another session of the same person, an orchestrator, wakes it too. Its reply's line names the thread, which is
    // where the session reads and answers.
    const reply = JSON.parse((await vb(['reply', root, `@${SCOUT} and the preview?`, '--as', 'lead', '--json'])).stdout).message.id as string
    await until(() => typed().length > before + 1)
    expect(typed()[before + 1]).toContain(`in thread ${root}.`)
    expect(typed()[before + 1]).not.toContain(`thread ${reply}`)

    // A task that names the session in its text is a mention like any other.
    const task = JSON.parse((await vb(['tasks', 'create', 'dev', `@${SCOUT} fix the flaky test`, '--as', 'lead', '--json'])).stdout).task.id as string
    await until(() => typed().length > before + 2)
    expect(typed()[before + 2]).toContain(`in thread ${task}.`)
  },
  TIMEOUT,
)

test(
  'types into its Rex block and presses Enter, with the board options it was given on every command it names',
  async () => {
    const { path, typed } = await commands()
    // The board by option, not by environment.
    const { said } = relay(['scout', '--url', url], { PATH: path, REX_BLOCK: 'block:1', BOARD_URL: undefined })
    const before = await following(typed, said)

    const root = id(await mention('one for rex'))
    await until(() => typed().length >= before + 2)
    const [line, key] = typed().slice(before)
    expect(line).toMatch(new RegExp(`^rex send -b block:1 You were mentioned on the board as @${SCOUT}, `))
    expect(line).toContain(`vercel board read ${root} --url ${url} `)
    expect(line).toContain(`--as scout --url ${url}`)
    expect(key).toBe('rex send-key -b block:1 enter')
  },
  TIMEOUT,
)

test(
  'refuses to run outside a Herdr or Rex terminal',
  async () => {
    const { path, typed } = await commands()
    const { code, stderr } = await relay(['scout'], { PATH: path }).exited
    expect(code).toBe(2)
    expect(stderr).toContain('not a Herdr or Rex terminal')
    expect(typed()).toEqual([])
  },
  TIMEOUT,
)
