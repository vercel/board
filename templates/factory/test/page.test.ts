import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

// The factory's `page/` is the page of the board release it installs, copied
// (`node_modules/@vercel/board/inspector`), but for the files named here, which are the factory's
// own. Every other file stays the copy, so the page is changed in one place: board's package.
// A copy of this repo changes any of it freely.

/** The files the factory changes, and what for. */
const OWN: Record<string, string> = {
  "App.tsx": "the factory's home: a page of its own at `/`, and all there is when the board doesn't answer",
  "sidebar.tsx": "a mark before each view, names that start with a capital, a channel's `#` set apart, and your own name at the foot",
  "ui.tsx": "a view's name in its header starts with a capital",
  "inbox.tsx": "why an item is there starts with a capital",
  "mirror.tsx": "what a mirror says and what's pressed start with a capital",
  "activity.tsx": "the composer's placeholder starts with a capital",
  "channel.tsx": "the composer's placeholder starts with a capital",
  "thread.tsx": "the composer's placeholder starts with a capital",
  "jump.tsx": "what the jump box says starts with a capital",
  "places.ts": "the views' names in the jump box start with a capital",
};

const root = join(import.meta.dirname, "..");

async function filesIn(dir: string): Promise<Record<string, string>> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  return Object.fromEntries(await Promise.all(files.sort().map(async (file) => [file.slice(dir.length + 1), await readFile(file, "utf8")] as const)));
}

/** How many of `ours`'s lines the release's file doesn't have, and how many of its lines ours dropped. */
function changed(ours: string, theirs: string): number {
  const count = (lines: string[]) => lines.reduce((seen, line) => seen.set(line, (seen.get(line) ?? 0) + 1), new Map<string, number>());
  const [mine, release] = [count(ours.split("\n")), count(theirs.split("\n"))];
  const over = (a: Map<string, number>, b: Map<string, number>) => [...a].reduce((sum, [line, times]) => sum + Math.max(0, times - (b.get(line) ?? 0)), 0);
  return over(mine, release) + over(release, mine);
}

test("the page here is the installed release's, file for file, but for the files the factory names as its own", async () => {
  const [page, release] = await Promise.all([filesIn(join(root, "page")), filesIn(join(root, "node_modules/@vercel/board/inspector"))]);
  assert.deepEqual(Object.keys(page), Object.keys(release), "the same files as the release's page");
  const differ = Object.keys(page).filter((name) => page[name] !== release[name]);
  assert.deepEqual(differ, Object.keys(OWN).sort(), "the files that differ from the release's are the ones named in OWN, and each of those does");
});

test("each file of the factory's own is the release's with a few lines changed", async () => {
  const [page, release] = await Promise.all([filesIn(join(root, "page")), filesIn(join(root, "node_modules/@vercel/board/inspector"))]);
  // A file that drifts further is one to take from the release again, with the factory's lines put back.
  const most: Record<string, number> = { "App.tsx": 40, "sidebar.tsx": 40 };
  for (const name of Object.keys(OWN)) {
    const lines = changed(page[name]!, release[name]!);
    assert.ok(lines <= (most[name] ?? 12), `${name} changes ${lines} lines of the release's, for: ${OWN[name]}`);
  }
});

test("what the page imports is installed by name", async () => {
  const { dependencies } = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { dependencies: Record<string, string> };
  const imported = new Set<string>();
  for (const [name, source] of Object.entries(await filesIn(join(root, "page")))) {
    if (!/\.tsx?$/.test(name)) continue;
    for (const [, from] of source.matchAll(/from '([^'.][^']*)'/g)) imported.add(from!.startsWith("@") ? from!.split("/").slice(0, 2).join("/") : from!.split("/")[0]!);
  }
  for (const name of imported) assert.ok(name in dependencies, `${name} is imported by the page and missing from package.json`);
});
