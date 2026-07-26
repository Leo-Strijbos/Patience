import type { RunRecord, StorageAdapter, TaskRecord } from "@patience/core";

const ACTIVE: ReadonlySet<string> = new Set([
  "queued",
  "blocked",
  "running",
  "waiting",
  "retrying",
]);

export type RunSettlement =
  | { kind: "continue" }
  | { kind: "waiting" }
  | { kind: "completed"; output: unknown }
  | { kind: "failed"; error: TaskRecord["error"] };

/**
 * A run completes when nothing remains runnable, waiting, or potentially unblocking.
 */
export async function evaluateRunSettlement(
  storage: StorageAdapter,
  run: RunRecord,
): Promise<RunSettlement> {
  const tasks = await storage.listTasks(run.id);
  if (tasks.length === 0) {
    return { kind: "completed", output: null };
  }

  const hasRunning = tasks.some((task) => task.status === "running");
  const hasQueued = tasks.some((task) => task.status === "queued");
  const hasRetrying = tasks.some((task) => task.status === "retrying");
  const hasWaiting = tasks.some((task) => task.status === "waiting");
  const blocked = tasks.filter((task) => task.status === "blocked");

  if (hasRunning || hasQueued || hasRetrying) {
    return { kind: "continue" };
  }

  if (hasWaiting) {
    return { kind: "waiting" };
  }

  // Blocked tasks may still become runnable if their deps can complete.
  // If every blocked task is stuck behind failed/cancelled deps, fail the run.
  if (blocked.length > 0) {
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const canBecomeRunnable = blocked.some((task) =>
      canEventuallyUnblock(task, byId, tasks, run.dependencyFailurePolicy),
    );
    if (canBecomeRunnable) {
      return { kind: "continue" };
    }
    const failed = tasks.find((task) => task.status === "failed");
    return {
      kind: "failed",
      error: failed?.error ?? {
        name: "DependencyError",
        message: "Blocked tasks can never become runnable",
        retryable: false,
      },
    };
  }

  const failed = tasks.filter((task) => task.status === "failed");
  if (failed.length > 0 && !tasks.some((task) => ACTIVE.has(task.status))) {
    // If anything failed and nothing else is alive, the run failed —
    // unless every failed task is non-root and something completed as output.
    const rootFailed = failed.some((task) => task.parentTaskId == null);
    if (rootFailed || run.dependencyFailurePolicy === "fail") {
      return {
        kind: "failed",
        error: failed[0]?.error ?? {
          name: "RunFailed",
          message: "One or more tasks failed",
          retryable: false,
        },
      };
    }
  }

  // Prefer the latest completed fan-in / dependent task as the run output,
  // then any latest leaf, then any latest completed task.
  const completed = tasks
    .filter((task) => task.status === "completed")
    .sort((a, b) => {
      const byTime = (b.completedAt ?? "").localeCompare(a.completedAt ?? "");
      if (byTime !== 0) return byTime;
      return b.id.localeCompare(a.id);
    });

  const withDeps = completed.find(
    (task) => task.dependsOnChildren || task.dependsOn.length > 0,
  );
  if (withDeps) {
    return { kind: "completed", output: withDeps.result ?? null };
  }

  const leaf = completed.find(
    (task) => !tasks.some((other) => other.parentTaskId === task.id),
  );

  return { kind: "completed", output: (leaf ?? completed[0])?.result ?? null };
}

function canEventuallyUnblock(
  task: TaskRecord,
  byId: Map<string, TaskRecord>,
  all: TaskRecord[],
  policy: RunRecord["dependencyFailurePolicy"],
): boolean {
  if (task.dependsOnChildren) {
    if (!task.parentTaskId) return false;
    const siblings = all.filter(
      (candidate) =>
        candidate.parentTaskId === task.parentTaskId && candidate.id !== task.id,
    );
    if (siblings.length === 0) return true; // children may still be enqueued
    return siblings.some((sibling) => {
      if (ACTIVE.has(sibling.status)) return true;
      if (sibling.status === "completed" || sibling.status === "skipped") return true;
      if (sibling.status === "failed" || sibling.status === "cancelled") {
        return policy === "run-with-partial-results";
      }
      return false;
    });
  }

  if (task.dependsOn.length === 0) return true;

  return task.dependsOn.every((depId) => {
    const dep = byId.get(depId);
    if (!dep) return false;
    if (ACTIVE.has(dep.status)) return true;
    if (dep.status === "completed" || dep.status === "skipped") return true;
    if (dep.status === "failed" || dep.status === "cancelled") {
      return policy === "run-with-partial-results";
    }
    return false;
  });
}
