import type {
  EventRecord,
  RunRecord,
  RunStatus,
  TaskRecord,
  TaskStatus,
  WaitCondition,
} from "./types.js";

export interface CreateRunInput {
  id: string;
  agentName: string;
  agentVersion: string;
  initialTaskType: string;
  initialInput: unknown;
  dependencyFailurePolicy?: "fail" | "run-with-partial-results";
}

export interface CreateTaskInput {
  id: string;
  runId: string;
  type: string;
  input: unknown;
  status: TaskStatus;
  priority?: number;
  queue?: string;
  parentTaskId?: string | null;
  dependsOn?: string[];
  dependsOnChildren?: boolean;
  group?: string | null;
  maxAttempts?: number;
  delayUntil?: string | null;
  deduplicationKey?: string | null;
  timeoutMs?: number | null;
  metadata?: Record<string, unknown>;
}

export interface ClaimNextTaskOptions {
  queues?: string[];
  runId?: string;
  workerId: string;
  now?: Date;
}

export interface UpdateTaskPatch {
  status?: TaskStatus;
  input?: unknown;
  result?: unknown | null;
  error?: TaskRecord["error"];
  attempt?: number;
  startedAt?: string | null;
  completedAt?: string | null;
  delayUntil?: string | null;
  waitCondition?: WaitCondition | null;
  checkpoint?: unknown | null;
  priority?: number;
  dependsOn?: string[];
  dependsOnChildren?: boolean;
  updatedAt?: string;
}

export interface UpdateRunPatch {
  status?: RunStatus;
  output?: unknown | null;
  error?: RunRecord["error"];
  startedAt?: string | null;
  completedAt?: string | null;
  updatedAt?: string;
}

export interface AppendEventInput {
  id: string;
  type: string;
  timestamp: string;
  runId: string;
  taskId?: string | null;
  payload?: unknown;
  traceId?: string | null;
  parentSpanId?: string | null;
}

/**
 * Storage adapter interface for durable run/task/event persistence.
 * Phase 1 ships with an in-memory implementation; SQLite follows in Phase 2.
 */
export interface StorageAdapter {
  createRun(input: CreateRunInput): Promise<RunRecord>;
  getRun(runId: string): Promise<RunRecord | null>;
  updateRun(runId: string, patch: UpdateRunPatch): Promise<RunRecord>;
  listRuns(): Promise<RunRecord[]>;

  createTask(input: CreateTaskInput): Promise<TaskRecord>;
  createTasks(inputs: CreateTaskInput[]): Promise<TaskRecord[]>;
  getTask(taskId: string): Promise<TaskRecord | null>;
  updateTask(taskId: string, patch: UpdateTaskPatch): Promise<TaskRecord>;
  listTasks(runId: string): Promise<TaskRecord[]>;
  listChildTasks(parentTaskId: string): Promise<TaskRecord[]>;

  /**
   * Atomically claim the next runnable task, or return null if none available.
   */
  claimNextTask(options: ClaimNextTaskOptions): Promise<TaskRecord | null>;

  appendEvent(input: AppendEventInput): Promise<EventRecord>;
  listEvents(runId: string): Promise<EventRecord[]>;

  getState(runId: string, key: string): Promise<unknown | undefined>;
  setState(runId: string, key: string, value: unknown): Promise<void>;
  hasState(runId: string, key: string): Promise<boolean>;

  /**
   * Find tasks that are blocked and whose dependencies are now satisfied.
   */
  findNewlyUnblockedTasks(runId?: string): Promise<TaskRecord[]>;

  /**
   * Find tasks ready to leave waiting/retrying based on time or other conditions.
   */
  findSchedulableTasks(now?: Date): Promise<TaskRecord[]>;

  /**
   * Requeue tasks left in `running` after a crash (at-least-once recovery).
   * Decrements attempt so the next claim uses a fresh try slot for that attempt.
   */
  recoverRunningTasks(options?: {
    olderThanMs?: number;
    now?: Date;
  }): Promise<TaskRecord[]>;
}
