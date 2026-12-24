/**
 * CORS + cookie authentication.
 *
 * Browser: the browser owns cookies. Send them with `withCredentials: true` (the server must answer
 * with `Access-Control-Allow-Credentials: true` and an explicit origin), and let `xsrf()` copy the
 * XSRF cookie into a header on same-origin unsafe requests. In development, a dev-server proxy
 * (e.g. Vite `server.proxy: { '/api': { target: 'https://api.company.com', changeOrigin: true } }`)
 * makes the API same-origin, so no CORS is needed at all.
 *
 * Server (Node.js BFF, scripts, tests): there is no browser cookie store, so use the built-in RFC 6265
 * jar. Since 1.9.0 it refuses "supercookies" (`Domain=` set to a public suffix such as `com` or
 * `co.uk`), is bounded, and stores cookies for the final URL after redirects.
 *
 * The server part runs offline with `createMockTransport`.
 */
import {
  createClient,
  createCookieJar,
  createDomainCookieMiddleware,
  createMockTransport,
  isHttpError
} from "advanced-client-fetch";
import { createBrowserClient, xsrf } from "advanced-client-fetch/all";

// 1. Browser ---------------------------------------------------------------------------
export function createBrowserApi() {
  return createBrowserClient({
    baseURL: "/api", // same-origin through the dev proxy / reverse proxy
    withCredentials: true, // fetch credentials: 'include'
    plugins: [xsrf({ cookieName: "XSRF-TOKEN", headerName: "X-XSRF-TOKEN" })] // presets keep your plugins
  });
}

export async function loadProfile() {
  const api = createBrowserApi();
  try {
    const { data } = await api.get<{ name: string }>("/me");
    return data;
  } catch (error) {
    if (isHttpError(error) && error.status === 401) return null; // not logged in
    throw error;
  }
}

// 2. Server-side session with a cookie jar ---------------------------------------------------
async function serverDemo() {
  const transport = createMockTransport([
    {
      method: "POST",
      url: "https://app.example.com/login",
      reply: new Response(null, {
        status: 204,
        headers: [
          ["set-cookie", "session=abc123; Path=/; Secure; HttpOnly; SameSite=Lax"],
          ["set-cookie", "tracker=1; Domain=com; Path=/"] // supercookie: rejected by the jar
        ]
      })
    },
    {
      url: "https://app.example.com/me",
      reply: (req) =>
        req.headers.get("cookie")?.includes("session=abc123")
          ? Response.json({ name: "Ada" })
          : Response.json({ message: "login required" }, { status: 401 })
    },
    {
      url: "https://other.example.net/",
      reply: (req) => Response.json({ cookie: req.headers.get("cookie") })
    }
  ]);

  const jar = createCookieJar({
    // Optional: plug in a complete Public Suffix List; a small built-in list is always checked
    isPublicSuffix: (domain) => domain === "com" || domain === "co.uk",
    maxCookiesPerDomain: 50,
    maxCookies: 3000,
    maxCookieSize: 4096
  });

  // Only app.example.com (and subdomains) may read or write the jar
  const client = createClient({
    transport,
    plugins: [createDomainCookieMiddleware(jar, ["app.example.com"])]
  });

  await client.post("https://app.example.com/login", { user: "ada", password: "demo" });
  console.log("cookies for app.example.com:", await jar.get("https://app.example.com/"));
  console.log(
    "supercookie stored for example.com?",
    (await jar.get("https://shop.example.com/")) !== ""
  );

  const { data: me } = await client.get<{ name: string }>("https://app.example.com/me");
  console.log("profile:", me.name);

  const { data: other } = await client.get<{ cookie: string | null }>("https://other.example.net/");
  console.log("cookie sent to another site:", other.cookie); // null
}

await serverDemo();
