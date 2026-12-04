/**
 * The working root of an environment, for the paths the files panel copies.
 *
 * An environment's folder is where its container puts the work, and a file's path in the tree is relative to it, so a
 * path meant for a terminal has to be built from this folder rather than from the default one. The read is per
 * environment and silent: the panel keeps browsing while it is in flight, and a failed read answers `null` so the
 * caller can fall back to the default root instead of naming a place this install never chose.
 */

import { useEffect, useState } from 'react'

import { getEnvironment } from './environment-api.ts'

export function useEnvironmentFolder(environmentId: string): string | null {
  // The id travels with the folder: a different environment is a different root, and the previous answer must not be
  // read as this one's while its own read is in flight.
  const [loaded, setLoaded] = useState<{ readonly environmentId: string; readonly folder: string } | null>(null)

  useEffect(() => {
    let cancelled = false
    void getEnvironment(environmentId).then(
      (environment) => {
        if (!cancelled) setLoaded({ environmentId, folder: environment.folder })
      },
      () => {
        if (!cancelled) setLoaded(null)
      },
    )

    return () => {
      cancelled = true
    }
  }, [environmentId])

  return loaded?.environmentId === environmentId ? loaded.folder : null
}
