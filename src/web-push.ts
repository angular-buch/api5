/** A PushSubscription as browsers serialize it. */
export interface PushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

const P256 = { name: 'ECDH', namedCurve: 'P-256' };
const RECORD_SIZE = 4096;
const FOUR_WEEKS = 4 * 7 * 24 * 60 * 60;
const TWELVE_HOURS = 12 * 60 * 60;

const utf8 = (value: string) => new TextEncoder().encode(value);

export function decodeBase64Url(value: string) {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
}

export function encodeBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function concat(...parts: Uint8Array[]) {
  const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

/** Sends an encrypted message to the push service of the browser. */
export async function sendPush(subscription: PushSubscription, message: string, vapid: VapidKeys, contact: string): Promise<Response> {
  return fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      'Authorization': await vapidAuthorization(new URL(subscription.endpoint).origin, vapid, contact),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'TTL': String(FOUR_WEEKS),
      'Urgency': 'normal'
    },
    body: await encrypt(subscription, utf8(message))
  });
}

/** Message encryption for Web Push: RFC 8291 with the content encoding of RFC 8188. */
export async function encrypt(
  { keys }: Pick<PushSubscription, 'keys'>,
  message: Uint8Array,
  serverKeys?: CryptoKeyPair,
  salt = crypto.getRandomValues(new Uint8Array(16))
) {
  const { publicKey, privateKey } = serverKeys ?? await crypto.subtle.generateKey(P256, true, ['deriveBits']);
  const serverPublic = new Uint8Array(await crypto.subtle.exportKey('raw', publicKey));
  const clientPublic = decodeBase64Url(keys.p256dh);
  const clientKey = await crypto.subtle.importKey('raw', clientPublic, P256, false, []);
  const sharedSecret = await crypto.subtle.deriveBits({ name: 'ECDH', public: clientKey }, privateKey, 256);

  const secret = await hkdf(sharedSecret, decodeBase64Url(keys.auth), concat(utf8('WebPush: info\0'), clientPublic, serverPublic), 32);
  const contentKey = await hkdf(secret, salt, utf8('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(secret, salt, utf8('Content-Encoding: nonce\0'), 12);

  // the delimiter 2 marks the last (here: the only) record
  const record = concat(message, Uint8Array.of(2));
  const key = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt']);
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, record));
  if (encrypted.length > RECORD_SIZE) {
    throw new Error('The push message is too long');
  }

  const recordSize = new Uint8Array(4);
  new DataView(recordSize.buffer).setUint32(0, RECORD_SIZE);
  return concat(salt, recordSize, Uint8Array.of(serverPublic.length), serverPublic, encrypted);
}

async function hkdf(secret: BufferSource, salt: BufferSource, info: BufferSource, length: number) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** Identifies this server at the push service: RFC 8292. */
export async function vapidAuthorization(audience: string, { publicKey, privateKey }: VapidKeys, contact: string): Promise<string> {
  const point = decodeBase64Url(publicKey);
  const key = await crypto.subtle.importKey('jwk', {
    kty: 'EC',
    crv: 'P-256',
    x: encodeBase64Url(point.slice(1, 33)),
    y: encodeBase64Url(point.slice(33, 65)),
    d: privateKey
  }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);

  const segment = (value: object) => encodeBase64Url(utf8(JSON.stringify(value)));
  const exp = Math.floor(Date.now() / 1000) + TWELVE_HOURS;
  const unsigned = `${segment({ typ: 'JWT', alg: 'ES256' })}.${segment({ aud: audience, exp, sub: contact })}`;
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(unsigned)));
  return `vapid t=${unsigned}.${encodeBase64Url(signature)}, k=${publicKey}`;
}
