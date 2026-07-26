import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { SqliteStorage } from "./sqlite-storage.js";

describe("SqliteStorage", () => {
  it("persists runs and recovers crashed running tasks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "patience-"));
    const dbPath = join(dir, "test.db");

    const storage = new SqliteStorage({ path: dbPath });
    await storage.createRun({
      id: "run_1",
      agentName: "demo",
      agentVersion: "0.1.0",
      initialTaskType: "work",
      initialInput: { n: 1 },
    });
    await storage.updateRun("run_1", { status: "running" });
    await storage.createTask({
      id: "task_1",
      runId: "run_1",
      type: "work",
      input: { n: 1 },
      status: "running",
    });
    await storage.updateTask("task_1", {
      status: "running",
      attempt: 1,
      startedAt: new Date().toISOString(),
    });
    storage.close();

    const storage2 = new SqliteStorage({ path: dbPath });
    const run = await storage2.getRun("run_1");
    assert.equal(run?.status, "running");

    const recovered = await storage2.recoverRunningTasks();
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0]?.status, "queued");
    assert.equal(recovered[0]?.attempt, 0);

    const claimed = await storage2.claimNextTask({ workerId: "w1" });
    assert.equal(claimed?.id, "task_1");
    assert.equal(claimed?.status, "running");
    assert.equal(claimed?.attempt, 1);
    storage2.close();
  });

  it("unblocks dependency tasks after parents complete", async () => {
    const storage = new SqliteStorage({ path: ":memory:" });
    await storage.createRun({
      id: "run_2",
      agentName: "demo",
      agentVersion: "0.1.0",
      initialTaskType: "root",
      initialInput: {},
    });
    await storage.updateRun("run_2", { status: "running" });
    await storage.createTask({
      id: "a",
      runId: "run_2",
      type: "step",
      input: {},
      status: "completed",
      parentTaskId: null,
    });
    await storage.updateTask("a", {
      status: "completed",
      result: { ok: true },
      completedAt: new Date().toISOString(),
    });
    await storage.createTask({
      id: "b",
      runId: "run_2",
      type: "fanin",
      input: {},
      status: "blocked",
      dependsOn: ["a"],
    });

    const unblocked = await storage.findNewlyUnblockedTasks("run_2");
    assert.equal(unblocked.length, 1);
    assert.equal(unblocked[0]?.id, "b");
    assert.equal(unblocked[0]?.status, "queued");
    storage.close();
  });
});
