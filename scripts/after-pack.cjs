const fs = require("node:fs");
const path = require("node:path");

exports.default = async function afterPack(context) {
  const projectRoot = path.resolve(__dirname, "..");
  const standaloneSrc = path.join(projectRoot, ".next", "standalone");
  const standaloneDest = path.join(context.appOutDir, "resources", "standalone");

  if (!fs.existsSync(path.join(standaloneSrc, "server.js"))) {
    throw new Error(`Missing standalone server at ${standaloneSrc}`);
  }

  fs.rmSync(standaloneDest, { recursive: true, force: true });
  fs.cpSync(standaloneSrc, standaloneDest, { recursive: true, dereference: true });
  console.log(`Copied standalone server + node_modules to ${standaloneDest}`);
};
