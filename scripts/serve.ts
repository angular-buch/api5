import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import * as path from 'node:path';

import { onRequest } from '../functions/[[path]].ts';
import { build } from './build.ts';
import { createLocalDatabase } from './local-database.ts';

const DIST = path.join(import.meta.dirname, '..', 'dist');

const TYPES: Record<string, string> = {
  '.css': 'text/css', '.html': 'text/html; charset=utf-8', '.ico': 'image/x-icon', '.jpg': 'image/jpeg',
  '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain'
};

/** Serves the API like Cloudflare Pages does: _routes.json decides between the function and the static files. */
export async function createLocalServer(): Promise<Server> {
  const { exclude } = JSON.parse(await readFile(path.join(DIST, '_routes.json'), 'utf8')) as { exclude: string[] };
  const isStatic = (pathname: string) =>
    exclude.some(rule => rule.endsWith('*') ? pathname.startsWith(rule.slice(0, -1)) : pathname === rule);
  const env = { DB: createLocalDatabase() };
  const waitUntil = (work: Promise<unknown>) => { work.catch(console.error); };

  return createServer(async (req, res) => {
    try {
      const request = await toRequest(req);
      const url = new URL(request.url);
      const response = await (isStatic(url.pathname) ? serveFile(url) : onRequest({ request, env, waitUntil }));
      const content = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, { 'access-control-allow-origin': '*', ...Object.fromEntries(response.headers) });
      res.end(content);
    } catch (err) {
      // e.g. an invalid path or an aborted upload
      res.writeHead(400, { 'content-type': 'text/plain' }).end(String(err));
    }
  });
}

async function toRequest(req: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  return new Request(`http://localhost${req.url}`, {
    method: req.method,
    headers: Object.entries(req.headers).map(([name, value]) => [name, String(value)] as [string, string]),
    // a Request cannot carry a body with GET and HEAD
    body: chunks.length && req.method !== 'GET' && req.method !== 'HEAD' ? Buffer.concat(chunks) : undefined
  });
}

async function serveFile(url: URL): Promise<Response> {
  const name = url.pathname.endsWith('/') ? `${url.pathname}index.html` : url.pathname;
  try {
    // new URL() has already resolved "..", so the path stays inside of dist
    const content = await readFile(path.join(DIST, name));
    return new Response(content, { headers: { 'content-type': TYPES[path.extname(name)] ?? 'application/octet-stream' } });
  } catch {
    const notFound = await readFile(path.join(DIST, '404.html'));
    return new Response(notFound, { status: 404, headers: { 'content-type': TYPES['.html'] } });
  }
}

if (import.meta.main) {
  const { PORT = 3000 } = process.env;
  const port = Number(PORT);
  await build([`http://localhost:${port}`, 'https://api5.angular-buch.com']);
  (await createLocalServer()).listen(port, 'localhost', () => {
    console.log(`BookMonkey 5 API on http://localhost:${port}`);
  });
}
