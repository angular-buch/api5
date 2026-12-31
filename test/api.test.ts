import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { request } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { build } from '../scripts/build.ts';
import { createLocalDatabase } from '../scripts/local-database.ts';
import { createLocalServer } from '../scripts/serve.ts';
import { BooksStore, MAX_BOOK_BYTES, MAX_BOOKS } from '../src/books-store.ts';
import { BookFactory } from '../src/model/book-factory.ts';
import { currentWeek } from '../src/week.ts';
import { isPushServiceEndpoint, MAX_SUBSCRIPTIONS, originOf } from '../src/notifications.ts';
import vapidKeys from '../src/vapid-keys.ts';
import { decodeBase64Url, encodeBase64Url, encrypt } from '../src/web-push.ts';

let server: Server;
let base: string;

// The push services are never contacted: their requests end up in this list.
const pushes: { url: string; headers: Headers }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('http://localhost:')) {
    return realFetch(input, init);
  }
  pushes.push({ url, headers: new Headers(init?.headers) });
  return url.endsWith('/gone') ? new Response('gone', { status: 410 }) : new Response(null, { status: 201 });
};

before(async () => {
  await build();
  server = (await createLocalServer()).listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

after(() => server.close());

const AUTH = { authorization: 'Bearer 1234567890' };
const json = (method: string, path: string, body: unknown, headers = {}) =>
  fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('lists public books, secure books only with the token', async () => {
  const books: { isbn: string; title: string }[] = await (await fetch(`${base}/books`)).json();
  assert.equal(books[0].isbn, '9783864909467');
  assert.ok(books.every(b => !b.title.startsWith('[SECURE]')));

  const all = await (await fetch(`${base}/books`, { headers: AUTH })).json();
  assert.ok(all[0].title.startsWith('[SECURE] '));
  assert.ok(all.length > books.length);
});

test('creates, updates and deletes a book', async () => {
  const created = await json('POST', '/books', { isbn: '978-1-11111-111-1', title: 'Test' });
  assert.equal(created.status, 201);
  assert.equal((await created.json()).isbn, '9781111111111');
  assert.equal((await json('POST', '/books', { isbn: '9781111111111', title: 'Test' })).status, 409);

  const updated = await json('PUT', '/books/9781111111111', { isbn: '9781111111111', title: 'Neu' });
  assert.equal((await updated.json()).title, 'Neu');

  assert.deepEqual(await (await fetch(`${base}/books/9781111111111`, { method: 'DELETE' })).json(), { success: true });
  assert.equal((await fetch(`${base}/books/9781111111111`)).status, 404);
});

test('searches case insensitive', async () => {
  const books = await (await fetch(`${base}/books/search/ANGULAR`)).json();
  assert.ok(books.length > 0);
});

test('rejects malformed notification subscriptions', async () => {
  assert.equal((await json('POST', '/notifications', { endpoint: 'x' })).status, 422);
});

test('accepts only browser push services as notification endpoints', async () => {
  const keys = { auth: 'a', p256dh: 'b' };
  for (const endpoint of ['http://fcm.googleapis.com/fcm/send/x', 'https://example.org/push', 'https://169.254.169.254/', 'https://fcm.googleapis.com.evil.org/x']) {
    assert.equal((await json('POST', '/notifications', { endpoint, keys })).status, 400, endpoint);
  }
});

test('push service endpoints', () => {
  assert.ok(isPushServiceEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
  assert.ok(isPushServiceEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc'));
  assert.ok(isPushServiceEndpoint('https://web.push.apple.com/abc'));
  assert.ok(isPushServiceEndpoint('https://db5p.notify.windows.com/w/?token=abc'));
  assert.ok(!isPushServiceEndpoint('https://evilpush.apple.com.example.org/'));
  assert.ok(!isPushServiceEndpoint('not a url'));
});

test('encrypts push messages like the example of RFC 8291', async () => {
  const x = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
  const point = decodeBase64Url(x);
  const jwk = { kty: 'EC', crv: 'P-256', x: encodeBase64Url(point.slice(1, 33)), y: encodeBase64Url(point.slice(33)) };
  const algorithm = { name: 'ECDH', namedCurve: 'P-256' };
  const serverKeys = {
    publicKey: await crypto.subtle.importKey('jwk', jwk, algorithm, true, []),
    privateKey: await crypto.subtle.importKey('jwk', { ...jwk, d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' }, algorithm, false, ['deriveBits'])
  };
  const keys = {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg'
  };
  const message = new TextEncoder().encode('When I grow up, I want to be a watermelon');
  assert.equal(encodeBase64Url(await encrypt({ keys }, message, serverKeys, decodeBase64Url('DGv6ra1nlYgDCS1FRnbzlw'))),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('notifies subscribers of new books and forgets those that are gone', async () => {
  const pushed = async (count: number) => {
    for (let i = 0; i < 200 && pushes.length < count; i++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    await new Promise(resolve => setTimeout(resolve, 30));
    return pushes.splice(0).map(push => push.url.split('/').pop()).toSorted();
  };
  const keys = {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg'
  };
  const subscribe = async (name: string) =>
    assert.equal((await json('POST', '/notifications', { endpoint: `https://fcm.googleapis.com/${name}`, keys })).status, 200);

  await subscribe('here');
  const [{ headers }] = await (async () => { while (!pushes.length) { await new Promise(r => setTimeout(r, 5)); } return pushes.splice(0); })();
  assert.equal(headers.get('content-encoding'), 'aes128gcm');
  const [, jwt, key] = /^vapid t=(.+), k=(.+)$/.exec(headers.get('authorization') ?? '') ?? [];
  assert.equal(key, vapidKeys.publicKey);
  const [header, payload, signature] = jwt.split('.');
  const publicKey = await crypto.subtle.importKey('raw', decodeBase64Url(key), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, decodeBase64Url(signature), new TextEncoder().encode(`${header}.${payload}`)));
  assert.equal(JSON.parse(new TextDecoder().decode(decodeBase64Url(payload))).aud, 'https://fcm.googleapis.com');

  await subscribe('here');
  await subscribe('gone');
  assert.deepEqual(await pushed(2), ['gone', 'here']);

  await json('POST', '/books', { isbn: '81', title: 'x' });
  assert.deepEqual(await pushed(2), ['gone', 'here']);
  await json('POST', '/books', { isbn: '82', title: 'x' });
  assert.deepEqual(await pushed(1), ['here']);

  for (let i = 0; i < MAX_SUBSCRIPTIONS; i++) {
    await subscribe(`many-${i}`);
  }
  await pushed(MAX_SUBSCRIPTIONS);
  await json('POST', '/books', { isbn: '83', title: 'x' });
  const last = await pushed(MAX_SUBSCRIPTIONS);
  assert.equal(last.length, MAX_SUBSCRIPTIONS);
  assert.ok(!last.includes('here'));
  await fetch(`${base}/books`, { method: 'DELETE' });
});

test('refuses books that are too large', async () => {
  const description = 'x'.repeat(MAX_BOOK_BYTES);
  assert.equal((await json('POST', '/books', { isbn: '43', description })).status, 400);
  assert.equal((await json('POST', '/books', { isbn: '43' })).status, 201);
  assert.equal((await json('PUT', '/books/43', { isbn: '43', description })).status, 400);
  await fetch(`${base}/books/43`, { method: 'DELETE' });
  assert.ok(MAX_BOOKS * MAX_BOOK_BYTES < 2_000_000, 'the full list fits into one database row');
});

test('keeps every change of simultaneous requests', async () => {
  const isbns = Array.from({ length: 30 }, (_, i) => String(5_000_000 + i));
  const created = await Promise.all(isbns.map(isbn => json('POST', '/books', { isbn })));
  assert.ok(created.every(res => res.status === 201));
  const same = await Promise.all(Array.from({ length: 5 }, () => json('POST', '/books', { isbn: '6000000' })));
  assert.deepEqual(same.map(res => res.status).toSorted(), [201, 409, 409, 409, 409]);

  const books: { isbn: string }[] = await (await fetch(`${base}/books`)).json();
  assert.ok(isbns.every(isbn => books.some(book => book.isbn === isbn)));
  await fetch(`${base}/books`, { method: 'DELETE' });
});

test('books created with the token are secure', async () => {
  await json('POST', '/books', { isbn: '91', title: '[SECURE] Geheim' }, AUTH);
  assert.equal((await fetch(`${base}/books/91`)).status, 404);
  assert.equal((await (await fetch(`${base}/books/91`, { headers: AUTH })).json()).title, '[SECURE] Geheim');
  assert.equal((await json('POST', '/books', { isbn: '91' })).status, 409);
  await fetch(`${base}/books/91`, { method: 'DELETE' });
});

test('answers CORS preflights and unknown paths readable for browsers', async () => {
  for (const path of ['/books', '/boks']) {
    const preflight = await fetch(base + path, { method: 'OPTIONS', headers: { 'access-control-request-headers': 'authorization' } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-headers'), 'authorization');
  }
  const res = await json('POST', '/boks', {});
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
});

test('_routes.json excludes every static file', async () => {
  const { exclude }: { exclude: string[] } = JSON.parse(await readFile('dist/_routes.json', 'utf8'));
  for (const name of await readdir('dist')) {
    if (!name.startsWith('_') && name !== '404.html' && name !== 'index.html') {
      assert.ok(exclude.includes(`/${name}`) || exclude.includes(`/${name}/*`), name);
    }
  }
});

test('refuses new books when the store is full', async () => {
  const { length } = await (await fetch(`${base}/books`, { headers: AUTH })).json();
  for (let i = length; i < MAX_BOOKS; i++) {
    assert.equal((await json('POST', '/books', { isbn: String(1_000_000 + i), title: 'x' })).status, 201);
  }
  assert.equal((await json('POST', '/books', { isbn: '42', title: 'x' })).status, 400);

  await fetch(`${base}/books`, { method: 'DELETE' });
  assert.equal((await json('POST', '/books', { isbn: '42', title: 'x' })).status, 201);
  await fetch(`${base}/books/42`, { method: 'DELETE' });
});

test('serves start page and Swagger UI', async () => {
  assert.match(await (await fetch(base)).text(), /BookMonkey 5 API/);
  assert.match(await (await fetch(base)).text(), /"style\.css\?v=[0-9a-f]{8}"/);
  const swagger = await (await fetch(`${base}/swagger-ui/`)).text();
  const files = [...swagger.matchAll(/"([^"]+\.(?:css|js)[^"]*)"/g)].map(([, url]) => url);
  assert.equal(files.length, 5);
  for (const url of files) {
    assert.match(url, /\?v=[0-9a-f]{8}$/);
    assert.equal((await fetch(new URL(url, `${base}/swagger-ui/`))).status, 200, url);
  }
  assert.equal((await fetch(`${base}/swagger-ui/LICENSE`)).headers.get('content-type'), 'application/octet-stream');
  assert.equal((await fetch(`${base}/images/unknown.png`)).status, 404);
});

test('the local server survives unusual requests', async () => {
  const status = (method: string, body?: string) => new Promise((resolve, reject) => {
    request({ port: new URL(base).port, method, path: '/books', headers: body ? { 'content-length': body.length } : {} },
      res => { res.resume(); resolve(res.statusCode); }).on('error', reject).end(body);
  });
  assert.equal(await status('GET', '{}'), 200);
  assert.equal(await status('TRACE'), 400);
  assert.equal((await fetch(`${base}/books`)).status, 200);
});

test('documents every route in the generated OpenAPI spec', async () => {
  const spec = await (await fetch(`${base}/swagger.json`)).json();
  assert.equal(spec.openapi, '3.0.3');
  assert.deepEqual(Object.keys(spec.paths).toSorted(), [
    '/books', '/books/search/{searchTerm}', '/books/{isbn}', '/books/{isbn}/check', '/notifications'
  ]);
  assert.deepEqual(spec.components.schemas.Book.required, ['isbn', 'title']);
});

test('links in push messages start with the origin of the client app', () => {
  assert.equal(originOf('http://localhost:4200/'), 'http://localhost:4200');
  assert.equal(originOf('https://example.org/admin?a=1'), 'https://example.org');
  assert.equal(originOf('nonsense'), null);
  assert.equal(originOf(null), null);
});

test('the week begins on Sunday at midnight, German time', t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const weekAt = (time: string) => {
    t.mock.timers.setTime(Date.parse(time));
    return currentWeek();
  };
  assert.equal(weekAt('2027-01-02T22:59:59Z'), '2026-12-27');
  assert.equal(weekAt('2027-01-02T23:00:00Z'), '2027-01-03');
  assert.equal(weekAt('2027-01-09T22:59:59Z'), '2027-01-03');
  // daylight saving time
  assert.equal(weekAt('2027-07-03T21:59:59Z'), '2027-06-27');
  assert.equal(weekAt('2027-07-03T22:00:00Z'), '2027-07-04');
});

test('a new week brings back the initial books once', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-02T22:00:00Z') });
  const store = new BooksStore(createLocalDatabase(), false);
  const isbns = async () => (await store.getAll()).map(b => b.isbn).sort();
  const book = (isbn: string) => BookFactory.fromJson({ isbn, title: 'Test' });
  const initial = await isbns();
  await store.create('1', book('1'));
  await store.delete(initial[0]);

  t.mock.timers.setTime(Date.parse('2027-01-02T22:59:59Z'));
  assert.deepEqual(await isbns(), [...initial.slice(1), '1'].sort());

  // the first requests of the new week arrive at the same time, none of the new books gets lost
  t.mock.timers.setTime(Date.parse('2027-01-02T23:00:00Z'));
  await Promise.all(['2', '3', '4', '5'].map(isbn => store.create(isbn, book(isbn))));
  assert.deepEqual(await isbns(), [...initial, '2', '3', '4', '5'].sort());
});

test('a list without a week is replaced by the initial books', async () => {
  const db = createLocalDatabase();
  const store = new BooksStore(db, false);
  const initial = await store.getAll();
  await db.prepare("UPDATE documents SET value = ?").bind('[]').run();
  assert.deepEqual(await store.getAll(), initial);
});

test('the scripts start the server and build for production', async () => {
  const PORT = String(20_000 + process.pid % 20_000);
  // exits regularly, so that the coverage of the process is recorded
  const exit = 'data:text/javascript,process.on("SIGTERM",()=>process.exit())';
  const local = spawn(process.execPath, ['--import', exit, 'scripts/serve.ts'], { env: { ...process.env, PORT }, stdio: ['ignore', 'pipe', 'inherit'] });
  const [output] = await once(local.stdout, 'data');
  assert.match(String(output), new RegExp(`http://localhost:${PORT}`));
  const spec = await (await fetch(`http://localhost:${PORT}/swagger.json`)).json();
  assert.equal(spec.servers[0].url, `http://localhost:${PORT}`);
  local.kill();
  await once(local, 'exit');

  const [code] = await once(spawn(process.execPath, ['scripts/build.ts'], { stdio: 'inherit' }), 'exit');
  assert.equal(code, 0);
  assert.equal(JSON.parse(await readFile('dist/swagger.json', 'utf8')).servers.length, 1);
});

test('robots.txt keeps crawlers away', async () => {
  const res = await fetch(`${base}/robots.txt`);
  assert.equal(res.headers.get('content-type'), 'text/plain');
  assert.equal(await res.text(), 'User-agent: *\nDisallow: /\n');
});
