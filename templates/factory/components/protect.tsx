import type { ReactNode } from "react";
import { headline, type Setup } from "@/lib/setup";
import { Live } from "./live";
import { SiteHeader } from "./site-header";
import { Tasks } from "./stepper";

/** What the page says while anyone can open this deployment: how to close it, and nothing about the factory or its board. */
export function Protect({ result }: { result: Extract<Setup, { open: true }> }): ReactNode {
  const { title, lede } = headline(result);
  return (
    <div className="protect">
      <SiteHeader />
      <main className="launcher">
        <section className="hero">
          <h1>{title}</h1>
          <p className="lede">{lede}</p>
        </section>
        <section className="panel">
          <Tasks tasks={[result.task]} />
        </section>
        {/* It can get closed at any moment, somewhere else: the page asks again, and opens the board once it is. */}
        <Live polling />
      </main>
    </div>
  );
}
