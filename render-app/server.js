const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");

const root = __dirname;
const port = Number(process.env.PORT || 4173);
const apiKey = process.env.ODDS_API_KEY || "";
const leagueKey = process.env.ODDS_LEAGUE_KEY || "soccer_turkey_super_league";
const siteUsername = (process.env.SITE_USERNAME || "").trim();
const sitePassword = process.env.SITE_PASSWORD || "";
const supabaseUrl = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
const supabaseServiceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
const apiFootballKey = process.env.API_FOOTBALL_KEY || "";
const apiFootballCache = new Map();
const apiFootballCacheTtlMs = 5 * 60 * 1000;
const stateTable = "berlinbet_shared_state";
const cacheTtlMs = 60 * 60 * 1000;
const cache = new Map();
const inFlight = new Map();
const defaultSharedState = {
  balance: 100000,
  coupons: [],
  selectedApiLeagues: [leagueKey],
  apiPaused: false,
  cachedFixtures: [],
  cachedScores: []
};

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
  return crypto.createHmac("sha256", sitePassword).update(`berlinbet-site-session:${siteUsername}`).digest("base64url");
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
    ? '<p class="error">Kullanıcı adı veya şifre hatalı. Tekrar deneyin.</p>'
    : "";
  return `<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="noindex,nofollow"><title>BERLINBET — Giriş</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#07090c;color:#e2e8f0;font:15px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.card{width:min(100% - 32px,360px);padding:24px;background:#16191f;border:1px solid rgba(255,255,255,.16);border-radius:16px;box-shadow:0 8px 24px #0008}h1{margin:0 0 8px;color:#7dd3fc;font-size:20px;text-align:center}p{margin:0 0 20px;color:#9ca3af;text-align:center}label{display:block;margin-bottom:6px;color:#9ca3af;font-size:12px}input,button{width:100%;min-height:44px;border-radius:8px;font:inherit}input{padding:10px;background:#1d2129;border:1px solid rgba(255,255,255,.16);color:#e2e8f0}button{margin-top:12px;border:0;background:#e6ff00;color:#0d0f12;font-weight:800}.error{margin:10px 0 0;color:#fca5a5;font-size:13px}
</style></head><body><main class="card"><h1>BERLINBET</h1><p>Devam etmek için kullanıcı adı ve şifreyi girin.</p>${message}<form method="post" action="/login"><label for="username">Kullanıcı adı</label><input id="username" name="username" type="text" autocomplete="username" required autofocus><label for="password">Şifre</label><input id="password" name="password" type="password" autocomplete="current-password" required><button type="submit">Giriş yap</button></form></main></body></html>`;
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

