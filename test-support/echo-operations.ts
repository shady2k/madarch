import { z } from "zod";
import { defineOperation, type OperationSchema } from "../packages/contracts/operations/src/index.ts";

export const echoText = z.object({ text: z.string() });
type EchoInput = z.infer<typeof echoText>;
const echoResult = z.json();

export const echoRead = defineOperation<EchoInput, z.infer<typeof echoResult>>("echo.read", (raw) =>
  echoResult.parse(raw),
);
const writeResult = z.union([z.json(), z.undefined()]);
export const echoWrite = defineOperation<EchoInput, z.infer<typeof writeResult>>("echo.write", (raw) =>
  writeResult.parse(raw),
);

export const echoTextSchema: OperationSchema = {
  type: "object",
  additionalProperties: false,
  required: ["text"],
  properties: { text: { type: "string" } },
};
