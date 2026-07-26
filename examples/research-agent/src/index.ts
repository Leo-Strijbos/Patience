import { createAgent } from "@patience/core";
import { createRuntime } from "@patience/runtime";
import { MemoryStorage } from "@patience/storage-memory";

type Tasks = {
  plan: {
    input: { goal: string };
    output: { steps: number };
  };
  executeStep: {
    input: { instruction: string };
    output: { result: string };
  };
  writeReport: {
    input: { goal: string };
    output: { report: string };
  };
};

const agent = createAgent<Tasks>({
  name: "research-agent",
  storage: new MemoryStorage(),
  tasks: {
    plan: async (ctx, task) => {
      const steps = [
        "research_product",
        "research_market",
        "research_competitors",
      ];

      for (const step of steps) {
        await ctx.enqueue("executeStep", {
          instruction: `${step} for ${task.input.goal}`,
        });
      }

      await ctx.enqueue(
        "writeReport",
        { goal: task.input.goal },
        { dependsOn: "children" },
      );

      return { steps: steps.length };
    },

    executeStep: async (_ctx, task) => {
      // Stand-in for real research / model calls.
      return { result: `Findings for: ${task.input.instruction}` };
    },

    writeReport: async (ctx, task) => {
      const research = await ctx.results.children();
      const body = research.map((item) => `- ${item.result.result}`).join("\n");
      return {
        report: `# Report\n\nGoal: ${task.input.goal}\n\n${body}\n`,
      };
    },
  },
});

const runtime = createRuntime(agent);

runtime.on("task.completed", (event) => {
  console.log(`✓ task ${event.taskId} completed`);
});

const run = await runtime.run("plan", {
  goal: "Analyse the market for AI coding assistants",
});

console.log("\nRun:", run.id, run.status);
console.log((run.output as { report: string }).report);
