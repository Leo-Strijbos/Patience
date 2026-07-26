import {
  createId,
  ToolRegistry,
  type Agent,
  type CurrentTask,
  type EnqueueManyItem,
  type EnqueueOptions,
  type ModelClient,
  type ResultReader,
  type RunContext,
  type StateStore,
  type StorageAdapter,
  type TaskContext,
  type TaskDefinitions,
  type TaskInput,
  type TaskReference,
  type TaskType,
  type WaitCondition,
} from "@patience/core";
import type { EventBus } from "./events.js";
import { WaitForSignal } from "./wait-error.js";

export function createTaskContext<T extends TaskDefinitions>(options: {
  agent: Agent<T>;
  storage: StorageAdapter;
  events: EventBus;
  run: RunContext;
  task: CurrentTask;
  model: ModelClient;
  tools: ToolRegistry;
}): TaskContext<T> {
  const { agent, storage, events, run, task, model, tools } = options;

  const state: StateStore = {
    async get<TValue = unknown>(key: string): Promise<TValue | undefined> {
      return (await storage.getState(run.id, key)) as TValue | undefined;
    },
    async set(key: string, value: unknown): Promise<void> {
      await storage.setState(run.id, key, value);
    },
    async once<TValue>(key: string, fn: () => Promise<TValue> | TValue): Promise<TValue> {
      const marker = `__once:${key}`;
      if (await storage.hasState(run.id, marker)) {
        return (await storage.getState(run.id, marker)) as TValue;
      }
      const value = await fn();
      await storage.setState(run.id, marker, value);
      return value;
    },
  };

  const results: ResultReader = {
    async get<TValue = unknown>(taskId: string): Promise<TValue | undefined> {
      const record = await storage.getTask(taskId);
      if (!record || record.status !== "completed") return undefined;
      return record.result as TValue;
    },
    async children<TValue = unknown>() {
      // Prefer direct children of the current task. If none completed yet,
      // fall back to completed siblings under the same parent — the common
      // pattern for a fan-in task that used `dependsOn: "children"`.
      const ownChildren = await storage.listChildTasks(task.id);
      const completedOwn = ownChildren.filter((child) => child.status === "completed");
      if (completedOwn.length > 0) {
        return completedOwn.map((child) => ({
          taskId: child.id,
          type: child.type,
          result: child.result as TValue,
        }));
      }

      if (!task.parentTaskId) return [];

      const siblings = await storage.listChildTasks(task.parentTaskId);
      return siblings
        .filter((child) => child.id !== task.id && child.status === "completed")
        .map((child) => ({
          taskId: child.id,
          type: child.type,
          result: child.result as TValue,
        }));
    },
  };

  async function enqueueOne<K extends TaskType<T>>(
    taskType: K,
    input: TaskInput<T, K>,
    enqueueOptions: EnqueueOptions = {},
  ): Promise<TaskReference> {
    if (!(taskType in agent.tasks)) {
      throw new Error(`Unknown task type: ${String(taskType)}`);
    }

    const dependsOnChildren = enqueueOptions.dependsOn === "children";
    const dependsOn =
      Array.isArray(enqueueOptions.dependsOn) ? enqueueOptions.dependsOn : [];
    const hasDeps = dependsOnChildren || dependsOn.length > 0;
    const parentTaskId = enqueueOptions.parentTaskId ?? task.id;

    const record = await storage.createTask({
      id: createId("task"),
      runId: run.id,
      type: taskType,
      input,
      status: hasDeps ? "blocked" : "queued",
      priority: enqueueOptions.priority,
      queue: enqueueOptions.queue,
      parentTaskId,
      dependsOn,
      dependsOnChildren,
      group: enqueueOptions.group,
      maxAttempts: enqueueOptions.maxAttempts ?? agent.retry.maxAttempts,
      delayUntil: enqueueOptions.delayUntil?.toISOString() ?? null,
      deduplicationKey: enqueueOptions.deduplicationKey,
      timeoutMs: enqueueOptions.timeoutMs,
      metadata: enqueueOptions.metadata,
    });

    await events.emit({
      type: "task.created",
      runId: run.id,
      taskId: record.id,
      payload: { type: record.type, status: record.status },
    });
    await events.emit({
      type: hasDeps ? "task.blocked" : "task.queued",
      runId: run.id,
      taskId: record.id,
      payload: { type: record.type },
    });

    return { id: record.id, type: record.type, runId: record.runId };
  }

  return {
    run,
    task,
    model,
    tools,
    state,
    results,
    enqueue: enqueueOne,
    async enqueueMany(items: Array<EnqueueManyItem<T, TaskType<T>>>) {
      const refs: TaskReference[] = [];
      for (const item of items) {
        refs.push(await enqueueOne(item.type, item.input, item.options));
      }
      return refs;
    },
    async emit(name: string, data: unknown) {
      await events.emit({
        type: name,
        runId: run.id,
        taskId: task.id,
        payload: data,
      });
    },
    async checkpoint(data: unknown) {
      await storage.updateTask(task.id, { checkpoint: data });
      await events.emit({
        type: "task.checkpointed",
        runId: run.id,
        taskId: task.id,
        payload: { checkpoint: data },
      });
    },
    async waitFor(condition: WaitCondition): Promise<never> {
      throw new WaitForSignal(condition);
    },
    async cancelTask(taskId: string) {
      const existing = await storage.getTask(taskId);
      if (!existing || existing.runId !== run.id) {
        throw new Error(`Task not found in run: ${taskId}`);
      }
      if (
        existing.status === "completed" ||
        existing.status === "failed" ||
        existing.status === "cancelled"
      ) {
        return;
      }
      await storage.updateTask(taskId, {
        status: "cancelled",
        completedAt: new Date().toISOString(),
      });
      await events.emit({
        type: "task.cancelled",
        runId: run.id,
        taskId,
      });
    },
  };
}
