import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { sqlite as a2Sqlite } from 'experimental-a2/store-sqlite'
import { sqliteDb } from './sqlite-db.ts'
import { sqlTables } from './sql.ts'
import type { BoardStore } from './types.ts'

/**
 * Keeps the file at `path` for its owner alone, creating it if it's missing. SQLite gives the
 * `-wal` and `-shm` files it creates the file's own mode; ones already there are set too.
 *
 * It follows no link: an account that can write the directory could leave one there to a file or
 * folder of whoever opens the board. So a link in the place of any of the three is an error, and
 * nothing is set.
 *
 * A file that's its owner's alone already stays unopened: closing a descriptor drops every lock
 * this process holds on the file, SQLite's among them when the board is open here already.
 */
function ownerOnly(path: string) {
  mkdirSync(dirname(resolve(/* turbopackIgnore: true */ path)), { recursive: true })
  // Windows has no modes to set, and no O_NOFOLLOW.
  if (process.platform === 'win32') return
  try {
    // `wx` opens only a file it creates, and fails on a link.
    closeSync(openSync(path, 'wx', 0o600))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  for (const file of [path, `${path}-wal`, `${path}-shm`]) {
    const found = lstatSync(file, { throwIfNoEntry: false })
    // Nothing to set: SQLite hasn't made it, it's another account's, or it's its owner's alone.
    if (!found || (found.isFile() && (found.uid !== process.getuid?.() || !(found.mode & 0o077)))) continue
    let fd: number
    try {
      // O_NONBLOCK, since opening a FIFO left there would wait for its other end.
      fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      // SQLite deleted it since.
      if (code === 'ENOENT') continue
      throw code === 'ELOOP' ? new Error(`${file} is a symbolic link`) : error
    }
    try {
      if (!fstatSync(fd).isFile()) throw new Error(`${file} isn't a file`)
      fchmodSync(fd, 0o600)
    } finally {
      closeSync(fd)
    }
  }
}

/**
 * A local board in one SQLite file, its log and board's tables side by side. It
 * creates its tables when it opens, and a serverless function, whose files are
 * read-only, can't open it. The file is its owner's alone to read and write.
 */
export function sqlite(options: { path: string }): BoardStore {
  const { path } = options
  ownerOnly(path)
  // A2's store first: it creates the file and switches it to WAL, which the second handle needs.
  const log = a2Sqlite({ path })
  let tables: ReturnType<typeof sqlTables>
  try {
    tables = sqlTables(sqliteDb(path))
  } catch (error) {
    // The log's handle is open already: a store that didn't open holds nothing.
    log.close()
    throw error
  }
  return {
    log,
    tables,
    async close() {
      await tables.close()
      log.close()
    },
  }
}
