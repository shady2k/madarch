const storage = require("./storage-owners.json");
const contract = "packages/contracts/storage";
const owners = [storage.driver, ...Object.keys(storage.readers), contract];
const storageRules = [
  {
    name: "raw-storage-owner",
    severity: "error",
    from: { path: "^(packages|plugins|apps)/", pathNot: `^(${owners.join("|")})/` },
    to: { path: `^${contract}/` },
  },
];
module.exports = { storage, storageRules };
