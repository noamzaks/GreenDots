export class Signal {
  private waiters = new Set<() => void>()

  notify() {
    for (const wake of this.waiters) wake()
    this.waiters.clear()
  }

  wait(ms: number, abort?: AbortSignal) {
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        abort?.removeEventListener("abort", done)
        this.waiters.delete(done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      abort?.addEventListener("abort", done)
      this.waiters.add(done)
    })
  }
}
