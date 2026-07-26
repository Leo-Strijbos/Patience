import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAgent, PermanentError, RetryableError } from "@patience/core";
import { MemoryStorage } from "@patience/storage-memory";
import { createRuntime } from "./runtime.js";

describe("Patience runtime", () => {
  it("runs a fan-out / fan-in workflow without asking an LLM if it is done", async () => {
    type Tasks = {
      plan: { input: { goal: string }; output: { steps: number } };
      executeStep: { input: { instruction: string }; output: { result: string } };
      writeReport: { input: { goal: string }; output: { report: string } };
    };

    const agent = createAgent<Tasks>({
      name: "research-agent",
      storage: new MemoryStorage(),
      tasks: {
        plan: async (ctx, task) => {
          for (const step of ["A", "B", "C"]) {
            await ctx.enqueue("executeStep", {
              instruction: `${step}: ${task.input.goal}`,
            });
          }
          await ctx.enqueue(
            "writeReport",
            { goal: task.input.goal },
            { dependsOn: "children" },
          );
          return { steps: 3 };
        },
        executeStep: async (_ctx, task) => ({
          result: `done:${task.input.instruction}`,
        }),
        writeReport: async (ctx, task) => {
          const research = await ctx.results.children();
          return {
            report: `${task.input.goal} :: ${research
              .map((r) => (r.result as { result: string }).result)
              .join(" | ")}`,
          };
        },
      },
    });

    const runtime = createRuntime(agent);
    const run = await runtime.run("plan", {
      goal: "Analyse AI coding assistants",
    });

    assert.equal(run.status, "completed");
    assert.match(String((run.output as { report: string }).report), /Analyse AI/);
    assert.match(String((run.output as { report: string }).report), /done:A/);

    const tasks = await runtime.storage.listTasks(run.id);
    assert.equal(tasks.filter((t) => t.type === "executeStep").length, 3);
    assert.equal(tasks.filter((t) => t.status === "completed").length, 5);
  });

  it("retries retryable failures and then completes", async () => {
    type Tasks = {
      flaky: { input: { n: number }; output: { ok: boolean } };
    };

    let attempts = 0;
    const agent = createAgent<Tasks>({
      name: "retry-agent",
      storage: new MemoryStorage(),
      retry: { maxAttempts: 3, initialDelayMs: 1, maxDelayMs: 1, jitter: false },
      tasks: {
        flaky: async () => {
          attempts += 1;
          if (attempts < 3) {
            throw new RetryableError("not yet", { retryAfterMs: 1 });
          }
          return { ok: true };
        },
      },
    });

    const runtime = createRuntime(agent);
    const run = await runtime.run("flaky", { n: 1 });
    assert.equal(run.status, "completed");
    assert.deepEqual(run.output, { ok: true });
    assert.equal(attempts, 3);
  });

  it("fails permanently without retrying PermanentError", async () => {
    type Tasks = {
      bad: { input: Record<string, never>; output: { ok: boolean } };
    };

    let attempts = 0;
    const agent = createAgent<Tasks>({
      name: "perm-agent",
      storage: new MemoryStorage(),
      retry: { maxAttempts: 5, initialDelayMs: 1 },
      tasks: {
        bad: async () => {
          attempts += 1;
          throw new PermanentError("nope");
        },
      },
    });

    const runtime = createRuntime(agent);
    const run = await runtime.run("bad", {});
    assert.equal(run.status, "failed");
    assert.equal(attempts, 1);
  });

  it("streams lifecycle events", async () => {
    type Tasks = {
      hello: { input: { name: string }; output: { greeting: string } };
    };

    const agent = createAgent<Tasks>({
      name: "event-agent",
      storage: new MemoryStorage(),
      tasks: {
        hello: async (_ctx, task) => ({ greeting: `hi ${task.input.name}` }),
      },
    });

    const runtime = createRuntime(agent);
    const seen: string[] = [];
    runtime.on("*", (event) => {
      seen.push(event.type);
    });

    const run = await runtime.run("hello", { name: "Patience" });
    assert.equal(run.status, "completed");
    assert.ok(seen.includes("run.created"));
    assert.ok(seen.includes("task.completed"));
    assert.ok(seen.includes("run.completed"));
  });
});
