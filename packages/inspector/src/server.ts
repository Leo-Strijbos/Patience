import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { StorageAdapter } from "@patience/core";
import type { Runtime } from "@patience/runtime";
import { INSPECTOR_HTML } from "./ui.js";

export interface InspectorOptions {
  storage: StorageAdapter;
  /** Optional runtime for pause/resume/cancel/retry controls. */
  runtime?: Runtime;
  host?: string;
  port?: number;
}

export interface InspectorServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

export async function startInspector(
  options: InspectorOptions,
): Promise<InspectorServer> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 8787;
  const { storage, runtime } = options;

  const server = createServer(async (req, res) => {
    try {
      await handle(req, res, storage, runtime);
    } catch (error) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.listen(port, host, () => resolve());
    server.on("error", reject);
  });

  return {
    url: `http://${host}:${port}`,
    port,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  storage: StorageAdapter,
  runtime?: Runtime,
): Promise<void> {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const { pathname } = url;
  const method = req.method ?? "GET";

  if (method === "GET" && (pathname === "/" || pathname === "/index.html")) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(INSPECTOR_HTML);
    return;
  }

  if (method === "GET" && pathname === "/api/meta") {
    json(res, {
      hasRuntime: Boolean(runtime),
      // Same-origin control endpoints when a runtime is attached.
      controlUrl: runtime ? "" : null,
    });
    return;
  }

  if (method === "GET" && pathname === "/api/runs") {
    json(res, await storage.listRuns());
    return;
  }

  const runMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
  if (method === "GET" && runMatch) {
    const run = await storage.getRun(decodeURIComponent(runMatch[1]!));
    if (!run) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    json(res, run);
    return;
  }

  const tasksMatch = pathname.match(/^\/api\/runs\/([^/]+)\/tasks$/);
  if (method === "GET" && tasksMatch) {
    json(res, await storage.listTasks(decodeURIComponent(tasksMatch[1]!)));
    return;
  }

  const eventsMatch = pathname.match(/^\/api\/runs\/([^/]+)\/events$/);
  if (method === "GET" && eventsMatch) {
    json(res, await storage.listEvents(decodeURIComponent(eventsMatch[1]!)));
    return;
  }

  if (runtime && method === "POST") {
    const pause = pathname.match(/^\/runs\/([^/]+)\/pause$/);
    if (pause) {
      json(res, await runtime.runs.pause(decodeURIComponent(pause[1]!)));
      return;
    }
    const resume = pathname.match(/^\/runs\/([^/]+)\/resume$/);
    if (resume) {
      json(res, await runtime.runs.resume(decodeURIComponent(resume[1]!)));
      return;
    }
    const cancel = pathname.match(/^\/runs\/([^/]+)\/cancel$/);
    if (cancel) {
      json(res, await runtime.runs.cancel(decodeURIComponent(cancel[1]!)));
      return;
    }
    const retryTask = pathname.match(/^\/tasks\/([^/]+)\/retry$/);
    if (retryTask) {
      await runtime.tasks.retry(decodeURIComponent(retryTask[1]!));
      json(res, { ok: true });
      return;
    }
    const cancelTask = pathname.match(/^\/tasks\/([^/]+)\/cancel$/);
    if (cancelTask) {
      await runtime.tasks.cancel(decodeURIComponent(cancelTask[1]!));
      json(res, { ok: true });
      return;
    }
  }

  res.writeHead(404);
  res.end("Not found");
}

function json(res: ServerResponse, body: unknown): void {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}
