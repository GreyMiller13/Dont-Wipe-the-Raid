import { createReadStream, existsSync, mkdirSync, realpathSync } from "node:fs";
import { stat, realpath } from "node:fs/promises";
import { createServer } from "node:http";
import { isIP } from "node:net";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { openProfileStore, sessionAge } from "./profile-store.mjs";
import { isRecord, validSave } from "./saves.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const publicOrigin = process.env.DWR_PUBLIC_ORIGIN ? new URL(process.env.DWR_PUBLIC_ORIGIN) : null;
if (publicOrigin && (publicOrigin.protocol !== "https:" || publicOrigin.href !== publicOrigin.origin + "/")) {
  throw new Error("DWR_PUBLIC_ORIGIN должен быть публичным HTTPS-адресом без пути");
}
const publicHosts = publicOrigin ? [publicOrigin.host] : [];
for (const value of (process.env.DWR_PUBLIC_ALIASES ?? "").split(",").map(value => value.trim()).filter(Boolean)) {
  const url = new URL(value);
  if (!publicOrigin || url.protocol !== "https:" || value !== url.origin || url.hostname.includes("*")) {
    throw new Error("DWR_PUBLIC_ALIASES требует DWR_PUBLIC_ORIGIN и точные HTTPS-адреса без пути через запятую");
  }
  publicHosts.push(url.host);
}
const listenHost = process.env.DWR_HOST ?? "127.0.0.1";
if (!isIP(listenHost) || (!publicOrigin && listenHost !== "127.0.0.1")) {
  throw new Error("Для прослушивания внешнего адреса укажите DWR_PUBLIC_ORIGIN и IP в DWR_HOST");
}
const staticRoot = publicOrigin ? null : realpathSync(resolve(root, "prototype"));
const port = Number(process.env.PORT ?? 8787);
const maxBody = 128 * 1024;
const cookieName = publicOrigin ? "__Secure-dwr_session" : "dwr_local_session";
const remoteOrigins = new Set(["https://greymiller13.github.io", "http://127.0.0.1:8787", "http://localhost:8787"]);
for (const value of (process.env.DWR_WEB_ORIGINS ?? "").split(",").map(value => value.trim()).filter(Boolean)) {
  const url = new URL(value);
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (value !== url.origin || (url.protocol !== "https:" && !(loopback && url.protocol === "http:"))) {
    throw new Error("DWR_WEB_ORIGINS должен содержать origin HTTPS или локального HTTP через запятую");
  }
  remoteOrigins.add(value);
}
const attemptWindow = 60_000;
const attempts = new Map();
setInterval(() => {
  const cutoff = Date.now() - attemptWindow;
  for (const [key, timestamps] of attempts) {
    if (!timestamps.length || timestamps.at(-1) <= cutoff) attempts.delete(key);
  }
}, attemptWindow).unref();

const contentTypes = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".ico": "image/x-icon",
  ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp",
  ".mp3": "audio/mpeg", ".txt": "text/plain; charset=utf-8"
};
const routes = new Map([
  ["/api/session", "GET"], ["/api/profiles", "POST"], ["/api/login", "POST"],
  ["/api/save", "PUT"], ["/api/logout", "POST"], ["/api/rotate-key", "POST"]
]);

class RequestError extends Error {
  constructor(status, code, headers = {}) {
    super(code);
    this.status = status;
    this.headers = headers;
  }
}

function sendJson(res, status, value, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(value));
}

function sessionCookie(token, age = sessionAge) {
  return `${cookieName}=${token}; Max-Age=${age}; Path=/api; HttpOnly; SameSite=Strict${publicOrigin ? "; Secure" : ""}`;
}

function readSession(req) {
  const cookies = (req.headers.cookie ?? "").split(";").map(part => part.trim());
  const matching = cookies.filter(part => part.startsWith(`${cookieName}=`));
  if (matching.length !== 1) return null;
  const token = matching[0].slice(cookieName.length + 1);
  return /^[\da-f]{64}$/.test(token) ? token : null;
}

function readBearer(req) {
  const authorization = req.headers.authorization;
  if (authorization === undefined) return null;
  const match = /^Bearer ([\da-f]{64})$/i.exec(authorization);
  if (!match) throw new RequestError(401, "no_session");
  return match[1];
}

function sendSession(res, status, result, remote) {
  const { token, ...value } = result;
  if (remote) return sendJson(res, status, { ...value, sessionToken: token });
  return sendJson(res, status, value, { "Set-Cookie": sessionCookie(token) });
}

