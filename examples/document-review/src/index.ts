import { createAgent, RetryableError } from "@patience/core";
import { startInspector } from "@patience/inspector";
import { createRuntime } from "@patience/runtime";
import { SqliteStorage } from "@patience/storage-sqlite";

/**
 * Document-review agent.
 * Demonstrates: batch task creation, retries, checkpoints, durable SQLite runs.
 */

type Tasks = {
  ingest: {
    input: { title: string; sections: string[] };
    output: { sectionCount: number };
  };
  reviewSection: {
    input: { title: string; section: string; index: number };
    output: { notes: string };
  };
  finalize: {
    input: { title: string };
    output: { review: string };
  };
};

const storage = new SqliteStorage({ path: "document-review.db" });

let flakyFails = 0;

const agent = createAgent<Tasks>({
  name: "document-review",
  storage,
  retry: { maxAttempts: 3, initialDelayMs: 5, maxDelayMs: 20, jitter: false },
  tasks: {
    ingest: async (ctx, task) => {
      await ctx.checkpoint({ phase: "splitting", count: task.input.sections.length });

      const sectionTasks = await ctx.enqueueMany(
        task.input.sections.map((section, index) => ({
          type: "reviewSection" as const,
          input: { title: task.input.title, section, index },
        })),
      );

      await ctx.enqueue(
        "finalize",
        { title: task.input.title },
        { dependsOn: sectionTasks.map((sectionTask) => sectionTask.id) },
      );

      return { sectionCount: task.input.sections.length };
    },

    reviewSection: async (ctx, task) => {
      // First section fails once to exercise retries.
      if (task.input.index === 0 && flakyFails < 1) {
        flakyFails += 1;
        throw new RetryableError("Transient review backend error", {
          retryAfterMs: 5,
        });
      }

      await ctx.checkpoint({
        phase: "reviewed",
        index: task.input.index,
      });

      return {
        notes: `Section ${task.input.index + 1}: ${task.input.section.slice(0, 48)}…`,
      };
    },

    finalize: async (ctx, task) => {
      const children = await ctx.results.children();
      const notes = children
        .map((child) => `- ${(child.result as { notes: string }).notes}`)
        .join("\n");
      return {
        review: `# Review: ${task.input.title}\n\n${notes}\n`,
      };
    },
  },
});

const runtime = createRuntime(agent, { storage });
const inspector = await startInspector({ storage, runtime, port: 8787 });

console.log(`Inspector: ${inspector.url}`);

const run = await runtime.run("ingest", {
  title: "Patience Design Notes",
  sections: [
    "Queue-based agents replace opaque loops with explicit work.",
    "Tasks may fan out, wait, retry, and fan back in.",
    "SQLite keeps local runs durable across process restarts.",
  ],
});

console.log("\nRun:", run.id, run.status);
console.log((run.output as { review: string }).review);
console.log("SQLite file: document-review.db");
console.log("Inspector still running — press Ctrl+C to exit.");

await new Promise(() => undefined);
