#!/usr/bin/env node
import process from "node:process";

const BASE = process.env.BASE || "http://127.0.0.1:8787";
const TOKEN_USER = process.env.TOKEN_USER;
const TOKEN_SERVICE = process.env.TOKEN_SERVICE;

const passed = [];
const failed = [];

function record(name, ok, extra = "") {
  if (ok) {
    passed.push(name);
    console.log(`PASS: ${name}`);
  } else {
    failed.push(name);
    console.log(`FAIL: ${name}${extra ? ` - ${extra}` : ""}`);
  }
}

async function main() {
  const apiBase = `${BASE.replace(/\/$/, "")}/api/v1`;

  // Health
  try {
    const res = await fetch(`${apiBase}/health`);
    const body = await res.json().catch(() => ({}));
    record("health", res.status === 200 && body?.status === "ok", `status=${res.status}`);
  } catch (err) {
    record("health", false, err.message);
  }

  if (!TOKEN_USER) {
    record("user token present", false, "TOKEN_USER not set");
    process.exitCode = 1;
    printSummary();
    return;
  }

  // 401 without token
  try {
    const res = await fetch(`${apiBase}/notes`);
    record("401 without token", res.status === 401, `status=${res.status}`);
  } catch (err) {
    record("401 without token", false, err.message);
  }

  // Create note with send:true
  let noteId;
  try {
    const res = await fetch(`${apiBase}/notes`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TOKEN_USER}`,
      },
      body: JSON.stringify({ body: "smoke-test-note", send: true }),
    });
    const body = await res.json().catch(() => ({}));
    noteId = body?.id;
    record("create note with send=true", res.status === 201 && !!noteId, `status=${res.status}`);
  } catch (err) {
    record("create note with send=true", false, err.message);
  }

  // Poll until agent message appears or 15s elapse
  let gotAgentMessage = false;
  let finalStatus = null;
  const deadline = Date.now() + 15_000;
  while (noteId && Date.now() < deadline) {
    try {
      const res = await fetch(`${apiBase}/notes/${noteId}?messages_limit=100`, {
        headers: { Authorization: `Bearer ${TOKEN_USER}` },
      });
      if (res.ok) {
        const detail = await res.json();
        finalStatus = detail.status;
        if (detail.messages?.some((m) => m.role === "agent")) {
          gotAgentMessage = true;
          break;
        }
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  record("agent message appears", gotAgentMessage, finalStatus ?? "no status");
  record("final status done", finalStatus === "done", `status=${finalStatus}`);

  printSummary();
}

function printSummary() {
  console.log(`\n${passed.length} passed, ${failed.length} failed`);
  process.exitCode = failed.length > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
