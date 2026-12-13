import { dirname, resolve } from 'node:path';
import { KnowledgeProduct } from '../knowledge/product.js';
import { revokeOpenBotKey } from '../knowledge/openbot-access.js';
import { productsHome, type DraftEnv } from './home.js';
import { productInHome } from './list.js';
import { knowledgeRootOf } from './store.js';

export function localOpenBot(homeOption: string | undefined, environment: DraftEnv = process.env) {
  const home = resolve(productsHome(environment, homeOption));
  const env = homeOption === undefined ? environment : { ...environment, MADARCH_HOME: dirname(home) };
  return {
    async issue(input: { folder: string; ownerName?: string }) {
      const identity = productInHome(input.folder, home);
      if (identity === undefined) throw new Error('Choose a product folder in the local products home.');
      const product = new KnowledgeProduct({ productFolder: identity.folder, storeRoot: knowledgeRootOf(home), env });
      try { return await product.issueOpenBot(input.ownerName); }
      finally { await product.close(); }
    },
    async revoke(input: { fingerprint: string }) {
      return revokeOpenBotKey(env, input.fingerprint);
    },
  };
}
