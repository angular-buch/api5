import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';

import { createLocalDatabase } from '../scripts/local-database.ts';
import { handleRequest } from '../src/api.ts';
import { BooksStore } from '../src/books-store.ts';
import type { Database } from '../src/database.ts';
import { BookFactory } from '../src/model/book-factory.ts';
import { MAX_AGE, Notifications } from '../src/notifications.ts';
import { encrypt } from '../src/web-push.ts';
import { currentWeek } from '../src/week.ts';

const JSON_TYPE = { 'content-type': 'application/json' };

/** Calls the API without a server. */
function createApi(db: Database = createLocalDatabase()) {
  return async (method: string, path: string, body?: unknown, headers: Record<string, string> = JSON_TYPE) => {
    const request = new Request(`http://localhost${path}`, {
      method, headers, body: body === undefined || typeof body === 'string' ? body : JSON.stringify(body)
    });
    const response = await handleRequest(request, { db, waitUntil: () => {} });
    const content = await response.text();
    return { status: response.status, content, json: () => JSON.parse(content) };
  };
}

/** A database with a fixed row, in which no change succeeds. */
const createFixedDatabase = (row: object | null): Database => ({
  prepare: () => {
    const statement = { bind: () => statement, first: async <T>() => row as T, run: async () => ({ meta: { changes: 0 } }) };
    return statement;
  },
  batch: async () => undefined
});

const brokenDatabase: Database = {
  ...createFixedDatabase(null),
  prepare: () => { throw new Error('no connection'); }
};

/** Lets the artificial delays of the API end at once. The result lists them in milliseconds. */
function skipDelays(t: TestContext): number[] {
  const delays: number[] = [];
  t.mock.method(globalThis, 'setTimeout', (callback: () => void, ms: number) => {
    delays.push(ms);
    queueMicrotask(callback);
  });
  return delays;
}

test('reads request bodies', async () => {
  const api = createApi();
  const form = { 'content-type': 'application/x-www-form-urlencoded' };
  const book = (await api('POST', '/books', 'isbn=1&title=Form&authors[]=a&authors=b&authors=c', form)).json();
  assert.equal(book.title, 'Form');
  assert.deepEqual(book.authors, ['b', 'c']);
  assert.deepEqual((await api('POST', '/books', 'isbn=2&title=x&authors[]=a', form)).json().authors, ['a']);

  // no usable body: the ISBN is missing
  assert.equal((await api('POST', '/books', '{"isbn":"3"}', { 'content-type': 'text/plain' })).status, 400);
  assert.equal((await api('POST', '/books', '')).status, 400);
  assert.equal((await api('POST', '/books', undefined, {})).status, 400);

  for (const body of ['{', '"x"', 'null', 'x'.repeat(100 * 1024 + 1)]) {
    assert.equal((await api('POST', '/books', body)).status, 404, body.slice(0, 5));
  }
  const announced = await api('POST', '/books', '{}', { ...JSON_TYPE, 'content-length': '999999' });
  assert.match(announced.content, /too large/);
});

test('refuses invalid data', async () => {
  const api = createApi();
  assert.equal((await api('POST', '/books', { title: 'x' })).status, 400);
  assert.equal((await api('PUT', '/books/1', { title: 'x' })).status, 400);
  assert.equal((await api('PUT', '/books/1', { isbn: '2' })).status, 400);
  assert.equal((await api('PUT', '/books/1', { isbn: '1' })).status, 404);
  assert.equal((await api('GET', '/books/%zz')).status, 400);
});

test('hides the details of unexpected errors', async t => {
  const log = t.mock.method(console, 'error', () => {});
  const answer = await createApi(brokenDatabase)('GET', '/books');
  assert.deepEqual([answer.status, answer.content], [500, 'Internal Server Error']);
  assert.equal(log.mock.callCount(), 1);
});

test('gives up when the database accepts nothing', async () => {
  const row = { version: 1, value: JSON.stringify({ week: currentWeek(), books: [] }) };
  await assert.rejects(new BooksStore(createFixedDatabase(row), false).create('1', BookFactory.fromJson({ isbn: '1' })), /Too many simultaneous changes/);
  await assert.rejects(new BooksStore(createFixedDatabase(null), false).getAll(), /could not be created/);
});

