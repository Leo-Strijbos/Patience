import type { WaitCondition } from "@patience/core";

/**
 * Thrown by ctx.waitFor to suspend a task without treating it as a failure.
 */
export class WaitForSignal extends Error {
  readonly condition: WaitCondition;

  constructor(condition: WaitCondition) {
    super(`Waiting for event: ${condition.event}`);
    this.name = "WaitForSignal";
    this.condition = condition;
  }
}

export function isWaitForSignal(error: unknown): error is WaitForSignal {
  return error instanceof WaitForSignal;
}
