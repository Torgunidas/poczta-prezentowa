const productionOrigins = new Set([
  "https://torgunidas.github.io",
  "https://poczta-prezentowa.loftysalamander1.chatgpt.site",
]);
const actions = new Set(["create", "import", "progress", "invite", "claim", "participant", "reveal", "legacy_open"]);
const maxBodyBytes = 32 * 1024;

function envKeys(name: string): Record<string, string> {
  return JSON.parse(Deno.env.get(name) ?? "{}");
}

const publishableKeys = Object.values(envKeys("SUPABASE_PUBLISHABLE_KEYS"));
const legacyAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
if (legacyAnonKey) publishableKeys.push(legacyAnonKey);
const databaseKey = envKeys("SUPABASE_SECRET_KEYS").default ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const databaseUrl = Deno.env.get("SUPABASE_URL");

Deno.serve(async (request: Request) => {
  const origin = request.headers.get("Origin") ?? "";
  const allowedOrigin = productionOrigins.has(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(origin);
  const headers = new Headers({
    "Access-Control-Allow-Headers": "apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Cache-Control": "no-store",
    "Content-Type": "application/json",
    "Vary": "Origin",
  });
  if (allowedOrigin) headers.set("Access-Control-Allow-Origin", origin);
  const fail = (status: number) => new Response("null", { status, headers });

  if (origin && !allowedOrigin) return fail(403);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return fail(405);
  if (!publishableKeys.includes(request.headers.get("apikey") ?? "")) return fail(401);
  if (!databaseKey || !databaseUrl) return fail(503);
  if (Number(request.headers.get("Content-Length")) > maxBodyBytes) return fail(413);

  let payload;
  try {
    const body = await request.text();
    if (new TextEncoder().encode(body).length > maxBodyBytes) return fail(413);
    payload = JSON.parse(body);
  } catch {
    return fail(400);
  }
  if (!actions.has(payload?.action) || !payload.data || typeof payload.data !== "object") return fail(400);

  const databaseHeaders = new Headers({ "Content-Type": "application/json", apikey: databaseKey });
  if (!databaseKey.startsWith("sb_secret_")) databaseHeaders.set("Authorization", "Bearer " + databaseKey);
  try {
    const response = await fetch(databaseUrl + "/rest/v1/rpc/poczta_tracking_v1", {
      method: "POST",
      headers: databaseHeaders,
      body: JSON.stringify({ p_action: payload.action, p_body: payload.data }),
    });
    if (!response.ok) {
      console.error("Poczta tracking database status", response.status);
      return fail(502);
    }
    return new Response(response.body, { headers });
  } catch {
    return fail(502);
  }
});
