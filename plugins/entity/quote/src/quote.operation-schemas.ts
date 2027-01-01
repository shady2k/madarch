import { closed, nonBlank } from "@madarch/entity-runtime";
import { z } from "zod";

const quoteText = z.string().regex(new RegExp(nonBlank.pattern));
export const quoteCreatePayload = z.object({
  requestId: quoteText,
  text: quoteText,
  author: quoteText,
  context: quoteText,
});

export const quoteCreateInput = closed({ requestId: nonBlank, text: nonBlank, author: nonBlank, context: nonBlank }, [
  "requestId",
  "text",
  "author",
  "context",
]);
export const operationSchemas = [quoteCreateInput];
