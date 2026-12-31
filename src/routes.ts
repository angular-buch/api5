import { BooksStore, MAX_BOOK_BYTES } from './books-store.ts';
import type { Database } from './database.ts';
import { json, text } from './http.ts';
import { BookFactory, PLACEHOLDER_IMG_URL } from './model/book-factory.ts';
import type { Book } from './model/book.ts';
import { isPushServiceEndpoint, Notifications, originOf } from './notifications.ts';
import type { OperationDoc } from './openapi.ts';

export interface Platform {
  db: Database;
  /** lets work continue after the response */
  waitUntil(work: Promise<unknown>): void;
}

export interface ApiRequest {
  platform: Platform;
  store: BooksStore;
  params: Record<string, string>;
  headers: Headers;
  /** the parsed request body, {} without a body */
  body: any;
}

export interface Route {
  method: 'get' | 'post' | 'put' | 'delete';
  /** in OpenAPI syntax */
  path: string;
  doc: OperationDoc;
  handler: (req: ApiRequest) => Promise<Response>;
}

const ISBN_CHECK_DELAY = 2_000;

const ERROR_500 = { description: 'Unexpected Internal Server Error', schema: 'RestError' } as const;
const ISBN_PARAM = { name: 'isbn', type: 'string', description: 'ISBN of the book' } as const;

const isTooLarge = (book: Book) => new TextEncoder().encode(JSON.stringify(book)).length > MAX_BOOK_BYTES;
const TOO_LARGE = 'Invalid data: the book is too large';