async function readJson(req) {
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new RequestError(415, "expected_json");
  }
  if (Number(req.headers["content-length"] ?? 0) > maxBody) {
    throw new RequestError(413, "body_too_large", { Connection: "close" });
  }

  let length = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > maxBody) throw new RequestError(413, "body_too_large", { Connection: "close" });
    chunks.push(chunk);
  }

  let body;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new RequestError(400, "invalid_request");
  }
  if (!isRecord(body)) throw new RequestError(400, "invalid_request");
  return body;
}

function recentAttempts(req, path, maxAttempts) {
  // В публичном режиме API доступен только прокси, который заменяет X-Real-IP адресом клиента.
  const forwarded = publicOrigin && req.headers["x-real-ip"];
  const address = typeof forwarded === "string" && isIP(forwarded) ? forwarded : req.socket.remoteAddress;
  const key = path + ":" + address;
  const now = Date.now();
  const recent = attempts.get(key) ?? [];
  while (recent.length && recent[0] <= now - attemptWindow) recent.shift();
  if (recent.length >= maxAttempts) {
    const retry = Math.max(1, Math.ceil((recent[0] + attemptWindow - now) / 1000));
    throw new RequestError(429, "rate_limited", { "Retry-After": String(retry) });
  }
  attempts.set(key, recent);
  return recent;
}

function checkResult(result) {
  if (!result.error) return result;
  const status = result.error === "invalid_key" || result.error === "no_session" ? 401 : 409;
  throw new RequestError(status, result.error);
}

function preflight(req, res, method) {
  const requestedHeaders = req.headers["access-control-request-headers"];
  if (req.headers["access-control-request-method"] !== method || (requestedHeaders !== undefined &&
      requestedHeaders.toLowerCase().split(",").some(name => !["authorization", "content-type"].includes(name.trim())))) {
    throw new RequestError(403, "invalid_preflight");
  }
  res.writeHead(204, {
    "Access-Control-Allow-Methods": method,
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600"
  });
  res.end();
}

async function handleApi(req, res, path, remote) {
  const origin = req.headers.origin;
  if (remote) {
    if (!remoteOrigins.has(origin)) throw new RequestError(403, "invalid_origin");
    res.setHeader("Access-Control-Allow-Origin", origin);
  }
  const method = routes.get(path);
  if (!method) throw new RequestError(404, "not_found");
  if (remote && req.method === "OPTIONS") return preflight(req, res, method);
  if (req.method !== method) throw new RequestError(405, "method_not_allowed", { Allow: method });
  // Host уже проверен; браузер с одного имени игры не может использовать cookie другого имени.
  const expectedOrigin = `${publicOrigin ? "https" : "http"}://${req.headers.host}`;
  if (!remote && (method !== "GET" || origin !== undefined) && origin !== expectedOrigin) {
    throw new RequestError(403, "invalid_origin");
  }

  // Внешняя игра передаёт только собственный токен. Cookie сайта VPS здесь не используется.
  const token = remote ? readBearer(req) : readSession(req);
  if (method === "GET") return sendJson(res, 200, { profile: store.session(token) });

  const body = await readJson(req);
  if (path === "/api/profiles") {
    const registrations = publicOrigin && recentAttempts(req, path, 4);
    if (!validSave(body.save)) throw new RequestError(400, "invalid_save");
    const result = checkResult(store.create(token, body.save));
    if (registrations) registrations.push(Date.now());
    return sendSession(res, 201, result, remote);
  }
  if (path === "/api/login") {
    const failures = recentAttempts(req, path, 8);
    const result = store.login(token, body.key);
    if (result.error === "invalid_key") failures.push(Date.now());
    checkResult(result);
    return sendSession(res, 200, result, remote);
  }

  const { profileId } = body;
  if (typeof profileId !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(profileId)) {
    throw new RequestError(400, "invalid_request");
  }
  if (path === "/api/save") {
    if (!Number.isSafeInteger(body.revision) || body.revision < 1) throw new RequestError(400, "invalid_request");
    if (!validSave(body.save)) throw new RequestError(400, "invalid_save");
    return sendJson(res, 200, checkResult(store.save(token, profileId, body.revision, body.save)));
  }
  if (path === "/api/rotate-key") return sendJson(res, 200, checkResult(store.rotate(token, profileId)));
  return sendJson(res, 200, checkResult(store.logout(token, profileId)), remote ? {} : { "Set-Cookie": sessionCookie("", 0) });
}

