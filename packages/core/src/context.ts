import type { ModelClient } from "./model.js";
import type { ToolRegistry } from "./tools.js";
import type {
  CurrentTask,
  EnqueueManyItem,
  EnqueueOptions,
  RunContext,
  TaskDefinitions,
  TaskInput,
  TaskReference,
  TaskType,
  WaitCondition,
} from "./types.js";

export interface StateStore {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  /**
   * Run `fn` at most once for the given key within the run.
   * Useful for making side-effecting work idempotent across retries.
   */
  once<T>(key: string, fn: () => Promise<T> | T): Promise<T>;
}

export interface ResultReader {
  get<T = unknown>(taskId: string): Promise<T | undefined>;
  children<T = unknown>(): Promise<Array<{ taskId: string; type: string; result: T }>>;
}

export interface TaskContext<T extends TaskDefinitions = TaskDefinitions> {
  run: RunContext;
  task: CurrentTask;
  model: ModelClient;
  tools: ToolRegistry;
  state: StateStore;
  results: ResultReader;
  enqueue<K extends TaskType<T>>(
    taskType: K,
    input: TaskInput<T, K>,
    options?: EnqueueOptions,
  ): Promise<TaskReference>;
  enqueueMany(
    tasks: Array<EnqueueManyItem<T, TaskType<T>>>,
  ): Promise<TaskReference[]>;
  emit(name: string, data: unknown): Promise<void>;
  checkpoint(data: unknown): Promise<void>;
  waitFor(event: WaitCondition): Promise<never>;
  cancelTask(taskId: string): Promise<void>;
}

export type TaskHandler<
  T extends TaskDefinitions,
  K extends TaskType<T>,
> = (
  ctx: TaskContext<T>,
  task: { input: TaskInput<T, K> } & Omit<CurrentTask, "input">,
) => Promise<T[K]["output"]> | T[K]["output"];

export type TaskHandlers<T extends TaskDefinitions> = {
  [K in TaskType<T>]: TaskHandler<T, K>;
};
