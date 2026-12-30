import { closed, nonBlank } from "@madarch/entity-runtime";
export const quoteCreateInput = closed({ requestId: nonBlank, text: nonBlank, author: nonBlank, context: nonBlank }, [
  "requestId",
  "text",
  "author",
  "context",
]);
export const operationSchemas = [quoteCreateInput];
