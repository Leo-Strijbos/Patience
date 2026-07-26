import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createAgent } from "@patience/core";
import { SqliteStorage } from "@patience/storage-sqlite";
import { createRuntime } from "./runtime.js";

describe("runtime + sqlite", () => {
  it("completes a durable run and recovers after simulated crash", async () => {
    const dir = mkdtempSync(join(tmpdir(), "patience-rt-"));
    const dbPath = join(dir, "test.db");
    const storage = new SqliteStorage({ path: dbPath });

    type Tasks = {
      work: { input: { n: number }; output: { n: number } };
    };

    const agent = createAgent<Tasks>({
      name: "durable",
      storage,
      tasks: {
        work: async (_ctx, task) => ({ n: task.input.n }),
      },
    });

    const runtime = createRuntime(agent, { storage });
    const run = await runtime.run("work", { n: 7 });
    assert.equal(run.status, "completed");
    assert.deepEqual(run.output, { n: 7 });

    const tasks = await storage.listTasks(run.id);
    await storage.updateTask(tasks[0]!.id, {
      status: "running",
      startedAt: new Date().toISOString(),
      attempt: 1,
      completedAt: null,
      result: null,
    });
    await storage.updateRun(run.id, {
      status: "running",
      completedAt: null,
      output: null,
    });
    storage.close();

    const storage2 = new SqliteStorage({ path: dbPath });
    const agent2 = createAgent<Tasks>({
      name: "durable",
      storage: storage2,
      tasks: {
        work: async (_ctx, task) => ({ n: task.input.n * 2 }),
      },
    });
    const runtime2 = createRuntime(agent2, { storage: storage2 });
    await runtime2.start({ workers: 1 });
    const settled = await runtime2.runs.wait(run.id);
    assert.equal(settled.status, "completed");
    assert.deepEqual(settled.output, { n: 14 });
    await runtime2.stop();
    storage2.close();
  });
});
