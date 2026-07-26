import {
  isRetryableError,
  serializeError,
  ToolRegistry,
  type Agent,
  type StorageAdapter,
  type TaskDefinitions,
  type TaskRecord,
} from "@patience/core";
import type { EventBus } from "./events.js";
import { computeRetryDelayMs } from "./retries.js";
import { createTaskContext } from "./task-context.js";
import { createTracedModelClient } from "./traced-model.js";
import { isWaitForSignal } from "./wait-error.js";

export async function executeTask<T extends TaskDefinitions>(options: {
  agent: Agent<T>;
  storage: StorageAdapter;
  events: EventBus;
  task: TaskRecord;
  signal: AbortSignal;
}): Promise<void> {
  const { agent, storage, events, task, signal } = options;
  const handler = agent.tasks[task.type];
  if (!handler) {
    await failPermanently(storage, events, task, `No handler for task type: ${task.type}`);
    return;
  }

  await events.emit({
    type: "task.started",
    runId: task.runId,
    taskId: task.id,
    payload: { type: task.type, attempt: task.attempt },
  });

  const run = await storage.getRun(task.runId);
  if (!run) {
    await failPermanently(storage, events, task, `Run not found: ${task.runId}`);
    return;
  }

  const tools = new ToolRegistry(agent.tools);
  const model = createTracedModelClient(agent.model, events, {
    runId: task.runId,
    taskId: task.id,
  });
  const ctx = createTaskContext({
    agent,
    storage,
    events,
    model,
    tools,
    run: {
      id: run.id,
      agentName: run.agentName,
      status: run.status,
      initialTaskType: run.initialTaskType,
      initialInput: run.initialInput,
    },
    task: {
      id: task.id,
      type: task.type,
      input: task.input,
      attempt: task.attempt,
      maxAttempts: task.maxAttempts,
      parentTaskId: task.parentTaskId,
      metadata: task.metadata,
      signal,
    },
  });

  try {
    const result = await Promise.race([
      handler(ctx, {
        id: task.id,
        type: task.type,
        input: task.input as never,
        attempt: task.attempt,
        maxAttempts: task.maxAttempts,
        parentTaskId: task.parentTaskId,
        metadata: task.metadata,
        signal,
      }),
      abortPromise(signal),
      timeoutPromise(task.timeoutMs, signal),
    ]);

    await storage.updateTask(task.id, {
      status: "completed",
      result,
      completedAt: new Date().toISOString(),
      error: null,
    });
    await events.emit({
      type: "task.completed",
      runId: task.runId,
      taskId: task.id,
      payload: { type: task.type, result },
    });
  } catch (error) {
    if (isWaitForSignal(error)) {
      await storage.updateTask(task.id, {
        status: "waiting",
        waitCondition: error.condition,
      });
      await events.emit({
        type: "task.waiting",
        runId: task.runId,
        taskId: task.id,
        payload: { condition: error.condition },
      });
      return;
    }

    if (signal.aborted) {
      await storage.updateTask(task.id, {
        status: "cancelled",
        completedAt: new Date().toISOString(),
        error: serializeError(error),
      });
      await events.emit({
        type: "task.cancelled",
        runId: task.runId,
        taskId: task.id,
      });
      return;
    }

    const retryable = isRetryableError(error);
    const canRetry = retryable && task.attempt < task.maxAttempts;

    if (canRetry) {
      const delayMs = computeRetryDelayMs(agent, task.attempt, error);
      const delayUntil = new Date(Date.now() + delayMs).toISOString();
      await storage.updateTask(task.id, {
        status: "retrying",
        error: serializeError(error),
        delayUntil,
      });
      await events.emit({
        type: "task.retrying",
        runId: task.runId,
        taskId: task.id,
        payload: {
          attempt: task.attempt,
          maxAttempts: task.maxAttempts,
          delayUntil,
          error: serializeError(error),
        },
      });
      return;
    }

    await storage.updateTask(task.id, {
      status: "failed",
      error: serializeError(error),
      completedAt: new Date().toISOString(),
    });
    await events.emit({
      type: "task.failed",
      runId: task.runId,
      taskId: task.id,
      payload: { error: serializeError(error) },
    });
  }
}

async function failPermanently(
  storage: StorageAdapter,
  events: EventBus,
  task: TaskRecord,
  message: string,
): Promise<void> {
  const error = serializeError(new Error(message));
  error.retryable = false;
  await storage.updateTask(task.id, {
    status: "failed",
    error,
    completedAt: new Date().toISOString(),
  });
  await events.emit({
    type: "task.failed",
    runId: task.runId,
    taskId: task.id,
    payload: { error },
  });
}

function abortPromise(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    signal.addEventListener(
      "abort",
      () => reject(signal.reason ?? new Error("Aborted")),
      { once: true },
    );
  });
}

function timeoutPromise(timeoutMs: number | null, signal: AbortSignal): Promise<never> {
  if (timeoutMs == null) {
    return new Promise(() => undefined);
  }
  return new Promise((_, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Task timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
      },
      { once: true },
    );
  });
}
