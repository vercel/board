"use client";

import dynamic from "next/dynamic";
import type { ReactNode } from "react";

// The page reads the address bar and local storage, so it loads in the browser alone.
const InBrowser = dynamic(() => import("./in-browser"), { ssr: false });

/** The factory's page: its team's board, with the factory's home first. */
export const Workspace = (props: { team: string | null; name: string | null; shared: boolean }): ReactNode => <InBrowser {...props} />;
