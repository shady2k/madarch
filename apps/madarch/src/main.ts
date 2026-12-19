import { createKernel } from "@madarch/kernel";
import { createPostgres } from "@madarch/plugin-postgres";

const pgUrl = process.env.MADARCH_PG_URL?.trim();
const kernel = pgUrl
  ? createKernel({
      plugins: [createPostgres({ connectionString: pgUrl })],
      grants: { postgres: { read: [], provide: ["storage.v1"] } },
    })
  : createKernel({ plugins: [], grants: {} });

try {
  await kernel.start();
  console.log(kernel.health());
} finally {
  await kernel.stop();
}
