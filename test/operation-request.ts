import { Hono } from 'hono';
import type { KnowledgePart } from '../src/server/knowledge.js';
import { mountOperations } from '../src/server/operations.js';

export async function operationRequest(part: KnowledgePart, request: Request, report?: (error: unknown) => void) {
  const app = new Hono();
  mountOperations(app, part.operations!, report);
  return { response: await app.fetch(request) };
}