function readJsonBody(req, maxBytes = 1_000_000) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (Buffer.byteLength(body) > maxBytes) {
        reject(new Error("Request too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function normalizeSharedState(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (!Number.isFinite(value.balance) || value.balance < 0) return null;
  if (!Array.isArray(value.coupons) || value.coupons.length > 5000) return null;
  const selectedApiLeagues = Array.isArray(value.selectedApiLeagues)
    ? [...new Set(value.selectedApiLeagues.filter((key) => typeof key === "string" && /^[a-z0-9_]+$/.test(key)))]
    : undefined;
  if (value.selectedApiLeagues !== undefined && !Array.isArray(value.selectedApiLeagues)) return null;
  const cachedFixtures = Array.isArray(value.cachedFixtures) ? value.cachedFixtures.slice(0, 300) : undefined;
  const cachedScores = Array.isArray(value.cachedScores) ? value.cachedScores.slice(0, 300) : undefined;
  if ((value.cachedFixtures !== undefined && !Array.isArray(value.cachedFixtures))
    || (value.cachedScores !== undefined && !Array.isArray(value.cachedScores))) return null;
  if ([cachedFixtures, cachedScores].filter(Boolean).some((items) => items.some((item) => !item || typeof item !== "object" || Array.isArray(item)))) return null;
  if (Buffer.byteLength(JSON.stringify({ cachedFixtures, cachedScores })) > 700_000) return null;
  return {
    balance: value.balance,
    coupons: value.coupons,
    ...(selectedApiLeagues ? { selectedApiLeagues } : {}),
    ...(cachedFixtures ? { cachedFixtures } : {}),
    ...(cachedScores ? { cachedScores } : {})
  };
}

function normalizeApiPause(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || typeof value.apiPaused !== "boolean") return null;
  const cachedFixtures = value.cachedFixtures;
  const cachedScores = value.cachedScores;
  if (!Array.isArray(cachedFixtures) || !Array.isArray(cachedScores)) return null;
  const state = {
    apiPaused: value.apiPaused,
    cachedFixtures: cachedFixtures.slice(0, 300),
    cachedScores: cachedScores.slice(0, 300)
  };
  if ([state.cachedFixtures, state.cachedScores].some((items) => items.some((item) => !item || typeof item !== "object" || Array.isArray(item)))) return null;
  if (Buffer.byteLength(JSON.stringify(state)) > 700_000) return null;
  return state;
}

async function supabaseRequest(pathname, options = {}) {
  if (!supabaseUrl || !supabaseServiceRoleKey) throw new Error("Shared database is not configured");
  const headers = {
    apikey: supabaseServiceRoleKey,
    Authorization: `Bearer ${supabaseServiceRoleKey}`,
    "Content-Type": "application/json",
    ...options.headers
  };
  return fetch(`${supabaseUrl}/rest/v1/${pathname}`, {
    ...options,
    headers
  });
}

async function readSharedState() {
  const response = await supabaseRequest(`${stateTable}?id=eq.1&select=state,updated_at`);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Shared state read failed (${response.status}): ${text.slice(0, 500)}`);
  }
  const rows = await response.json();
  if (!rows.length) return { initialized: false, state: defaultSharedState, updatedAt: "" };
  const normalizedState = normalizeSharedState(rows[0].state) || {};
  return {
    initialized: true,
    state: {
      ...defaultSharedState,
      ...normalizedState,
      apiPaused: rows[0].state?.apiPaused === true
    },
    updatedAt: rows[0].updated_at
  };
}

async function writeSharedState(state) {
  const current = await readSharedState();
  const nextState = { ...current.state, ...state };
  const response = current.initialized
    ? await supabaseRequest(`${stateTable}?id=eq.1`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ state: nextState, updated_at: new Date().toISOString() })
      })
    : await supabaseRequest(stateTable, {
        method: "POST",
        headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
        body: JSON.stringify({ id: 1, state: nextState, updated_at: new Date().toISOString() })
      });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Shared state write failed (${response.status}): ${text.slice(0, 500)}`);
  }
  return readSharedState();
}

async function fetchSelectedLeagueData(resource, query, leagues) {
  if (!leagues.length) return { status: 200, data: [] };

  const results = await Promise.all(leagues.map((key) => {
    const upstream = apiUrl(`/sports/${encodeURIComponent(key)}/${resource}/`, query);
    return fetchJson(upstream);
  }));
  const failed = results.find((result) => result.status < 200 || result.status >= 300);
  if (failed) return failed;

  const games = results.flatMap((result) => Array.isArray(result.data) ? result.data : []);
  const uniqueGames = [...new Map(games.map((game) => [game.id, game])).values()];
  uniqueGames.sort((a, b) => new Date(a.commence_time) - new Date(b.commence_time));
  return { status: 200, data: uniqueGames };
}

