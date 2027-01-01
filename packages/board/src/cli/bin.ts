#!/usr/bin/env node
// The standalone `board` (and `vb`): board's CLI with the commands that run something on this machine.
// `--version` and help answer here, from the version and the commands as data, before loading the
// CLI or board itself: everything else falls through to `main`, which parses it and reports its errors.
import { VERSION } from '../version.ts'

const argv = process.argv.slice(2)
const answer = await fast(argv)
if (answer !== null) {
  process.stdout.write(answer)
  exit(0)
} else {
  // Loaded only now: the CLI, its commands, and board.
  const [{ main }, { local }] = await Promise.all([import('./main.ts'), import('./local.ts')])
  try {
    exit(await main(argv, { name: 'board', commands: local }))
  } catch (error) {
    process.stderr.write(`error: ${(error as Error).message}\n`)
    exit(1)
  }
}

/**
 * The answers that need no CLI and no board: `--version` (and `-v`), root help (no words, `help`,
 * `--help`, or `-h`), and a command's page (`help <command>`, or `<command> --help`), each with
 * `--json` where it applies. Only those exact forms: anything else, an unknown command or option
 * included, answers null so `main` handles it and reports its own errors.
 */
async function fast(args: string[]): Promise<string | null> {
  const version = (arg: string) => arg === '--version' || arg === '-v'
  if (args.some(version) && args.every((arg) => version(arg) || arg === '--json'))
    return args.includes('--json')
      ? `${JSON.stringify({ version: VERSION }, null, process.stdout.isTTY === true ? 2 : undefined)}\n`
      : `${VERSION}\n`
  const rest = args.filter((arg) => arg !== '--json')
  const word = (arg: string) => !arg.startsWith('-')
  const helpFlag = (arg: string | undefined) => arg === '--help' || arg === '-h'
  // Root help has no command words; a command's page names them after `help`, or before `--help`.
  let words: string[] | null = null
  if (rest.length === 0 || (rest.length === 1 && (helpFlag(rest[0]) || rest[0] === 'help'))) words = []
  else if (helpFlag(rest.at(-1)) && rest.slice(0, -1).every(word)) words = rest.slice(0, -1)
  else if (rest[0] === 'help' && rest.slice(1).every(word)) words = rest.slice(1)
  if (words === null) return null
  const [{ rootHelp, commandHelp, commandPath }, { commands, inspectSpec, serveSpec }] = await Promise.all([
    import('./help.ts'),
    import('./commands.ts'),
  ])
  if (words.length === 0) return `${rootHelp({ name: 'board', commands: [inspectSpec, serveSpec] }, VERSION)}\n`
  const path = commandPath(words, [...commands, inspectSpec, serveSpec])
  if (path === null) return null
  // A command with subcommands, given a word where one goes that names none: the CLI knows some
  // words that aren't subcommands (`tasks reply` is a reply on a task's thread) and reports them.
  const [command] = path
  if (command) {
    const subAt = command.argumentsBeforeSubcommand ? command.arguments.length + 1 : 1
    if (command.subcommands && !path[1] && words.length > subAt) return null
  }
  return `${commandHelp('board', path)}\n`
}

/**
 * Exits once stdout and stderr have flushed. On a pipe, writes can still be
 * queued when a command returns, and `process.exit` would drop them: a long
 * `read <id> --json` would reach a slow reader cut off.
 */
function exit(code: number) {
  let pending = 2
  const done = () => --pending === 0 && process.exit(code)
  process.stdout.write('', done)
  process.stderr.write('', done)
}
