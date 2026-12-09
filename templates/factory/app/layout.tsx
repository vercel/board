import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { ABOUT } from "@/lib/setup";
// The board page's own look, as it ships, then the factory's over it.
import "@/page/style.css";
import "./globals.css";

// The page names its tab once it's open: this is what it says until then.
export const metadata: Metadata = { title: "factory", description: ABOUT };

export const viewport: Viewport = { colorScheme: "light dark" };

export default function RootLayout({ children }: { children: ReactNode }): ReactNode {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
