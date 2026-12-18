const COOKIE_NAME = "__Host-berlinbet_access";
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const LOGIN_PATH = "/__berlinbet_login";
const LOGOUT_PATH = "/__berlinbet_logout";

function getPassword() {
  const password = globalThis.Netlify?.env?.get("BERLINBET_SITE_PASSWORD")
    ?? globalThis.Deno?.env?.get("BERLINBET_SITE_PASSWORD");
  return typeof password === "string" ? password : "";
}

function bytesToHex(bytes) {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex) {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) return null;
  return Uint8Array.from(hex.match(/.{2}/g), (byte) => parseInt(byte, 16));
}

async function sign(value, password) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return bytesToHex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
}

function constantTimeEqual(left, right) {
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  let mismatch = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    mismatch |= (a[index] || 0) ^ (b[index] || 0);
  }
  return mismatch === 0;
}

async function validSession(request, password) {
  const cookie = request.headers.get("cookie") || "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]+)`));
  if (!match) return false;
  const [expires, signature] = match[1].split(".");
  if (!/^\d+$/.test(expires) || Number(expires) <= Math.floor(Date.now() / 1000)) return false;
  const expected = await sign(expires, password);
  return constantTimeEqual(signature || "", expected);
}

function loginPage(message = "") {
  const safeMessage = message.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
  return `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Berlinbet | Giriş</title>
  <style>
    *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0f12;color:#f3f5f8;font:16px system-ui,sans-serif}
    main{width:min(92vw,400px);padding:28px;background:#16191f;border:1px solid #343943;border-radius:16px}
    h1{margin:0 0 8px;font-size:24px}p{color:#9ca3af;font-size:14px}
    label{display:block;margin:20px 0 6px;color:#c5cad3;font-size:13px}
    input,button{width:100%;padding:12px;border-radius:8px;font:inherit}
    input{border:1px solid #444b58;background:#1d2129;color:#fff}
    button{margin-top:12px;border:0;background:#e6ff00;color:#0d0f12;font-weight:800;cursor:pointer}
    .error{color:#fca5a5}
  </style>
</head>
<body>
  <main>
    <h1>BERLINBET</h1>
    <p>Bu siteye erişmek için parolayı gir.</p>
    ${safeMessage ? `<p class="error" role="alert">${safeMessage}</p>` : ""}
    <form method="post" action="${LOGIN_PATH}">
      <label for="password">Ortak parola</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
      <button type="submit">Giriş yap</button>
    </form>
  </main>
</body>
</html>`;
}

function response(body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      ...headers
    }
  });
}

export default async (request, context) => {
  const password = getPassword();
  if (password.length < 16) {
    return response(loginPage("Site yöneticisi henüz güçlü bir parola ayarlamadı."), 503);
  }

  const url = new URL(request.url);
  if (url.pathname === LOGIN_PATH && request.method === "POST") {
    const form = await request.formData();
    const submitted = String(form.get("password") || "");
    if (!constantTimeEqual(submitted, password)) {
      return response(loginPage("Parola doğru değil. Tekrar dene."), 401);
    }
    const expires = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
    const signature = await sign(String(expires), password);
    return new Response(null, {
      status: 303,
      headers: {
        "Location": "/",
        "Cache-Control": "no-store",
        "Set-Cookie": `${COOKIE_NAME}=${expires}.${signature}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Lax`
      }
    });
  }

  if (url.pathname === LOGOUT_PATH && request.method === "POST") {
    return new Response(null, {
      status: 303,
      headers: {
        "Location": "/",
        "Cache-Control": "no-store",
        "Set-Cookie": `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`
      }
    });
  }

  if (!(await validSession(request, password))) {
    return response(loginPage(), 401);
  }

  const upstream = await context.next();
  const contentType = upstream.headers.get("content-type") || "";
  if (!contentType.includes("text/html")) return upstream;

  const html = await upstream.text();
  const logoutControl = `<form method="post" action="${LOGOUT_PATH}" style="position:fixed;z-index:9999;right:12px;top:12px"><button type="submit" style="padding:8px 12px;border:1px solid #555;border-radius:8px;background:#272c36;color:#f3f5f8;font-weight:700;cursor:pointer">Çıkış yap</button></form>`;
  const securedHtml = html.replace(/<body([^>]*)>/i, `<body$1>${logoutControl}`);
  const headers = new Headers(upstream.headers);
  headers.delete("Content-Length");
  headers.delete("Content-Encoding");
  headers.delete("ETag");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(securedHtml, { status: upstream.status, headers });
};
