export const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value, null, 2), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

export const text = (value: string, status = 200) =>
  new Response(value, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });

const MAX_BODY_BYTES = 100 * 1024;

/** The body cannot be used. The API answers this with 404. */
export class BodyError extends Error {}

/** Parses a JSON or form body. Without a body, or with another content type, the result is {}. */
export async function readBody(request: Request): Promise<unknown> {
  const type = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!request.body || (type !== 'application/json' && type !== 'application/x-www-form-urlencoded')) {
    return {};
  }
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) {
    throw new BodyError('PayloadTooLargeError: request entity too large');
  }
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_BODY_BYTES) {
    throw new BodyError('PayloadTooLargeError: request entity too large');
  }
  const content = new TextDecoder().decode(bytes);
  if (!content) {
    return {};
  }
  return type === 'application/json' ? parseJson(content) : parseForm(content);
}

function parseJson(content: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch (err) {
    throw new BodyError(String(err));
  }
  if (!value || typeof value !== 'object') {
    throw new BodyError('SyntaxError: the JSON body must be an object');
  }
  return value;
}

/** Repeated fields and fields named "authors[]" become lists. */
function parseForm(content: string): Record<string, string | string[]> {
  const params = new URLSearchParams(content);
  return Object.fromEntries([...new Set(params.keys())].map(key => {
    const values = params.getAll(key);
    return [key.replace(/\[\]$/, ''), values.length > 1 || key.endsWith('[]') ? values : values[0]];
  }));
}
