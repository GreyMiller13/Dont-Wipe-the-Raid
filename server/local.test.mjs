import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, rmdir } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const wrongKey = "0000-0000-0000-0000-0000-0000-0000-0000";
const firstSave = { started: true, coins: 25, panel: ["heal", null], upgrades: { healPow: 1 }, futureField: { n: 1 } };

async function startServer(t, config = {}) {
  const directory = await mkdtemp(join(tmpdir(), "dwr-api-"));
  const dbPath = join(directory, "profiles.sqlite");
  const child = spawn(process.execPath, [fileURLToPath(new URL("local.mjs", import.meta.url))], {
    env: { ...process.env, PORT: "0", DWR_HOST: "127.0.0.1", DWR_PUBLIC_ORIGIN: "", DWR_DB: dbPath, ...config }
  });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    for (const suffix of ["", "-journal"]) await rm(dbPath + suffix, { force: true });
    await rmdir(directory);
  });
  const lines = createInterface({ input: child.stdout });
  const origin = await Promise.race([
    once(lines, "line").then(([line]) => line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]),
    exited.then(([code]) => { throw new Error(`Сервер завершился с кодом ${code}`); })
  ]);
  assert.ok(origin);
  return { origin, dbPath };
}

test("Локальные профили и раздача игры", { timeout: 15_000 }, async t => {
  const { origin, dbPath } = await startServer(t);
  async function api(path, { method = "GET", body, cookie, headers = {} } = {}) {
    const response = await fetch(origin + "/api/" + path, {
      method,
      headers: { Origin: origin, "Content-Type": "application/json", ...(cookie && { Cookie: cookie }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, body: await response.json(), headers: response.headers,
      cookie: response.headers.get("set-cookie")?.split(";", 1)[0] };
  }

  await t.test("Игра и музыка доступны, БД и служебные файлы закрыты", async () => {
    const page = await fetch(origin);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /js\/state\.js/);
    const mp3 = await fetch(origin + "/assets/out/music/medieval-exploration.mp3", { headers: { Range: "bytes=0-9" } });
    assert.equal(mp3.status, 206);
    assert.equal((await mp3.arrayBuffer()).byteLength, 10);
    for (const path of ["/.local-game/profiles.sqlite", "/test/sim-smoke.js", "/assets/%2e%2e%2findex.html"]) {
      assert.equal((await fetch(origin + path)).status, 404);
    }
    const foreignHost = await new Promise((resolve, reject) => {
      const req = request(origin, { headers: { Host: "untrusted.example" } }, res => { res.resume(); resolve(res.statusCode); });
      req.on("error", reject).end();
    });
    assert.equal(foreignHost, 403);
  });

  await t.test("Создание, вход, конфликт ревизии, ротация ключа и выход", async () => {
    assert.deepEqual((await api("session")).body, { profile: null });
    const post = (body, cookie) => ({ method: "POST", body, cookie });
    const invalid = await api("login", post({ key: wrongKey }));
    assert.equal(invalid.status, 401);
    assert.equal(invalid.body.error, "invalid_key");
    assert.equal(invalid.cookie, undefined);

    const wrongOrigin = await api("profiles", { ...post({ save: firstSave }), headers: { Origin: "http://example.test" } });
    assert.equal(wrongOrigin.status, 403);
    const corrupt = JSON.parse('{"started":true,"coins":3,"extra":{"constructor":{}}}');
    assert.equal((await api("profiles", post({ save: corrupt }))).body.error, "invalid_save");
    const huge = await api("profiles", post({ save: { ...firstSave, extra: "a".repeat(128 * 1024) } }));
    assert.equal(huge.status, 413);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try { assert.equal(db.prepare("SELECT count(*) AS count FROM profiles").get().count, 0); }
    finally { db.close(); }

    const created = await api("profiles", post({ save: firstSave }));
    assert.equal(created.status, 201);
    const { profile, key } = created.body;
    assert.deepEqual(profile.save, firstSave);
    assert.match(key, /^(?:[\dA-F]{4}-){7}[\dA-F]{4}$/);
    assert.match(created.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
    assert.equal((await api("profiles", post({ save: firstSave }, created.cookie))).body.error, "profile_active");

    const normalized = key.toLowerCase().replaceAll("-", "\u2011 \u200b");
    const observer = await api("login", post({ key: normalized }));
    assert.deepEqual(observer.body.profile, profile);
    assert.equal((await api("login", post({ key: wrongKey }, created.cookie))).status, 401);
    assert.deepEqual((await api("session", { cookie: created.cookie })).body.profile, profile);

    const put = (cookie, save, revision = profile.revision) => ({ method: "PUT", cookie, body: { profileId: profile.id, revision, save } });
    const other = await api("profiles", post({ save: { started: false, coins: 0 } }));
    assert.equal((await api("save", put(other.cookie, firstSave))).body.error, "profile_changed");
    const candidates = [{ ...firstSave, coins: 110 }, { ...firstSave, coins: 120 }];
    const writes = await Promise.all([
      api("save", put(created.cookie, candidates[0])), api("save", put(observer.cookie, candidates[1]))
    ]);
    assert.deepEqual(writes.map(result => result.status).sort(), [200, 409]);
    const accepted = writes.findIndex(result => result.status === 200);
    assert.deepEqual(writes[accepted].body, { revision: profile.revision + 1 });
    assert.equal(writes[1 - accepted].body.error, "stale_revision");
    const secondSave = candidates[accepted];

    const rotated = await api("rotate-key", post({ profileId: profile.id }, created.cookie));
    assert.equal(rotated.status, 200);
    assert.notEqual(rotated.body.key, key);
    assert.deepEqual((await api("session", { cookie: observer.cookie })).body, { profile: null });
    assert.equal((await api("login", post({ key }))).status, 401);
    const restored = await api("login", post({ key: rotated.body.key }));
    const saved = { id: profile.id, revision: profile.revision + 1, save: secondSave };
    assert.deepEqual(restored.body.profile, saved);
    assert.deepEqual((await api("session", { cookie: created.cookie })).body.profile, saved);
    const loggedOut = await api("logout", post({ profileId: profile.id }, created.cookie));
    assert.deepEqual(loggedOut.body, { ok: true });
    assert.match(loggedOut.headers.get("set-cookie"), /Max-Age=0/);
    assert.equal((await api("save", put(created.cookie, secondSave))).status, 401);

    const maintenance = new DatabaseSync(dbPath);
    try { maintenance.exec("UPDATE sessions SET expires_at = 0"); }
    finally { maintenance.close(); }
    assert.deepEqual((await api("session", { cookie: restored.cookie })).body, { profile: null });

    for (let attempt = 0; attempt < 5; attempt++) assert.equal((await api("login", post({ key: wrongKey }))).status, 401);
    const limited = await api("login", post({ key: wrongKey }));
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error, "rate_limited");
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
  });
});

test("Публичный API за HTTPS-прокси", { timeout: 15_000 }, async t => {
  const publicOrigin = "https://game.example";
  const { origin } = await startServer(t, { DWR_PUBLIC_ORIGIN: publicOrigin });

  function proxy(path, { method = "GET", headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = request(origin + path, {
        method, headers: { Host: "game.example", "Content-Type": "application/json", ...headers }
      }, async res => {
        try {
          res.setEncoding("utf8");
          let json = "";
          for await (const chunk of res) json += chunk;
          resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(json) });
        } catch (error) { reject(error); }
      });
      req.on("error", reject).end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  assert.equal((await proxy("/")).status, 404);
  assert.equal((await proxy("/api/session", { headers: { Host: "127.0.0.1" } })).status, 403);
  assert.deepEqual((await proxy("/api/session")).body, { profile: null });
  const create = { method: "POST", body: { save: firstSave } };
  assert.equal((await proxy("/api/profiles", create)).status, 403);
  assert.equal((await proxy("/api/profiles", { ...create, headers: { Origin: "http://game.example" } })).status, 403);
  const headers = { Origin: publicOrigin, "X-Real-IP": "192.0.2.1" };
  const created = await proxy("/api/profiles", { ...create, headers });
  assert.equal(created.status, 201);
  const cookie = created.headers["set-cookie"][0];
  assert.match(cookie, /^__Secure-dwr_session=/);
  assert.match(cookie, /HttpOnly; SameSite=Strict; Secure/);
  assert.deepEqual((await proxy("/api/session", { headers: { Cookie: cookie.split(";", 1)[0] } })).body.profile, created.body.profile);
  const login = { method: "POST", body: { key: wrongKey } };
  for (let i = 0; i < 8; i++) {
    assert.equal((await proxy("/api/login", { ...login, headers })).status, 401);
  }
  assert.equal((await proxy("/api/login", { ...login, headers: { ...headers, "X-Forwarded-For": "192.0.2.3" } })).status, 429);
  const nextClient = { ...headers, "X-Real-IP": "192.0.2.2" };
  const loggedIn = await proxy("/api/login", { ...login, headers: nextClient, body: { key: created.body.key } });
  assert.equal(loggedIn.status, 200);
  assert.equal(loggedIn.body.profile.id, created.body.profile.id);
  for (let i = 0; i < 3; i++) assert.equal((await proxy("/api/profiles", { ...create, headers })).status, 201);
  assert.equal((await proxy("/api/profiles", { ...create, headers })).status, 429);
  assert.equal((await proxy("/api/profiles", { ...create, headers: nextClient })).status, 201);
});
