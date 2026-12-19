// Token-guide tests: every token-ask screen carries the step-by-step
// guide plus a prefilled template link with ALL permissions the bot
// needs. All data invented; Telegram/Cloudflare mocked.

import { test } from "node:test";
import assert from "node:assert/strict";

import { handleRequest, TOKEN_PERMISSIONS, tokenTemplateUrl } from "../src/worker.js";
import { FakeD1 } from "./helpers/fake-d1.js";

const OWNER = 111000111;
const GOOD_TOKEN = "fake-good-token-1234567890";
const DEFAULT_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SECOND_ID = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const T0 = 1_700_000_000_000;

// Every section the bot exposes -> the template key it needs.
const REQUIRED = {
  account_settings: "read",
  workers_scripts: "edit",
  workers_routes: "edit",
  d1: "edit",
  workers_kv_storage: "edit",
  workers_r2: "edit",
  queues: "edit",
  page: "edit",
  argotunnel: "edit",
  access: "edit",
  account_analytics: "read",
  account_logs: "read",
  audit_logs: "read",
  zone: "read",
  zone_settings: "edit",
  dns: "edit",
  firewall_services: "edit",
  page_rules: "edit",
  cache: "purge",
  ssl_and_certificates: "edit",
  analytics: "read",
  logs: "read",
};

function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    BOT_TOKEN: "fake-bot-token",
    WEBHOOK_SECRET: "fake-webhook-secret",
    SETUP_CODE: "fake-setup-code-123456",
    CF_ACCOUNT_ID: DEFAULT_ID,
    ...overrides,
  };
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, clone() { return this; },
    async json() { return body; } };
}

function makeFetch() {
  const telegramCalls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("https://api.telegram.org/")) {
      telegramCalls.push({ method: u.split("/").pop(), payload: JSON.parse(init.body) });
      return jsonResponse(200, { ok: true, result: {} });
    }
    if (u.startsWith("https://api.cloudflare.com/")) {
      return jsonResponse(200, { success: true, result: { name: "Fake Account", type: "standard" } });
    }
    throw new Error(`unexpected fetch: ${u}`);
  };
  return { fetchImpl, telegramCalls };
}

function messageUpdate(text, messageId = 10) {
  return {
    update_id: (globalThis.__upd = (globalThis.__upd ?? 5000) + 1),
    message: { message_id: messageId, from: { id: OWNER }, chat: { id: OWNER, type: "private" }, text },
  };
}

function callbackUpdate(data) {
  return {
    update_id: (globalThis.__upd = (globalThis.__upd ?? 5000) + 1),
    callback_query: {
      id: "fake-callback-id",
      from: { id: OWNER },
      data,
      message: { message_id: 20, chat: { id: OWNER, type: "private" } },
    },
  };
}

async function post(env, fetchImpl, update) {
  const request = new Request("https://cab.example.invalid/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-telegram-bot-api-secret-token": "fake-webhook-secret" },
    body: JSON.stringify(update),
  });
  return handleRequest(request, env, { fetchImpl, now: () => T0 });
}

function lastSend(telegramCalls) {
  const sends = telegramCalls.filter((c) =>
    ["sendMessage", "sendRichMessage", "editMessageText"].includes(c.method));
  return sends[sends.length - 1]?.payload ?? {};
}

function lastText(telegramCalls) {
  const payload = lastSend(telegramCalls);
  return payload.rich_message?.html ?? payload.text ?? "";
}

function lastButtons(telegramCalls) {
  return (lastSend(telegramCalls).reply_markup?.inline_keyboard ?? []).flat();
}

function templateButton(telegramCalls) {
  return lastButtons(telegramCalls).find((b) => String(b.url ?? "").includes("dash.cloudflare.com/profile/api-tokens"));
}

function parseTemplate(url) {
  const u = new URL(url);
  return {
    accountId: u.searchParams.get("accountId"),
    zoneId: u.searchParams.get("zoneId"),
    permissions: JSON.parse(u.searchParams.get("permissionGroupKeys")),
  };
}

