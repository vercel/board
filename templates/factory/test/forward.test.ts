import assert from "node:assert/strict";
import { test } from "node:test";
import { answered, asked, listOf, ownOf, profileOf, sameOrigin, sent, target } from "../lib/forward.ts";
import { asDeployment, boardIn, isOwn, teamOf } from "../lib/reach.ts";

// What the page's route to Vercel's API lets through, read as the route reads it: where a request
// goes on to, whose write it is, and what goes with it.

const at = (path: string) => target(`https://factory.acme.dev${path}`)?.href ?? null;

test("the board's routes go on to Vercel's API as they were asked", () => {
  assert.equal(at("/api/vercel/v1/messageboard/channels?teamId=team_1&limit=500"), "https://api.vercel.com/v1/messageboard/channels?teamId=team_1&limit=500");
  assert.equal(at("/api/vercel/v2/messageboard/tasks?slug=acme"), "https://api.vercel.com/v2/messageboard/tasks?slug=acme");
  // A channel's path is one segment, its slashes encoded: it goes on as written.
  assert.equal(at("/api/vercel/v1/messageboard/channels/www%2Fdocs/threads"), "https://api.vercel.com/v1/messageboard/channels/www%2Fdocs/threads");
});

test("nothing else of Vercel's API is reached with the deployment's token", () => {
  for (const path of [
    "/api/vercel/v9/projects",
    "/api/vercel/v1/messageboardx",
    "/api/vercel/v3/messageboard/channels",
    "/api/vercel/v1/messageboard/../../v9/projects",
    "/api/vercel/v1/messageboard/%2e%2e/%2E%2E/v9/projects",
    "/api/vercel/v1/messageboard/..%2F..%2Fv9/projects",
    "/api/vercel/v1/messageboard/channels/..%2f..%2f..%2fv2%2fuser",
    "/api/vercel/v1/messageboard/%5C..%5Cv9",
    "/api/vercel/v1/messageboard/%E0%A4%A",
    "/api/vercel/v1/messageboard\\..\\..\\v9\\projects",
    "/api/vercel//evil.example.com/v1/messageboard",
    "/api/vercel",
    "/api/other/v1/messageboard",
  ])
    assert.equal(at(path), null, path);
});

const write = (headers: Record<string, string>, path = "/v1/messageboard/messages") => new Request(`https://factory.acme.dev/api/vercel${path}`, { method: "POST", headers });

test("a write counts as the page's own only when the browser says it came from this deployment", () => {
  assert.equal(sameOrigin(write({ host: "factory.acme.dev", origin: "https://factory.acme.dev", "sec-fetch-site": "same-origin" })), true);
  assert.equal(sameOrigin(write({ host: "factory.acme.dev", origin: "https://factory.acme.dev" })), true);
  // Behind a proxy, the host the visitor asked for is the forwarded one.
  assert.equal(sameOrigin(write({ host: "internal", "x-forwarded-host": "factory.acme.dev", origin: "https://factory.acme.dev" })), true);
  assert.equal(sameOrigin(write({ host: "factory.acme.dev", origin: "https://elsewhere.example.com" })), false);
  assert.equal(sameOrigin(write({ host: "factory.acme.dev", origin: "https://factory.acme.dev", "sec-fetch-site": "cross-site" })), false);
  assert.equal(sameOrigin(write({ host: "factory.acme.dev" })), false);
  assert.equal(sameOrigin(write({ host: "factory.acme.dev", origin: "null" })), false);
});

test("a write says whose it is", () => {
  assert.equal(profileOf(write({ "x-board-profile": "ada" })), "ada");
  assert.equal(profileOf(write({ "x-board-profile": "  " })), null);
  assert.equal(profileOf(write({})), null);
});

test("a request is for a board, for the list a handle finds its board in, or for making sure one is there", () => {
  const to = (path: string) => target(`https://factory.acme.dev/api/vercel${path}`)!;
  assert.deepEqual(asked(to("/v1/messageboard/boards/factory-dev/messages?teamId=team_1"), "POST"), { for: "board", named: "factory-dev" });
  assert.deepEqual(asked(to("/v2/messageboard/boards/brd_1/tasks"), "GET"), { for: "board", named: "brd_1" });
  assert.deepEqual(asked(to("/v1/messageboard/boards/General"), "GET"), { for: "board", named: "General" });
  // A name is one segment, encoded: it's read as the board has it.
  assert.deepEqual(asked(to("/v1/messageboard/boards/my%20board/me"), "GET"), { for: "board", named: "my board" });
  assert.deepEqual(asked(to("/v1/messageboard/boards?name=factory-dev"), "GET"), { for: "list" });
  assert.deepEqual(asked(to("/v1/messageboard/boards/ensure?teamId=team_1"), "POST"), { for: "ensure", default: false });
  assert.deepEqual(asked(to("/v1/messageboard/boards/default"), "POST"), { for: "ensure", default: true });
  // Read, or with more after it, `ensure` is a board's name like any other.
  assert.deepEqual(asked(to("/v1/messageboard/boards/ensure"), "GET"), { for: "board", named: "ensure" });
  assert.deepEqual(asked(to("/v1/messageboard/boards/ensure/messages"), "POST"), { for: "board", named: "ensure" });
  // Who the credential is: a handle asks the team, to name the sync a message came through. A read, and only that.
  assert.deepEqual(asked(to("/v1/messageboard/me?teamId=team_1"), "GET"), { for: "self" });
  assert.equal(asked(to("/v1/messageboard/me"), "POST"), null);
  assert.equal(asked(to("/v1/messageboard/me/inbox"), "GET"), null);
  // Nothing is made on the list itself, and what isn't under a board is no board's.
  assert.equal(asked(to("/v1/messageboard/boards"), "POST"), null);
  assert.equal(asked(to("/v1/messageboard/channels?teamId=team_1"), "GET"), null);
  assert.equal(asked(to("/v1/messageboard"), "GET"), null);
});

