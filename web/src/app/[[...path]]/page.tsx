"use client"

import dynamic from "next/dynamic"

const App = dynamic(() => import("@/views/App"), { ssr: false })

export default function Page() {
  return <App />
}
