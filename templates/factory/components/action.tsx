"use client";

import type { ReactNode } from "react";
import { createContext, useContext, useState, useTransition } from "react";

/** Checks the factory again, now: the home gives it, and a button asks for it once what it did is done. */
export const Recheck = createContext<() => void>(() => {});

/** Something the page does when asked: a POST to its own route, then a fresh check. */
export function Action({ label, path }: { label: string; path: string }): ReactNode {
  const recheck = useContext(Recheck);
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState(false);
  return (
    <button
      type="button"
      className="button"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const response = await fetch(path, { method: "POST" }).catch(() => null);
          setFailed(!response?.ok);
          recheck();
        })
      }
    >
      {pending ? "Starting" : failed ? "Try again" : label}
    </button>
  );
}
