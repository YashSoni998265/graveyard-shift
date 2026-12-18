// Traces to Future AGI (docs/design.md, "How it must use Omega" 8): when .env has both FI_API_KEY and FI_SECRET_KEY,
// every Omega run of the night (the workflow, the Scout, the Prover agent) sends its trace to Future AGI under the
// project FI_PROJECT_NAME (graveyard-shift unless .env names another). The keys stay out of process.env: the sink is
// built from them here and handed to each Omega app, so no child process can see them.
import { type TraceSink, createFutureAgiTraceSinkFromEnv } from '@future-agi/omega-core';
import type { Secrets } from './env.ts';

export const FI_PROJECT_NAME = 'graveyard-shift';

/** What the night passes to every Omega app it builds. */
export interface Tracing {
  /** True when traces go to Future AGI. */
  readonly on: boolean;
  readonly project?: string;
  /** Spread into `createOmega` / `runAgent` options: `{ trace }` when on, nothing otherwise. */
  readonly options: { readonly trace?: TraceSink };
  /** Sends what is still buffered; call once the night's last run ended. Never throws. */
  flush(): Promise<void>;
}

export const NO_TRACING: Tracing = { on: false, options: {}, flush: () => Promise.resolve() };

/** Future AGI tracing from .env's keys, or NO_TRACING when either key is missing. */
export function futureAgiTracing(secrets: Secrets, create: typeof createFutureAgiTraceSinkFromEnv = createFutureAgiTraceSinkFromEnv): Tracing {
  const apiKey = secrets.get('FI_API_KEY');
  const secretKey = secrets.get('FI_SECRET_KEY');
  if (apiKey === undefined || secretKey === undefined) return NO_TRACING;
  const project = secrets.get('FI_PROJECT_NAME') ?? FI_PROJECT_NAME;
  const baseUrl = secrets.get('FI_BASE_URL');
  const sink = create({ FI_API_KEY: apiKey, FI_SECRET_KEY: secretKey, FI_PROJECT_NAME: project, ...(baseUrl === undefined ? {} : { FI_BASE_URL: baseUrl }) });
  if (sink === undefined) return NO_TRACING;
  return {
    on: true,
    project,
    options: { trace: sink },
    flush: async () => {
      try {
        await sink.flush();
      } catch {
        // Tracing never stops the night.
      }
    },
  };
}
