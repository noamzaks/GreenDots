"use client"

import { useEffect, useRef, useState } from "react"

export function useProgressive(total: number, step = 60) {
  const [count, setCount] = useState(step)
  const sentinel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = sentinel.current
    if (!element || count >= total) return
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && setCount(count + step), {
      rootMargin: "1000px",
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [count, total, step])
  return { count, sentinel }
}
