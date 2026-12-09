"use client";

import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { HomeView } from "@/lib/home";
import type { HomeProps } from "@/page/App";
import { Header } from "@/page/ui";
import { Recheck } from "./action";
import { Copy } from "./copy";
import { Command, Overview } from "./overview";
import { Stepper } from "./stepper";

/** Where the home is asked for: one check of the deployment, in the words the page draws. */
const HOME_PATH = "/api/launcher/home";

/** How often the home checks while it's in view and a step is left. A check takes about a second. */
const EVERY = 5_000;

/**
 * The factory's home, first in the board's sidebar: its setup, step by step, until it runs, and
 * from then on what it's been doing, with the setup folded under it. It keeps itself current with
 * nothing to press: again whenever the tab or the window comes back, and every few seconds while
 * a step is left, which can get done at any moment, somewhere else. Never two checks at once.
 */
export function Home({ lead, failed }: HomeProps): ReactNode {
  const [view, setView] = useState<HomeView | null>(null);
  const [missed, setMissed] = useState(false);
  const busy = useRef(false);
  const last = useRef(0);

  const check = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    last.current = Date.now();
    try {
      const response = await fetch(HOME_PATH, { cache: "no-store" });
      // Anyone can open this deployment now: the page loads again, and says how to close it.
      if (response.status === 403) return location.reload();
      if (!response.ok) throw new Error(`${response.status}`);
      setView((await response.json()) as HomeView);
      setMissed(false);
    } catch {
      setMissed(true);
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => void check(), [check]);

  const polling = view === null || view.running === null;
  useEffect(() => {
    // Coming back fires both events at once: one check, not two.
    const again = () => {
      if (document.visibilityState === "visible" && Date.now() - last.current >= 1_000) void check();
    };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    const timer = polling ? setInterval(again, EVERY) : undefined;
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
      clearInterval(timer);
    };
  }, [check, polling]);

  return (
    <Recheck value={check}>
      <Header title="home" lead={lead} />
      <div className="page">
        <div className="launcher">
          {failed ? <p className="note error-text">The board didn't answer: {failed}</p> : null}
          {view ? <Steps view={view} /> : <p className="note">{missed ? "Couldn't check the factory. Trying again." : "Checking the factory…"}</p>}
        </div>
      </div>
    </Recheck>
  );
}

/** One check, drawn: the steps while one is left, and once it runs, what it's been doing with the steps folded under it. */
function Steps({ view }: { view: HomeView }): ReactNode {
  const { running } = view;
  const terminal =
    view.inspect || running ? (
      <section className="panel">
        <h2>From your terminal</h2>
        {view.inspect ? (
          <>
            <p className="note">This board, as you:</p>
            <Command text={view.inspect} />
          </>
        ) : null}
        {running ? (
          <p className="note">
            Want to join with a local coding agent? <Copy text={running.join} label="Copy this prompt" quiet />
          </p>
        ) : null}
      </section>
    ) : null;

  return (
    <>
      <section className="hero">
        <h1>{view.title}</h1>
        <p className="lede">{view.lede}</p>
        {view.prompt ? (
          <div className="hero-links">
            <Copy text={view.prompt} label="Copy prompt" />
            <span className="progress">
              {view.done} of {view.of} done
            </span>
          </div>
        ) : null}
      </section>
      {running ? (
        <>
          <Overview running={running} />
          {terminal}
          <details className="panel setup">
            <summary>
              Setup
              <span>
                {view.done} of {view.of} done
              </span>
            </summary>
            <Stepper steps={view.steps} />
          </details>
        </>
      ) : (
        <>
          <Stepper steps={view.steps} />
          {terminal}
        </>
      )}
    </>
  );
}