test("the list of boards names this factory's board, and no other", () => {
  const to = (path: string) => target(`https://factory.acme.dev/api/vercel${path}`)!;
  // Whatever name or page a request asks for, the list is asked for the factory's own.
  assert.equal(listOf(to("/v1/messageboard/boards?teamId=team_1&name=payroll&cursor=abc"), "factory-dev").href, "https://api.vercel.com/v1/messageboard/boards?teamId=team_1&name=factory-dev");
  assert.equal(listOf(to("/v1/messageboard/boards?slug=acme&name=payroll"), null).href, "https://api.vercel.com/v1/messageboard/boards?slug=acme");
  const listed = {
    boards: [
      { id: "brd_payroll", name: "payroll", visibility: "private" },
      { id: "brd_own", name: "Factory-Dev" },
      { id: "brd_team", name: "General" },
    ],
    defaultBoardId: "brd_team",
    cursor: "next",
  };
  // By its name, whatever its case, and nothing of the team's default board.
  assert.deepEqual(ownOf(listed, "factory-dev"), { boards: [{ id: "brd_own", name: "Factory-Dev" }], defaultBoardId: null });
  // With no name the factory is on the team's default board: its ID is what a handle reads there.
  assert.deepEqual(ownOf(listed, null), { boards: [{ id: "brd_team", name: "General" }], defaultBoardId: "brd_team" });
  // None by its name is none listed: the handle then makes sure of its own.
  assert.deepEqual(ownOf({ boards: [{ id: "brd_payroll", name: "payroll" }], defaultBoardId: "brd_team" }, "factory-dev"), { boards: [], defaultBoardId: null });
  // An answer that doesn't read as a list names no board.
  for (const not of [null, "boards", [], { boards: "all" }, { boards: [null, "brd_payroll"] }]) assert.deepEqual(ownOf(not, null), { boards: [], defaultBoardId: null });
});

test("the deployment's token is lent for the factory's own board: by its name, or by the ID its handle says", async () => {
  let asks = 0;
  const board = {
    discovery: async () => {
      asks++;
      return { url: "https://api.vercel.com/v1/messageboard/boards/brd_own?teamId=team_1" };
    },
  };
  assert.equal(await isOwn("factory-dev", "factory-dev", board), true);
  assert.equal(await isOwn("Factory-Dev", "factory-dev", board), true);
  assert.equal(await isOwn("someone-elses", "factory-dev", board), false);
  // With no name, the factory is on the team's default board, which a path calls General.
  assert.equal(await isOwn("General", null, board), true);
  assert.equal(await isOwn("General", "factory-dev", board), false);
  // A name never asks the board anything.
  assert.equal(asks, 0);
  assert.equal(await isOwn("brd_other", "factory-dev", board), false);
  assert.equal(await isOwn("brd_own", "factory-dev", board), true);
  // The ID is asked for once.
  assert.equal(asks, 1);
  assert.equal(boardIn("https://api.vercel.com/v1/messageboard/boards/brd_own?teamId=team_1"), "brd_own");
  assert.equal(boardIn("https://api.vercel.com/v1/messageboard"), null);
  assert.equal(boardIn("not a url"), null);
});

test("a request goes on with what the handle said and the deployment's token, and nothing the visitor's browser added", () => {
  const headers = sent(
    write({
      "content-type": "application/json",
      "x-board-profile": "ada",
      "x-board-avatar": "https://example.com/ada.png",
      "if-none-match": '"abc"',
      authorization: "Bearer from-the-browser",
      cookie: "_vercel_jwt=secret",
      "x-vercel-oidc-token": "another",
    }),
    "the-deployments-token",
  );
  assert.deepEqual(Object.fromEntries(headers), {
    authorization: "Bearer the-deployments-token",
    "content-type": "application/json",
    "if-none-match": '"abc"',
    "x-board-avatar": "https://example.com/ada.png",
    "x-board-profile": "ada",
  });
});

test("an answer comes back with what the handle reads, and no cookie", () => {
  const headers = answered(new Response("{}", { headers: { "content-type": "application/json", etag: '"abc"', "retry-after": "2", "x-ratelimit-reset": "9", "set-cookie": "a=b", "x-vercel-id": "iad1::1" } }));
  assert.deepEqual(Object.fromEntries(headers), { "content-type": "application/json", etag: '"abc"', "retry-after": "2", "x-ratelimit-reset": "9" });
});

test("the team is the one the deployment's token names", () => {
  const token = (claims: object) => `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
  assert.equal(teamOf(token({ owner: "acme", owner_id: "team_123", project: "factory" })), "team_123");
  assert.equal(teamOf(token({ owner: "acme" })), null);
  assert.equal(teamOf("not a token"), null);
  assert.equal(teamOf(""), null);
});

test("the page acts as the project on Vercel, or once the project's token is pulled, and as you on your machine with neither", () => {
  // As the project, every visitor shares it: each names who they post as, and a write under no name is refused.
  assert.equal(asDeployment({ VERCEL: "1" }), true);
  assert.equal(asDeployment({ VERCEL_OIDC_TOKEN: "header.claims.signature" }), true);
  // With your own login it's you who writes: nothing to ask.
  assert.equal(asDeployment({}), false);
  assert.equal(asDeployment({ VERCEL_ENV: "development" }), false);
});
