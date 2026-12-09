import { homeView } from "@/lib/home";
import { check } from "@/lib/launcher";

// The page's home, checked now: its setup steps, and once the factory runs, what it's been doing.
// The page asks again by itself while a step is left (components/home.tsx).

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const view = homeView(await check(request.headers.get("host") ?? new URL(request.url).host), new Date());
  // As on the page: nothing about the factory while anyone can ask.
  if (!view) return Response.json({ error: { code: "forbidden", message: "the setup checks are off until this deployment is protected" } }, { status: 403, headers: { "cache-control": "no-store" } });
  return Response.json(view, { headers: { "cache-control": "no-store" } });
}
