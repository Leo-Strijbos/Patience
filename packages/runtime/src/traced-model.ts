import type { ModelClient } from "@patience/core";
import type { EventBus } from "./events.js";

/** Wrap a model client so calls emit model.* lifecycle events. */
export function createTracedModelClient(
  model: ModelClient,
  events: EventBus,
  ids: { runId: string; taskId: string },
): ModelClient {
  return {
    async generateText(options) {
      await events.emit({
        type: "model.started",
        runId: ids.runId,
        taskId: ids.taskId,
        payload: { method: "generateText" },
      });
      try {
        const result = await model.generateText(options);
        await events.emit({
          type: "model.completed",
          runId: ids.runId,
          taskId: ids.taskId,
          payload: { method: "generateText", usage: result.usage },
        });
        return result;
      } catch (error) {
        await events.emit({
          type: "model.failed",
          runId: ids.runId,
          taskId: ids.taskId,
          payload: {
            method: "generateText",
            error: error instanceof Error ? error.message : String(error),
          },
        });
        throw error;
      }
    },

    async generateObject(options) {
      await events.emit({
        type: "model.started",
        runId: ids.runId,
        taskId: ids.taskId,
        payload: { method: "generateObject" },
      });
      try {
        const result = await model.generateObject(options);
        await events.emit({
          type: "model.completed",
          runId: ids.runId,
          taskId: ids.taskId,
          payload: { method: "generateObject", usage: result.usage },
        });
        return result;
      } catch (error) {
        await events.emit({
          type: "model.failed",
          runId: ids.runId,
          taskId: ids.taskId,
          payload: {
            method: "generateObject",
            error: error instanceof Error ? error.message : String(error),
          },
        });
        throw error;
      }
    },

    async *streamText(options) {
      await events.emit({
        type: "model.started",
        runId: ids.runId,
        taskId: ids.taskId,
        payload: { method: "streamText" },
      });
      try {
        for await (const chunk of model.streamText(options)) {
          yield chunk;
        }
        await events.emit({
          type: "model.completed",
          runId: ids.runId,
          taskId: ids.taskId,
          payload: { method: "streamText" },
        });
      } catch (error) {
        await events.emit({
          type: "model.failed",
          runId: ids.runId,
          taskId: ids.taskId,
          payload: {
            method: "streamText",
            error: error instanceof Error ? error.message : String(error),
          },
        });
        throw error;
      }
    },

    async runTools(options) {
      await events.emit({
        type: "model.started",
        runId: ids.runId,
        taskId: ids.taskId,
        payload: { method: "runTools" },
      });
      try {
        const result = await model.runTools(options);
        await events.emit({
          type: "model.completed",
          runId: ids.runId,
          taskId: ids.taskId,
          payload: { method: "runTools", toolCalls: result.toolCalls.length },
        });
        return result;
      } catch (error) {
        await events.emit({
          type: "model.failed",
          runId: ids.runId,
          taskId: ids.taskId,
          payload: {
            method: "runTools",
            error: error instanceof Error ? error.message : String(error),
          },
        });
        throw error;
      }
    },
  };
}
