# Patience

A TypeScript framework for building durable AI agents as dynamic queues of typed tasks.

> Stop asking your agent what to do next. Let completed work create the next work.

## Packages

| Package | Description |
|---|---|
| `@patience/core` | Agent definitions, types, task context API |
| `@patience/runtime` | Scheduler, worker, local execution engine |
| `@patience/storage-memory` | In-memory storage adapter |
| `@patience/storage-sqlite` | Durable SQLite storage + crash recovery |
| `@patience/model-openai` | OpenAI `ModelClient` adapter |
| `@patience/model-anthropic` | Anthropic `ModelClient` adapter |
| `@patience/inspector` | Local web inspector for runs/queues |
| `@patience/testing` | Fake model + `testAgent` harness |

## Quick start

```ts
import { createAgent } from "@patience/core";
import { createRuntime } from "@patience/runtime";
import { SqliteStorage } from "@patience/storage-sqlite";
import { createOpenAIModel } from "@patience/model-openai";

const agent = createAgent({
  name: "research-agent",
  storage: new SqliteStorage({ path: "patience.db" }),
  model: createOpenAIModel(),
  tasks: {
    plan: async (ctx, task) => {
      await ctx.enqueue("executeStep", { instruction: task.input.goal });
      return { steps: 1 };
    },
    executeStep: async (ctx, task) => {
      const { text } = await ctx.model.generateText({
        prompt: task.input.instruction,
      });
      return { result: text };
    },
  },
});

const runtime = createRuntime(agent);
const run = await runtime.run("plan", { goal: "Summarise AI coding tools" });
```

## Examples

```bash
pnpm install
pnpm build

# Fan-out / fan-in research demo (in-memory)
pnpm --filter @patience/example-research-agent start

# Triage + human escalation
pnpm --filter @patience/example-support-triage start

# Durable SQLite review + inspector at http://127.0.0.1:8787
pnpm --filter @patience/example-document-review start
```

## Inspector

```bash
# Read-only against an existing SQLite DB
pnpm --filter @patience/inspector exec patience-inspector ./patience.db
```

Or attach live controls from your app:

```ts
import { startInspector } from "@patience/inspector";

await startInspector({ storage, runtime, port: 8787 });
```

## Testing

```ts
import { testAgent } from "@patience/testing";

const result = await testAgent(agent)
  .withModelResponse("plan", { steps: ["a", "b"] })
  .run("plan", { goal: "demo" });

result.expectRun().toBeCompleted();
result.expectTask("executeStep").toHaveBeenEnqueuedTimes(2);
```

## Design

See `Queue-Based AI Agent Framework.pdf` for the full specification.
