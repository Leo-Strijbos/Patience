import {
  createId,
  type Agent,
  type EventHandler,
  type EventRecord,
  type RunRecord,
  type StorageAdapter,
  type TaskDefinitions,
  type TaskInput,
  type TaskType,
  type WaitCondition,
} from "@patience/core";
import { MemoryStorage } from "@patience/storage-memory";
import { evaluateRunSettlement } from "./completion.js";
import { EventBus } from "./events.js";
import { executeTask } from "./worker.js";

export interface StartOptions {
  workers?: number;
  pollIntervalMs?: number;
}

export interface Runtime<T extends TaskDefinitions = TaskDefinitions> {
  readonly agent: Agent<T>;
  readonly storage: StorageAdapter;
  readonly events: {
    publish(
      event: string,
      payload: { correlationId?: string; data?: unknown },
    ): Promise<void>;
    stream(runId: string): AsyncGenerator<EventRecord>;
  };

  /** Start background workers (local process). */
  start(options?: StartOptions): Promise<void>;
  stop(): Promise<void>;

  /**
   * Create a run and optionally wait until it settles.
   * When workers are already started, this enqueues work and waits.
   * When not started, runs an ephemeral drain loop for convenience.
   */
  run<K extends TaskType<T>>(
    taskType: K,
    input: TaskInput<T, K>,
    options?: { wait?: boolean },
  ): Promise<RunRecord>;

  on(type: string, handler: EventHandler): () => void;

  runs: {
    get(runId: string): Promise<RunRecord | null>;
    pause(runId: string): Promise<RunRecord>;
    resume(runId: string): Promise<RunRecord>;
    cancel(runId: string): Promise<RunRecord>;
    wait(runId: string): Promise<RunRecord>;
  };

  tasks: {
    cancel(taskId: string): Promise<void>;
    retry(taskId: string): Promise<void>;
  };
}

