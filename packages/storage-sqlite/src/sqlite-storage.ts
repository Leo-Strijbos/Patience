import { DatabaseSync } from "node:sqlite";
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
import { MIGRATIONS } from "./schema.js";

type SqlRow = Record<string, unknown>;

function nowIso(date = new Date()): string {
  return date.toISOString();
}

function jsonStringify(value: unknown): string | null {
  if (value === undefined) return null;
  return JSON.stringify(value);
}

function jsonParse<T>(value: unknown, fallback: T): T {
  if (value == null || value === "") return fallback;
  if (typeof value !== "string") return value as T;
  return JSON.parse(value) as T;
}

function rowToRun(row: SqlRow): RunRecord {
  return {
    id: String(row.id),
    agentName: String(row.agent_name),
    agentVersion: String(row.agent_version),
    status: row.status as RunRecord["status"],
    initialTaskType: String(row.initial_task_type),
    initialInput: jsonParse(row.initial_input, null),
    output: jsonParse(row.output, null),
    error: jsonParse(row.error, null),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    startedAt: row.started_at == null ? null : String(row.started_at),
    completedAt: row.completed_at == null ? null : String(row.completed_at),
    dependencyFailurePolicy:
      (row.dependency_failure_policy as RunRecord["dependencyFailurePolicy"]) ??
      "fail",
  };
}

function rowToTask(row: SqlRow): TaskRecord {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    type: String(row.type),
    input: jsonParse(row.input, null),
    status: row.status as TaskRecord["status"],
    priority: Number(row.priority ?? 0),
    queue: String(row.queue ?? "default"),
    parentTaskId: row.parent_task_id == null ? null : String(row.parent_task_id),
    dependsOn: jsonParse<string[]>(row.depends_on, []),
    dependsOnChildren: Boolean(row.depends_on_children),
    group: row.group_name == null ? null : String(row.group_name),
    attempt: Number(row.attempt ?? 0),
    maxAttempts: Number(row.max_attempts ?? 3),
    result: jsonParse(row.result, null),
    error: jsonParse(row.error, null),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    startedAt: row.started_at == null ? null : String(row.started_at),
    completedAt: row.completed_at == null ? null : String(row.completed_at),
    delayUntil: row.delay_until == null ? null : String(row.delay_until),
    deduplicationKey:
      row.deduplication_key == null ? null : String(row.deduplication_key),
    timeoutMs: row.timeout_ms == null ? null : Number(row.timeout_ms),
    metadata: jsonParse<Record<string, unknown>>(row.metadata, {}),
    waitCondition: jsonParse(row.wait_condition, null),
    checkpoint: jsonParse(row.checkpoint, null),
  };
}

function rowToEvent(row: SqlRow): EventRecord {
  return {
    id: String(row.id),
    type: String(row.type),
    timestamp: String(row.timestamp),
    runId: String(row.run_id),
    taskId: row.task_id == null ? null : String(row.task_id),
    payload: jsonParse(row.payload, null),
    traceId: row.trace_id == null ? null : String(row.trace_id),
    parentSpanId:
      row.parent_span_id == null ? null : String(row.parent_span_id),
  };
}

function isTerminalDependency(
  status: TaskRecord["status"],
  allowPartial: boolean,
): boolean {
  if (status === "completed" || status === "skipped" || status === "cancelled") {
    return true;
  }
  if (status === "failed") return allowPartial;
  return false;
}

export interface SqliteStorageOptions {
  /** File path, or ":memory:" for tests. */
  path?: string;
}

export class SqliteStorage implements StorageAdapter {
  private readonly db: DatabaseSync;

  constructor(options: SqliteStorageOptions = {}) {
    this.db = new DatabaseSync(options.path ?? "patience.db");
    this.db.exec(MIGRATIONS);
  }

  close(): void {
    this.db.close();
  }

  async createRun(input: CreateRunInput): Promise<RunRecord> {
    const timestamp = nowIso();
    this.db
      .prepare(
        `INSERT INTO runs (
          id, agent_name, agent_version, status, initial_task_type, initial_input,
          output, error, created_at, updated_at, started_at, completed_at,
          dependency_failure_policy
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, NULL, ?)`,
      )
      .run(
        input.id,
        input.agentName,
        input.agentVersion,
        "pending",
        input.initialTaskType,
        jsonStringify(input.initialInput),
        timestamp,
        timestamp,
        input.dependencyFailurePolicy ?? "fail",
      );
    return (await this.getRun(input.id))!;
  }

