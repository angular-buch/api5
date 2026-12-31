import { z } from 'zod';

import { routes } from './routes.ts';
import { schemas } from './schemas.ts';

/** The id of a schema in schemas.ts, "Books" is the list of them. */
type SchemaId = 'Book' | 'Books' | 'Notification' | 'RestError';

interface Parameter {
  name: string;
  description: string;
  type: 'string' | 'number';
}

interface ResponseDoc {
  description: string;
  schema?: SchemaId;
  content?: string;
}

export interface OperationDoc {
  tags: string[];
  summary: string;
  description?: string;
  parameters?: Parameter[];
  requestBody?: { name: string; description: string; schema: SchemaId };
  responses: Record<string, ResponseDoc>;
  security?: Record<string, string[]>[];
}

/** The OpenAPI document, generated from the routes and the schemas. */
export function createOpenApiDocument(servers: string[]) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const { path, method, doc } of routes) {
    (paths[path] ??= {})[method] = toOperation(doc);
  }

  return {
    openapi: '3.0.3',
    info: {
      version: '0.1.0',
      title: 'BookMonkey 5 API',
      description: '**DEMO**\n\nThis is a demo backend for serving books. Anyone can change the books or reset them to the initial state.'
    },
    servers: servers.map(url => ({ url })),
    tags: [
      { name: 'books', description: 'BookMonkey 5 books' },
      { name: 'notifications', description: 'Subscribe to BookMonkey Notifications' }
    ],
    paths,
    components: {
      securitySchemes: {
        ApiKeyAuth: {
          type: 'apiKey',
          in: 'header',
          name: 'Authorization',
          description: '**Use `Bearer 1234567890` as value!**'
        }
      },
      schemas: componentSchemas()
    }
  };
}

function toOperation(doc: OperationDoc) {
  const operation: Record<string, unknown> = { tags: doc.tags, summary: doc.summary };
  if (doc.description) {
    operation.description = doc.description;
  }
  if (doc.parameters) {
    operation.parameters = doc.parameters.map(p => ({
      name: p.name,
      in: 'path',
      description: p.description,
      required: true,
      schema: { type: p.type }
    }));
  }
  if (doc.requestBody) {
    operation.requestBody = {
      description: doc.requestBody.description,
      required: true,
      content: { 'application/json': { schema: schemaRef(doc.requestBody.schema) } }
    };
    operation['x-codegen-request-body-name'] = doc.requestBody.name;
  }
  operation.responses = Object.fromEntries(Object.entries(doc.responses).map(([status, response]) => {
    const result: Record<string, unknown> = { description: response.description };
    if (response.schema) {
      // errors are plain text
      const type = response.schema === 'RestError' ? 'text/plain' : 'application/json';
      result.content = { [type]: { schema: schemaRef(response.schema) } };
    }
    if (response.content) {
      result.content = { [response.content]: { schema: { type: 'string', format: 'binary' } } };
    }
    return [status, result];
  }));
  if (doc.security) {
    operation.security = doc.security;
  }
  return operation;
}

function schemaRef(id: SchemaId) {
  return id === 'Books'
    ? { title: 'Books', type: 'array', items: { $ref: '#/components/schemas/Book' } }
    : { $ref: `#/components/schemas/${id}` };
}

function componentSchemas() {
  const { schemas: result } = z.toJSONSchema(schemas, {
    target: 'openapi-3.0',
    uri: id => `#/components/schemas/${id}`
  }) as { schemas: Record<string, Record<string, unknown>> };

  for (const schema of Object.values(result)) {
    delete schema.$id;
    // the API ignores unknown properties, it does not reject them
    delete schema.additionalProperties;
  }
  return result;
}
