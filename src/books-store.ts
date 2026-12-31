import type { Database } from './database.ts';
import { StoredDocument } from './document.ts';
import type { Book } from './model/book.ts';
import { BookFactory } from './model/book-factory.ts';
import { SomeBooks } from './model/some-books.ts';
import type { BookWithSecureInfo } from './model/some-books.ts';
import { currentWeek } from './week.ts';

// All books together have to fit into one database row (2 MB).
export const MAX_BOOKS = 200;
export const MAX_BOOK_BYTES = 9_000;

const SECURE_PREFIX = '[SECURE] ';

// "Angular 4. Auflage" should always be on top, all other books are sorted by title
function sortKey(book: Book): string {
  return book.isbn === '9783864909467' ? '00000000' : book.title;
}

function sortBooks<T extends Book>(books: T[]): T[] {
  return [...books].sort((a, b) => {
    const keyA = sortKey(a);
    const keyB = sortKey(b);
    return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
  });
}

function stripSecurePrefix(title: string): string {
  return title.startsWith(SECURE_PREFIX) ? title.slice(SECURE_PREFIX.length) : title;
}

interface BookList {
  week: string;
  books: BookWithSecureInfo[];
}

/** The first access in a new week brings back the initial books, so that nothing stays forever. */
export class BooksStore {

  private list: StoredDocument<BookList>;
  private authorized: boolean;

  /** Only authorized requests see the "secure" books. The books they create are secure, too. */
  constructor(db: Database, authorized: boolean) {
    this.list = new StoredDocument<BookList>(db, 'books',
      () => ({ week: currentWeek(), books: SomeBooks.getAll() }),
      ({ week }) => week !== currentWeek());
    this.authorized = authorized;
  }

  async getAll(): Promise<Book[]> {
    const { books } = await this.list.get();
    const secureBooks = this.authorized
      ? sortBooks(books.filter(book => book.secure)).map(book => ({ ...book, title: SECURE_PREFIX + book.title }))
      : [];
    return [...secureBooks, ...sortBooks(books.filter(book => !book.secure))].map(({ secure, ...book }) => book);
  }

  async getAllBySearch(searchTerm: string): Promise<Book[]> {
    searchTerm = searchTerm.toLowerCase();
    const containsSearchTerm = (checked?: string) => !!checked && checked.toLowerCase().includes(searchTerm);

    return (await this.getAll()).filter(b =>
      containsSearchTerm(b.isbn) ||
      containsSearchTerm(b.title) ||
      b.authors.some(containsSearchTerm) ||
      containsSearchTerm(b.published) ||
      containsSearchTerm(b.subtitle) ||
      containsSearchTerm(b.description)
    );
  }

  async getByIsbn(isbn: string): Promise<Book | undefined> {
    const cleanIsbn = BookFactory.normalizeIsbn(isbn);
    return (await this.getAll()).find(book => book.isbn === cleanIsbn);
  }

  /** Secure books are checked, too. */
  async isbnExists(isbn: string): Promise<boolean> {
    const cleanIsbn = BookFactory.normalizeIsbn(isbn);
    return (await this.list.get()).books.some(book => book.isbn === cleanIsbn);
  }

  /** "isbn" is the value from the request: it decides whether the book exists. */
  async create(isbn: string, book: Book): Promise<'created' | 'exists' | 'full'> {
    const cleanIsbn = BookFactory.normalizeIsbn(isbn);
    let result: 'created' | 'exists' | 'full' = 'created';
    await this.change(books => {
      result = books.some(b => b.isbn === cleanIsbn) ? 'exists' : books.length >= MAX_BOOKS ? 'full' : 'created';
      return result === 'created'
        ? [...books, { ...book, title: stripSecurePrefix(book.title), secure: this.authorized }]
        : null;
    });
    return result;
  }

  async update(book: Book): Promise<void> {
    await this.change(books => books.some(b => b.isbn === book.isbn)
      ? books.map(b => b.isbn === book.isbn ? { ...book, title: stripSecurePrefix(book.title), secure: b.secure } : b)
      : null);
  }

  async delete(isbn: string): Promise<void> {
    const cleanIsbn = BookFactory.normalizeIsbn(isbn);
    await this.change(books => {
      const others = books.filter(book => book.isbn !== cleanIsbn);
      return others.length < books.length ? others : null;
    });
  }

  reset(): Promise<void> {
    return this.list.reset();
  }

  private async change(apply: (books: BookWithSecureInfo[]) => BookWithSecureInfo[] | null): Promise<void> {
    await this.list.change(({ week, books }) => {
      const changed = apply(books);
      return changed && { week, books: changed };
    });
  }
}