export function createRuntime<T extends TaskDefinitions>(
  agent: Agent<T>,
  options?: { storage?: StorageAdapter },
): Runtime<T> {
  const storage = options?.storage ?? agent.storage ?? new MemoryStorage();
  const events = new EventBus(storage);

  let running = false;
  let stopRequested = false;
  const abortControllers = new Map<string, AbortController>();
  let workerLoops: Promise<void>[] = [];
  let schedulerLoop: Promise<void> | null = null;
  let pollIntervalMs = 25;
  let workerCount = agent.concurrency.global;

  async function emitRun(type: string, runId: string, payload?: unknown) {
    await events.emit({ type, runId, payload });
  }

  async function createRunWithRoot<K extends TaskType<T>>(
    taskType: K,
    input: TaskInput<T, K>,
  ): Promise<RunRecord> {
    if (!(taskType in agent.tasks)) {
      throw new Error(`Unknown task type: ${String(taskType)}`);
    }

    const runId = createId("run");
    const run = await storage.createRun({
      id: runId,
      agentName: agent.name,
      agentVersion: agent.version,
      initialTaskType: taskType,
      initialInput: input,
      dependencyFailurePolicy: agent.dependencyFailurePolicy,
    });

    await emitRun("run.created", runId, {
      agentName: agent.name,
      initialTaskType: taskType,
    });

    const task = await storage.createTask({
      id: createId("task"),
      runId,
      type: taskType,
      input,
      status: "queued",
      maxAttempts: agent.retry.maxAttempts,
      parentTaskId: null,
    });

    await events.emit({
      type: "task.created",
      runId,
      taskId: task.id,
      payload: { type: task.type },
    });
    await events.emit({
      type: "task.queued",
      runId,
      taskId: task.id,
      payload: { type: task.type },
    });

    await storage.updateRun(runId, {
      status: "running",
      startedAt: new Date().toISOString(),
    });
    await emitRun("run.started", runId);

    return (await storage.getRun(runId))!;
  }

  async function settleIfNeeded(runId: string): Promise<RunRecord | null> {
    const run = await storage.getRun(runId);
    if (!run) return null;
    if (
      run.status === "completed" ||
      run.status === "failed" ||
      run.status === "cancelled" ||
      run.status === "paused"
    ) {
      return run;
    }

    await storage.findNewlyUnblockedTasks(runId);
    await storage.findSchedulableTasks();

    const settlement = await evaluateRunSettlement(storage, run);
    if (settlement.kind === "continue") {
      return run;
    }
    if (settlement.kind === "waiting") {
      if (run.status !== "waiting") {
        await storage.updateRun(runId, { status: "waiting" });
        return (await storage.getRun(runId))!;
      }
      return run;
    }
    if (settlement.kind === "completed") {
      await storage.updateRun(runId, {
        status: "completed",
        output: settlement.output,
        completedAt: new Date().toISOString(),
      });
      await emitRun("run.completed", runId, { output: settlement.output });
      return (await storage.getRun(runId))!;
    }

    await storage.updateRun(runId, {
      status: "failed",
      error: settlement.error,
      completedAt: new Date().toISOString(),
    });
    await emitRun("run.failed", runId, { error: settlement.error });
    return (await storage.getRun(runId))!;
  }

  async function workerLoop(workerId: string): Promise<void> {
    while (!stopRequested) {
      const claimed = await storage.claimNextTask({ workerId });
      if (!claimed) {
        await sleep(pollIntervalMs);
        continue;
      }

      const controller = new AbortController();
      abortControllers.set(claimed.id, controller);
      try {
        await executeTask({
          agent,
          storage,
          events,
          task: claimed,
          signal: controller.signal,
        });
      } finally {
        abortControllers.delete(claimed.id);
      }

      await storage.findNewlyUnblockedTasks(claimed.runId);
      await settleIfNeeded(claimed.runId);
    }
  }

  async function schedulerTick(): Promise<void> {
    await storage.findSchedulableTasks();
    const runs = await storage.listRuns();
    for (const run of runs) {
      if (run.status === "running" || run.status === "waiting") {
        await storage.findNewlyUnblockedTasks(run.id);
        await settleIfNeeded(run.id);
      }
    }
  }

  async function drainUntilSettled(runId: string): Promise<RunRecord> {
    const ephemeralWorkers = Math.max(1, workerCount);
    const controllers: AbortController[] = [];
    let done = false;

    const loops = Array.from({ length: ephemeralWorkers }, (_, index) =>
      (async () => {
        const workerId = `ephemeral-${index}`;
        while (!done) {
          const claimed = await storage.claimNextTask({ workerId, runId });
          if (!claimed) {
            await settleIfNeeded(runId);
            const current = await storage.getRun(runId);
            if (
              current &&
              (current.status === "completed" ||
                current.status === "failed" ||
                current.status === "cancelled" ||
                current.status === "waiting" ||
                current.status === "paused")
            ) {
              return;
            }
            await sleep(pollIntervalMs);
            continue;
          }

          const controller = new AbortController();
          controllers.push(controller);
          abortControllers.set(claimed.id, controller);
          try {
            await executeTask({
              agent,
              storage,
              events,
              task: claimed,
              signal: controller.signal,
            });
          } finally {
            abortControllers.delete(claimed.id);
          }
          await storage.findNewlyUnblockedTasks(runId);
          await settleIfNeeded(runId);
        }
      })(),
    );

    await Promise.race([
      Promise.all(loops),
      (async () => {
        while (true) {
          const current = await settleIfNeeded(runId);
          if (
            current &&
            (current.status === "completed" ||
              current.status === "failed" ||
              current.status === "cancelled" ||
              current.status === "waiting" ||
              current.status === "paused")
          ) {
            done = true;
            return;
          }
          await sleep(pollIntervalMs);
        }
      })(),
    ]);

    done = true;
    await Promise.all(loops);
    return (await storage.getRun(runId))!;
  }

  const runtime: Runtime<T> = {
    agent,
    storage,
    events: {
      async publish(event, payload) {
        events.publish(event, payload);
        // Resume any waiting tasks matching this event.
        const runs = await storage.listRuns();
        for (const run of runs) {
          const tasks = await storage.listTasks(run.id);
          for (const task of tasks) {
            if (task.status !== "waiting" || !task.waitCondition) continue;
            if (!matchesWait(task.waitCondition, event, payload.correlationId)) {
              continue;
            }
            const nextInput =
              payload.data !== undefined &&
              typeof task.input === "object" &&
              task.input !== null
                ? { ...(task.input as object), ...(payload.data as object) }
                : payload.data !== undefined
                  ? payload.data
                  : task.input;

            await storage.updateTask(task.id, {
              status: "queued",
              waitCondition: null,
              input: nextInput,
            });
            await events.emit({
              type: "task.queued",
              runId: task.runId,
              taskId: task.id,
              payload: { resumedFrom: event },
            });
            if (run.status === "waiting") {
              await storage.updateRun(run.id, { status: "running" });
              await emitRun("run.resumed", run.id);
            }
          }
        }
        await events.emit({
          type: event,
          runId: runs[0]?.id ?? "system",
          payload,
        });
      },
      stream(runId: string) {
        return events.stream(runId);
      },
    },

    async start(startOptions = {}) {
      if (running) return;
      running = true;
      stopRequested = false;
      workerCount = startOptions.workers ?? agent.concurrency.global;
      pollIntervalMs = startOptions.pollIntervalMs ?? 25;

      // Crash recovery: requeue tasks left in `running` from a prior process.
      const recovered = await storage.recoverRunningTasks();
      for (const task of recovered) {
        await events.emit({
          type: "task.queued",
          runId: task.runId,
          taskId: task.id,
          payload: { recoveredFromCrash: true },
        });
        const run = await storage.getRun(task.runId);
        if (run && (run.status === "failed" || run.status === "waiting")) {
          await storage.updateRun(task.runId, { status: "running" });
        }
      }

      workerLoops = Array.from({ length: workerCount }, (_, index) =>
        workerLoop(`worker-${index}`),
      );
      schedulerLoop = (async () => {
        while (!stopRequested) {
          await schedulerTick();
          await sleep(pollIntervalMs);
        }
      })();
    },

    async stop() {
      stopRequested = true;
      await Promise.allSettled([...workerLoops, schedulerLoop].filter(Boolean));
      workerLoops = [];
      schedulerLoop = null;
      running = false;
    },

    async run(taskType, input, runOptions = { wait: true }) {
      const run = await createRunWithRoot(taskType, input);
      const shouldWait = runOptions.wait !== false;

      if (!shouldWait) {
        if (!running) {
          // Fire-and-forget still needs someone to process work.
          void this.start();
        }
        return run;
      }

      if (running) {
        return this.runs.wait(run.id);
      }

      return drainUntilSettled(run.id);
    },

    on(type, handler) {
      return events.on(type, handler);
    },

    runs: {
      async get(runId) {
        return storage.getRun(runId);
      },

      async pause(runId) {
        const run = await storage.updateRun(runId, { status: "paused" });
        await emitRun("run.paused", runId);
        return run;
      },

      async resume(runId) {
        const run = await storage.updateRun(runId, { status: "running" });
        await emitRun("run.resumed", runId);
        return run;
      },

      async cancel(runId) {
        const tasks = await storage.listTasks(runId);
        for (const task of tasks) {
          if (
            task.status === "queued" ||
            task.status === "blocked" ||
            task.status === "retrying" ||
            task.status === "waiting"
          ) {
            await storage.updateTask(task.id, {
              status: "cancelled",
              completedAt: new Date().toISOString(),
            });
            await events.emit({
              type: "task.cancelled",
              runId,
              taskId: task.id,
            });
          }
          if (task.status === "running") {
            abortControllers.get(task.id)?.abort(new Error("Run cancelled"));
          }
        }
        const run = await storage.updateRun(runId, {
          status: "cancelled",
          completedAt: new Date().toISOString(),
        });
        await emitRun("run.cancelled", runId);
        return run;
      },

      async wait(runId) {
        while (true) {
          const current = await settleIfNeeded(runId);
          if (
            current &&
            (current.status === "completed" ||
              current.status === "failed" ||
              current.status === "cancelled")
          ) {
            return current;
          }
          await sleep(pollIntervalMs);
        }
      },
    },

    tasks: {
      async cancel(taskId) {
        const task = await storage.getTask(taskId);
        if (!task) throw new Error(`Task not found: ${taskId}`);
        if (task.status === "running") {
          abortControllers.get(taskId)?.abort(new Error("Task cancelled"));
        }
        await storage.updateTask(taskId, {
          status: "cancelled",
          completedAt: new Date().toISOString(),
        });
        await events.emit({
          type: "task.cancelled",
          runId: task.runId,
          taskId,
        });
        await settleIfNeeded(task.runId);
      },

      async retry(taskId) {
        const task = await storage.getTask(taskId);
        if (!task) throw new Error(`Task not found: ${taskId}`);
        await storage.updateTask(taskId, {
          status: "queued",
          error: null,
          delayUntil: null,
          completedAt: null,
        });
        await events.emit({
          type: "task.queued",
          runId: task.runId,
          taskId,
          payload: { manualRetry: true },
        });
        const run = await storage.getRun(task.runId);
        if (run && (run.status === "failed" || run.status === "waiting")) {
          await storage.updateRun(task.runId, { status: "running" });
        }
      },
    },
  };

  return runtime;
}

function matchesWait(
  condition: WaitCondition,
  event: string,
  correlationId?: string,
): boolean {
  if (condition.event !== event) return false;
  if (condition.correlationId && correlationId) {
    return condition.correlationId === correlationId;
  }
  return true;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
