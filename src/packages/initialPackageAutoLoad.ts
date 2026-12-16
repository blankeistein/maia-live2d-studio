export interface InitialPackageAutoLoadQuery {
  packageRepos: readonly string[];
  accessoriesRepo: string | null;
}

export interface InitialPackageAutoLoadOptions {
  autoWear: boolean;
  autoSelectCharacter: boolean;
  signal: AbortSignal;
}

export type InitialPackageRepoLoader = (
  spec: string,
  opts: InitialPackageAutoLoadOptions
) => Promise<void | boolean>;

export interface InitialPackageAutoLoadSummary {
  hadError: boolean;
}

export interface InitialPackageAutoLoadController {
  /**
   * Runs the initial URL package auto-load sequence (`?pkg=` + legacy `?accessories=`) at most once
   * per completed lifecycle, and returns a cleanup callback.
   *
   * StrictMode-safe: if cleanup aborts an in-flight run before completion, a subsequent mount can
   * start and finish cleanly. Once completed (or while already running, including empty spec lists),
   * re-invocations are no-ops and `onComplete` is not called.
   */
  start: (
    loadRepo: InitialPackageRepoLoader,
    onComplete?: (summary: InitialPackageAutoLoadSummary) => void
  ) => () => void;
  hasCompleted: () => boolean;
}

/**
 * Resolves the ordered, deduplicated list of GitHub repo specs to auto-load on initial mount:
 * `?pkg=` specs first, followed by legacy `?accessories=` if not already present.
 */
export function resolveInitialPackageSpecs(query: InitialPackageAutoLoadQuery): string[] {
  const specs: string[] = [];
  for (const raw of query.packageRepos) {
    const trimmed = raw.trim();
    if (trimmed && !specs.includes(trimmed)) {
      specs.push(trimmed);
    }
  }
  const legacy = query.accessoriesRepo?.trim();
  if (legacy && !specs.includes(legacy)) {
    specs.push(legacy);
  }
  return specs;
}

/** Creates a StrictMode-safe, one-shot controller for initial URL package auto-loading. */
export function createInitialPackageAutoLoadController(
  specs: readonly string[]
): InitialPackageAutoLoadController {
  const orderedSpecs: string[] = [];
  for (const raw of specs) {
    const trimmed = raw.trim();
    if (trimmed && !orderedSpecs.includes(trimmed)) {
      orderedSpecs.push(trimmed);
    }
  }
  let status: 'idle' | 'running' | 'done' = orderedSpecs.length === 0 ? 'done' : 'idle';
  let activeRunId = 0;

  return {
    start(
      loadRepo: InitialPackageRepoLoader,
      onComplete?: (summary: InitialPackageAutoLoadSummary) => void
    ): () => void {
      if (status !== 'idle') {
        return () => {};
      }

      const runId = ++activeRunId;
      status = 'running';
      const controller = new AbortController();
      const { signal } = controller;

      void (async () => {
        let hadError = false;
        try {
          for (let i = 0; i < orderedSpecs.length; i++) {
            if (signal.aborted || runId !== activeRunId) return;
            try {
              const result = await loadRepo(orderedSpecs[i], {
                autoWear: true,
                autoSelectCharacter: i === 0,
                signal,
              });
              if (result === false) hadError = true;
            } catch {
              hadError = true;
              // Individual loader errors are surfaced by the caller; keep loading remaining specs.
            }
          }
        } finally {
          if (!signal.aborted && runId === activeRunId && status === 'running') {
            status = 'done';
            onComplete?.({ hadError });
          }
        }
      })();

      return () => {
        controller.abort();
        if (runId === activeRunId && status === 'running') {
          status = 'idle';
        }
      };
    },
    hasCompleted(): boolean {
      return status === 'done';
    },
  };
}
