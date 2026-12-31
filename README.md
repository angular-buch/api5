# BookMonkey 5 API

Backend for the [BookMonkey 5](https://github.com/angular-buch/book-monkey5) demo.  
A publicly available server is hosted at [api5.angular-buch.com](https://api5.angular-buch.com).  
The API is fully described via swagger. Explore it [here](https://api5.angular-buch.com/swagger-ui/).


# The book

This backend is used to explain HTTP communication with Angular.  
Read more about Angular in our book. Visit [angular-buch.com](https://angular-buch.com/) for more information (German only).


## Install & Start

You might want to extend or modify the project.  
Execute the following commands to start the standalone-server:

```
git clone https://github.com/angular-buch/api5.git
cd api5
npm install
npm start
```

Open __http://localhost:3000/__ in your browser.
The local server uses an SQLite database in memory: a restart (or `DELETE /books`) brings back the initial book list.

Node.js 24 runs the TypeScript sources directly. `npm run build` writes the static files to `dist/`.
For development with automatic restart on changes, use `npm run start:dev`.


## Structure

- `functions/` and `src/` answer `/books`, `/notifications` and all unknown paths. `public/_routes.json` excludes the static files, so a new static path has to be added there.
- `public/`, the OpenAPI document and Swagger UI are static files.
- The books and the push subscriptions live in a Cloudflare D1 database, as one JSON document each. The list holds at most 200 books. The first access to an empty database creates the table and fills in the initial books.

The initial book list comes back every week: the first request after Sunday, 0:00 (German time) resets it, no cron job is involved. `DELETE /books` does the same at any time. This is also necessary after a change to `src/model/some-books.ts`, because a deployment does not touch the database.


## OpenAPI

The specification at [/swagger.json](https://api5.angular-buch.com/swagger.json) is generated from the code: every route contains its documentation (`src/routes.ts`), the models are zod schemas (`src/schemas.ts`). The schemas only describe the API, requests are not validated against them.


## Checks

```
npm run typecheck
npm test
```

GitHub Actions runs these checks for every push to `main`. They do not stop the deployment.


## Publish

Cloudflare Pages builds and publishes every push to `main`. Settings of the Pages project:

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Framework preset | None |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Binding for production and preview | D1 database, variable name `DB` |

# License

Code released under the [MIT license](LICENSE).
