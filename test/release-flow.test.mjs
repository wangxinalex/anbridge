import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
import { fileURLToPath, pathToFileURL } from "node:url";

const project = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

for (const [message, expected] of [
  ["fix: correct a bug", "release=true\nversion=1.0.4\n"],
  ["feat: add a feature", "release=true\nversion=1.1.0\n"],
  ["feat!: remove an API", "release=true\nversion=2.0.0\n"],
  ["docs: update readme", "release=false\n"],
]) {
  test(`release planning from v1.0.3: ${message}`, () => {
    const temp = mkdtempSync(path.join(os.tmpdir(), "anbridge-release-test-"));
    try {
      const repo = path.join(temp, "repo");
      const remote = path.join(temp, "remote.git");
      mkdirSync(repo);
      const git = (...args) =>
        execFileSync("git", args, { cwd: repo, stdio: "pipe" });
      execFileSync("git", ["init", "--bare", "--initial-branch=main", remote], {
        stdio: "pipe",
      });
      git("init", "--initial-branch=main");
      git("config", "user.email", "test@example.com");
      git("config", "user.name", "Test");
      git("remote", "add", "origin", remote);
      git("commit", "--allow-empty", "-m", "initial release");
      git("tag", "v1.0.3");
      git("commit", "--allow-empty", "-m", message);
      git("push", "--tags", "origin", "main");
      symlinkSync(
        path.join(project, "node_modules"),
        path.join(repo, "node_modules"),
        "dir",
      );
      writeFileSync(
        path.join(repo, ".releaserc.json"),
        JSON.stringify({
          branches: ["main"],
          repositoryUrl: pathToFileURL(remote).href,
          plugins: [
            [
              "@semantic-release/commit-analyzer",
              { preset: "conventionalcommits" },
            ],
            [
              "@semantic-release/release-notes-generator",
              { preset: "conventionalcommits" },
            ],
          ],
        }),
      );
      const output = path.join(temp, "output");
      const env = { ...process.env, GITHUB_OUTPUT: output, CI: "" };
      for (const key of Object.keys(env))
        if (key.startsWith("GITHUB_") && key !== "GITHUB_OUTPUT")
          delete env[key];
      execFileSync(
        process.execPath,
        [path.join(project, "scripts/plan-release.mjs")],
        { cwd: repo, env, stdio: "pipe" },
      );
      assert.equal(readFileSync(output, "utf8"), expected);
      if (message.startsWith("fix:")) {
        assert.throws(
          () =>
            execFileSync(
              process.execPath,
              [path.join(project, "scripts/publish-release.mjs")],
              {
                cwd: repo,
                env: { ...env, RELEASE_VERSION: "9.9.9" },
                stdio: "pipe",
              },
            ),
          /Release changed while building/,
        );
        assert.equal(git("tag", "--list").toString().trim(), "v1.0.3");
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
}
