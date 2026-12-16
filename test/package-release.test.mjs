import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL("../scripts/package-release-macos.sh", import.meta.url),
);
const secrets = {
  CSC_LINK: "test-certificate",
  CSC_KEY_PASSWORD: "test-certificate-password",
  APPLE_ID: "test@example.com",
  APPLE_APP_SPECIFIC_PASSWORD: "test-app-password",
  APPLE_TEAM_ID: "TESTTEAMID",
};
const image = "dist/AnBridge-2.0.1-arm64.dmg";

function runPackaging({ credentials = secrets, status = "Accepted" } = {}) {
  const temp = mkdtempSync(path.join(os.tmpdir(), "bridge-package-test-"));
  try {
    const bin = path.join(temp, "bin");
    const log = path.join(temp, "commands");
    mkdirSync(bin);
    writeFileSync(log, "");
    const tool = path.join(bin, "tool");
    writeFileSync(
      tool,
      `#!/usr/bin/env node
const fs = require('node:fs');
const name = require('node:path').basename(process.argv[1]);
const args = process.argv.slice(2);
fs.appendFileSync(process.env.TEST_COMMANDS, JSON.stringify([name, ...args]) + '\\n');
if (name === 'npx') {
  fs.mkdirSync('dist/mac-arm64/AnBridge.app', { recursive: true });
  fs.writeFileSync(${JSON.stringify(image)}, 'test image');
}
if (name === 'xcrun' && args[0] === 'notarytool') {
  console.log(JSON.stringify({ id: 'test-submission', status: process.env.TEST_NOTARY_STATUS }));
}
if (name === 'plutil') {
  console.log(JSON.parse(fs.readFileSync(args.at(-1), 'utf8')).status);
}
`,
      { mode: 0o755 },
    );
    for (const name of [
      "npx",
      "codesign",
      "xcrun",
      "plutil",
      "spctl",
      "hdiutil",
    ])
      symlinkSync(tool, path.join(bin, name));
    const env = { ...process.env };
    for (const key of Object.keys(secrets)) delete env[key];
    const result = spawnSync("bash", [script], {
      cwd: temp,
      env: {
        ...env,
        ...credentials,
        PATH: `${bin}${path.delimiter}${env.PATH}`,
        TEST_COMMANDS: log,
        TEST_NOTARY_STATUS: status,
      },
      encoding: "utf8",
    });
    return {
      ...result,
      calls: readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(JSON.parse),
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

test("staples and verifies the same signed DMG submitted to Apple", () => {
  const { status, calls, stderr } = runPackaging();
  assert.equal(status, 0, stderr);
  assert.ok(calls[0].includes("--config.dmg.sign=true"));
  const apple = calls.filter(([tool]) => tool === "xcrun");
  assert.deepEqual(apple[0].slice(0, 4), [
    "xcrun",
    "notarytool",
    "submit",
    image,
  ]);
  assert.deepEqual(apple.slice(1), [
    ["xcrun", "stapler", "staple", image],
    ["xcrun", "stapler", "validate", image],
  ]);
  assert.equal(calls.find(([tool]) => tool === "spctl")?.at(-1), image);
});

test("stops before stapling when Apple rejects the DMG", () => {
  const { status, calls, stderr } = runPackaging({ status: "Invalid" });
  assert.notEqual(status, 0);
  assert.match(stderr, /Invalid/);
  assert.ok(!calls.some((call) => call[1] === "stapler"));
});

test("keeps the temporary-signing mode when all Apple credentials are absent", () => {
  const { status, calls, stderr } = runPackaging({ credentials: {} });
  assert.equal(status, 0, stderr);
  assert.ok(calls[0].includes("--config.mac.identity=-"));
  assert.ok(!calls.some(([tool]) => tool === "xcrun"));
});

test("rejects a partial Apple credential configuration before packaging", () => {
  const { status, calls, stderr } = runPackaging({
    credentials: { APPLE_ID: secrets.APPLE_ID },
  });
  assert.notEqual(status, 0);
  assert.match(stderr, /all five Apple/);
  assert.deepEqual(calls, []);
});
