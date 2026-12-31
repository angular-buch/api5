import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { appendFile, copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { createOpenApiDocument } from '../src/openapi.ts';

const file = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

const SWAGGER_UI_FILES = [
  'LICENSE', 'NOTICE', 'index.html', 'index.css', 'swagger-ui.css', 'swagger-ui-bundle.js', 'swagger-ui-bundle.js.LICENSE.txt',
  'swagger-ui-standalone-preset.js', 'favicon-16x16.png', 'favicon-32x32.png', 'oauth2-redirect.html', 'oauth2-redirect.js'
];

/** Writes everything that Cloudflare Pages serves as a static file to dist/. */
export async function build(servers = ['https://api5.angular-buch.com']) {
  await rm(file('dist'), { recursive: true, force: true });
  await cp(file('public'), file('dist'), { recursive: true });
  await writeFile(file('dist/swagger.json'), JSON.stringify(createOpenApiDocument(servers), null, 2));

  await mkdir(file('dist/swagger-ui'));
  await Promise.all(SWAGGER_UI_FILES.map(name =>
    copyFile(file(`node_modules/swagger-ui-dist/${name}`), file(`dist/swagger-ui/${name}`))));
  await copyFile(file('src/swagger-initializer.js'), file('dist/swagger-ui/swagger-initializer.js'));
  await appendFile(file('dist/swagger-ui/index.css'), await readFile(file('src/swagger-ui.css')));

  await addVersions('dist');
  await addVersions('dist/swagger-ui');
}

/** Browsers and Cloudflare keep scripts and styles for a long time: a changed file gets a new URL. */
async function addVersions(folder: string) {
  const page = file(`${folder}/index.html`);
  const html = await readFile(page, 'utf8');
  await writeFile(page, html.replace(/(?<=(?:href|src)=")(?:\.\/)?([\w-]+\.(?:css|js))(?=")/g, (url, name: string) =>
    `${url}?v=${createHash('sha256').update(readFileSync(file(`${folder}/${name}`))).digest('hex').slice(0, 8)}`));
}

if (import.meta.main) {
  await build();
}
