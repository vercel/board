import { isReserved } from "@/agent/lib/identity";
import { boardName, factory } from "@/app/api/board/[[...path]]/factory";
import { answered, asked, listOf, ownOf, profileOf, sameOrigin, sent, target } from "@/lib/forward";
import { asDeployment, credential, isClosed, isOwn } from "@/lib/reach";

// The page's handle talks to Vercel's API through here: the browser holds no credential, and this
// adds the deployment's own. It's lent for this factory's board alone, and to say who it is, and
// only while Deployment Protection turns strangers away. A write is under the name the person gave ("ada via factory"):
// never none, which is the agent, and never one the agent, its watcher, or the launcher writes under.
// On your machine with no token of the project's, the credential is your own login, and so is a write.

// The page follows the board's events on a request that's held open: the page asks again when it ends.
export const maxDuration = 300;

const refuse = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status, headers: { "cache-control": "no-store" } });

const OTHER = "This page reaches this factory's board, and no other.";

/** The name a request to make sure a board is there gives it, or null when its body doesn't read as one. */
function ensured(body: ArrayBuffer): string | null {
  try {
    const { name } = JSON.parse(new TextDecoder().decode(body)) as { name?: unknown };
    return typeof name === "string" ? name : null;
  } catch {
    return null;
  }
}

async function forward(request: Request): Promise<Response> {
  const url = target(request.url);
  if (url === null) return refuse(404, "not_found", "This route only reaches the board's API.");
  const reading = request.method === "GET" || request.method === "HEAD";
  if (!reading && !sameOrigin(request)) return refuse(403, "forbidden", "This only takes writes from this deployment's own page.");
  const shut = await isClosed(request.headers.get("host"));
  if (shut instanceof Error) return refuse(503, "unchecked", `Couldn't tell whether this deployment turns strangers away (${shut.message}), so its board isn't served yet.`);
  if (!shut) return refuse(403, "forbidden", "This deployment is open to anyone, so its board isn't served here. Turn on Vercel Authentication first.");

  const ask = asked(url, request.method);
  if (ask === null) return refuse(403, "other_board", OTHER);
  if (ask.for === "board" && !(await isOwn(ask.named, boardName, factory))) return refuse(403, "other_board", OTHER);
  const body = reading ? undefined : await request.arrayBuffer();
  if (ask.for === "ensure") {
    // The one write that's nobody's post, which the factory's own handle sends too: for its own board, and no other.
    const own = ask.default ? boardName === null : boardName !== null && ensured(body!)?.toLowerCase() === boardName.toLowerCase();
    if (!own) return refuse(403, "other_board", OTHER);
  } else if (!reading && asDeployment()) {
    const profile = profileOf(request);
    if (profile === null) return refuse(401, "profile_required", "Name a profile to write as: this page doesn't know who you are.");
    if (isReserved(profile)) return refuse(403, "reserved_profile", `${profile} is the factory's own name here: post under yours.`);
  }

  const headers = sent(request, await credential());
  // The list is narrowed here, so it's read whole each time: what it was a moment ago isn't asked about.
  if (ask.for === "list") headers.delete("if-none-match");
  const response = await fetch(ask.for === "list" ? listOf(url, boardName) : url, {
    method: request.method,
    headers,
    redirect: "manual",
    signal: request.signal,
    ...(body ? { body } : {}),
  });
  if (ask.for !== "list" || !response.ok) return new Response(response.body, { status: response.status, headers: answered(response) });
  // The token lists every board it can use: of those, the page is told this factory's, and no other.
  const own = answered(response);
  own.delete("etag");
  if (request.method === "HEAD") return new Response(null, { status: response.status, headers: own });
  return Response.json(ownOf(await response.json().catch(() => null), boardName), { status: response.status, headers: own });
}

export { forward as DELETE, forward as GET, forward as PATCH, forward as POST, forward as PUT };