/** The first matching route answers, so fixed segments come before parameters. */
export const routes: Route[] = [
  {
    method: 'get', path: '/books',
    doc: {
      tags: ['books'],
      summary: 'Get all books',
      responses: { 200: { description: 'List of all books', schema: 'Books' }, 500: ERROR_500 },
      security: [{ ApiKeyAuth: [] }]
    },
    handler: async ({ store }) => json(await store.getAll())
  },
  {
    method: 'get', path: '/books/search/{searchTerm}',
    doc: {
      tags: ['books'],
      summary: 'Get all books matching the given search term (case insensitive). The properties isbn, title, authors, published, subtitle and description are evaluated for a match.',
      parameters: [{ name: 'searchTerm', type: 'string', description: 'search term (treated case insensitive)' }],
      responses: { 200: { description: 'List of all books matching the given search term', schema: 'Books' }, 500: ERROR_500 }
    },
    handler: async ({ store, params }) => json(await store.getAllBySearch(params.searchTerm))
  },
  {
    method: 'delete', path: '/books',
    doc: {
      tags: ['books'],
      summary: 'Reset store to initial state',
      responses: { 200: { description: 'All data is now on initial state' }, 500: ERROR_500 }
    },
    handler: async ({ store }) => {
      await store.reset();
      return json({ success: true });
    }
  },
  {
    method: 'post', path: '/books',
    doc: {
      tags: ['books'],
      summary: 'Create a new book',
      requestBody: { name: 'book', description: 'A new book to be stored', schema: 'Book' },
      responses: {
        201: { description: 'Book was created', schema: 'Book' },
        400: { description: 'Invalid data', schema: 'RestError' },
        409: { description: 'Book does already exist', schema: 'RestError' },
        500: ERROR_500
      }
    },
    handler: async ({ platform, store, body }) => {
      if (!body.isbn) {
        return text('Invalid data: ISBN number is mandatory', 400);
      }

      const book = BookFactory.fromJson(body);
      if (isTooLarge(book)) {
        return text(TOO_LARGE, 400);
      }

      switch (await store.create(body.isbn, book)) {
        case 'exists': return text('Book does already exist', 409);
        case 'full': return text('Too many books: please reset the book list (DELETE /books)', 400);
      }

      platform.waitUntil(new Notifications(platform.db).notifySubscribers({
        title: `🆕📕 ${book.title}`,
        body: `ISBN: ${book.isbn}`,
        icon: book.thumbnailUrl || PLACEHOLDER_IMG_URL,
        vibrate: [100, 50, 100],
        data: { book }
      }));
      return json(book, 201);
    }
  },
  {
    method: 'get', path: '/books/{isbn}',
    doc: {
      tags: ['books'],
      summary: 'Return a single book by ISBN',
      parameters: [ISBN_PARAM],
      responses: {
        200: { description: 'Returns the book with the requested ISBN', schema: 'Book' },
        404: { description: 'Book does not exist', schema: 'RestError' },
        500: ERROR_500
      }
    },
    handler: async ({ store, params }) => {
      const book = await store.getByIsbn(params.isbn);
      return book ? json(book) : text('Book does not exist', 404);
    }
  },
  {
    method: 'get', path: '/books/{isbn}/check',
    doc: {
      tags: ['books'],
      summary: 'Return whether ISBN exists or not',
      description: 'This endpoint returns whether a book exists or not after an artificial delay of 2 seconds.',
      parameters: [ISBN_PARAM],
      responses: {
        200: { description: 'Returns whether the ISBN exists in the database or not (boolean)' },
        500: ERROR_500
      }
    },
    handler: async ({ store, params }) => {
      const exists = await store.isbnExists(params.isbn);
      await new Promise(resolve => setTimeout(resolve, ISBN_CHECK_DELAY));
      return json(exists);
    }
  },
  {
    method: 'put', path: '/books/{isbn}',
    doc: {
      tags: ['books'],
      summary: 'Update an existing book',
      description: 'Requires a full book entry, ISBN in path and body must match',
      parameters: [{ ...ISBN_PARAM, description: 'ISBN of the book to update' }],
      requestBody: { name: 'book', description: 'An existing book to update', schema: 'Book' },
      responses: {
        200: { description: 'Book was updated', schema: 'Book' },
        400: { description: 'Invalid data', schema: 'RestError' },
        404: { description: 'Book does not exist', schema: 'RestError' },
        500: ERROR_500
      }
    },
    handler: async ({ store, params, body }) => {
      if (!body.isbn) {
        return text('Invalid data: ISBN number is mandatory', 400);
      }
      if (params.isbn !== String(body.isbn)) {
        return text('Invalid data: ISBN from query and body must match', 400);
      }
      if (!await store.isbnExists(body.isbn)) {
        return text('Book does not exist', 404);
      }
      const book = BookFactory.fromJson(body);
      if (isTooLarge(book)) {
        return text(TOO_LARGE, 400);
      }
      await store.update(book);
      return json(book);
    }
  },
  {
    method: 'delete', path: '/books/{isbn}',
    doc: {
      tags: ['books'],
      summary: 'Delete a book',
      parameters: [{ ...ISBN_PARAM, description: 'ISBN of the book to delete' }],
      responses: {
        200: { description: 'Book was deleted or does not exist' },
        500: ERROR_500
      }
    },
    handler: async ({ store, params }) => {
      await store.delete(params.isbn);
      return json({ success: true });
    }
  },
  {
    method: 'post', path: '/notifications',
    doc: {
      tags: ['notifications'],
      summary: 'Subscribe to notifications, you will receive notifications via web-push after you subscribed to them.',
      requestBody: {
        name: 'notification',
        description: 'The Notification Object which contains the credentials for requesting to receive notifications',
        schema: 'Notification'
      },
      responses: {
        200: { description: 'Successfully subscribed to receive notifications' },
        400: { description: 'Invalid data', schema: 'RestError' },
        422: { description: 'Malformed Data', schema: 'RestError' },
        500: ERROR_500
      }
    },
    handler: async ({ platform, body, headers }) => {
      if (!body.endpoint || !body.keys?.auth || !body.keys?.p256dh) {
        return text('Malformed Notification Object', 422);
      }
      if (!isPushServiceEndpoint(body.endpoint)) {
        return text('Invalid data: endpoint must be the URL of a browser push service', 400);
      }

      const notifications = new Notifications(platform.db);
      if (!await notifications.subscribe(body, originOf(headers.get('referer')))) {
        return text('Malformed Notification Object', 422);
      }

      platform.waitUntil(notifications.notify({
        title: '🐵 Push Notifications activated ✉️',
        body: 'You will be notified of new books',
        vibrate: [50, 50]
      }, body));
      return json({ message: 'successfully subscribed' });
    }
  }
];
