import type {
  AppendEventInput,
  ClaimNextTaskOptions,
  CreateRunInput,
  CreateTaskInput,
  EventRecord,
  RunRecord,
  StorageAdapter,
  TaskRecord,
  UpdateRunPatch,
  UpdateTaskPatch,
} from "@patience/core";

function nowIso(date = new Date()): string {
  return date.toISOString();
}

function cloneTask(task: TaskRecord): TaskRecord {
  return structuredClone(task);
}

function cloneRun(run: RunRecord): RunRecord {
  return structuredClone(run);
}

function isTerminalDependency(
  status: TaskRecord["status"],
  allowPartial: boolean,
): boolean {
  if (status === "completed" || status === "skipped") return true;
  if (status === "cancelled") return true;
  if (status === "failed") return allowPartial;
  return false;
}

function isDependencySatisfied(
  task: TaskRecord,
  tasksById: Map<string, TaskRecord>,
  childrenByParent: Map<string, TaskRecord[]>,
  allowPartial: boolean,
): boolean {
  if (task.dependsOnChildren) {
    if (!task.parentTaskId) return true;
    const children = childrenByParent.get(task.parentTaskId) ?? [];
    const siblings = children.filter((child) => child.id !== task.id);
    if (siblings.length === 0) return false;
    return siblings.every((child) =>
      isTerminalDependency(child.status, allowPartial),
    );
  }

  if (task.dependsOn.length === 0) return true;

  return task.dependsOn.every((depId) => {
    const dep = tasksById.get(depId);
    if (!dep) return false;
    return isTerminalDependency(dep.status, allowPartial);
  });
}

function isRunnableNow(task: TaskRecord, now: Date): boolean {
  if (task.status !== "queued" && task.status !== "retrying") {
    return false;
  }
  if (task.delayUntil && new Date(task.delayUntil).getTime() > now.getTime()) {
    return false;
  }
  return true;
}

export class MemoryStorage implements StorageAdapter {
  private readonly runs = new Map<string, RunRecord>();
  private readonly tasks = new Map<string, TaskRecord>();
  private readonly events: EventRecord[] = [];
  private readonly state = new Map<string, Map<string, unknown>>();
  private readonly dedupeKeys = new Map<string, string>();
  private claimLock = Promise.resolve();

  async createRun(input: CreateRunInput): Promise<RunRecord> {
    const timestamp = nowIso();
    const run: RunRecord = {
      id: input.id,
      agentName: input.agentName,
      agentVersion: input.agentVersion,
      status: "pending",
      initialTaskType: input.initialTaskType,
      initialInput: input.initialInput,
      output: null,
      error: null,
      createdAt: timestamp,
      updatedAt: timestamp,
      startedAt: null,
      completedAt: null,
      dependencyFailurePolicy: input.dependencyFailurePolicy ?? "fail",
    };
    this.runs.set(run.id, run);
    return cloneRun(run);
  }

  async getRun(runId: string): Promise<RunRecord | null> {
    const run = this.runs.get(runId);
    return run ? cloneRun(run) : null;
  }

  async updateRun(runId: string, patch: UpdateRunPatch): Promise<RunRecord> {
    const run = this.runs.get(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    Object.assign(run, patch, { updatedAt: patch.updatedAt ?? nowIso() });
    return cloneRun(run);
  }

  async listRuns(): Promise<RunRecord[]> {
    return [...this.runs.values()].map(cloneRun);
  }

  async createTask(input: CreateTaskInput): Promise<TaskRecord> {
    const [task] = await this.createTasks([input]);
    if (!task) throw new Error("Failed to create task");
    return task;
  }

  async createTasks(inputs: CreateTaskInput[]): Promise<TaskRecord[]> {
    const timestamp = nowIso();
    const created: TaskRecord[] = [];

    for (const input of inputs) {
      if (input.deduplicationKey) {
        const key = `${input.runId}:${input.deduplicationKey}`;
        const existingId = this.dedupeKeys.get(key);
        if (existingId) {
          const existing = this.tasks.get(existingId);
          if (existing) {
            created.push(cloneTask(existing));
            continue;
          }
        }
        this.dedupeKeys.set(key, input.id);
      }

      const task: TaskRecord = {
        id: input.id,
        runId: input.runId,
        type: input.type,
        input: input.input,
        status: input.status,
        priority: input.priority ?? 0,
        queue: input.queue ?? "default",
        parentTaskId: input.parentTaskId ?? null,
        dependsOn: input.dependsOn ?? [],
        dependsOnChildren: input.dependsOnChildren ?? false,
        group: input.group ?? null,
        attempt: 0,
        maxAttempts: input.maxAttempts ?? 3,
        result: null,
        error: null,
        createdAt: timestamp,
        updatedAt: timestamp,
        startedAt: null,
        completedAt: null,
        delayUntil: input.delayUntil ?? null,
        deduplicationKey: input.deduplicationKey ?? null,
        timeoutMs: input.timeoutMs ?? null,
        metadata: input.metadata ?? {},
        waitCondition: null,
        checkpoint: null,
      };

      this.tasks.set(task.id, task);
      created.push(cloneTask(task));
    }

    return created;
  }

  async getTask(taskId: string): Promise<TaskRecord | null> {
    const task = this.tasks.get(taskId);
    return task ? cloneTask(task) : null;
  }

  async updateTask(taskId: string, patch: UpdateTaskPatch): Promise<TaskRecord> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    Object.assign(task, patch, { updatedAt: patch.updatedAt ?? nowIso() });
    return cloneTask(task);
  }