test('the local database undoes a failed batch', async () => {
  const db = createLocalDatabase();
  await db.batch([db.prepare('CREATE TABLE t (x INTEGER)')]);
  await assert.rejects(db.batch([db.prepare('INSERT INTO t VALUES (1)'), db.prepare('nonsense')]));
  assert.equal(await db.prepare('SELECT x FROM t').first(), null);
});

test('the ISBN check waits two seconds', async t => {
  const api = createApi();
  const delays = skipDelays(t);
  assert.equal((await api('GET', '/books/9783864909467/check')).json(), true);
  assert.equal((await api('GET', '/books/1/check')).json(), false);
  assert.deepEqual(delays, [2_000, 2_000]);
});

test('HEAD gets no content', async () => {
  const { status, content } = await createApi()('HEAD', '/books');
  assert.deepEqual([status, content], [200, '']);
});

test('takes over valid values only', () => {
  const published = '2024-01-02T00:00:00.000Z';
  assert.deepEqual(BookFactory.fromJson({
    isbn: '1-2', title: ' T ', subtitle: ' S ', authors: [' A ', 1], published, description: ' D ', thumbnailUrl: 'u'
  }), { isbn: '12', title: 'T', subtitle: 'S', authors: ['A'], published, description: 'D', thumbnailUrl: 'u' });
  assert.deepEqual(BookFactory.fromJson({
    isbn: 1, title: 1, subtitle: 1, authors: [1], published: 'x', description: 1, thumbnailUrl: ''
  }), BookFactory.empty());
});

const endpoint = 'https://fcm.googleapis.com/fcm/send/abc';

test('refuses subscriptions with unusable values', async () => {
  const api = createApi();
  const keys = { auth: 'a', p256dh: 'b' };
  assert.equal((await api('POST', '/notifications', { endpoint, keys: { ...keys, auth: 1 } })).status, 422);
  assert.equal((await api('POST', '/notifications', { endpoint, keys: { ...keys, auth: 'x'.repeat(5_000) } })).status, 422);
});

test('an unusable key does not disturb the API', async t => {
  const log = t.mock.method(console, 'error', () => {});
  const status = await new Notifications(createLocalDatabase()).notify({ title: 'x' }, { endpoint, keys: { auth: 'a', p256dh: 'b' } });
  assert.equal(status, undefined);
  assert.equal(log.mock.callCount(), 1);
});

test('links to a new book and leaves out expired subscriptions', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const notifications = new Notifications(createLocalDatabase());
  const sent: unknown[] = [];
  t.mock.method(notifications, 'notify', async (payload: unknown) => { sent.push(payload); return 201; });
  const keys = { auth: 'a', p256dh: 'b' };
  const subscribe = (name: string, origin: string | null) => notifications.subscribe({ endpoint: endpoint + name, keys }, origin);

  await subscribe('old', null);
  t.mock.timers.setTime(MAX_AGE + 1);
  await subscribe('1', 'http://localhost:4200');
  await subscribe('2', null);
  await notifications.notifySubscribers({ title: 'x', data: { book: { isbn: '1' } } });
  assert.deepEqual(sent.map((payload: any) => payload.data.onActionClick.default.url), ['http://localhost:4200/books/1', '/books/1']);

  await notifications.notifySubscribers({ title: 'without a book' });
  assert.deepEqual(sent.slice(2), [{ title: 'without a book' }, { title: 'without a book' }]);
});

test('refuses push messages that are too long', async () => {
  const keys = {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg'
  };
  await assert.rejects(encrypt({ keys }, new Uint8Array(4_096)), /too long/);
});

test('CORS preflights without requested headers', async () => {
  assert.equal((await createApi()('OPTIONS', '/books', undefined, {})).status, 204);
});

test('changes of missing books have no effect', async () => {
  const store = new BooksStore(createLocalDatabase(), false);
  const books = await store.getAll();
  await store.update(BookFactory.fromJson({ isbn: '1' }));
  await store.delete('1');
  assert.deepEqual(await store.getAll(), books);
});
