import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { board } from '../src/server/index.ts'
import { http } from '../src/backend-http/index.ts'
import { conformance } from '../src/conformance/index.ts'
import { local } from '../src/backend-local/index.ts'
import { localFile } from '../src/server/local.ts'
import { bearer, BOARD_URL, localBoard, personToken } from './harness.ts'

const made: string[] = []
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true })
})
const scratch = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'board-local-'))
  made.push(dir)
  return dir
}

/** A handle on the board behind `fetch`, as `vb conformance` checks it, with `token`'s credentials. */
const over = (fetch: (request: Request) => Promise<Response>, token: () => Promise<string>) =>
  board({ backend: http(BOARD_URL, { fetch: bearer((input, init) => fetch(new Request(input, init)), token) }) }).as(null)

describe('local()', () => {
  it('passes the whole conformance kit, schedules, tasks, and files included', async () => {
    const team = localBoard()
    try {
      // With headers of its own, as a proxy holding the person's token sends them: x-board-can, a profile.
      const withHeaders = (headers: Record<string, string>) =>
        over((request) => {
          for (const [name, value] of Object.entries(headers)) request.headers.set(name, value)
          return team.fetch(request)
        }, () => personToken())
      const report = await conformance(over(team.fetch, () => personToken()), { withHeaders })
      // All but the grants checks a local board skips: a viewer's cap and an app, which it has neither of, a member under a lock, and grants across teams.
      expect(report.checks.filter((check) => check.status !== 'passed').map((check) => [check.status, check.name])).toEqual([
        ['skipped', 'caps a person by their team role, so a viewer reads but neither posts nor manages'],
        ['skipped', 'names an app by its slug or client ID, keeps it by client ID, and every app as a group'],
        ['skipped', 'lets a member grant on a pattern after a lock under it'],
        ['skipped', 'lets a project on another team in, in its environments'],
      ])
      expect([...new Set(report.checks.map((check) => check.group))]).toEqual(['core', 'paging', 'search', 'schedules', 'tasks', 'inbox', 'typing', 'grants', 'schemas', 'attachments', 'watchers', 'sync'])
    } finally {
      await team.close()
    }
  }, 30_000)

  it("keeps each name's board in its own file, its files beside it, and finds it again after a restart", async () => {
    const dir = await scratch()
    const open = (name?: string) => {
      const backend = local({ dir })
      return { backend, team: board({ backend, ...(name !== undefined ? { name } : {}) }) }
    }
    const first = open('security')
    const shot = await first.team.upload({ data: new TextEncoder().encode('pixels'), name: 'shot.txt' })
    const posted = await first.team.post('dev', { text: 'rotate the keys', attachments: [shot] })
    const general = open()
    await general.team.post('dev', 'on the default board')
    await Promise.all([first.backend.close(), general.backend.close()])
    // A board's files folder is there once it keeps a file.
    expect((await readdir(dir)).filter((name) => !/-(wal|shm)$/.test(name)).sort()).toEqual(['local.db', 'security', 'security.db'])

    // Another process, by the same name in another case: the same board, its file included.
    const again = open('SECURITY')
    expect((await again.team.channel('dev').messages()).messages.map((m) => m.text)).toEqual(['rotate the keys'])
    expect(await (await again.team.download(posted.attachments[0]!.id)).text()).toBe('pixels')
    await again.backend.close()
  })

  it.skipIf(process.platform === 'win32')("keeps a board's file, and what SQLite writes beside it, for its owner alone", async () => {
    const dir = await scratch()
    const modes = async () => Object.fromEntries(await Promise.all((await readdir(dir)).map(async (name) => [name, ((await stat(join(dir, name))).mode & 0o777).toString(8)])))
    const ownerOnly = { 'local.db': '600', 'local.db-shm': '600', 'local.db-wal': '600' }
    const first = local({ dir })
    await board({ backend: first }).post('dev', 'rotate the keys')
    expect(await modes()).toEqual(ownerOnly)

    // A board whose files anyone on the machine can read, opened again.
    for (const name of Object.keys(ownerOnly)) await chmod(join(dir, name), 0o644)
    const again = local({ dir })
    expect((await board({ backend: again }).channel('dev').messages()).messages.map((m) => m.text)).toEqual(['rotate the keys'])
    expect(await modes()).toEqual(ownerOnly)
    await Promise.all([first.close(), again.close()])
  })

  it.skipIf(process.platform === 'win32').each([
    ['local.db', 'file'],
    ['local.db-wal', 'folder'],
    ['local.db-shm', 'folder'],
  ])("opens no board through a link at %s, and leaves the %s it points to as it was", async (name, kind) => {
    const dir = await scratch()
    // What another account that can write the board's directory links to: something of whoever opens the board.
    const outside = await scratch()
    const target = kind === 'file' ? join(outside, 'notes') : outside
    if (kind === 'file') await writeFile(target, 'mine')
    await chmod(target, 0o755)
    await symlink(target, join(dir, name))

    const backend = local({ dir })
    const opened = await board({ backend }).post('dev', 'rotate the keys').then(() => 'opened', (error: { code?: string }) => error.code)
    expect(((await stat(target)).mode & 0o777).toString(8)).toBe('755')
    expect(opened).toBe('no_store')
    await backend.close()
  })

  it.skipIf(process.platform === 'win32')("keeps SQLite's hold on a board's file when the board opens again in the same process", async () => {
    const dir = await scratch()
    const first = local({ dir })
    const team = board({ backend: first })
    await team.post('dev', 'rotate the keys')
    const again = local({ dir })
    const reloaded = board({ backend: again })
    await reloaded.channel('dev').messages()

    // Another process asks for the file to itself, which SQLite refuses while this one holds its lock on it.
    const take = "const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]); db.exec('pragma locking_mode = exclusive'); try { db.exec('select count(*) from sqlite_master'); console.log('taken') } catch (error) { console.log(error.errcode === 5 ? 'busy' : error.message) }"
    expect(execFileSync(process.execPath, ['--no-warnings', '-e', take, join(dir, 'local.db')], { encoding: 'utf8' }).trim()).toBe('busy')
    await team.post('dev', 'and the certs')
    expect((await reloaded.channel('dev').messages()).messages.map((m) => m.text)).toEqual(['rotate the keys', 'and the certs'])
    await Promise.all([first.close(), again.close()])
  })

  it("names a file for any other name so that none is another's or the default board's", async () => {
    const dir = await scratch()
    for (const name of ['Security Team', 'local', 'con']) {
      const backend = local({ dir })
      await board({ backend, name }).post('dev', `on ${name}`)
      await backend.close()
    }
    const files = (await readdir(dir)).filter((name) => name.endsWith('.db')).sort()
    expect(files).toEqual([expect.stringMatching(/^con\.[0-9a-f]{32}\.db$/), expect.stringMatching(/^local\.[0-9a-f]{32}\.db$/), expect.stringMatching(/^security-team\.[0-9a-f]{32}\.db$/)])
  })

  it("keeps a name apart from a plain name that reads like the file another's would be", async () => {
    const dir = await scratch()
    // Before, Security Team's file was security-team-83f2a9a1.db, the plain name's file too. Its
    // file's name now, taken as a name, is no plain name either.
    const names = ['Security Team', 'security-team-83f2a9a1', localFile('Security Team')]
    for (const name of names) {
      const backend = local({ dir })
      await board({ backend, name }).post('dev', `only on ${name}`)
      await backend.close()
    }
    for (const name of names) {
      const backend = local({ dir })
      expect((await board({ backend, name }).channel('dev').messages()).messages.map((m) => m.text)).toEqual([`only on ${name}`])
      await backend.close()
    }
    expect((await readdir(dir)).filter((file) => file.endsWith('.db')).length).toBe(3)
  })

  it("stops its timers when it's closed, so nothing runs against the closed file", async () => {
    const dir = await scratch()
    const failed = vi.spyOn(console, 'error')
    try {
      const backend = local({ dir })
      const team = board({ backend })
      const root = (await team.post('dev', 'deploy')).id
      await team.schedule({ re: root }, { text: 'did it land?', in: '1s' })
      await backend.close()
      // Past its time: nothing ran against the closed file.
      await new Promise((resolve) => setTimeout(resolve, 1500))
      expect(failed.mock.calls.filter(([said]) => String(said).includes('a scheduled task failed'))).toEqual([])
    } finally {
      failed.mockRestore()
    }
  })

  it('sends a schedule after a restart, though the timer its creation armed went with the process', async () => {
    const dir = await scratch()
    const first = local({ dir })
    const before = board({ backend: first })
    const root = (await before.post('dev', 'deploy')).id
    await before.schedule({ re: root }, { text: 'did it land?', in: '1s' })
    await first.close()

    // Restarted twice, past its time: it sends once.
    for (let start = 0; start < 2; start++) {
      const again = local({ dir })
      const team = board({ backend: again })
      try {
        await vi.waitFor(
          async () => {
            expect((await team.thread(root)).replies.map((m) => m.text)).toEqual(['did it land?'])
            expect(await team.schedules()).toEqual([])
          },
          { timeout: 4000 },
        )
      } finally {
        await again.close()
      }
    }
  })

  it("keeps one board per name whatever its team: there's one team here", async () => {
    const dir = await scratch()
    const acme = local({ dir })
    await board({ backend: acme, team: 'acme', name: 'security' }).post('dev', 'from acme')
    await acme.close()
    const ours = local({ dir })
    expect((await board({ backend: ours, name: 'security' }).channel('dev').messages()).messages.map((m) => m.text)).toEqual(['from acme'])
    await ours.close()
    const other = local({ dir })
    expect((await board({ backend: other, team: 'acme' }).channel('dev').messages()).messages).toEqual([])
    await other.close()
    expect((await readdir(dir)).filter((name) => name.endsWith('.db')).sort()).toEqual(['local.db', 'security.db'])
  })

  it('keeps nothing on disk in memory, and nothing outlives the backend', async () => {
    const dir = await scratch()
    const cwd = process.cwd()
    process.chdir(dir)
    try {
      const team = board({ backend: local({ memory: true }) })
      await team.post('dev', 'only here')
      expect((await team.channel('dev').messages()).messages.map((m) => m.text)).toEqual(['only here'])
      expect((await board({ backend: local({ memory: true }) }).channel('dev').messages()).messages).toEqual([])
      expect(await readdir(dir)).toEqual([])
    } finally {
      process.chdir(cwd)
    }
  })

  it("says where it couldn't keep the board, on the first call", async () => {
    const dir = await scratch()
    // A file where its directory would be.
    await writeFile(join(dir, 'taken'), '')
    const team = board({ backend: local({ dir: join(dir, 'taken') }) })
    await expect(team.post('dev', 'hi')).rejects.toMatchObject({ status: 500, code: 'no_store', message: expect.stringContaining(`can't open the board at ${join(dir, 'taken', 'local.db')}`) })
  })
})
