/** How often the daemon is asked whether it is still there, and how long one question may take to be answered. */
export interface LivenessTimings {
  readonly intervalMs: number
  readonly timeoutMs: number
  /** Consecutive unanswered probes that count as a dead daemon. */
  readonly failures: number
}

/**
 * About 45 seconds of silence: three probes, each waiting five seconds, with ten seconds between them. A daemon that
 * answers nothing for that long is gone, while a command that answers nothing for ten minutes is a command.
 */
export const DEFAULT_LIVENESS: LivenessTimings = { intervalMs: 10_000, timeoutMs: 5_000, failures: 3 }

export interface Liveness {
  stop(): void
}

/**
 * Watches whether the other end still answers. What is being measured is liveness, never duration: a `sleep 600` is a
 * legitimate answer to "is anything happening", an unanswered probe is not. After `failures` probes go unanswered in a
 * row, `onDead` is called once and the watch stops.
 */
export const watchLiveness = (
  probe: () => Promise<unknown>,
  onDead: () => void,
  timings: LivenessTimings = DEFAULT_LIVENESS,
): Liveness => {
  let missed = 0
  let probing = false
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const schedule = (): void => {
    if (stopped) return
    timer = setTimeout(() => {
      void check()
    }, timings.intervalMs)
    // A watchdog must never be the reason a process stays alive.
    timer.unref?.()
  }

  const check = async (): Promise<void> => {
    if (stopped) return
    if (probing) {
      schedule()

      return
    }

    probing = true
    let deadline: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        probe(),
        new Promise((_resolve, reject) => {
          deadline = setTimeout(() => {
            reject(new Error('the probe was not answered'))
          }, timings.timeoutMs)
        }),
      ])
      missed = 0
    } catch {
      // A missed probe is the signal itself; there is nothing to do with its error but count it.
      missed += 1
      if (missed >= timings.failures) {
        stopped = true
        onDead()

        return
      }
    } finally {
      clearTimeout(deadline)
      probing = false
    }

    schedule()
  }

  schedule()

  return {
    stop: () => {
      stopped = true
      clearTimeout(timer)
    },
  }
}