  async listTasks(runId: string): Promise<TaskRecord[]> {
    return [...this.tasks.values()]
      .filter((task) => task.runId === runId)
      .map(cloneTask);
  }

  async listChildTasks(parentTaskId: string): Promise<TaskRecord[]> {
    return [...this.tasks.values()]
      .filter((task) => task.parentTaskId === parentTaskId)
      .map(cloneTask);
  }

  async claimNextTask(options: ClaimNextTaskOptions): Promise<TaskRecord | null> {
    const release = this.withLock();
    try {
      await release.wait;
      const now = options.now ?? new Date();
      const candidates = [...this.tasks.values()]
        .filter((task) => {
          if (options.runId && task.runId !== options.runId) return false;
          if (options.queues && !options.queues.includes(task.queue)) return false;
          const run = this.runs.get(task.runId);
          if (!run || run.status === "paused" || run.status === "cancelled") {
            return false;
          }
          return isRunnableNow(task, now);
        })
        .sort((a, b) => {
          if (b.priority !== a.priority) return b.priority - a.priority;
          return a.createdAt.localeCompare(b.createdAt);
        });

      const next = candidates[0];
      if (!next) return null;

      next.status = "running";
      next.attempt += 1;
      next.startedAt = nowIso(now);
      next.updatedAt = nowIso(now);
      next.error = null;
      return cloneTask(next);
    } finally {
      release.unlock();
    }
  }

  async appendEvent(input: AppendEventInput): Promise<EventRecord> {
    const event: EventRecord = {
      id: input.id,
      type: input.type,
      timestamp: input.timestamp,
      runId: input.runId,
      taskId: input.taskId ?? null,
      payload: input.payload ?? null,
      traceId: input.traceId ?? null,
      parentSpanId: input.parentSpanId ?? null,
    };
    this.events.push(event);
    return structuredClone(event);
  }

  async listEvents(runId: string): Promise<EventRecord[]> {
    return this.events
      .filter((event) => event.runId === runId)
      .map((event) => structuredClone(event));
  }

  async getState(runId: string, key: string): Promise<unknown | undefined> {
    return this.state.get(runId)?.get(key);
  }

  async setState(runId: string, key: string, value: unknown): Promise<void> {
    let bag = this.state.get(runId);
    if (!bag) {
      bag = new Map();
      this.state.set(runId, bag);
    }
    bag.set(key, value);
  }

  async hasState(runId: string, key: string): Promise<boolean> {
    return this.state.get(runId)?.has(key) ?? false;
  }

  async findNewlyUnblockedTasks(runId?: string): Promise<TaskRecord[]> {
    const tasksById = this.tasks;
    const childrenByParent = new Map<string, TaskRecord[]>();
    for (const task of this.tasks.values()) {
      if (!task.parentTaskId) continue;
      const list = childrenByParent.get(task.parentTaskId) ?? [];
      list.push(task);
      childrenByParent.set(task.parentTaskId, list);
    }

    const unblocked: TaskRecord[] = [];
    for (const task of this.tasks.values()) {
      if (runId && task.runId !== runId) continue;
      if (task.status !== "blocked") continue;
      const run = this.runs.get(task.runId);
      const allowPartial = run?.dependencyFailurePolicy === "run-with-partial-results";
      if (isDependencySatisfied(task, tasksById, childrenByParent, allowPartial)) {
        task.status = "queued";
        task.updatedAt = nowIso();
        unblocked.push(cloneTask(task));
      }
    }
    return unblocked;
  }

  async findSchedulableTasks(now = new Date()): Promise<TaskRecord[]> {
    const ready: TaskRecord[] = [];
    for (const task of this.tasks.values()) {
      if (task.status === "retrying" && isRunnableNow(task, now)) {
        task.status = "queued";
        task.updatedAt = nowIso(now);
        ready.push(cloneTask(task));
      }
    }
    return ready;
  }

  async recoverRunningTasks(options?: {
    olderThanMs?: number;
    now?: Date;
  }): Promise<TaskRecord[]> {
    const now = options?.now ?? new Date();
    const olderThanMs = options?.olderThanMs ?? 0;
    const recovered: TaskRecord[] = [];

    for (const task of this.tasks.values()) {
      if (task.status !== "running") continue;
      if (olderThanMs > 0 && task.startedAt) {
        const age = now.getTime() - new Date(task.startedAt).getTime();
        if (age < olderThanMs) continue;
      }
      task.status = "queued";
      task.attempt = Math.max(0, task.attempt - 1);
      task.startedAt = null;
      task.updatedAt = nowIso(now);
      recovered.push(cloneTask(task));
    }
    return recovered;
  }

  private withLock(): { wait: Promise<void>; unlock: () => void } {
    let unlock!: () => void;
    const next = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const wait = this.claimLock;
    this.claimLock = this.claimLock.then(() => next);
    return { wait, unlock };
  }
}
