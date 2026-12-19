const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");

const root = __dirname;
const port = Number(process.env.PORT || 4173);
const apiKey = process.env.ODDS_API_KEY || "";
const leagueKey = process.env.ODDS_LEAGUE_KEY || "soccer_turkey_super_league";
const sitePassword = process.env.SITE_PASSWORD || "";
const cacheTtlMs = 60_000;
const cache = new Map();
const inFlight = new Map();

function send(res, status, type, body, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    ...extraHeaders
  });
  res.end(body);
}

function sendJson(res, status, value) {
  send(res, status, "application/json; charset=utf-8", JSON.stringify(value));
}

function sessionToken() {
  return crypto.createHmac("sha256", sitePassword).update("berlinbet-site-session").digest("base64url");
}

function isAuthorized(req) {
  const cookies = Object.fromEntries(
    (req.headers.cookie || "").split(";").map((part) => {
      const index = part.indexOf("=");
      return index < 0
        ? [part.trim(), ""]
        : [part.slice(0, index).trim(), part.slice(index + 1).trim()];
    })
  );
  const supplied = Buffer.from(cookies.berlinbet_session || "");
  const expected = Buffer.from(sessionToken());
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

function loginPage(error = "") {
  const message = error
    ? '<p class="error">Şifre hatalı. Tekrar deneyin.</p>'
    : "";
  return `<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="noindex,nofollow"><title>BERLINBET — Giriş</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#07090c;color:#e2e8f0;font:15px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.card{width:min(100% - 32px,360px);padding:24px;background:#16191f;border:1px solid rgba(255,255,255,.16);border-radius:16px;box-shadow:0 8px 24px #0008}h1{margin:0 0 8px;color:#7dd3fc;font-size:20px;text-align:center}p{margin:0 0 20px;color:#9ca3af;text-align:center}label{display:block;margin-bottom:6px;color:#9ca3af;font-size:12px}input,button{width:100%;min-height:44px;border-radius:8px;font:inherit}input{padding:10px;background:#1d2129;border:1px solid rgba(255,255,255,.16);color:#e2e8f0}button{margin-top:12px;border:0;background:#e6ff00;color:#0d0f12;font-weight:800}.error{margin:10px 0 0;color:#fca5a5;font-size:13px}
</style></head><body><main class="card"><h1>BERLINBET</h1><p>Devam etmek için site şifresini girin.</p>${message}<form method="post" action="/login"><label for="password">Site şifresi</label><input id="password" name="password" type="password" autocomplete="current-password" required autofocus><button type="submit">Giriş yap</button></form></main></body></html>`;
}

function readForm(req, maxBytes = 16_384) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > maxBytes) {
        reject(new Error("Request too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(new URLSearchParams(body)));
    req.on("error", reject);
  });
}

async function fetchJson(url) {
  const cached = cache.get(url);
  if (cached && cached.expiresAt > Date.now()) return cached;

  if (inFlight.has(url)) return inFlight.get(url);

  const pending = (async () => {
    const response = await fetch(url);
    const text = await response.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: "Invalid response from odds provider" };
    }

    const result = { status: response.status, data };
    if (response.ok) cache.set(url, { ...result, expiresAt: Date.now() + cacheTtlMs });
    return result;
  })();

  inFlight.set(url, pending);
  try {
    return await pending;
  } finally {
    inFlight.delete(url);
  }
}

function apiUrl(pathname, query) {
  if (!apiKey) return null;
  const params = new URLSearchParams({ apiKey, ...query });
  return `https://api.the-odds-api.com/v4${pathname}?${params}`;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/healthz") {
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === "GET" && url.pathname === "/login") {
    return send(res, 200, "text/html; charset=utf-8", loginPage());
  }

  if (req.method === "POST" && url.pathname === "/login") {
    if (!sitePassword) {
      return send(res, 503, "text/plain; charset=utf-8", "Site password is not configured.");
    }
    try {
      const form = await readForm(req);
      const supplied = Buffer.from(form.get("password") || "");
      const expected = Buffer.from(sitePassword);
      const matches = supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
      if (!matches) return send(res, 401, "text/html; charset=utf-8", loginPage("wrong"));
      const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
      res.writeHead(303, {
        Location: "/",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow",
        "Set-Cookie": `berlinbet_session=${sessionToken()}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`
      });
      return res.end();
    } catch {
      return send(res, 400, "text/plain; charset=utf-8", "Invalid request.");
    }
  }

  if (!sitePassword) {
    return send(res, 503, "text/plain; charset=utf-8", "Site password is not configured.");
  }
  if (!isAuthorized(req)) {
    if (url.pathname.startsWith("/api/")) return sendJson(res, 401, { error: "Authentication required" });
    return send(res, 200, "text/html; charset=utf-8", loginPage());
  }

  if (req.method === "GET" && url.pathname === "/api/odds") {
    const upstream = apiUrl(`/sports/${encodeURIComponent(leagueKey)}/odds/`, {
      regions: "eu",
      markets: "h2h"
    });
    if (!upstream) return sendJson(res, 503, { error: "Odds API key is not configured" });
    try {
      const result = await fetchJson(upstream);
      return sendJson(res, result.status, result.data);
    } catch {
      return sendJson(res, 502, { error: "Odds provider is unavailable" });
    }
  }

  if (req.method === "GET" && url.pathname === "/api/scores") {
    const upstream = apiUrl(`/sports/${encodeURIComponent(leagueKey)}/scores/`, { daysFrom: "3" });
    if (!upstream) return sendJson(res, 503, { error: "Odds API key is not configured" });
    try {
      const result = await fetchJson(upstream);
      return sendJson(res, result.status, result.data);
    } catch {
      return sendJson(res, 502, { error: "Odds provider is unavailable" });
    }
  }

  const requested = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = path.resolve(root, "." + requested);
  if (!filePath.startsWith(root + path.sep)) return sendJson(res, 403, { error: "Forbidden" });

  fs.readFile(filePath, (error, content) => {
    if (error) return sendJson(res, 404, { error: "Not found" });
    const ext = path.extname(filePath);
    const type = {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".svg": "image/svg+xml"
    }[ext] || "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": type,
      "Cache-Control": "no-cache",
      "X-Robots-Tag": "noindex, nofollow"
    });
    res.end(content);
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Berlinbet web service listening on port ${port}`);
});
