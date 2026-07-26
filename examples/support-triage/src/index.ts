import { createAgent } from "@patience/core";
import { createRuntime } from "@patience/runtime";
import { MemoryStorage } from "@patience/storage-memory";
import { FakeModelClient } from "@patience/testing";

/**
 * Customer-support triage agent.
 * Demonstrates: conditional task creation, structured outputs, human escalation.
 */

type Tasks = {
  classify: {
    input: { message: string };
    output: { category: "billing" | "technical" | "other"; confidence: number };
  };
  handleBilling: {
    input: { message: string };
    output: { reply: string };
  };
  handleTechnical: {
    input: { message: string };
    output: { reply: string };
  };
  escalate: {
    input: { message: string; reason: string; approved?: boolean };
    output: { reply: string; escalated: boolean };
  };
};

const model = new FakeModelClient().enqueueObject({
  category: "technical",
  confidence: 0.42,
});

const agent = createAgent<Tasks>({
  name: "support-triage",
  storage: new MemoryStorage(),
  model,
  tasks: {
    classify: async (ctx, task) => {
      const { object } = await ctx.model.generateObject<{
        category: "billing" | "technical" | "other";
        confidence: number;
      }>({
        schema: {
          type: "object",
          properties: {
            category: { type: "string" },
            confidence: { type: "number" },
          },
        },
        prompt: `Classify support message: ${task.input.message}`,
      });

      if (object.confidence < 0.6) {
        await ctx.enqueue("escalate", {
          message: task.input.message,
          reason: "low_confidence",
        });
      } else if (object.category === "billing") {
        await ctx.enqueue("handleBilling", { message: task.input.message });
      } else if (object.category === "technical") {
        await ctx.enqueue("handleTechnical", { message: task.input.message });
      } else {
        await ctx.enqueue("escalate", {
          message: task.input.message,
          reason: "unknown_category",
        });
      }

      return object;
    },

    handleBilling: async (_ctx, task) => ({
      reply: `Billing specialist reply for: ${task.input.message}`,
    }),

    handleTechnical: async (_ctx, task) => ({
      reply: `Technical specialist reply for: ${task.input.message}`,
    }),

    escalate: async (ctx, task) => {
      if (!task.input.approved) {
        console.log("Waiting for human approval…");
        console.log(`Publish: report.approved for ${task.id}`);
        return ctx.waitFor({
          event: "report.approved",
          correlationId: task.id,
        });
      }
      return {
        reply: `Escalated to human queue: ${task.input.message}`,
        escalated: true,
      };
    },
  },
});

const runtime = createRuntime(agent);
const runPromise = runtime.run("classify", {
  message: "My API keys stopped working after the deploy",
});

// Simulate a human approving the escalation shortly after wait begins.
const interval = setInterval(async () => {
  const runs = await runtime.storage.listRuns();
  const run = runs[0];
  if (!run) return;
  const tasks = await runtime.storage.listTasks(run.id);
  const waiting = tasks.find((task) => task.status === "waiting");
  if (!waiting) return;
  clearInterval(interval);
  await runtime.events.publish("report.approved", {
    correlationId: waiting.id,
    data: { approved: true },
  });
}, 20);

const run = await runPromise;
clearInterval(interval);

console.log("Run:", run.id, run.status);
console.log("Output:", run.output);
const tasks = await runtime.storage.listTasks(run.id);
console.log(
  "Tasks:",
  tasks.map((task) => `${task.type}:${task.status}`).join(", "),
);