function requestedLeagueKeys(url) {
  const raw = url.searchParams.get("leagues");
  if (raw === null) return [leagueKey];
  if (!raw) return [];
  const keys = raw.split(",");
  if (keys.length > 50 || keys.some((key) => !/^[a-z0-9_]+$/.test(key))) return null;
  return [...new Set(keys)];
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

async function apiFootballJson(pathname) {
  const response = await fetch(`https://v3.football.api-sports.io${pathname}`, {
    headers: { "x-apisports-key": apiFootballKey }
  });
  const payload = await response.json();
  if (!response.ok || payload.errors && Object.keys(payload.errors).length) {
    throw new Error(payload.message || "API-Football request failed");
  }
  return payload.response || [];
}

async function fetchApiFootballResults() {
  const now = new Date();
  const start = new Date(now);
  start.setUTCDate(start.getUTCDate() - 3);
  const end = new Date(now);
  end.setUTCDate(end.getUTCDate() + 1);
  const from = start.toISOString().slice(0, 10);
  const to = end.toISOString().slice(0, 10);
  const cacheKey = `${from}:${to}`;
  const cached = apiFootballCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.data;

  const fixtures = await apiFootballJson(`/fixtures?from=${from}&to=${to}&timezone=Europe/Istanbul`);
  const settled = fixtures
    .filter((item) => ["FT", "AET", "PEN"].includes(item.fixture?.status?.short))
    .slice(0, 10);

  const details = await Promise.all(settled.map(async (item) => {
    const id = item.fixture?.id;
    if (!id) return null;
    try {
      const [events, statistics] = await Promise.all([
        apiFootballJson(`/fixtures/events?fixture=${id}`),
        apiFootballJson(`/fixtures/statistics?fixture=${id}`)
      ]);
      return {
        id,
        status: item.fixture.status.short,
        home: item.teams?.home?.name || "",
        away: item.teams?.away?.name || "",
        fullTime: {
          home: item.goals?.home,
          away: item.goals?.away
        },
        halfTime: {
          home: item.score?.halftime?.home,
          away: item.score?.halftime?.away
        },
        events,
        statistics
      };
    } catch {
      return null;
    }
  }));

  const data = details.filter(Boolean);
  apiFootballCache.set(cacheKey, { data, expiresAt: Date.now() + apiFootballCacheTtlMs });
  return data;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/healthz") {
    return sendJson(res, 200, {
      ok: true,
      configured: {
        siteUsername: !!siteUsername,
        sitePassword: !!sitePassword,
        oddsApi: !!apiKey,
        apiFootball: !!apiFootballKey,
        supabase: !!supabaseUrl && !!supabaseServiceRoleKey
      }
    });
  }

  if (req.method === "GET" && url.pathname === "/login") {
    return send(res, 200, "text/html; charset=utf-8", loginPage());
  }

  if (req.method === "POST" && url.pathname === "/login") {
    if (!siteUsername || !sitePassword) {
      return send(res, 503, "text/plain; charset=utf-8", "Site username and password are not configured.");
    }
    try {
      const form = await readForm(req);
      const suppliedUsername = Buffer.from((form.get("username") || "").trim());
      const expectedUsername = Buffer.from(siteUsername);
      const suppliedPassword = Buffer.from(form.get("password") || "");
      const expectedPassword = Buffer.from(sitePassword);
      const usernameMatches = suppliedUsername.length === expectedUsername.length
        && crypto.timingSafeEqual(suppliedUsername, expectedUsername);
      const passwordMatches = suppliedPassword.length === expectedPassword.length
        && crypto.timingSafeEqual(suppliedPassword, expectedPassword);
      if (!usernameMatches || !passwordMatches) return send(res, 401, "text/html; charset=utf-8", loginPage("wrong"));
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

  if (!siteUsername || !sitePassword) {
    return send(res, 503, "text/plain; charset=utf-8", "Site username and password are not configured.");
  }
  if (!isAuthorized(req)) {
    if (url.pathname.startsWith("/api/")) return sendJson(res, 401, { error: "Authentication required" });
    return send(res, 200, "text/html; charset=utf-8", loginPage());
  }

  if (req.method === "GET" && url.pathname === "/api/state") {
    try {
      return sendJson(res, 200, await readSharedState());
    } catch (error) {
      return sendJson(res, 503, {
        error: "Shared state database is unavailable",
        detail: error?.message || "Unknown database error"
      });
    }
  }

  if (req.method === "PUT" && url.pathname === "/api/state") {
    let incoming;
    try {
      incoming = normalizeSharedState(await readJsonBody(req));
    } catch {
      return sendJson(res, 400, { error: "Invalid shared state" });
    }
    if (!incoming) return sendJson(res, 400, { error: "Invalid shared state" });
    try {
      return sendJson(res, 200, await writeSharedState(incoming));
    } catch {
      return sendJson(res, 503, { error: "Shared state database is unavailable" });
    }
  }

  if (req.method === "PUT" && url.pathname === "/api/pause") {
    let incoming;
    try {
      incoming = normalizeApiPause(await readJsonBody(req));
    } catch {
      return sendJson(res, 400, { error: "Invalid API pause state" });
    }
    if (!incoming) return sendJson(res, 400, { error: "Invalid API pause state" });
    try {
      return sendJson(res, 200, await writeSharedState(incoming));
    } catch {
      return sendJson(res, 503, { error: "Shared state database is unavailable" });
    }
  }

  if (req.method === "GET" && url.pathname === "/api/football-results") {
    if (!apiFootballKey) return sendJson(res, 503, { error: "API-Football key is not configured" });
    try {
      return sendJson(res, 200, await fetchApiFootballResults());
    } catch (error) {
      return sendJson(res, 502, { error: error.message || "API-Football is unavailable" });
    }
  }

  if (req.method === "GET" && url.pathname === "/api/odds") {
    if (!apiKey) return sendJson(res, 503, { error: "Odds API key is not configured" });
    const leagues = requestedLeagueKeys(url);
    if (!leagues) return sendJson(res, 400, { error: "Invalid league selection" });
    try {
      const shared = await readSharedState();
      if (shared.state.apiPaused) return sendJson(res, 200, shared.state.cachedFixtures);
      const result = await fetchSelectedLeagueData("odds", { regions: "eu", markets: "h2h" }, leagues);
      return sendJson(res, result.status, result.data);
    } catch {
      return sendJson(res, 502, { error: "Odds provider is unavailable" });
    }
  }

  if (req.method === "GET" && url.pathname === "/api/sports") {
    try {
      const shared = await readSharedState();
      if (shared.state.apiPaused) return sendJson(res, 503, { error: "Odds API is paused" });
    } catch {
      return sendJson(res, 503, { error: "Shared state database is unavailable" });
    }
    const upstream = apiUrl("/sports/", { all: "true" });
    if (!upstream) return sendJson(res, 503, { error: "Odds API key is not configured" });
    try {
      const result = await fetchJson(upstream);
      if (result.status < 200 || result.status >= 300) return sendJson(res, result.status, result.data);
      const soccerLeagues = (Array.isArray(result.data) ? result.data : [])
        .filter((sport) => typeof sport.key === "string" && sport.key.startsWith("soccer_"))
        .map(({ key, title, group }) => ({ key, title, group: group || "Diğer" }));
      return sendJson(res, 200, soccerLeagues);
    } catch {
      return sendJson(res, 502, { error: "Odds provider is unavailable" });
    }
  }

  if (req.method === "GET" && url.pathname === "/api/scores") {
    if (!apiKey) return sendJson(res, 503, { error: "Odds API key is not configured" });
    const leagues = requestedLeagueKeys(url);
    if (!leagues) return sendJson(res, 400, { error: "Invalid league selection" });
    try {
      const shared = await readSharedState();
      if (shared.state.apiPaused) return sendJson(res, 200, shared.state.cachedScores);
      const result = await fetchSelectedLeagueData("scores", { daysFrom: "3" }, leagues);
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
