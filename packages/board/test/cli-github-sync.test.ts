import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createApp } from '../src/cli/embedded.ts'
import { fakeMessageboard } from './messageboard.ts'

// The person at the terminal: what they're asked, and what they answer. Only the terminal is faked; the CLI asks as it would.
const terminal = vi.hoisted(() => ({ asked: [] as string[], answers: [] as string[] }))
vi.mock('node:readline/promises', () => ({
  createInterface: () => ({
    question: async (question: string) => (terminal.asked.push(question), terminal.answers.shift() ?? ''),
    close: () => {},
  }),
}))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  terminal.asked = []
  terminal.answers = []
})

/** Whether stdin and stderr are a terminal, as a person's shell has them or a script's pipe doesn't. */
function atTerminal(tty: boolean) {
  for (const stream of [process.stdin, process.stderr]) {
    const was = Object.getOwnPropertyDescriptor(stream, 'isTTY')
    Object.defineProperty(stream, 'isTTY', { value: tty, configurable: true })
    onTestFinished(() => {
      if (was) Object.defineProperty(stream, 'isTTY', was)
      else delete (stream as { isTTY?: boolean }).isTTY
    })
  }
}

/** The embedded CLI on the fake Vercel API, as `user`, from a fresh home. */
async function cli(user = 'u_jb') {
  for (const key of Object.keys(process.env)) if (/^(CLAUDE|CODEX|GROK|PI_|AI_AGENT|BOARD|VERCEL|ACTIONS_ID_TOKEN)/.test(key)) vi.stubEnv(key, undefined)
  const home = await mkdtemp(join(tmpdir(), 'board-home-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('XDG_CONFIG_HOME', home)
  vi.stubEnv('VERCEL_AUTH_TOKEN', `user:${user}`)
  const api = fakeMessageboard({ slug: 'acme', githubSync: true })
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => api.fetch(input, init))
  const cwd = process.cwd()
  process.chdir(home)
  onTestFinished(async () => {
    process.chdir(cwd)
    await rm(home, { recursive: true, force: true })
  })
  const app = createApp({ appName: 'vercel board' })
  const run = async (...argv: string[]) => {
    let stdout = ''
    let stderr = ''
    const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => ((stdout += String(chunk)), true))
    const err = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => ((stderr += String(chunk)), true))
    try {
      return { code: await app.run([...argv, '--scope', 'acme']), stdout, stderr }
    } finally {
      out.mockRestore()
      err.mockRestore()
    }
  }
  const syncs = () => [...api.managedSyncs.values()]
  return { api, run, syncs }
}

it("refuses to sync a repo from a script until it's told who may see its pull requests", async () => {
  atTerminal(false)
  const { run, syncs } = await cli()
  expect((await run('channels', 'create', 'prs')).code).toBe(0)
  const refused = await run('sync', 'prs', 'github/vercel:acme/web')
  expect([refused.code, refused.stdout]).toEqual([2, ''])
  expect(refused.stderr).toContain("everyone who reads prs, now or later, will see acme/web's pull requests without GitHub access")
  expect(refused.stderr).toContain('vercel board sync prs github/vercel:acme/web --scope acme --confirm-audience')
  expect(JSON.parse((await run('sync', 'prs', 'github/vercel:acme/web', '--json')).stderr)).toMatchObject({ reason: 'audience_unconfirmed' })
  expect([syncs(), terminal.asked]).toEqual([[], []])
  // Told, it syncs: the API makes none without being told too.
  const made = await run('sync', 'prs', 'github/vercel:acme/web', '--confirm-audience')
  expect([made.code, made.stderr]).toEqual([0, ''])
  expect(syncs()).toMatchObject([{ source: 'github', github: { repo: 'acme/web' } }])
  expect((await run('sync', 'prs', 'jira/acme', '--confirm-audience')).code).toBe(2)
})