  async getRun(runId: string): Promise<RunRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM runs WHERE id = ?`)
      .get(runId) as SqlRow | undefined;
    return row ? rowToRun(row) : null;
  }

  async updateRun(runId: string, patch: UpdateRunPatch): Promise<RunRecord> {
    const current = await this.getRun(runId);
    if (!current) throw new Error(`Run not found: ${runId}`);
    const next: RunRecord = {
      ...current,
      ...patch,
      updatedAt: patch.updatedAt ?? nowIso(),
    };
    this.db
      .prepare(
        `UPDATE runs SET
          status = ?, output = ?, error = ?, updated_at = ?,
          started_at = ?, completed_at = ?
         WHERE id = ?`,
      )
      .run(
        next.status,
        jsonStringify(next.output),
        jsonStringify(next.error),
        next.updatedAt,
        next.startedAt,
        next.completedAt,
        runId,
      );
    return next;
  }

  async listRuns(): Promise<RunRecord[]> {
    const rows = this.db
      .prepare(`SELECT * FROM runs ORDER BY created_at DESC`)
      .all() as SqlRow[];
    return rows.map(rowToRun);
  }

  async createTask(input: CreateTaskInput): Promise<TaskRecord> {
    const [task] = await this.createTasks([input]);
    if (!task) throw new Error("Failed to create task");
    return task;
  }

  async createTasks(inputs: CreateTaskInput[]): Promise<TaskRecord[]> {
    const timestamp = nowIso();
    const created: TaskRecord[] = [];
    const insert = this.db.prepare(
      `INSERT INTO tasks (
        id, run_id, type, input, status, priority, queue, parent_task_id,
        depends_on, depends_on_children, group_name, attempt, max_attempts,
        result, error, created_at, updated_at, started_at, completed_at,
        delay_until, deduplication_key, timeout_ms, metadata, wait_condition, checkpoint
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, ?, ?, NULL, NULL, ?, ?, ?, ?, NULL, NULL)`,
    );

    this.db.exec("BEGIN");
    try {
      for (const input of inputs) {
        if (input.deduplicationKey) {
          const existing = this.db
            .prepare(
              `SELECT * FROM tasks WHERE run_id = ? AND deduplication_key = ?`,
            )
            .get(input.runId, input.deduplicationKey) as SqlRow | undefined;
          if (existing) {
            created.push(rowToTask(existing));
            continue;
          }
        }

        insert.run(
          input.id,
          input.runId,
          input.type,
          jsonStringify(input.input),
          input.status,
          input.priority ?? 0,
          input.queue ?? "default",
          input.parentTaskId ?? null,
          jsonStringify(input.dependsOn ?? []),
          input.dependsOnChildren ? 1 : 0,
          input.group ?? null,
          input.maxAttempts ?? 3,
          timestamp,
          timestamp,
          input.delayUntil ?? null,
          input.deduplicationKey ?? null,
          input.timeoutMs ?? null,
          jsonStringify(input.metadata ?? {}),
        );
        created.push((await this.getTask(input.id))!);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return created;
  }

  async getTask(taskId: string): Promise<TaskRecord | null> {
    const row = this.db
      .prepare(`SELECT * FROM tasks WHERE id = ?`)
      .get(taskId) as SqlRow | undefined;
    return row ? rowToTask(row) : null;
  }

  async updateTask(taskId: string, patch: UpdateTaskPatch): Promise<TaskRecord> {
    const current = await this.getTask(taskId);
    if (!current) throw new Error(`Task not found: ${taskId}`);
    const next: TaskRecord = {
      ...current,
      ...patch,
      updatedAt: patch.updatedAt ?? nowIso(),
    };
    this.db
      .prepare(
        `UPDATE tasks SET
          status = ?, input = ?, result = ?, error = ?, attempt = ?,
          started_at = ?, completed_at = ?, delay_until = ?, wait_condition = ?,
          checkpoint = ?, priority = ?, depends_on = ?, depends_on_children = ?,
          updated_at = ?
         WHERE id = ?`,
      )
      .run(
        next.status,
        jsonStringify(next.input),
        jsonStringify(next.result),
        jsonStringify(next.error),
        next.attempt,
        next.startedAt,
        next.completedAt,
        next.delayUntil,
        jsonStringify(next.waitCondition),
        jsonStringify(next.checkpoint),
        next.priority,
        jsonStringify(next.dependsOn),
        next.dependsOnChildren ? 1 : 0,
        next.updatedAt,
        taskId,
      );
    return next;
  }

  async listTasks(runId: string): Promise<TaskRecord[]> {
    const rows = this.db
      .prepare(`SELECT * FROM tasks WHERE run_id = ? ORDER BY created_at ASC`)
      .all(runId) as SqlRow[];
    return rows.map(rowToTask);
  }

  async listChildTasks(parentTaskId: string): Promise<TaskRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM tasks WHERE parent_task_id = ? ORDER BY created_at ASC`,
      )
      .all(parentTaskId) as SqlRow[];
    return rows.map(rowToTask);
  }

  async claimNextTask(options: ClaimNextTaskOptions): Promise<TaskRecord | null> {
    const now = options.now ?? new Date();
    const nowIsoStr = nowIso(now);

    this.db.exec("BEGIN IMMEDIATE");
    try {
      let sql = `
        SELECT t.* FROM tasks t
        INNER JOIN runs r ON r.id = t.run_id
        WHERE t.status IN ('queued', 'retrying')
          AND r.status NOT IN ('paused', 'cancelled')
          AND (t.delay_until IS NULL OR t.delay_until <= ?)
      `;
      const params: Array<string | number | null> = [nowIsoStr];

      if (options.runId) {
        sql += ` AND t.run_id = ?`;
        params.push(options.runId);
      }
      if (options.queues && options.queues.length > 0) {
        sql += ` AND t.queue IN (${options.queues.map(() => "?").join(",")})`;
        params.push(...options.queues);
      }

      sql += ` ORDER BY t.priority DESC, t.created_at ASC LIMIT 1`;

      const row = this.db.prepare(sql).get(...params) as SqlRow | undefined;
      if (!row) {
        this.db.exec("COMMIT");
        return null;
      }

      const task = rowToTask(row);
      this.db
        .prepare(
          `UPDATE tasks SET
            status = 'running',
            attempt = attempt + 1,
            started_at = ?,
            updated_at = ?,
            error = NULL
           WHERE id = ?`,
        )
        .run(nowIsoStr, nowIsoStr, task.id);

      this.db.exec("COMMIT");
      return (await this.getTask(task.id))!;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  async appendEvent(input: AppendEventInput): Promise<EventRecord> {
    this.db
      .prepare(
        `INSERT INTO events (
          id, type, timestamp, run_id, task_id, payload, trace_id, parent_span_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.type,
        input.timestamp,
        input.runId,
        input.taskId ?? null,
        jsonStringify(input.payload ?? null),
        input.traceId ?? null,
        input.parentSpanId ?? null,
      );
    return {
      id: input.id,
      type: input.type,
      timestamp: input.timestamp,
      runId: input.runId,
      taskId: input.taskId ?? null,
      payload: input.payload ?? null,
      traceId: input.traceId ?? null,
      parentSpanId: input.parentSpanId ?? null,
    };
  }

  async listEvents(runId: string): Promise<EventRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM events WHERE run_id = ? ORDER BY timestamp ASC, id ASC`,
      )
      .all(runId) as SqlRow[];
    return rows.map(rowToEvent);
  }

  async getState(runId: string, key: string): Promise<unknown | undefined> {
    const row = this.db
      .prepare(`SELECT value FROM run_state WHERE run_id = ? AND key = ?`)
      .get(runId, key) as SqlRow | undefined;
    if (!row) return undefined;
    return jsonParse(row.value, undefined);
  }

  async setState(runId: string, key: string, value: unknown): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO run_state (run_id, key, value) VALUES (?, ?, ?)
         ON CONFLICT(run_id, key) DO UPDATE SET value = excluded.value`,
      )
      .run(runId, key, jsonStringify(value));
  }

  async hasState(runId: string, key: string): Promise<boolean> {
    const row = this.db
      .prepare(`SELECT 1 AS ok FROM run_state WHERE run_id = ? AND key = ?`)
      .get(runId, key) as SqlRow | undefined;
    return Boolean(row);
  }

  async findNewlyUnblockedTasks(runId?: string): Promise<TaskRecord[]> {
    const blockedRows = (
      runId
        ? (this.db
            .prepare(`SELECT * FROM tasks WHERE status = 'blocked' AND run_id = ?`)
            .all(runId) as SqlRow[])
        : (this.db
            .prepare(`SELECT * FROM tasks WHERE status = 'blocked'`)
            .all() as SqlRow[])
    ).map(rowToTask);

    if (blockedRows.length === 0) return [];

    const runIds = [...new Set(blockedRows.map((t) => t.runId))];
    const allTasks: TaskRecord[] = [];
    for (const id of runIds) {
      allTasks.push(...(await this.listTasks(id)));
    }
    const byId = new Map(allTasks.map((t) => [t.id, t]));
    const childrenByParent = new Map<string, TaskRecord[]>();
    for (const task of allTasks) {
      if (!task.parentTaskId) continue;
      const list = childrenByParent.get(task.parentTaskId) ?? [];
      list.push(task);
      childrenByParent.set(task.parentTaskId, list);
    }

    const runs = new Map<string, RunRecord>();
    for (const id of runIds) {
      const run = await this.getRun(id);
      if (run) runs.set(id, run);
    }

    const unblocked: TaskRecord[] = [];
    for (const task of blockedRows) {
      const run = runs.get(task.runId);
      const allowPartial =
        run?.dependencyFailurePolicy === "run-with-partial-results";
      if (
        this.isDependencySatisfied(task, byId, childrenByParent, allowPartial)
      ) {
        unblocked.push(
          await this.updateTask(task.id, {
            status: "queued",
          }),
        );
      }
    }
    return unblocked;
  }

  async findSchedulableTasks(now = new Date()): Promise<TaskRecord[]> {
    const nowIsoStr = nowIso(now);
    const rows = this.db
      .prepare(
        `SELECT * FROM tasks
         WHERE status = 'retrying'
           AND (delay_until IS NULL OR delay_until <= ?)`,
      )
      .all(nowIsoStr) as SqlRow[];

    const ready: TaskRecord[] = [];
    for (const row of rows) {
      ready.push(
        await this.updateTask(String(row.id), {
          status: "queued",
        }),
      );
    }
    return ready;
  }

  async recoverRunningTasks(options?: {
    olderThanMs?: number;
    now?: Date;
  }): Promise<TaskRecord[]> {
    const now = options?.now ?? new Date();
    const olderThanMs = options?.olderThanMs ?? 0;
    const rows = this.db
      .prepare(`SELECT * FROM tasks WHERE status = 'running'`)
      .all() as SqlRow[];

    const recovered: TaskRecord[] = [];
    for (const row of rows) {
      const task = rowToTask(row);
      if (olderThanMs > 0 && task.startedAt) {
        const age = now.getTime() - new Date(task.startedAt).getTime();
        if (age < olderThanMs) continue;
      }
      recovered.push(
        await this.updateTask(task.id, {
          status: "queued",
          attempt: Math.max(0, task.attempt - 1),
          startedAt: null,
        }),
      );
    }
    return recovered;
  }

  private isDependencySatisfied(
    task: TaskRecord,
    byId: Map<string, TaskRecord>,
    childrenByParent: Map<string, TaskRecord[]>,
    allowPartial: boolean,
  ): boolean {
    if (task.dependsOnChildren) {
      if (!task.parentTaskId) return true;
      const siblings = (childrenByParent.get(task.parentTaskId) ?? []).filter(
        (child) => child.id !== task.id,
      );
      if (siblings.length === 0) return false;
      return siblings.every((child) =>
        isTerminalDependency(child.status, allowPartial),
      );
    }
    if (task.dependsOn.length === 0) return true;
    return task.dependsOn.every((depId) => {
      const dep = byId.get(depId);
      if (!dep) return false;
      return isTerminalDependency(dep.status, allowPartial);
    });
  }
}
