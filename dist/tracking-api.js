import { trackingEndpoint, trackingKey } from "./tracking-config.js";

export const trackingDraftKey = "poczta-prezentowa:lista-do-sesji";
const encoder = new TextEncoder();
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");

export function makeToken() {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

export async function fingerprint(token) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(token))));
}

export async function inviteToken(organizer, position) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(organizer), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode("poczta-zaproszenie-v1:" + position));
  return hex(new Uint8Array(signature));
}

export function trackingUrl(role, token) {
  const publicPage = "https://torgunidas.github.io/poczta-prezentowa/tracking.html";
  const url = window.location.hostname.endsWith(".chatgpt.site")
    ? new URL(publicPage)
    : new URL("./tracking.html", window.location.href);
  url.hash = role + "=" + token;
  return url.href;
}

export async function trackingRequest(action, data) {
  if (!trackingEndpoint) throw new Error("Sesja ze śledzeniem jest jeszcze niedostępna.");
  const response = await fetch(trackingEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: trackingKey },
    body: JSON.stringify({ action, data }),
    cache: "no-store"
  });
  if (!response.ok) throw new Error("Nie udało się połączyć z sesją. Spróbuj ponownie.");
  return response.json();
}

function legacyInviteHash(link) {
  return fingerprint("poczta-starsze-zaproszenie-v1:" + link);
}

export async function startLegacyTracking(fragment, session) {
  const token = await fingerprint("poczta-starsza-sesja-v1:" + fragment);
  const waiting = await Promise.all(session.invitations.map(async ({ giver, link }) => ({
    name: giver, hash: await legacyInviteHash(link)
  })));
  const people = [...session.completed.map(name => ({ name })), ...waiting];
  const created = await trackingRequest("import", { token, people });
  if (!created) throw new Error("Nie udało się wczytać listy uczestników tej sesji.");
  return trackingUrl("organizator", token);
}

export async function recordLegacyOpen(fragment) {
  if (trackingEndpoint) await trackingRequest("legacy_open", { token: await legacyInviteHash(fragment) });
}
