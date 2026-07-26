export type TaskStatus =
  | "queued"
  | "blocked"
  | "running"
  | "waiting"
  | "retrying"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped";

export type RunStatus =
  | "pending"
  | "running"
  | "waiting"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";

export type DependencyFailurePolicy = "fail" | "run-with-partial-results";

export type TaskDefinitions = Record<
  string,
  {
    input: unknown;
    output: unknown;
  }
>;

export type TaskType<T extends TaskDefinitions> = keyof T & string;

export type TaskInput<
  T extends TaskDefinitions,
  K extends TaskType<T>,
> = T[K]["input"];

export type TaskOutput<
  T extends TaskDefinitions,
  K extends TaskType<T>,
> = T[K]["output"];

export interface EnqueueOptions {
  priority?: number;
  queue?: string;
  parentTaskId?: string;
  /** Specific task IDs, or the special value "children" for all direct children. */
  dependsOn?: string[] | "children";
  delayUntil?: Date;
  deduplicationKey?: string;
  maxAttempts?: number;
  timeoutMs?: number;
  metadata?: Record<string, unknown>;
  group?: string;
}

export interface EnqueueManyItem<
  T extends TaskDefinitions = TaskDefinitions,
  K extends TaskType<T> = TaskType<T>,
> {
  type: K;
  input: TaskInput<T, K>;
  options?: EnqueueOptions;
}

export interface TaskRecord {
  id: string;
  runId: string;
  type: string;
  input: unknown;
  status: TaskStatus;
  priority: number;
  queue: string;
  parentTaskId: string | null;
  dependsOn: string[];
  /** When true, depends on all direct children of parentTaskId. */
  dependsOnChildren: boolean;
  group: string | null;
  attempt: number;
  maxAttempts: number;
  result: unknown | null;
  error: SerializedError | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  delayUntil: string | null;
  deduplicationKey: string | null;
  timeoutMs: number | null;
  metadata: Record<string, unknown>;
  waitCondition: WaitCondition | null;
  checkpoint: unknown | null;
}

export interface SerializedError {
  name: string;
  message: string;
  retryable: boolean;
  retryAfterMs?: number;
  stack?: string;
  cause?: unknown;
}

export interface WaitCondition {
  event: string;
  correlationId?: string;
  until?: string;
}

export interface RunRecord {
  id: string;
  agentName: string;
  agentVersion: string;
  status: RunStatus;
  initialTaskType: string;
  initialInput: unknown;
  output: unknown | null;
  error: SerializedError | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  dependencyFailurePolicy: DependencyFailurePolicy;
}

export interface EventRecord {
  id: string;
  type: string;
  timestamp: string;
  runId: string;
  taskId: string | null;
  payload: unknown;
  traceId: string | null;
  parentSpanId: string | null;
}

export interface TaskReference {
  id: string;
  type: string;
  runId: string;
}

export interface CurrentTask {
  id: string;
  type: string;
  input: unknown;
  attempt: number;
  maxAttempts: number;
  parentTaskId: string | null;
  metadata: Record<string, unknown>;
  signal: AbortSignal;
}

export interface RunContext {
  id: string;
  agentName: string;
  status: RunStatus;
  initialTaskType: string;
  initialInput: unknown;
}

export interface ConcurrencyConfig {
  global?: number;
  perRun?: number;
  queues?: Record<string, number>;
}

export interface RetryConfig {
  maxAttempts?: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
  backoffFactor?: number;
  jitter?: boolean;
}

export type EventHandler = (event: EventRecord) => void | Promise<void>;

export type PatienceEventType =
  | "run.created"
  | "run.started"
  | "run.paused"
  | "run.resumed"
  | "run.completed"
  | "run.failed"
  | "run.cancelled"
  | "task.created"
  | "task.queued"
  | "task.blocked"
  | "task.started"
  | "task.checkpointed"
  | "task.waiting"
  | "task.retrying"
  | "task.completed"
  | "task.failed"
  | "task.cancelled"
  | "model.started"
  | "model.completed"
  | "model.failed"
  | "tool.started"
  | "tool.completed"
  | "tool.failed";