function publicPath(path) {
  const extension = extname(path);
  return path === "/index.html" || path === "/style.css" ||
    (/^\/(?:js|css)\/[a-z\d][a-z\d_.-]*$/i.test(path) &&
      ((path.startsWith("/js/") && extension === ".js") || (path.startsWith("/css/") && extension === ".css"))) ||
    (/^\/assets(?:\/[a-z\d][a-z\d_.-]*)+$/i.test(path) && [".ico", ".png", ".jpg", ".webp", ".mp3", ".txt"].includes(extension));
}

function containedIn(directory, path) {
  const rel = relative(directory, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2]) || size === 0) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end ? { start, end } : null;
}

async function handleStatic(req, res, rawPath) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    throw new RequestError(405, "method_not_allowed", { Allow: "GET, HEAD" });
  }
  let path;
  try { path = rawPath === "/" ? "/index.html" : decodeURIComponent(rawPath); }
  catch { throw new RequestError(400, "invalid_request"); }
  if (!publicPath(path)) throw new RequestError(404, "not_found");

  let file, info;
  try {
    file = await realpath(resolve(staticRoot, `.${path}`));
    const realPath = "/" + relative(staticRoot, file).split(sep).join("/");
    if (!containedIn(staticRoot, file) || !publicPath(realPath)) throw new RequestError(404, "not_found");
    info = await stat(file);
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) throw new RequestError(404, "not_found");
    throw error;
  }
  if (!info.isFile()) throw new RequestError(404, "not_found");

  const headers = {
    "Content-Type": contentTypes[extname(path)], "Content-Length": info.size, "Cache-Control": "no-cache"
  };
  let range;
  if (extname(path) === ".mp3") {
    headers["Accept-Ranges"] = "bytes";
    if (req.headers.range) {
      range = byteRange(req.headers.range, info.size);
      if (!range) throw new RequestError(416, "invalid_range", { "Content-Range": `bytes */${info.size}` });
      headers["Content-Range"] = `bytes ${range.start}-${range.end}/${info.size}`;
      headers["Content-Length"] = range.end - range.start + 1;
    }
  }
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === "HEAD") return res.end();
  await pipeline(createReadStream(file, range), res);
}

if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Некорректный PORT");
function openStore() {
  // При обычном локальном запуске браузер работает с базой VPS. Отдельная база нужна лишь при явном выборе.
  if (!publicOrigin && !process.env.DWR_DB) return null;
  const dbPath = resolve(root, process.env.DWR_DB ?? ".local-game/profiles.sqlite");
  if (staticRoot && containedIn(staticRoot, dbPath)) throw new Error("База должна находиться за пределами prototype/");
  mkdirSync(dirname(dbPath), { recursive: true });
  const canonicalDbPath = existsSync(dbPath) ? realpathSync(dbPath)
    : resolve(realpathSync(dirname(dbPath)), relative(dirname(dbPath), dbPath));
  if (staticRoot && containedIn(staticRoot, canonicalDbPath)) throw new Error("База должна находиться за пределами prototype/");
  return openProfileStore(canonicalDbPath);
}
const store = openStore();

const server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  try {
    const path = req.url.split("?", 1)[0];
    const remote = path.startsWith("/api/remote/");
    if (remote) res.setHeader("Vary", req.method === "OPTIONS"
      ? "Origin, Access-Control-Request-Method, Access-Control-Request-Headers" : "Origin");
    const suffix = server.address().port === 80 ? "" : `:${server.address().port}`;
    const allowedHosts = publicOrigin ? publicHosts : ["127.0.0.1" + suffix, "localhost" + suffix];
    if (!allowedHosts.includes(req.headers.host)) {
      throw new RequestError(403, "invalid_host");
    }
    if (path === "/api" || path.startsWith("/api/")) {
      if (!store || (remote && !publicOrigin)) throw new RequestError(404, "not_found");
      await handleApi(req, res, remote ? path.replace("/api/remote/", "/api/") : path, remote);
    }
    else if (staticRoot) await handleStatic(req, res, path);
    else throw new RequestError(404, "not_found");
  } catch (error) {
    if (res.destroyed || res.headersSent) return;
    if (error instanceof RequestError) {
      req.resume();
      sendJson(res, error.status, { error: error.message }, error.headers);
    } else if (error.code === "ERR_SQLITE_ERROR" && [5, 6].includes(error.errcode & 255)) {
      sendJson(res, 503, { error: "storage_busy" }, { "Retry-After": "2" });
    } else {
      console.error(`Ошибка запроса: ${error.code ?? error.name}`);
      sendJson(res, 500, { error: "internal_error" });
    }
  }
});

server.listen(port, listenHost, () => {
  const address = isIP(listenHost) === 6 ? `[${listenHost}]` : listenHost;
  console.log(`Don't Wipe the Raid слушает http://${address}:${server.address().port}/`);
});
