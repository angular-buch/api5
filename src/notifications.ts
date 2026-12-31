import type { Database } from './database.ts';
import { StoredDocument } from './document.ts';
import vapidKeys from './vapid-keys.ts';
import { sendPush } from './web-push.ts';
import type { PushSubscription } from './web-push.ts';

export interface NotificationPayload {
  title?: string;
  body?: string;
  icon?: string;
  vibrate?: number[];
  data?: any;
}

interface StoredSubscription extends PushSubscription {
  /** address of the client app, needed for links to it */
  origin: string | null;
  /** time of the subscription in milliseconds */
  since: number;
}

// The server sends a request to every subscribed endpoint, so only the push services of the browsers are accepted.
const PUSH_SERVICE_HOSTS = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  '.push.services.mozilla.com',
  '.push.apple.com',
  '.notify.windows.com'
];

// Every new book sends one request per subscription, and Cloudflare allows 50 per call in the free plan.
// The oldest subscriptions are dropped beyond this limit.
export const MAX_SUBSCRIPTIONS = 25;
export const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const MAX_FIELD_LENGTH = 2_000;

export function isPushServiceEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || !URL.canParse(endpoint)) {
    return false;
  }
  const { protocol, hostname } = new URL(endpoint);
  return protocol === 'https:' && PUSH_SERVICE_HOSTS.some(host =>
    host.startsWith('.') ? hostname.endsWith(host) || hostname === host.slice(1) : hostname === host
  );
}

/** The referer of a client app usually ends with a slash or a path, links need the origin only. */
export function originOf(referer: string | null): string | null {
  return referer && URL.canParse(referer) ? new URL(referer).origin : null;
}

export class Notifications {

  private subscriptions: StoredDocument<StoredSubscription[]>;

  constructor(db: Database) {
    this.subscriptions = new StoredDocument<StoredSubscription[]>(db, 'subscriptions', () => []);
  }

  /** Returns false when the subscription contains unusable values. */
  async subscribe({ endpoint, keys }: PushSubscription, origin: string | null): Promise<boolean> {
    const values: unknown[] = [endpoint, keys.p256dh, keys.auth, origin ?? ''];
    if (!values.every(value => typeof value === 'string' && value.length <= MAX_FIELD_LENGTH)) {
      return false;
    }
    const added = { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, origin, since: Date.now() };
    return this.subscriptions.change(subscriptions =>
      [...subscriptions.filter(s => s.endpoint !== endpoint && !isExpired(s)), added].slice(-MAX_SUBSCRIPTIONS));
  }

  /** Sends the payload to all subscribers. */
  async notifySubscribers(payload: NotificationPayload): Promise<void> {
    const subscriptions = (await this.subscriptions.get()).filter(s => !isExpired(s));
    const gone = (await Promise.all(subscriptions.map(async subscription => {
      const book = payload.data?.book;
      // when there is a book in the payload, add click action to open detail page
      const data = book && {
        book,
        onActionClick: { default: { operation: 'openWindow', url: `${subscription.origin ?? ''}/books/${book.isbn}` } }
      };
      const status = await this.notify(data ? { ...payload, data } : payload, subscription);
      return status === 404 || status === 410 ? [subscription.endpoint] : [];
    }))).flat();

    if (gone.length) {
      await this.subscriptions.change(current => current.filter(s => !gone.includes(s.endpoint)));
    }
  }

  /** Returns the status of the push service. Errors are only logged: a notification must not disturb the API. */
  async notify(notification: NotificationPayload, subscription: PushSubscription): Promise<number | undefined> {
    try {
      const response = await sendPush(subscription, JSON.stringify({ notification }), vapidKeys, 'mailto:team@angular-buch.com');
      if (!response.ok) {
        console.error(`Push service ${new URL(subscription.endpoint).hostname} answered ${response.status}`);
      }
      await response.body?.cancel();
      return response.status;
    } catch (err) {
      console.error(err);
      return undefined;
    }
  }
}

function isExpired({ since }: StoredSubscription): boolean {
  return since < Date.now() - MAX_AGE;
}
