// CLI startup: `--version` and help answer from the version and the commands as data, before the
// standalone `board` loads its CLI or board itself. They answer as the full CLI does, and only the
// rest falls through to it.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { local } from '../src/cli/local.ts'
import { mainWith } from '../src/cli/main.ts'
import { VERSION } from '../src/version.ts'

// Each case runs the CLI as a subprocess, as the other CLI tests do.
vi.setConfig({ testTimeout: 30_000 })

const CLI = join(import.meta.dirname, '../src/cli/bin.ts')
const DIST = join(import.meta.dirname, '../dist/cli.mjs')
const CLEAN = /^(CLAUDE|CODEX|GROK|PI_|AI_AGENT|BOARD|VERCEL|ACTIONS_ID_TOKEN)/

function cleanEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !CLEAN.test(key)))
}

function runCli(args: string[]): { code: number; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [CLI, ...args], { env: cleanEnv(), encoding: 'utf8' })
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr }
}

/** `mainWith` in this process, with the environment `runCli` gives a subprocess. */
async function runFull(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const saved = Object.entries(process.env).filter(([key]) => CLEAN.test(key))
  for (const [key] of saved) delete process.env[key]
  let stdout = ''
  let stderr = ''
  try {
    const code = await mainWith(args, { name: 'board', commands: local }, {
      write: (chunk) => void (stdout += String(chunk)),
      error: (chunk) => void (stderr += chunk),
      readFile: async () => null,
      writeFile: async () => {},
      stdin: async () => '',
    })
    return { code, stdout, stderr }
  } finally {
    for (const [key, value] of saved) process.env[key] = value
  }
}

describe('CLI startup', () => {
  it('answers --version and help exactly as the full CLI does, and leaves errors to it', async () => {
    const cases = [
      ['--version'],
      ['-v'],
      ['--version', '--json'],
      ['--json', '-v'],
      ['--help'],
      ['-h'],
      ['help'],
      [],
      ['--json'],
      ['--help', '--json'],
      ['read', '--help'],
      ['tasks', '--help'],
      ['tasks', 'create', '--help'],
      ['tasks', 'reply', '--help'],
      ['rm', '--help'],
      ['serve', '--help'],
      ['inspect', '--help'],
      ['help', 'read'],
      ['help', 'tasks', 'create'],
      ['read', 'extra', '--help'],
      ['help', 'read', 'extra'],
      ['--version', '--bogus'],
      ['--help', '--bogus'],
      ['bogus', '--help'],
      ['help', 'bogus'],
    ]
    for (const args of cases) expect({ args, ...runCli(args) }, JSON.stringify(args)).toEqual({ args, ...(await runFull(args)) })
    expect(runCli(['--version'])).toEqual({ code: 0, stdout: `${VERSION}\n`, stderr: '' })
    expect(JSON.parse(runCli(['--version', '--json']).stdout)).toEqual({ version: VERSION })
  })

  it('answers them without loading the CLI or board, from source and from dist', () => {
    const dir = mkdtempSync(join(tmpdir(), 'board-cli-startup-'))
    try {
      const preload = join(dir, 'block-heavy.mjs')
      // The modules the CLI and board pull in: answered without them, the fast path loaded none of them.
      writeFileSync(
        preload,
        `import { registerHooks } from 'node:module'\n` +
          `const heavy = ['zod', 'jose', '@vercel/oidc', 'node:http']\n` +
          `registerHooks({\n` +
          `  resolve(specifier, context, next) {\n` +
          `    if (heavy.some((name) => specifier === name || specifier.startsWith(name + '/')))\n` +
          `      throw new Error('loaded ' + specifier)\n` +
          `    return next(specifier, context)\n` +
          `  },\n` +
          `})\n`,
      )
      const fast = [['--version'], ['-v'], ['--version', '--json'], ['--help'], ['-h'], ['help'], [], ['--json'], ['read', '--help'], ['help', 'tasks', 'create'], ['serve', '--help']]
      for (const entry of [CLI, DIST]) {
        const run = (args: string[], blocked = false) => {
          const result = spawnSync(process.execPath, [...(blocked ? ['--import', preload] : []), entry, ...args], { env: cleanEnv(), encoding: 'utf8' })
          return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr }
        }
        for (const args of fast) expect({ entry, args, ...run(args, true) }, `${entry} ${args.join(' ')}`).toEqual({ entry, args, ...run(args) })
        // The block is real: a run that needs the CLI fails to load it.
        const full = run(['--bogus'], true)
        expect(full.code, `${entry} --bogus`).not.toBe(0)
        expect(full.stderr, `${entry} --bogus`).toContain('loaded zod')
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
