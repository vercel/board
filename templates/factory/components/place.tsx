"use client";

import type { ReactNode } from "react";
import { Link } from "@/page/nav";

/** A link to somewhere on the page itself, by its path there (`/c/<channel>`): it opens here, with nothing loaded again. */
export function Place({ to, children }: { to: string; children: ReactNode }): ReactNode {
  return <Link to={to}>{children}</Link>;
}
