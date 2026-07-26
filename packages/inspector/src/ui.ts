export const INSPECTOR_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Patience Inspector</title>
  <style>
    :root {
      --bg: #f3efe6;
      --ink: #1c1a16;
      --muted: #6b6458;
      --line: #d5cbb8;
      --panel: #fffdf8;
      --accent: #0f5c4c;
      --queued: #c9852a;
      --running: #1f6feb;
      --blocked: #8a6d3b;
      --waiting: #6e56cf;
      --failed: #b42318;
      --completed: #0f5c4c;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: "IBM Plex Sans", "Segoe UI", sans-serif;
      color: var(--ink);
      background:
        radial-gradient(circle at top left, #efe2c4 0%, transparent 40%),
        linear-gradient(180deg, #f7f2e8, var(--bg));
      min-height: 100vh;
    }
    header {
      padding: 1rem 1.25rem;
      border-bottom: 1px solid var(--line);
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      background: color-mix(in srgb, var(--panel) 88%, transparent);
      backdrop-filter: blur(8px);
      position: sticky;
      top: 0;
    }
    header h1 {
      margin: 0;
      font-family: "IBM Plex Serif", Georgia, serif;
      font-size: 1.35rem;
      letter-spacing: -0.02em;
    }
    header span { color: var(--muted); font-size: 0.85rem; }
    main {
      display: grid;
      grid-template-columns: 240px 1fr 360px;
      gap: 0;
      min-height: calc(100vh - 64px);
    }
    section {
      border-right: 1px solid var(--line);
      background: var(--panel);
      min-height: 100%;
    }
    section:last-child { border-right: none; }
    h2 {
      margin: 0;
      padding: 0.85rem 1rem;
      font-size: 0.75rem;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: var(--muted);
      border-bottom: 1px solid var(--line);
    }
    .list { max-height: calc(100vh - 120px); overflow: auto; }
    .item {
      padding: 0.75rem 1rem;
      border-bottom: 1px solid var(--line);
      cursor: pointer;
    }
    .item:hover, .item.active { background: #f4eee1; }
    .item strong { display: block; font-size: 0.92rem; }
    .item small { color: var(--muted); }
    .badge {
      display: inline-block;
      font-size: 0.7rem;
      padding: 0.15rem 0.4rem;
      border-radius: 999px;
      border: 1px solid currentColor;
      margin-right: 0.35rem;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .queued { color: var(--queued); }
    .running { color: var(--running); }
    .blocked { color: var(--blocked); }
    .waiting { color: var(--waiting); }
    .failed, .cancelled { color: var(--failed); }
    .completed { color: var(--completed); }
    .retrying { color: var(--queued); }
    pre {
      margin: 0;
      padding: 0.75rem 1rem;
      white-space: pre-wrap;
      word-break: break-word;
      font-family: "IBM Plex Mono", ui-monospace, monospace;
      font-size: 0.78rem;
      background: #f7f1e4;
      border-top: 1px solid var(--line);
    }
    .empty { padding: 1rem; color: var(--muted); }
    .actions { padding: 0.75rem 1rem; display: flex; gap: 0.5rem; flex-wrap: wrap; }
    button {
      border: 1px solid var(--line);
      background: white;
      color: var(--ink);
      padding: 0.35rem 0.7rem;
      border-radius: 6px;
      cursor: pointer;
      font: inherit;
    }
    button:hover { border-color: var(--accent); color: var(--accent); }
    .tree { padding: 0.75rem 1rem; font-family: "IBM Plex Mono", monospace; font-size: 0.8rem; }
    .tree div { margin: 0.2rem 0; }
  </style>
</head>
<body>
  <header>
    <h1>Patience</h1>
    <span>local inspector · queue debugger</span>
  </header>
  <main>
    <section>
      <h2>Runs</h2>
      <div id="runs" class="list"></div>
    </section>
    <section>
      <h2>Current queue</h2>
      <div id="queue" class="list"></div>
    </section>
    <section>
      <h2>Task details</h2>
      <div id="details" class="empty">Select a task</div>
    </section>
  </main>
  <script>
    let selectedRunId = null;
    let selectedTaskId = null;
    let controlBase = "";

    async function api(path, options) {
      const res = await fetch(path, options);
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    }

    function badge(status) {
      return '<span class="badge ' + status + '">' + status + '</span>';
    }

    async function refresh() {
      const meta = await api("/api/meta");
      controlBase = meta.hasRuntime ? "" : null;
      const runs = await api("/api/runs");
      const runsEl = document.getElementById("runs");
      if (!runs.length) {
        runsEl.innerHTML = '<div class="empty">No runs yet</div>';
      } else {
        runsEl.innerHTML = runs.map((run) =>
          '<div class="item' + (run.id === selectedRunId ? ' active' : '') + '" data-run="' + run.id + '">' +
          '<strong>' + run.agentName + '</strong>' +
          '<small>' + badge(run.status) + run.id.slice(0, 14) + '…</small>' +
          '</div>'
        ).join("");
        runsEl.querySelectorAll("[data-run]").forEach((el) => {
          el.onclick = () => { selectedRunId = el.dataset.run; selectedTaskId = null; refresh(); };
        });
      }

      if (!selectedRunId && runs[0]) selectedRunId = runs[0].id;
      if (!selectedRunId) {
        document.getElementById("queue").innerHTML = '<div class="empty">No run selected</div>';
        return;
      }

      const tasks = await api("/api/runs/" + selectedRunId + "/tasks");
      const queueEl = document.getElementById("queue");
      if (!tasks.length) {
        queueEl.innerHTML = '<div class="empty">No tasks</div>';
      } else {
        const order = ["running", "queued", "retrying", "blocked", "waiting", "completed", "failed", "cancelled"];
        const sorted = [...tasks].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
        queueEl.innerHTML = sorted.map((task) =>
          '<div class="item' + (task.id === selectedTaskId ? ' active' : '') + '" data-task="' + task.id + '">' +
          badge(task.status) + '<strong style="display:inline">' + task.type + '</strong>' +
          '<div><small>' + task.id.slice(0, 18) + '… · attempt ' + task.attempt + '</small></div>' +
          '</div>'
        ).join("");
        queueEl.querySelectorAll("[data-task]").forEach((el) => {
          el.onclick = () => { selectedTaskId = el.dataset.task; refresh(); };
        });
      }

      const details = document.getElementById("details");
      if (!selectedTaskId) {
        const events = await api("/api/runs/" + selectedRunId + "/events");
        const tree = buildTree(tasks);
        details.innerHTML =
          '<div class="actions">' +
          '<button data-act="pause">Pause run</button>' +
          '<button data-act="resume">Resume run</button>' +
          '<button data-act="cancel">Cancel run</button>' +
          '</div>' +
          '<div class="tree">' + tree + '</div>' +
          '<pre>' + escapeHtml(JSON.stringify(events.slice(-20), null, 2)) + '</pre>';
        bindRunActions();
        return;
      }

      const task = tasks.find((t) => t.id === selectedTaskId);
      if (!task) {
        details.innerHTML = '<div class="empty">Task not found</div>';
        return;
      }
      details.innerHTML =
        '<div class="actions">' +
        '<button data-act="retry-task">Retry task</button>' +
        '<button data-act="cancel-task">Cancel task</button>' +
        '</div>' +
        '<pre>' + escapeHtml(JSON.stringify({
          id: task.id,
          type: task.type,
          status: task.status,
          attempt: task.attempt,
          parentTaskId: task.parentTaskId,
          dependsOn: task.dependsOn,
          dependsOnChildren: task.dependsOnChildren,
          input: task.input,
          result: task.result,
          error: task.error,
          checkpoint: task.checkpoint,
          metadata: task.metadata,
        }, null, 2)) + '</pre>';
      bindTaskActions(task.id);
    }

    function buildTree(tasks) {
      const byParent = new Map();
      for (const task of tasks) {
        const key = task.parentTaskId || "root";
        if (!byParent.has(key)) byParent.set(key, []);
        byParent.get(key).push(task);
      }
      function walk(parentId, depth) {
        const kids = byParent.get(parentId || "root") || [];
        return kids.map((task) =>
          '<div style="padding-left:' + (depth * 14) + 'px">' +
          badge(task.status) + task.type +
          walk(task.id, depth + 1) +
          '</div>'
        ).join("");
      }
      return walk(null, 0) || '<div class="empty">No tree</div>';
    }

    function escapeHtml(value) {
      return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
    }

    function bindRunActions() {
      document.querySelector('[data-act="pause"]').onclick = () => control("POST", "/runs/" + selectedRunId + "/pause");
      document.querySelector('[data-act="resume"]').onclick = () => control("POST", "/runs/" + selectedRunId + "/resume");
      document.querySelector('[data-act="cancel"]').onclick = () => control("POST", "/runs/" + selectedRunId + "/cancel");
    }

    function bindTaskActions(taskId) {
      document.querySelector('[data-act="retry-task"]').onclick = () => control("POST", "/tasks/" + taskId + "/retry");
      document.querySelector('[data-act="cancel-task"]').onclick = () => control("POST", "/tasks/" + taskId + "/cancel");
    }

    async function control(method, path) {
      if (controlBase === null) {
        alert("Inspector is in read-only mode (no runtime attached).");
        return;
      }
      await fetch(controlBase + path, { method });
      refresh();
    }

    refresh();
    setInterval(refresh, 1000);
  </script>
</body>
</html>`;
