import "@fontsource-variable/exo-2"
import "@fontsource/jockey-one"
import "@mantine/core/styles.css"
import "./globals.css"
import { ColorSchemeScript, mantineHtmlProps } from "@mantine/core"
import type { Metadata } from "next"
import { Providers } from "@/components/Providers"

export const metadata: Metadata = {
  description: "Live pytest matrix viewer. Its JSON API is described at /api (also /llms.txt).",
  alternates: { types: { "text/plain": "/llms.txt" } },
}

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" {...mantineHtmlProps}>
      <head>
        <ColorSchemeScript defaultColorScheme="auto" />
        <link rel="help" href="/api" />
      </head>
      <body>
        <noscript>GreenDots needs JavaScript. Scripts and agents can use its JSON API, described at /api.</noscript>
        <Providers>{children}</Providers>
      </body>
    </html>
  )
}
