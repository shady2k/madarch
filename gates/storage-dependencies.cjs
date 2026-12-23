const storage = require("./storage-owners.json");
const contract = "packages/contracts/storage";
const owners = [storage.driver, ...Object.keys(storage.readers), contract];
const adapterPaths = Object.values(storage.adapters).map(
  ({ file }) => file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$",
);
const allowedSources = [...owners.map((dir) => dir + "/"), ...adapterPaths].join("|");
const storageRules = (NM, noDep, err) => [
  {
    name: "raw-storage-owner",
    severity: "error",
    from: { path: "^(packages|plugins|apps)/", pathNot: `^(${allowedSources})` },
    to: { path: `^${contract}/` },
  },
  noDep("no-storage-deps-pg", `^${storage.driver}/`, "pg"),
  noDep("no-storage-deps-other", "(?!)", "(postgres|better-sqlite3|sqlite|typegraph|@nicia-ai/typegraph)"),
  err("no-storage-deps-drizzle", { path: "^(packages|plugins|apps)/" }, { path: `${NM}drizzle-orm($|/)` }),
];
module.exports = { storageRules };
