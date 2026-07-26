import type { TaskHandlers } from "./context.js";
import type { ModelClient } from "./model.js";
import { UnconfiguredModelClient } from "./model.js";
import type { StorageAdapter } from "./storage.js";
import type { DefinedTool } from "./tools.js";
import type {
  ConcurrencyConfig,
  DependencyFailurePolicy,
  RetryConfig,
  TaskDefinitions,
} from "./types.js";

export interface AgentDefinition<T extends TaskDefinitions = TaskDefinitions> {
  name: string;
  version?: string;
  tasks: TaskHandlers<T>;
  storage?: StorageAdapter;
  model?: ModelClient;
  tools?: DefinedTool[];
  concurrency?: ConcurrencyConfig;
  retry?: RetryConfig;
  dependencyFailurePolicy?: DependencyFailurePolicy;
}

export interface Agent<T extends TaskDefinitions = TaskDefinitions> {
  readonly name: string;
  readonly version: string;
  readonly tasks: TaskHandlers<T>;
  readonly storage: StorageAdapter | undefined;
  readonly model: ModelClient;
  readonly tools: DefinedTool[];
  readonly concurrency: Required<ConcurrencyConfig> & {
    queues: Record<string, number>;
  };
  readonly retry: Required<RetryConfig>;
  readonly dependencyFailurePolicy: DependencyFailurePolicy;
}

const DEFAULT_RETRY: Required<RetryConfig> = {
  maxAttempts: 3,
  initialDelayMs: 1_000,
  maxDelayMs: 60_000,
  backoffFactor: 2,
  jitter: true,
};

const DEFAULT_CONCURRENCY = {
  global: 4,
  perRun: 4,
  queues: {} as Record<string, number>,
};

export function createAgent<T extends TaskDefinitions>(
  definition: AgentDefinition<T>,
): Agent<T> {
  if (!definition.name) {
    throw new Error("createAgent: name is required");
  }
  if (!definition.tasks || Object.keys(definition.tasks).length === 0) {
    throw new Error("createAgent: at least one task handler is required");
  }

  return {
    name: definition.name,
    version: definition.version ?? "0.0.0",
    tasks: definition.tasks,
    storage: definition.storage,
    model: definition.model ?? new UnconfiguredModelClient(),
    tools: definition.tools ?? [],
    concurrency: {
      global: definition.concurrency?.global ?? DEFAULT_CONCURRENCY.global,
      perRun: definition.concurrency?.perRun ?? DEFAULT_CONCURRENCY.perRun,
      queues: {
        ...DEFAULT_CONCURRENCY.queues,
        ...(definition.concurrency?.queues ?? {}),
      },
    },
    retry: {
      maxAttempts: definition.retry?.maxAttempts ?? DEFAULT_RETRY.maxAttempts,
      initialDelayMs:
        definition.retry?.initialDelayMs ?? DEFAULT_RETRY.initialDelayMs,
      maxDelayMs: definition.retry?.maxDelayMs ?? DEFAULT_RETRY.maxDelayMs,
      backoffFactor:
        definition.retry?.backoffFactor ?? DEFAULT_RETRY.backoffFactor,
      jitter: definition.retry?.jitter ?? DEFAULT_RETRY.jitter,
    },
    dependencyFailurePolicy: definition.dependencyFailurePolicy ?? "fail",
  };
}
