/* eslint-disable @typescript-eslint/no-require-imports -- a CommonJS preload for tsx, not app code */
// Offline tests only: lets a module guarded by `import "server-only"` load under tsx (Next.js
// provides that package at build time; it is not installed as a dependency). The guard stays in
// the source, so a client-component import still fails the real build.
const Module = require("node:module");
const path = require("node:path");
const empty = path.join(__dirname, "empty.cjs");
const orig = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === "server-only") return empty;
  return orig.call(this, request, ...rest);
};
