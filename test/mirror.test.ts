import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { MirrorManager, type MirrorState } from "../src/mirror";

test("starts one mirror per selected device and stops it cleanly", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "anbridge-mirror-"));
  let manager: MirrorManager | undefined;
  try {
    const executable = path.join(root, "scrcpy");
    const log = path.join(root, "launch.json");
    await fs.writeFile(
      executable,
      `#!/usr/bin/env node\nrequire('fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify({args:process.argv.slice(2), adb:process.env.ADB, server:process.env.SCRCPY_SERVER_PATH}));\nprocess.on('SIGTERM',()=>process.exit(0));\nsetInterval(()=>{}, 1000);\n`,
      { mode: 0o755 },
    );
    const events: MirrorState[] = [];
    let stopped!: () => void;
    const stoppedPromise = new Promise<void>((resolve) => {
      stopped = resolve;
    });
    manager = new MirrorManager(
      { executable, adb: "/example/adb", serverPath: "/example/scrcpy-server" },
      (state) => {
        events.push(state);
        if (!state.active) stopped();
      },
    );
    await manager.start("device-123");
    await manager.start("device-123");
    assert.equal(manager.isActive("device-123"), true);
    // Wait for the fake program to record its arguments.
    for (let i = 0; i < 100; i++) {
      try {
        await fs.access(log);
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
    const recorded = JSON.parse(await fs.readFile(log, "utf8"));
    assert.deepEqual(recorded, {
      args: ["--serial", "device-123"],
      adb: "/example/adb",
      server: "/example/scrcpy-server",
    });
    manager.stop("device-123");
    await stoppedPromise;
    assert.equal(manager.isActive("device-123"), false);
    assert.deepEqual(
      events.map(({ active }) => active),
      [true, false],
    );
  } finally {
    manager?.stopAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("reports launch failure when the mirror executable is missing", async () => {
  const manager = new MirrorManager(
    { executable: "/missing/anbridge-scrcpy", adb: "adb" },
    () => {},
  );
  await assert.rejects(manager.start("device-123"));
  assert.equal(manager.isActive("device-123"), false);
});

test("reports an unexpected mirror exit and clears the device state", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "anbridge-mirror-error-"),
  );
  try {
    const executable = path.join(root, "scrcpy");
    await fs.writeFile(
      executable,
      "#!/bin/sh\necho 'device unavailable' >&2\nexit 1\n",
      { mode: 0o755 },
    );
    let finish!: (state: MirrorState) => void;
    const ended = new Promise<MirrorState>((resolve) => {
      finish = resolve;
    });
    const manager = new MirrorManager({ executable, adb: "adb" }, (state) => {
      if (!state.active) finish(state);
    });
    await manager.start("device-123");
    const state = await ended;
    assert.equal(state.active, false);
    assert.match(state.error ?? "", /device unavailable/);
    assert.equal(manager.isActive("device-123"), false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
