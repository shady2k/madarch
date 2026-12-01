import { definePlugin } from 'madarch-plugin-sdk';
import contract from './contract.json';
import { extract, planOutput } from './main.js';

await definePlugin({
  name: 'glossary',
  version: '1.0.0',
  // The graph's file vertices and their content, and no repository: the files producer alone reads the source.
  graph: true,
  contract: contract.outputs as never,
  extract,
  planOutput,
});
