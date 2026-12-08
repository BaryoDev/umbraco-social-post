// Plain custom element with no build step, same approach as the other BaryoDev dashboards.
const API = "/umbraco/management/api/v1/social-post";
const BASE = "/App_Plugins/BaryoDev.SocialPost";
const V = new URL(import.meta.url).search;
const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 134 32" role="img" aria-label="baryo.dev"><rect x="0" y="0" width="32" height="32" rx="8" fill="#0b7a55"/><path d="M9 8v16h7a5 5 0 0 0 0-10h-3" fill="none" stroke="#fbf7ee" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="24" cy="9" r="2.4" fill="#ffcd3c"/><text x="40" y="22" font-family="'Plus Jakarta Sans', system-ui, sans-serif" font-size="18" font-weight="700" fill="currentColor">baryo.dev</text></svg>`;

const Base = await import("@umbraco-cms/backoffice/element-api")
  .then(({ UmbElementMixin }) => UmbElementMixin(HTMLElement))
  .catch(() => HTMLElement);

const STATUS_CLASS = { pending: "warning", sending: "warning", sent: "positive", failed: "danger", unknown: "danger", cancelled: "default" };

// A uui-tag. The default color is the quiet secondary look, the others are solid.
function tag(color, text) {
  return color === "default"
    ? `<uui-tag look="secondary">${text}</uui-tag>`
    : `<uui-tag look="primary" color="${color}">${text}</uui-tag>`;
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// Only http and https links are rendered as links.
function safeHref(value) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch { return null; }
}

function pickerReady() {
  if (customElements.get("umb-input-document")) return Promise.resolve(true);
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(false), 3000); });
  const defined = customElements.whenDefined("umb-input-document").then(() => true, () => false);
  return Promise.race([defined, timeout]).finally(() => clearTimeout(timer));
}

const tokens = new WeakMap();

