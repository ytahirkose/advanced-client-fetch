#!/usr/bin/env node
// Fails when version strings in the docs or the demo drift from the two package.json files.
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const core = JSON.parse(read("package.json")).version;
const adapter = JSON.parse(read("packages/axios-adapter/package.json")).version;
const line = (version) => `${version.split(".").slice(0, 2).join(".")}.x`;

/** [file, required substrings] */
const checks = [
  ["CHANGELOG.md", [`## [${core}]`, `advanced-client-fetch-axios-adapter\` ${adapter}`]],
  ["RELEASE_NOTES.md", [`\`advanced-client-fetch\` ${core}`, `-adapter\` ${adapter}`]],
  ["MIGRATION.md", [`Upgrading to ${core}`]],
  ["AGENTS.md", [`v${core}`]],
  ["llms.txt", [`v${core}`]],
  ["llms-full.txt", [`# advanced-client-fetch ${core} `, `v${core}`]],
  ["SECURITY.md", [`${line(core)} (latest ${core})`, `${line(adapter)} supported`]],
  ["packages/axios-adapter/SECURITY.md", [`| ${line(adapter)} `, `${line(core)} supported`]],
  [
    "demo/index.html",
    [
      `advanced-client-fetch v${core}`,
      `esm.sh/advanced-client-fetch@${core}`,
      `advanced-client-fetch-axios-adapter@${adapter}`
    ]
  ]
];

// Any other pin of one of the packages in these files is stale
const pins = /advanced-client-fetch(-axios-adapter)?(?:@| v)(\d+\.\d+\.\d+)/g;
const pinned = ["README.md", "AGENTS.md", "llms.txt", "demo/index.html", "docs/GUIDE.md"];

const problems = [];
for (const [file, required] of checks) {
  const text = read(file);
  for (const needle of required) {
    if (!text.includes(needle)) problems.push(`${file}: missing "${needle}"`);
  }
}
for (const file of pinned) {
  for (const [pin, isAdapter, version] of read(file).matchAll(pins)) {
    if (version !== (isAdapter ? adapter : core)) problems.push(`${file}: stale version ${pin}`);
  }
}

if (problems.length > 0) {
  console.error(`check-versions: FAIL (${core}, adapter ${adapter})\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(`check-versions: OK (${core}, adapter ${adapter})`);