function assertFullTemplate(url, expectedAccountId) {
  assert.ok(url, "template link button exists");
  const parsed = parseTemplate(url);
  assert.equal(parsed.accountId, expectedAccountId);
  assert.equal(parsed.zoneId, "all");
  const got = Object.fromEntries(parsed.permissions.map((p) => [p.key, p.type]));
  assert.deepEqual(got, REQUIRED);
  // Ownership permissions are never requested.
  for (const banned of ["account_api_tokens", "billing", "memberships"]) {
    assert.ok(!(banned in got), `${banned} must not be requested`);
  }
}

function assertGuide(text) {
  assert.match(text, /راهنمای ساخت توکن/);
  assert.match(text, /قدم ۱/);
  assert.match(text, /قدم ۴/);
  assert.match(text, /همهٔ دسترسی‌هایی که ربات/);
  // Persian direction: no visible line starts with an English word.
  const visible = text.replace(/<[^>]+>/g, "\n");
  for (const line of visible.split("\n")) {
    assert.ok(!/^\s*[A-Za-z]/.test(line), `line starts with English: ${line}`);
  }
}

async function claimedSetup(envOverrides) {
  const db = new FakeD1();
  const env = makeEnv(db, envOverrides);
  const mock = makeFetch();
  await post(env, mock.fetchImpl, messageUpdate(env.SETUP_CODE));
  const claimText = lastText(mock.telegramCalls);
  const claimUrl = templateButton(mock.telegramCalls)?.url;
  mock.telegramCalls.length = 0;
  return { db, env, claimText, claimUrl, ...mock };
}

test("template carries every required permission, locked or unlocked", () => {
  assert.deepEqual(
    Object.fromEntries(TOKEN_PERMISSIONS.map((p) => [p.key, p.type])),
    REQUIRED,
  );
  assertFullTemplate(tokenTemplateUrl(DEFAULT_ID), DEFAULT_ID);
  assertFullTemplate(tokenTemplateUrl(""), "*");
  assertFullTemplate(tokenTemplateUrl(undefined), "*");
});

test("first claim and first /start show guide + template link", async () => {
  const { env, fetchImpl, telegramCalls, claimText, claimUrl } = await claimedSetup();
  assertGuide(claimText);
  assertFullTemplate(claimUrl, DEFAULT_ID); // env account known: locked

  await post(env, fetchImpl, messageUpdate("/start"));
  assertGuide(lastText(telegramCalls));
  assertFullTemplate(templateButton(telegramCalls)?.url, DEFAULT_ID);
});

test("replace-token screen shows guide + link locked to active account", async () => {
  const { env, fetchImpl, telegramCalls } = await claimedSetup();
  await post(env, fetchImpl, callbackUpdate("v1:tokenset"));
  await post(env, fetchImpl, messageUpdate(GOOD_TOKEN, 42));
  telegramCalls.length = 0;

  await post(env, fetchImpl, callbackUpdate("v1:tokenset"));
  assertGuide(lastText(telegramCalls));
  assertFullTemplate(templateButton(telegramCalls)?.url, DEFAULT_ID);
});

test("add account: guide unlocked first, then locked to the entered id", async () => {
  const { env, fetchImpl, telegramCalls } = await claimedSetup();
  await post(env, fetchImpl, callbackUpdate("v1:tokenset"));
  await post(env, fetchImpl, messageUpdate(GOOD_TOKEN, 42));
  telegramCalls.length = 0;

  await post(env, fetchImpl, callbackUpdate("v1:acctadd"));
  assertGuide(lastText(telegramCalls));
  assert.match(lastText(telegramCalls), /انتخاب اکانت/);
  assertFullTemplate(templateButton(telegramCalls)?.url, "*");

  await post(env, fetchImpl, messageUpdate(SECOND_ID, 60));
  assertGuide(lastText(telegramCalls));
  assertFullTemplate(templateButton(telegramCalls)?.url, SECOND_ID);
});

test("english guide and link on the add-account path", async () => {
  const { db, env, fetchImpl, telegramCalls } = await claimedSetup();
  await db.setSetting?.("language", "en").catch(() => {});
  await post(env, fetchImpl, callbackUpdate("v1:langset:en"));
  telegramCalls.length = 0;

  await post(env, fetchImpl, callbackUpdate("v1:acctadd"));
  assert.match(lastText(telegramCalls), /How to create the token/);
  assert.match(lastText(telegramCalls), /Step 1/);
  assertFullTemplate(templateButton(telegramCalls)?.url, "*");
});
