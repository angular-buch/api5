import { BooksStore } from './books-store.ts';
import { BodyError, readBody, text } from './http.ts';
import { routes } from './routes.ts';
import type { Platform } from './routes.ts';

// INSECURE, demo only: a fixed, publicly documented token. It only toggles the visibility of the "secure" demo books.
const AUTH_TOKEN = '1234567890';

const METHODS = ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'];

// "/book" is an alias of "/books"
const patterns = routes.map(({ method, path, handler }) => ({
  method,
  handler,
  pattern: new RegExp(`^${path.replace(/^\/books/, '/books?').replace(/\{(\w+)\}/g, '(?<$1>[^/]+)')}$`, 'i')
}));

/** Answers /books, /book and /notifications. Unknown paths get a 404 that browsers can read, too (CORS). */
export async function handleRequest(request: Request, platform: Platform): Promise<Response> {
  let answer: Response;
  try {
    answer = request.method === 'OPTIONS' ? preflight(request) : await route(request, platform);
  } catch (err) {
    answer = toErrorResponse(err);
  }
  // HEAD gets the headers of GET
  const response = new Response(request.method === 'HEAD' ? null : answer.body, answer);
  response.headers.set('Access-Control-Allow-Origin', '*');
  return response;
}

function preflight(request: Request): Response {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Methods': METHODS.join(','),
      'Access-Control-Allow-Headers': request.headers.get('access-control-request-headers') ?? '',
      'Vary': 'Access-Control-Request-Headers'
    }
  });
}

async function route(request: Request, platform: Platform): Promise<Response> {
  const { pathname } = new URL(request.url);
  const path = pathname.replace(/\/$/, '');
  const method = request.method === 'HEAD' ? 'get' : request.method.toLowerCase();
  const body = await readBody(request);

  for (const { method: routeMethod, pattern, handler } of patterns) {
    const match = routeMethod === method ? pattern.exec(path) : null;
    if (match) {
      const authorized = request.headers.get('authorization') === `Bearer ${AUTH_TOKEN}`;
      const store = new BooksStore(platform.db, authorized);
      return handler({ platform, store, params: decodeParams(match.groups), headers: request.headers, body });
    }
  }
  return text(`Cannot ${request.method} ${pathname}`, 404);
}

class BadPathError extends Error {}

function decodeParams(groups: Record<string, string> = {}): Record<string, string> {
  try {
    return Object.fromEntries(Object.entries(groups).map(([name, value]) => [name, decodeURIComponent(value)]));
  } catch {
    throw new BadPathError();
  }
}

function toErrorResponse(err: unknown): Response {
  if (err instanceof BadPathError) {
    return text('Bad Request', 400);
  }
  if (err instanceof BodyError) {
    return text(err.message, 404);
  }
  console.error(err);
  return text('Internal Server Error', 500);
}
