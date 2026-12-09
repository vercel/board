import type { ReactNode } from "react";
import type { HomeView, Line } from "@/lib/home";
import { Action } from "./action";
import { Copy } from "./copy";
import { MirrorMark } from "./mirror";
import { Onboard } from "./onboard";

/** A command, or a line to send, on one line beside its copy button. */
export function Command({ text }: { text: string }): ReactNode {
  return (
    <div className="command">
      <pre>
        <code>{text}</code>
      </pre>
      <Copy text={text} />
    </div>
  );
}

/** A short list of numbers, a line each: what's counted, then the count. */
function Stats({ lines }: { lines: Line[] }): ReactNode {
  return (
    <dl className="stats">
      {lines.map(({ label, value }) => (
        <div key={label} className="stat">
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What the factory has been doing, once it runs: the week in its channels, its pull requests, and its repos. */
export function Overview({ running: { first, week, pulls, repos, onboard, waiting, install } }: { running: NonNullable<HomeView["running"]> }): ReactNode {
  return (
    <>
      {first ? (
        <section className="panel">
          <h2>First task</h2>
          <p className="note">{first.line}</p>
          {first.start ? <Action label="Start" path={first.start} /> : null}
        </section>
      ) : null}
      <section className="panel">
        <h2>This week</h2>
        <Stats lines={week} />
      </section>
      {pulls ? (
        <section className="panel">
          <h2>Pull requests</h2>
          <Stats lines={pulls} />
        </section>
      ) : null}
      <section className="panel">
        <h2>Repos</h2>
        <ul className="rows">
          {repos.map((repo) => (
            <li key={repo.repo}>
              {repo.repo}
              <span>{repo.shows}</span>
              <MirrorMark {...repo.mirror} />
            </li>
          ))}
        </ul>
        <Onboard {...onboard} />
        {install ? (
          <p className="note">
            {waiting}{" "}
            <a href={install} target="_blank" rel="noreferrer">
              Add the app to more repos
            </a>
          </p>
        ) : waiting ? (
          <p className="note">{waiting}</p>
        ) : null}
      </section>
    </>
  );
}
