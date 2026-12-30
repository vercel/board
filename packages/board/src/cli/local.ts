// The standalone `board` CLI's own commands, which run something on this machine: `inspect`, the
// board in your browser, and `serve`, a `local()` board. An app that embeds board's CLI leaves them
// out, so it never loads the inspector or a local board.
import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { projectDir } from '../client/node.ts'
import { createInspector } from '../inspect/server.ts'
import { inspectSpec, serveSpec } from './commands.ts'
import { allowedHosts, stopped } from './inspect.ts'
import type { Command, CommandContext } from './main.ts'

/** Keeps the local board's log (`.board/`) out of the project's Git. */
async function ignoreLog(root: string) {
  const path = join(root, '.gitignore')
  const ignore = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  if (!ignore.split(/\r?\n/).some((line) => /^\/?\.board\/?$/.test(line)))
    await appendFile(path, `${ignore && !ignore.endsWith('\n') ? '\n' : ''}.board/\n`)
}

const inspect: Command = {
  spec: inspectSpec,
  async run(args, context: CommandContext) {
    if (args.length > 0) throw context.usage('inspect takes no arguments: pass its port with --port.')
    // Loaded only now: the page comes with it.
    return (await import('./inspect.ts')).inspect(context)
  },
}

const serve: Command = {
  spec: serveSpec,
  async run(args, { flags, out, usage, portFlag, connection, openBrowser }: CommandContext) {
    if (args.length > 0) throw usage('serve takes no arguments: pass its port with --port, and its directory with --dir.')
    const port = portFlag()
    const hosts = allowedHosts({ flags, usage })
    const tailscale = allowedHosts({ flags, usage }, 'tailscale')
    // Another proxy to the same port could carry a caller's own Tailscale-User-Login, at Tailscale's host.
    if (tailscale.length > 0 && hosts.length > 0)
      throw usage("--tailscale takes Tailscale's word for who's calling, which another proxy in front could forge: it doesn't go with --allow-host.")
    const root = projectDir()
    const { serveLocal } = await import('./serve.ts')
    const local = await serveLocal({
      dir: flags.dir ?? join(root, '.board'),
      hosts,
      tailscale,
      ...(port !== undefined ? { port } : {}),
    })
    let inspector: { close(): void } | null = null
    try {
      if (!flags.dir) await ignoreLog(root)
      out(`serving a local board at ${local.url} as ${local.principal}, its log in ${local.dir}  (Ctrl-C to stop)`)
      out(`reach it with --url ${local.url}, or BOARD_URL=${local.url}`)
      // What to hand the people on it, and the one command that puts Tailscale in front.
      for (const host of new Set(tailscale.map((named) => new URL(`https://${named}`).host)))
        out(`on your tailnet, behind tailscale serve --bg ${local.port}: BOARD_URL=https://${host}/api/board`)
      if (!flags['no-inspect']) {
        // With this board's token, whatever BOARD_TOKEN says, and on the board's own server: one port to open, or to proxy.
        const { board } = connection(local.url, { token: local.token })
        const page = (await createInspector({ client: board.as(null), hosts: [...hosts, ...tailscale], visitor: local.visitor })).at(local.port)
        inspector = page
        local.page(page.handle)
        const at = new URL(local.url).origin
        out(`inspector at ${at}`)
        if (!flags['no-open']) openBrowser(at)
      }
      await stopped()
    } finally {
      inspector?.close()
      await local.close()
    }
    return 0
  },
}

/** The commands only the standalone `board` has, in the order its help lists them. */
export const local: Record<string, Command> = { inspect, serve }
