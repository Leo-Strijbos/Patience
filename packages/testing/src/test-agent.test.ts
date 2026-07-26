import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAgent } from "@patience/core";
import { testAgent } from "./test-agent.js";

describe("testAgent", () => {
  it("supports mocked model responses and task assertions", async () => {
    type Tasks = {
      plan: { input: { goal: string }; output: { steps: string[] } };
      step: { input: { instruction: string }; output: { ok: boolean } };
    };

    const agent = createAgent<Tasks>({
      name: "testable",
      tasks: {
        plan: async (ctx, task) => {
          const planned = await ctx.model.generateObject<{ steps: string[] }>({
            schema: { type: "object" },
            prompt: `plan ${task.input.goal}`,
          });
          for (const instruction of planned.object.steps) {
            await ctx.enqueue("step", { instruction });
          }
          return planned.object;
        },
        step: async () => ({ ok: true }),
      },
    });

    const result = await testAgent(agent)
      .withModelResponse("plan", { steps: ["one", "two"] })
      .run("plan", { goal: "demo" });

    result.expectRun().toBeCompleted();
    result.expectTask("step").toHaveBeenEnqueuedTimes(2);
    const plan = result.tasks.find((task) => task.type === "plan");
    assert.deepEqual(plan?.result, { steps: ["one", "two"] });
  });
});
