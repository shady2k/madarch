const storage = require("./storage-owners.json");
const contract = "packages/contracts/storage";
const owners = [storage.driver, ...Object.keys(storage.readers), contract];
const adapterPaths = Object.values(storage.adapters).map(
  ({ file }) => file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$",
);
const allowedSources = [...owners.map((dir) => dir + "/"), ...adapterPaths].join("|");
const storageRules = [
  {
    name: "raw-storage-owner",
    severity: "error",
    from: { path: "^(packages|plugins|apps)/", pathNot: `^(${allowedSources})` },
    to: { path: `^${contract}/` },
  },
];
module.exports = { storage, storageRules };
