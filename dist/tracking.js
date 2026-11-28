import { cleanName, nameIssue } from "./draw.js";
import { fingerprint, inviteToken, makeToken, trackingDraftKey, trackingRequest, trackingUrl } from "./tracking-api.js";

const byId = id => document.getElementById(id);
const title = byId("tracking-title");
const intro = byId("tracking-intro");
const error = byId("tracking-error");
const retry = byId("tracking-retry");
const envelope = byId("tracking-envelope");
const envelopeButton = byId("envelope-button");
const envelopeTitle = byId("envelope-result");
const route = /^#(organizator|zaproszenie|koperta)=([a-f0-9]{64})$/.exec(window.location.hash);

function heading(text, detail = "") {
  title.textContent = text;
  intro.textContent = detail;
  intro.hidden = !detail;
}

function showError(message = "", canRetry = false) {
  error.textContent = message;
  error.hidden = !message;
  retry.hidden = !canRetry;
}

function copyControl(label, url, name = label) {
  const button = document.createElement("button");
  button.className = "btn secondary";
  button.type = "button";
  button.textContent = label;
  button.setAttribute("aria-label", name);
  const field = document.createElement("input");
  field.type = "text";
  field.readOnly = true;
  field.setAttribute("aria-label", name);
  field.hidden = true;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(url);
      button.textContent = "Skopiowano";
      field.hidden = true;
      byId("tracking-announcement").textContent = "Skopiowano link.";
    } catch {
      field.value = url;
      field.hidden = false;
      field.focus();
      field.select();
    }
  });
  return [button, field];
}

function showCreation() {
  heading("Losowanie ze śledzeniem", "Każdy otrzymuje własne zaproszenie. W panelu sprawdzisz, kto już odsłonił kopertę.");
  const form = byId("tracking-form");
  const input = byId("tracking-names");
  const button = byId("create-tracking");
  try {
    const draft = JSON.parse(sessionStorage.getItem(trackingDraftKey));
    if (Array.isArray(draft)) input.value = draft.join("\n");
  } catch { /* The list can be entered directly. */ }
  form.hidden = false;

  let previous = "";
  let token;
  form.addEventListener("submit", async event => {
    event.preventDefault();
    showError();
    const names = input.value.split(/\r?\n/).map(cleanName).filter(Boolean);
    if (names.length < 2 || names.length > 80) {
      showError("Wpisz od 2 do 80 uczestników.");
      return;
    }
    const valid = [];
    for (const name of names) {
      const issue = nameIssue(valid, name);
      if (issue) {
        showError(name + ". " + issue);
        return;
      }
      valid.push(name);
    }
    const submitted = JSON.stringify(names);
    button.disabled = true;
    input.disabled = true;
    try {
      if (submitted !== previous) token = makeToken();
      previous = submitted;
      const people = await Promise.all(names.map(async (name, index) => ({
        name, hash: await fingerprint(await inviteToken(token, index + 1))
      })));
      const created = await trackingRequest("create", { token, people });
      if (!created) throw new Error("Nie udało się utworzyć sesji.");
      window.location.replace(trackingUrl("organizator", token));
    } catch (failure) {
      showError(failure.message);
    } finally {
      button.disabled = false;
      input.disabled = false;
    }
  });
}

const statuses = {
  waiting: "Czeka na przyjęcie",
  accepted: "Zaproszenie przyjęte",
  opened: "Koperta odsłonięta",
  recorded: "Wynik zapisany"
};

async function progressRow(person, token, legacy) {
  const row = document.createElement("li");
  const overview = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = person.name;
  const status = document.createElement("p");
  status.textContent = legacy && person.status === "waiting" ? "Czeka na odsłonięcie" : statuses[person.status];
  status.className = "participant-status";
  status.dataset.state = person.status;
  overview.append(name, status);
  row.append(overview);
  if (!legacy && person.status === "waiting") {
    const url = trackingUrl("zaproszenie", await inviteToken(token, person.position));
    row.append(...copyControl("Kopiuj link", url, "Kopiuj link dla " + person.name));
  }
  return row;
}