async function token(host) {
  if (!tokens.has(host)) {
    tokens.set(host, Promise.all([
      import("@umbraco-cms/backoffice/context-api"),
      import("@umbraco-cms/backoffice/auth"),
    ]).then(([{ UmbContextConsumer }, { UMB_AUTH_CONTEXT }]) => {
      const consumer = new UmbContextConsumer(host, UMB_AUTH_CONTEXT);
      const auth = consumer.asPromise();
      consumer.request();
      return auth;
    }).catch(() => null));
  }
  const auth = await tokens.get(host);
  return auth ? auth.getLatestToken() : null;
}

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function call(host, path, method = "GET", body = undefined) {
  const t = await token(host);
  const response = await fetch(API + path, {
    method,
    credentials: "same-origin",
    headers: {
      ...(t ? { Authorization: `Bearer ${t}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 401 || response.status === 403) throw new ApiError(response.status, "You do not have access to this.");
  if (!response.ok) {
    let detail = "";
    try {
      const j = await response.json();
      detail = j.error ?? j.detail ?? "";
    } catch { /* no body */ }
    throw new ApiError(response.status, detail || `Request failed (${response.status}).`);
  }
  if (response.status === 204) return null;
  return (response.headers.get("content-type") ?? "").includes("json") ? response.json() : null;
}

class SocialPostDashboard extends Base {
  #networks = [];
  #queue = [];
  #error = "";
  #notice = "";
  #timer = null;
  #open = new Set();
  #hasPicker = false;
  #disconnected = false;

  async connectedCallback() {
    super.connectedCallback?.();
    this.#disconnected = false;
    this.#hasPicker = await pickerReady();
    if (this.#disconnected) return;
    this.innerHTML = this.#shell();
    this.querySelector("#sp-post").addEventListener("click", () => this.#postNow());
    this.querySelector("#sp-share").addEventListener("click", () => this.#share());
    this.querySelector("#sp-refresh").addEventListener("click", () => this.#load());
    this.querySelector("#sp-nets").addEventListener("click", (e) => this.#onNetworkClick(e));
    this.querySelector("#sp-queue").addEventListener("click", (e) => this.#onQueueClick(e));
    await this.#load();
    // Skip a refresh while a credential form is being edited.
    this.#timer = setInterval(() => { if (!this.querySelector("#sp-nets :focus")) this.#loadQueue(); }, 10000);
  }

  disconnectedCallback() {
    super.disconnectedCallback?.();
    this.#disconnected = true;
    clearInterval(this.#timer);
  }

  #shell() {
    return `
      <link rel="stylesheet" href="${BASE}/dashboard.css${V}">
      <div class="sp">
        <div class="sp-head">${LOGO}<h1 class="sp-title">Social post</h1></div>
        <div id="sp-banner"></div>
        <uui-box headline="Networks"><div id="sp-nets" class="sp-cards"><p class="sp-note"><uui-loader></uui-loader> Loading.</p></div></uui-box>
        <uui-box headline="Post now">
          <div class="sp-row"><label class="sp-label" for="sp-content">Content</label>
            ${this.#hasPicker ? `<umb-input-document id="sp-content" max="1"></umb-input-document>` : `<uui-input id="sp-content" label="Content" placeholder="Content key (GUID)"></uui-input>`}</div>
          <div class="sp-row"><span class="sp-label">Networks</span><div id="sp-pick" class="sp-nets"></div>
            <div class="sp-note">Leave all unticked to use every enabled network.</div></div>
          <div class="sp-row"><uui-checkbox id="sp-force" label="Post again even if it was posted before">Post again even if it was posted before</uui-checkbox></div>
          <div class="sp-actions"><uui-button look="primary" color="positive" id="sp-post" label="Post now">Post now</uui-button>
            <uui-button look="secondary" id="sp-share" label="Share links">Share links</uui-button></div>
          <div id="sp-result"></div>
          <div id="sp-links"></div>
        </uui-box>
        <uui-box headline="Queue">
          <div class="sp-actions"><uui-button look="secondary" id="sp-refresh" label="Refresh">Refresh</uui-button></div>
          <div id="sp-queue"></div>
        </uui-box>
      </div>`;
  }

  async #load() {
    try {
      this.#networks = await call(this, "/networks");
      this.#error = "";
    } catch (e) {
      this.#error = e.message;
    }
    this.#renderNetworks();
    await this.#loadQueue();
  }

  async #loadQueue() {
    try {
      this.#queue = await call(this, "/queue");
    } catch (e) {
      this.#error = e.message;
    }
    this.#renderQueue();
    this.#renderBanner();
  }

  #renderBanner() {
    this.querySelector("#sp-banner").innerHTML =
      (this.#error ? `<div class="sp-msg sp-msg--danger" role="alert">${esc(this.#error)}</div>` : "")
      + (this.#notice ? `<div class="sp-msg sp-msg--positive" role="status">${esc(this.#notice)}</div>` : "");
  }

  #renderNetworks() {
    this.querySelector("#sp-nets").innerHTML = this.#networks.map((n) => {
      const state = !n.enabled ? tag("default", "Off")
        : n.configured ? tag("positive", "On") : tag("warning", "Not configured");
      const open = this.#open.has(n.name);
      const form = open ? `
        <div class="sp-row">${n.enabledSource === "config"
          ? `<div class="sp-note">Enabled in configuration.</div>`
          : `<uui-checkbox data-enabled label="Enabled" ${n.enabled ? "checked" : ""}>Enabled</uui-checkbox>`}</div>
        ${n.fields.map((f) => this.#field(f)).join("")}
        <div class="sp-actions"><uui-button look="primary" color="positive" data-save label="Save">Save</uui-button></div>` : "";
      return `<div class="sp-card" data-net="${esc(n.name)}">
        <div class="sp-card-head"><span>${esc(n.name)}</span>${state}</div>
        <div class="sp-note">Limit ${n.maxLength} characters</div>
        <div class="sp-actions"><uui-button look="secondary" data-toggle label="${open ? "Close" : "Settings"}">${open ? "Close" : "Settings"}</uui-button></div>
        ${form}</div>`;
    }).join("");
    this.querySelector("#sp-pick").innerHTML = this.#networks.map((n) =>
      `<uui-checkbox data-pick="${esc(n.name)}" label="${esc(n.name)}">${esc(n.name)}</uui-checkbox>`).join("");
  }

  #field(f) {
    const fromConfig = f.source === "config" || f.source === "locked";
    const note = f.source === "locked" ? "set in configuration only, because a secret comes from configuration" : "from configuration";
    const id = `sp-f-${f.key}`;
    if (f.secret) {
      // A stored secret is never sent back. The field only says whether one is set.
      return `<div class="sp-row"><label class="sp-label" for="${id}">${esc(f.label)} ${f.isSet ? tag("positive", "set") : tag("warning", "not set")}${fromConfig ? ` <span class="sp-note">${note}</span>` : ""}</label>
        <uui-input id="${id}" data-key="${esc(f.key)}" label="${esc(f.label)}" type="password" autocomplete="new-password" ${fromConfig ? "disabled" : ""} placeholder="${f.isSet ? "Leave blank to keep it" : ""}"></uui-input>
        ${f.isSet && !fromConfig ? `<uui-checkbox data-clear="${esc(f.key)}" label="Remove the stored value">Remove the stored value</uui-checkbox>` : ""}</div>`;
    }
    return `<div class="sp-row"><label class="sp-label" for="${id}">${esc(f.label)}${fromConfig ? ` <span class="sp-note">${note}</span>` : ""}</label>
      <uui-input id="${id}" data-key="${esc(f.key)}" label="${esc(f.label)}" value="${esc(f.value ?? "")}" ${fromConfig ? "disabled" : ""}></uui-input></div>`;
  }

  async #onNetworkClick(e) {
    const card = e.target.closest("[data-net]");
    if (!card) return;
    const name = card.dataset.net;
    if (e.target.closest("[data-toggle]")) {
      if (this.#open.has(name)) this.#open.delete(name); else this.#open.add(name);
      this.#renderNetworks();
      return;
    }
    if (!e.target.closest("[data-save]")) return;
    const values = {};
    for (const input of card.querySelectorAll("uui-input[data-key]:not([disabled])")) values[input.dataset.key] = input.value;
    const clear = [...card.querySelectorAll("uui-checkbox[data-clear]")].filter((c) => c.checked).map((c) => c.dataset.clear);
    const enabledBox = card.querySelector("uui-checkbox[data-enabled]");
    try {
      await call(this, `/networks/${encodeURIComponent(name)}`, "PUT", { enabled: enabledBox ? enabledBox.checked : null, values, clear });
      this.#notice = `${name} saved.`;
      this.#error = "";
      this.#open.delete(name);
      await this.#load();
    } catch (err) {
      this.#error = err.message;
    }
    this.#renderBanner();
  }

  #renderQueue() {
    const host = this.querySelector("#sp-queue");
    if (this.#queue.length === 0) {
      host.innerHTML = `<div class="sp-note">Nothing queued yet.</div>`;
      return;
    }
    const rows = this.#queue.map((r) => {
      const link = safeHref(r.remoteUrl);
      const next = r.status === "pending" ? new Date(r.nextAttemptUtc).toLocaleString() : "";
      return `<uui-table-row data-id="${r.id}">
        <uui-table-cell>${esc(r.title)}</uui-table-cell><uui-table-cell>${esc(r.network)}</uui-table-cell>
        <uui-table-cell>${tag(STATUS_CLASS[r.status] ?? "positive", esc(r.status))}${r.lastError ? `<div class="sp-note">${esc(r.lastError)}</div>` : ""}</uui-table-cell>
        <uui-table-cell>${r.attempts}</uui-table-cell><uui-table-cell>${esc(next)}</uui-table-cell>
        <uui-table-cell>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">Open</a>` : ""}</uui-table-cell>
        <uui-table-cell><div class="sp-actions">${r.status === "failed" || r.status === "cancelled" ? `<uui-button look="secondary" data-retry label="Retry">Retry</uui-button>` : ""}
          ${r.status === "pending" ? `<uui-button look="secondary" data-cancel label="Cancel">Cancel</uui-button>` : ""}</div></uui-table-cell></uui-table-row>`;
    }).join("");
    host.innerHTML = `<div class="sp-scroll"><uui-table><uui-table-head><uui-table-head-cell>Title</uui-table-head-cell><uui-table-head-cell>Network</uui-table-head-cell><uui-table-head-cell>Status</uui-table-head-cell><uui-table-head-cell>Tries</uui-table-head-cell><uui-table-head-cell>Next try</uui-table-head-cell><uui-table-head-cell>Post</uui-table-head-cell><uui-table-head-cell></uui-table-head-cell></uui-table-head>${rows}</uui-table></div>`;
  }

  async #onQueueClick(e) {
    const row = e.target.closest("uui-table-row[data-id]");
    const action = e.target.closest("[data-retry]") ? "retry" : e.target.closest("[data-cancel]") ? "cancel" : null;
    if (!row || !action) return;
    try {
      await call(this, `/queue/${row.dataset.id}/${action}`, "POST");
      this.#error = "";
    } catch (err) {
      this.#error = err.message;
    }
    await this.#loadQueue();
  }

  #pickedKey() {
    const picker = this.querySelector("#sp-content");
    return this.#hasPicker ? (picker.selection?.[0] ?? "") : picker.value.trim();
  }

  // Share pages for X, Facebook and LinkedIn. The links come from the server, which builds them from the content.
  async #share() {
    const raw = this.#pickedKey();
    const host = this.querySelector("#sp-links");
    if (!raw) {
      this.#error = "Pick the content to share.";
      this.#renderBanner();
      return;
    }
    try {
      const info = await call(this, `/share/${encodeURIComponent(raw)}`);
      this.#error = "";
      const names = { x: "X", facebook: "Facebook", linkedin: "LinkedIn" };
      host.innerHTML = `<div class="sp-actions">${Object.entries(info.links).map(([key, href]) => {
        const safe = safeHref(href);
        return safe ? `<a class="sp-link" href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${esc(names[key] ?? key)}</a>` : "";
      }).join("")}</div>`;
      // Added by script, so it never shows without JavaScript or without clipboard access.
      if (navigator.clipboard?.writeText) {
        const copy = document.createElement("uui-button");
        const say = (text) => { copy.textContent = text; copy.setAttribute("label", text); };
        copy.setAttribute("look", "secondary");
        say("Copy link");
        copy.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(`${info.text}\n${info.url}`);
            say("Copied");
          } catch {
            say("Copy failed");
          }
          setTimeout(() => { say("Copy link"); }, 2000);
        });
        host.querySelector(".sp-actions").append(copy);
      }
    } catch (err) {
      host.innerHTML = "";
      this.#error = err.message;
    }
    this.#renderBanner();
  }

  async #postNow() {
    const raw = this.#pickedKey();
    if (!raw) {
      this.#error = "Pick the content to post.";
      this.#renderBanner();
      return;
    }
    const body = {
      contentKey: raw,
      networks: [...this.querySelectorAll("uui-checkbox[data-pick]")].filter((c) => c.checked).map((c) => c.dataset.pick),
      force: this.querySelector("#sp-force").checked,
    };
    try {
      const results = await call(this, "/post-now", "POST", body);
      this.#error = "";
      this.querySelector("#sp-result").innerHTML = results.map((r) =>
        `<div class="sp-note">${esc(r.network || "Content")}: ${esc(r.outcome)}${r.reason ? `, ${esc(r.reason)}` : ""}</div>`).join("");
    } catch (err) {
      this.#error = err.message;
    }
    this.#renderBanner();
    await this.#loadQueue();
  }
}

customElements.define("baryodev-social-post-dashboard", SocialPostDashboard);

export default SocialPostDashboard;
export { SocialPostDashboard as element };