it('asks the person at the terminal, showing the grants that let people read the channel, and syncs nothing unless they say yes', async () => {
  atTerminal(true)
  const { run, syncs } = await cli()
  expect((await run('channels', 'create', 'prs')).code).toBe(0)
  expect((await run('grants', 'create', '--everyone', '--can', 'ops/=none')).code).toBe(0)
  // Enter alone is no.
  terminal.answers.push('')
  const declined = await run('sync', 'prs', 'github/vercel:acme/web')
  expect([declined.code, declined.stdout]).toEqual([1, 'not synced\n'])
  expect(terminal.asked).toEqual(["share acme/web's pull requests with them? [y/N] "])
  // The board's first three grants reach prs, and the one closing ops/ doesn't.
  expect(declined.stderr).toBe(
    [
      'prs  read by whoever these grants let in',
      '  g1  --all-users                                                  everything your role allows',
      '  g2  --all-projects --environment production,preview,development  read post react label sync',
      '  g3  --all-apps                                                   read post react label',
      '  vercel board grants explain prs --user <email> says what one person gets',
      '',
      "everyone who reads prs, now or later, will see acme/web's",
      'pull request titles, reviews, and comments without GitHub access.',
      '',
      '',
    ].join('\n'),
  )
  expect(syncs()).toEqual([])
  terminal.answers.push('y')
  const made = await run('sync', 'prs', 'github/vercel:acme/web')
  expect(made.code).toBe(0)
  expect(made.stdout).toMatch(/^syn_\w+  prs  github\/vercel:acme\/web  pending/)
  expect(syncs()).toMatchObject([{ source: 'github', github: { repo: 'acme/web' } }])
})

it("tells someone who can't list grants what the board does by default, and what to do without write on the repo", async () => {
  atTerminal(true)
  const { run, syncs } = await cli()
  expect((await run('channels', 'create', 'prs')).code).toBe(0)
  // The team's people read and post, and manage nothing: so ada lists no grants. Her linked GitHub login only reads acme/web.
  expect((await run('grants', 'update', 'g1', '--can', '*=read,post,react,label')).code).toBe(0)
  vi.stubEnv('VERCEL_AUTH_TOKEN', 'user:u_ada')
  terminal.answers.push('yes')
  const refused = await run('sync', 'prs', 'github/vercel:acme/web')
  expect(refused.stderr).toContain("prs  readers not shown: you can't list this board's grants\n  unless grants say otherwise, the team's people and projects read every channel\n")
  expect([refused.code, refused.stdout]).toEqual([1, ''])
  expect(refused.stderr).toContain(
    "error: Can't sync prs with github/vercel:acme/web. Syncing a repo takes write or admin on it on GitHub, through the GitHub login linked to your Vercel account.",
  )
  expect(refused.stderr).toContain('Link your GitHub login under Authentication in your Vercel account settings')
  expect(syncs()).toEqual([])
})

it('says what to do when the person has no GitHub login linked', async () => {
  atTerminal(false)
  const { run } = await cli('u_bob')
  expect((await run('channels', 'create', 'prs')).code).toBe(0)
  const refused = await run('sync', 'prs', 'github/vercel:acme/web', '--confirm-audience', '--json')
  expect(refused.code).toBe(1)
  const failure = JSON.parse(refused.stderr)
  expect(failure).toMatchObject({ reason: 'github_access_required' })
  expect(failure.hint).toContain('Link your GitHub login under Authentication in your Vercel account settings')
  expect(failure.hint).toContain('Or ask someone with write on acme/web to run it')
})

it("shows a grant's control characters in the prompt as text, never as the terminal's own", async () => {
  atTerminal(true)
  const { run } = await cli()
  await run('channels', 'create', 'prs')
  expect((await run('grants', 'create', '--github', 'acme/web', '--git-branch', 'main\u001b[2J\u001b]52;c;eA==\u0007', '--can', 'prs=read')).code).toBe(0)
  terminal.answers = ['n']
  const asked = await run('sync', 'prs', 'github/vercel:acme/web')
  expect(asked.stderr).toContain('--git-branch main')
  expect([...asked.stderr, ...terminal.asked.join('')].filter((char) => /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(char))).toEqual([])
})
