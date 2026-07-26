import {
  createAgent,
  type Agent,
  type AgentDefinition,
  type TaskDefinitions,
  type TaskInput,
  type TaskType,
} from "@patience/core";
import { createRuntime } from "@patience/runtime";
import { MemoryStorage } from "@patience/storage-memory";
import { FakeModelClient } from "./fake-model.js";

export interface TestRunResult {
  id: string;
  status: string;
  output: unknown;
  error: unknown;
  tasks: Awaited<ReturnType<MemoryStorage["listTasks"]>>;
  events: Awaited<ReturnType<MemoryStorage["listEvents"]>>;
  expectTask(type: string): {
    toHaveBeenEnqueuedTimes(count: number): void;
    toHaveCompletedTimes(count: number): void;
  };
  expectRun(): {
    toBeCompleted(): void;
    toHaveFailed(): void;
    toBeWaiting(): void;
  };
  snapshot(): {
    types: string[];
    statuses: Record<string, string>;
    edges: Array<{ parent: string | null; child: string; type: string }>;
  };
}

export interface TestAgentBuilder<T extends TaskDefinitions> {
  withModelResponse(key: string, response: unknown): TestAgentBuilder<T>;
  withModelError(error: Error): TestAgentBuilder<T>;
  run<K extends TaskType<T>>(
    taskType: K,
    input: TaskInput<T, K>,
  ): Promise<TestRunResult>;
}

export function testAgent<T extends TaskDefinitions>(
  agentOrDefinition: Agent<T> | AgentDefinition<T>,
): TestAgentBuilder<T> {
  const fakeModel = new FakeModelClient();
  const base =
    "tasks" in agentOrDefinition && !("concurrency" in agentOrDefinition)
      ? createAgent(agentOrDefinition as AgentDefinition<T>)
      : (agentOrDefinition as Agent<T>);

  const builder: TestAgentBuilder<T> = {
    withModelResponse(key, response) {
      fakeModel.withModelResponse(key, response);
      return builder;
    },
    withModelError(error) {
      fakeModel.enqueueError(error);
      return builder;
    },
    async run(taskType, input) {
      const storage = new MemoryStorage();
      const agent = createAgent({
        name: base.name,
        version: base.version,
        tasks: base.tasks,
        tools: base.tools,
        concurrency: base.concurrency,
        retry: {
          ...base.retry,
          initialDelayMs: 1,
          maxDelayMs: 1,
          jitter: false,
        },
        dependencyFailurePolicy: base.dependencyFailurePolicy,
        storage,
        model: fakeModel,
      });

      const runtime = createRuntime(agent, { storage });
      const run = await runtime.run(taskType, input);
      const tasks = await storage.listTasks(run.id);
      const events = await storage.listEvents(run.id);

      return {
        id: run.id,
        status: run.status,
        output: run.output,
        error: run.error,
        tasks,
        events,
        expectTask(type: string) {
          return {
            toHaveBeenEnqueuedTimes(count: number) {
              const matches = tasks.filter((task) => task.type === type);
              if (matches.length !== count) {
                throw new Error(
                  `Expected ${count} enqueued "${type}" tasks, found ${matches.length}`,
                );
              }
            },
            toHaveCompletedTimes(count: number) {
              const matches = tasks.filter(
                (task) => task.type === type && task.status === "completed",
              );
              if (matches.length !== count) {
                throw new Error(
                  `Expected ${count} completed "${type}" tasks, found ${matches.length}`,
                );
              }
            },
          };
        },
        expectRun() {
          return {
            toBeCompleted() {
              if (run.status !== "completed") {
                throw new Error(`Expected completed run, got ${run.status}`);
              }
            },
            toHaveFailed() {
              if (run.status !== "failed") {
                throw new Error(`Expected failed run, got ${run.status}`);
              }
            },
            toBeWaiting() {
              if (run.status !== "waiting") {
                throw new Error(`Expected waiting run, got ${run.status}`);
              }
            },
          };
        },
        snapshot() {
          return {
            types: tasks.map((task) => task.type),
            statuses: Object.fromEntries(
              tasks.map((task) => [task.id, task.status]),
            ),
            edges: tasks.map((task) => ({
              parent: task.parentTaskId,
              child: task.id,
              type: task.type,
            })),
          };
        },
      };
    },
  };

  return builder;
}
