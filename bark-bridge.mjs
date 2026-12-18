#!/usr/bin/env node
// Pushes herdr agent state changes (finished / needs input) to Bark (iOS).
// Config: ~/.config/herdr/bark.json  { "server": "https://api.day.app", "device_key": "..." }
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";

const dir = path.join(os.homedir(), ".config/herdr");
const cfg = JSON.parse(fs.readFileSync(path.join(dir, "bark.json"), "utf8"));
const sock = path.join(dir, "herdr.sock");
const HERDR = process.env.HERDR_BIN || "herdr";
const POLL_MS = 1500;
// A state must persist this long before we notify (filters flicker between tool calls).
const SETTLE_MS = { done: 4000, idle: 4000, blocked: 2000 };

const state = new Map(); // pane_id -> { status, since, sent, wasWorking }

function request(method, params = {}) {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(sock);
    let buf = "";
    c.setTimeout(5000, () => { c.destroy(); reject(new Error("socket timeout")); });
    c.on("connect", () => c.write(JSON.stringify({ id: "bark-bridge", method, params }) + "\n"));
    c.on("data", (d) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i >= 0) {
        c.end();
        try { resolve(JSON.parse(buf.slice(0, i))); } catch (e) { reject(e); }
      }
    });
    c.on("error", reject);
  });
}

function tail(pane, lines = 8) {
  return new Promise((resolve) => {
    execFile(HERDR, ["agent", "read", pane, "--source", "recent-unwrapped", "--lines", "40"], { timeout: 5000 }, (err, out) => {
      if (err) return resolve("");
      // Plain text; drop the TUI chrome (status bar / rules) and keep the last meaningful lines.
      const keep = out
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !/[─━│╭╰╮╯▶]/.test(l) && !/^π\s*>/.test(l))
        .map((l) => (l.length > 160 ? l.slice(0, 157) + "..." : l));
      resolve(keep.slice(-lines).join("\n"));
    });
  });
}

async function push(title, body, { level = "active" } = {}) {
  const res = await fetch(`${cfg.server}/push`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ device_key: cfg.device_key, title, body: body || " ", level, group: "herdr" }),
  });
  if (!res.ok) throw new Error(`bark ${res.status}`);
  console.log(`[bark-bridge] sent: ${title}`);
}

const label = (a) =>
  (a.terminal_title_stripped || a.terminal_title || `${a.agent} ${a.pane_id}`).replace(/^π\s*[>⠀-⣿]?\s*/, "").trim();

async function tick() {
  const r = await request("agent.list");
  const agents = r.result?.agents ?? [];
  const live = new Set();
  const now = Date.now();
  for (const a of agents) {
    live.add(a.pane_id);
    let s = state.get(a.pane_id);
    if (!s) {
      // First sight: record baseline, never notify for pre-existing state.
      state.set(a.pane_id, { status: a.agent_status, since: now, sent: true, wasWorking: a.agent_status === "working" });
      continue;
    }
    if (s.status !== a.agent_status) {
      s.wasWorking ||= s.status === "working";
      s.status = a.agent_status;
      s.since = now;
      s.sent = false;
    }
    if (s.sent) continue;
    const need = SETTLE_MS[s.status];
    if (need === undefined || now - s.since < need) continue;
    s.sent = true;
    if (s.status === "blocked") {
      s.wasWorking = true;
      const q = await tail(a.pane_id);
      await push(`Input needed: ${label(a)}`, q, { level: "timeSensitive" });
    } else if ((s.status === "done" || s.status === "idle") && s.wasWorking) {
      s.wasWorking = false;
      const q = await tail(a.pane_id, 6);
      await push(`Finished: ${label(a)}`, q, { level: "active" });
    }
  }
  for (const k of state.keys()) if (!live.has(k)) state.delete(k);
}

async function main() {
  if (process.argv.includes("--test")) {
    const agents = (await request("agent.list")).result?.agents ?? [];
    const a = agents[0];
    await push("herdr test", a ? await tail(a.pane_id) : "no agents");
    console.log("[bark-bridge] test notification sent");
    return;
  }
  console.log("[bark-bridge] started");
  for (;;) {
    try { await tick(); } catch (e) { console.error("[bark-bridge]", e.message); }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}
main();
