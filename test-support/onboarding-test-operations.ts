import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";

export const folderOperation = {
  name: "connections.folders",
  owner: "connections",
  description: "List source folders",
} satisfies OperationDescriptor;

export const connectOperation = {
  name: "connections.connect",
  owner: "connections",
  description: "Connect source",
} satisfies OperationDescriptor;
