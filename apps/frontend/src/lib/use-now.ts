import { useEffect, useState } from 'react'

/**
 * The current time, re-rendered every `intervalMs` while `active`. Elapsed durations need a clock rather than a
 * snapshot: a tool that has been running for two minutes has to say so without another frame arriving to say it.
 */
export function useNow(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), intervalMs)

    return () => clearInterval(timer)
  }, [active, intervalMs])

  return now
}