function showBoard(token) {
  heading("Panel organizatora");
  const board = byId("tracking-board");
  const list = byId("tracking-list");
  byId("board-link").append(...copyControl("Kopiuj link do panelu", trackingUrl("organizator", token)));
  let loading = false;
  let last = "";
  async function refresh() {
    if (loading) return;
    loading = true;
    try {
      const data = await trackingRequest("progress", { token });
      if (!data) {
        heading("Sesja niedostępna", "Sprawdź, czy masz cały link do panelu organizatora.");
        return;
      }
      showError();
      const snapshot = JSON.stringify(data);
      if (last === snapshot) return;
      const { people, legacy } = data;
      heading("Panel organizatora", legacy
        ? "Wyniki zapisane wcześniej są uwzględnione. Otwarcia z linków liczą się od włączenia śledzenia."
        : "Zachowaj link do panelu dla siebie. Zaproszenia wysyłaj osobno. Osoba, która jako pierwsza przyjmie zaproszenie, uzyska dostęp do koperty.");
      const done = people.filter(person => person.status === "opened" || person.status === "recorded").length;
      byId("tracking-count").textContent = done === people.length
        ? "Wszyscy wzięli udział (" + done + " z " + people.length + ")."
        : done + " z " + people.length + " osób ma wynik.";
      const meter = byId("tracking-progress");
      meter.max = people.length;
      meter.value = done;
      const rows = await Promise.all(people.map(person => progressRow(person, token, legacy)));
      list.replaceChildren(...rows);
      board.hidden = false;
      last = snapshot;
    } catch (failure) {
      showError(failure.message, board.hidden);
    } finally {
      loading = false;
    }
  }

  byId("tracking-refresh").addEventListener("click", refresh);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  window.setInterval(() => { if (!document.hidden) refresh(); }, 15000);
  refresh();
}

async function showInvite(token) {
  const storageKey = "poczta-prezentowa:przyjete:" + await fingerprint(token);
  let secret;
  try { secret = localStorage.getItem(storageKey); } catch { /* A private URL still works. */ }
  if (secret && await trackingRequest("participant", { token: secret })) {
    window.location.replace(trackingUrl("koperta", secret));
    return;
  }
  const entry = await trackingRequest("invite", { token });
  if (!entry || entry.claimed) {
    heading("Zaproszenie niedostępne", entry?.claimed
      ? "Zaproszenie użyto już wcześniej. Otwórz prywatny link do koperty lub wróć do przeglądarki, w której je przyjęto."
      : "Sprawdź, czy adres zaproszenia został skopiowany w całości.");
    return;
  }
  heading("Zaproszenie", "Przyjmij zaproszenie na swoim urządzeniu, aby otworzyć prywatną kopertę.");
  envelopeTitle.textContent = entry.name;
  envelopeButton.textContent = "Przyjmij zaproszenie";
  envelope.hidden = false;
  envelopeButton.addEventListener("click", async () => {
    envelopeButton.disabled = true;
    showError();
    try {
      secret ??= makeToken();
      try { localStorage.setItem(storageKey, secret); } catch { /* A private URL still works. */ }
      const claim = await trackingRequest("claim", { token, secret });
      if (!claim) {
        envelope.hidden = true;
        heading("Zaproszenie niedostępne", "To zaproszenie zostało już przyjęte na innym urządzeniu.");
        return;
      }
      window.location.replace(trackingUrl("koperta", secret));
    } catch (failure) {
      showError(failure.message);
    } finally {
      envelopeButton.disabled = false;
    }
  });
}

async function showEnvelope(token) {
  const person = await trackingRequest("participant", { token });
  if (!person) {
    heading("Koperta niedostępna", "Otwórz prywatny link do koperty otrzymany po przyjęciu zaproszenia.");
    return;
  }
  heading("Twoja koperta", "Zachowaj ten adres, by wrócić do wyniku.");
  let result;
  let revealed = false;
  function render() {
    envelopeTitle.textContent = revealed ? result : person.name;
    byId("envelope-label").textContent = revealed ? "Twój prezent dostanie" : "Koperta dla";
    envelopeButton.textContent = revealed ? "Ukryj wynik" : "Odsłoń wynik";
    envelope.classList.toggle("revealed", revealed);
  }
  function cover() {
    revealed = false;
    render();
  }
  envelopeButton.addEventListener("click", async () => {
    if (revealed) {
      cover();
      return;
    }
    envelopeButton.disabled = true;
    showError();
    try {
      result ??= (await trackingRequest("reveal", { token }))?.recipient;
      if (!result) throw new Error("Nie udało się odsłonić koperty.");
      if (!document.hidden) {
        revealed = true;
        render();
        envelopeTitle.focus();
      }
    } catch (failure) {
      showError(failure.message);
    } finally {
      envelopeButton.disabled = false;
    }
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) cover(); });
  window.addEventListener("pagehide", cover);
  envelope.hidden = false;
  render();
}

retry.addEventListener("click", () => window.location.reload());
window.addEventListener("hashchange", () => window.location.reload());

async function init() {
  if (route?.[1] === "organizator") showBoard(route[2]);
  else if (route?.[1] === "zaproszenie") await showInvite(route[2]);
  else if (route?.[1] === "koperta") await showEnvelope(route[2]);
  else if (window.location.hash) heading("Link niedostępny", "Sprawdź, czy adres został skopiowany w całości.");
  else showCreation();
}

init().catch(failure => {
  heading("Sesja losowania");
  showError(failure.message, true);
});
