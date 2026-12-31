import type { Database } from '../src/database.ts';
import { handleRequest } from '../src/api.ts';

interface Context {
  request: Request;
  /** DB: the D1 database, bound in the settings of the Pages project */
  env: { DB: Database };
  /** lets work continue after the response */
  waitUntil(work: Promise<unknown>): void;
}

/** Answers every path except the static files, which are excluded in public/_routes.json. */
export const onRequest = ({ request, env, waitUntil }: Context) =>
  handleRequest(request, { db: env.DB, waitUntil: work => waitUntil(work) });
