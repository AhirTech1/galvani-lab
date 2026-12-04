import type { Metadata } from "next";
import type { ReactNode } from "react";
import { JetBrains_Mono, Newsreader } from "next/font/google";
import "./globals.css";

const newsreader = Newsreader({
  variable: "--font-newsreader",
  subsets: ["latin"],
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "GALVANI // Forensic Operating Table",
  description:
    "100% client-side forensic lab. Stitch HAR traces, server logs, and configs into a WASM SQLite autopsy — no data leaves the browser.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${newsreader.variable} ${jetbrainsMono.variable} h-full antialiased`}
    >
      <body className="min-h-full bg-parchment text-ink">{children}</body>
    </html>
  );
}