#!/usr/bin/env node
/**
 * Checks both packages as they will be published: publint and attw on the packed tarballs, and the
 * list of files in them.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const run = (command, args, options = {}) =>
  execFileSync(command, args, { cwd: root, encoding: "utf8", ...options });
/** The local binary; bare `npx attw` would fetch an unrelated package */
const bin = (name, args) => run(join(root, "node_modules/.bin", name), args, { stdio: "inherit" });

const packages = [
  { dir: root, attw: ["--exclude-entrypoints", "llms.txt", "llms-full.txt"] },
  { dir: join(root, "packages/axios-adapter"), attw: [] }
];

for (const { dir, attw } of packages) {
  const out = mkdtempSync(join(tmpdir(), "acf-pack-"));
  try {
    // pnpm pack rewrites `workspace:` ranges, as in the release
    run("pnpm", ["pack", "--pack-destination", out], {
      cwd: dir,
      env: { ...process.env, npm_config_ignore_scripts: "true" }
    });
    const tarball = join(out, readdirSync(out)[0]);
    const files = run("tar", ["-tzf", tarball]).trim().split("\n");
    const unwanted = files.filter((file) => /\.map$|__tests__|\.test\.|\/src\//.test(file));
    if (unwanted.length > 0) throw new Error(`unwanted files: ${unwanted.join(", ")}`);
    console.log(`${tarball.split("/").pop()}: ${files.length} files`);
    bin("publint", ["run", tarball, "--strict"]);
    bin("attw", [tarball, ...attw]);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
