import { getRetryAfterMs, type Agent, type TaskDefinitions } from "@patience/core";

export function computeRetryDelayMs<T extends TaskDefinitions>(
  agent: Agent<T>,
  attempt: number,
  error: unknown,
): number {
  const explicit = getRetryAfterMs(error);
  if (explicit !== undefined) return explicit;

  const { initialDelayMs, maxDelayMs, backoffFactor, jitter } = agent.retry;
  let delay = initialDelayMs * Math.pow(backoffFactor, Math.max(0, attempt - 1));
  delay = Math.min(delay, maxDelayMs);
  if (jitter) {
    delay = delay * (0.5 + Math.random());
  }
  return Math.round(delay);
}
