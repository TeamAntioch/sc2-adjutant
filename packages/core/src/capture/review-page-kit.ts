// What the Still Review page (still-review-page.ts) and the Clip Review page (clip-review-page.ts)
// share: the base style (colours, header, sticky bar, tag buttons, notes, the overall section), and
// the script's helpers: building nodes, filling the header, a tag button, writing the db (per
// document, debounced, one write at a time, a transient failure retried once), connecting to the db
// and user capabilities, listening to the db, and the round-wide documents review/overall { note }
// and review/status { done } with their controls. Each page's script is wrapped by reviewScript,
// which puts these helpers in its scope. The script follows the artifact runtime's contract:
// capabilities come only from `await claude.use(name)`, which may resolve null, and anything the
// author typed is set with textContent or a control's value, never as HTML.

/** The page's data as a JSON script, safe inside a <script>: no "<", so no "</script>". */
export const reviewDataScript = (data: unknown): string => `<script type="application/json" id="review-data">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;

export const escapeHtml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The header both pages fill with fillHeader: eyebrow, heading, facts and the versions. */
export const REVIEW_HEADER = `<header class="top"><div class="wrap"><p class="eyebrow" id="eyebrow"></p><h1 id="heading"></h1><dl class="facts" id="facts"></dl><ol class="versions" id="versions"></ol></div></header>`;

/** The overall section both pages end with: the last round's overall note, a note on this one, and "Done reviewing". */
export const REVIEW_OVERALL = `<section class="overall"><h2>Overall</h2><p class="prev" id="prev-overall" hidden></p><label class="field" for="overall-note">Note on the whole round</label><textarea id="overall-note" rows="4"></textarea><div class="done-row"><button type="button" class="primary" id="done">Done reviewing</button><span id="done-state"></span></div></section>`;

export const REVIEW_BASE_STYLE = `
:root {
  --bg: #f6f7f8; --surface: #ffffff; --fg: #1b1f24; --muted: #5b6470; --line: #d9dde2;
  --accent: #2459c9; --accent-fg: #ffffff; --warn: #9a5b00; --warn-bg: #fff2dc; --gap: #eceef1;
  --font: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; --mono: ui-monospace, "SF Mono", Menlo, monospace;
}
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {
  --bg: #111418; --surface: #1a1e24; --fg: #e6e9ed; --muted: #9aa3ae; --line: #2e343c;
  --accent: #7ea6ff; --accent-fg: #0d1117; --warn: #f0b45a; --warn-bg: #3a2a10; --gap: #20252c; color-scheme: dark } }
:root[data-theme="dark"] {
  --bg: #111418; --surface: #1a1e24; --fg: #e6e9ed; --muted: #9aa3ae; --line: #2e343c;
  --accent: #7ea6ff; --accent-fg: #0d1117; --warn: #f0b45a; --warn-bg: #3a2a10; --gap: #20252c; color-scheme: dark }
body { background: var(--bg); color: var(--fg); font: 15px/1.5 var(--font); }
/* The artifact's skeleton hides [hidden] too; this keeps hidden parts hidden when index.html is opened from disk. */
[hidden] { display: none !important; }
body::before { content: ""; position: fixed; inset: 0 0 auto; height: env(safe-area-inset-top, 0px); z-index: 10; background: var(--surface); }
.wrap { max-width: 1400px; margin: 0 auto; padding-left: max(16px, env(safe-area-inset-left, 0px)); padding-right: max(16px, env(safe-area-inset-right, 0px)); }
h1, h2, h3 { text-wrap: balance; margin: 0; line-height: 1.25; }
h1 { font-size: 1.6rem; } h2 { font-size: 1.2rem; } h3 { font-size: 1.05rem; }
.top { background: var(--surface); border-bottom: 1px solid var(--line); }
.top .wrap { padding-block: 20px; display: grid; gap: 10px; }
.eyebrow { margin: 0; font-size: 0.75rem; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
.facts { display: flex; flex-wrap: wrap; gap: 4px 24px; margin: 0; }
.facts div { display: flex; gap: 6px; } .facts dt { color: var(--muted); } .facts dd { margin: 0; }
.versions { margin: 0; padding-left: 1.4em; display: grid; gap: 2px; }
.versions b { font-family: var(--mono); font-weight: 600; }
.bar { position: sticky; top: env(safe-area-inset-top, 0px); z-index: 5; background: var(--surface); border-bottom: 1px solid var(--line); }
.bar-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; padding-block: 8px; }
.check { display: inline-flex; gap: 6px; align-items: center; cursor: pointer; }
.hint { color: var(--muted); font-size: 0.85rem; }
.save { margin-left: auto; color: var(--muted); font-size: 0.85rem; }
button:focus-visible, textarea:focus-visible, input:focus-visible, img:focus-visible, video:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
main { display: grid; gap: 24px; padding-block: 24px 48px; }
.summary { display: grid; gap: 6px; }
.summary p { margin: 0; }
.summary ul { margin: 0; padding-left: 1.2em; }
.gap { aspect-ratio: 16 / 9; max-width: 100%; border-radius: 4px; background: var(--gap); border: 1px dashed var(--line); display: grid; place-items: center; text-align: center; padding: 12px; color: var(--muted); font-size: 0.9rem; box-sizing: border-box; }
.pick { display: flex; flex-wrap: wrap; gap: 6px 14px; align-items: center; border: 0; margin: 0; padding: 0; }
.pick legend, .field { font-size: 0.85rem; color: var(--muted); padding: 0; }
.pick label { display: inline-flex; gap: 4px; align-items: center; cursor: pointer; }
.tags { display: flex; flex-wrap: wrap; gap: 6px; }
.tag { border: 1px solid var(--line); background: transparent; color: var(--fg); border-radius: 999px; padding: 2px 10px; font: inherit; font-size: 0.85rem; cursor: pointer; }
.tag[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: var(--accent-fg); }
textarea { width: 100%; box-sizing: border-box; font: inherit; color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: 8px; resize: vertical; }
.prev { margin: 0; font-size: 0.9rem; color: var(--muted); border-left: 3px solid var(--line); padding-left: 10px; white-space: pre-wrap; }
.overall { display: grid; gap: 8px; }
.done-row { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
.primary { background: var(--accent); color: var(--accent-fg); border: 0; border-radius: 6px; padding: 8px 16px; font: inherit; font-weight: 600; cursor: pointer; }
button:disabled, textarea:disabled, input:disabled { opacity: 0.55; cursor: not-allowed; }
`;

// Plain JavaScript, with no template literals of its own, so it sits in this one unescaped.
const KIT = `
  var $ = function (id) { return document.getElementById(id); };
  var el = function (tag, props, children) {
    var node = document.createElement(tag);
    if (props) Object.keys(props).forEach(function (key) {
      if (key === "text") node.textContent = props[key];
      else if (key === "class") node.className = props[key];
      else node.setAttribute(key, props[key]);
    });
    (children || []).forEach(function (child) { if (child) node.appendChild(child); });
    return node;
  };

  // The header: facts are [name, value] pairs; each version { label, note, hint }.
  function fillHeader(eyebrow, heading, facts, versions) {
    $("eyebrow").textContent = eyebrow;
    $("heading").textContent = heading;
    facts.forEach(function (pair) { $("facts").appendChild(el("div", null, [el("dt", { text: pair[0] }), el("dd", { text: pair[1] })])); });
    versions.forEach(function (version) {
      $("versions").appendChild(el("li", null, [el("b", { text: version.label }), document.createTextNode(version.note ? ": " + version.note : ""), el("span", { class: "hint", text: version.hint || "" })]));
    });
  }

  function tagButton(text, onClick) {
    var button = el("button", { type: "button", class: "tag", "aria-pressed": "false", text: text });
    button.addEventListener("click", onClick);
    return button;
  }

  // Writing: per document, one write at a time, after a pause in typing, and only on a change.
  // hooks: saveState(text), setWritable(yes), writable().
  function createSaver(hooks) {
    var db = null;
    var writers = {};
    function writer(path) { return writers[path] || (writers[path] = { timer: null, busy: false, next: null, last: null }); }
    function queue(path, body, typing) {
      var w = writer(path);
      w.next = body;
      clearTimeout(w.timer);
      w.timer = setTimeout(function () { flush(path); }, typing ? 800 : 250);
      hooks.saveState("Saving…");
    }
    function flush(path) {
      var w = writer(path);
      if (w.busy || !w.next || !db) return;
      var body = w.next, json = JSON.stringify(body);
      w.next = null;
      if (json === w.last) { settle(); return; }
      w.busy = true;
      // A transient failure is retried once, after a short random wait; any other is reported, and
      // the next change to the document writes it again.
      var attempt = function (retried) {
        return db.doc(path).set(body).then(function () { w.last = json; w.failed = null; }, function (error) {
          var code = error && error.code;
          if ((code === "unavailable" || !code) && !retried) return new Promise(function (resolve) { setTimeout(resolve, 500 + Math.random() * 1000); }).then(function () { return attempt(true); });
          if (code === "invalid_argument" || code === "transform_error" || code === "revoked" || code === "not_granted" || code === "capability_disabled" || code === "capability_removed") { hooks.setWritable(false); w.failed = "Can't save here: your changes stay on this screen only."; }
          else if (code === "quota_exceeded") w.failed = "The review's storage is full, so this change wasn't saved.";
          else if (code === "resource_exhausted") w.failed = "Too many saves at once: this change wasn't saved. Make it again in a moment.";
          else w.failed = "This change wasn't saved: the connection dropped. Make it again to retry.";
        });
      };
      attempt(false).then(function () { w.busy = false; if (w.next) flush(path); else settle(); });
    }
    var pending = function (path) { var w = writers[path]; return !!(w && (w.busy || w.next)); };
    function settle() {
      var paths = Object.keys(writers);
      if (paths.some(pending)) return;
      var failure = paths.map(function (path) { return writers[path].failed; }).filter(Boolean)[0];
      hooks.saveState(failure || (hooks.writable() ? "Saved" : "Read-only"));
    }
    // What the db holds for a document, so a write of the same body is skipped.
    var landed = function (path, body) { writer(path).last = JSON.stringify(body); };
    return { setDb: function (found) { db = found; }, queue: queue, pending: pending, settle: settle, landed: landed };
  }

  // The round-wide documents, review/overall { note } and review/status { done }, and their controls.
  function createRound(saver, hooks, previous) {
    var state = { overall: { note: "" }, status: { done: false } };
    if (previous && previous.overall) { $("prev-overall").hidden = false; $("prev-overall").textContent = "Round " + previous.round + ": " + previous.overall; }
    function show() {
      if (document.activeElement !== $("overall-note")) $("overall-note").value = state.overall.note;
      $("done").textContent = state.status.done ? "Reviewing again" : "Done reviewing";
      $("done-state").textContent = state.status.done ? "Marked done." : "";
    }
    $("overall-note").addEventListener("input", function () { if (!hooks.writable()) return; state.overall = { note: $("overall-note").value }; saver.queue("review/overall", { note: state.overall.note }, true); });
    $("done").addEventListener("click", function () { if (!hooks.writable()) return; state.status = { done: !state.status.done }; show(); saver.queue("review/status", { done: state.status.done }); });
    function listeners(db) {
      return [
        [db.doc("review/overall"), function (doc) {
          if (!doc.exists || saver.pending("review/overall")) return;
          var body = doc.data() || {};
          state.overall = { note: typeof body.note === "string" ? body.note : "" };
          saver.landed("review/overall", state.overall);
          show();
        }],
        [db.doc("review/status"), function (doc) {
          if (!doc.exists || saver.pending("review/status")) return;
          state.status = { done: (doc.data() || {}).done === true };
          saver.landed("review/status", state.status);
          show();
        }],
      ];
    }
    show();
    return { show: show, listeners: listeners };
  }

  // Connects to the db and user capabilities, then listens: listeners(db) gives [ref, onSnapshot]
  // pairs. Where the view has no db, or the viewer can't write, the page stays read-only.
  function connectDb(saver, hooks, listeners) {
    hooks.setWritable(false);
    hooks.saveState("Loading saved feedback…");
    var start = window.claude && typeof window.claude.use === "function" ? window.claude : null;
    if (!start) { hooks.saveState("Read-only: open the published page to give feedback."); return; }
    Promise.all([start.use("db"), start.use("user").catch(function () { return null; })]).then(function (found) {
      var db = found[0];
      var user = found[1];
      if (!db) { hooks.saveState("Read-only: feedback can't be saved in this view."); return; }
      saver.setDb(db);
      var mayWrite = user ? user.can("data.write") : Promise.resolve(null);
      return mayWrite.then(function (can) {
        // null: the platform said nothing, so keep the controls and let a refused write decide.
        hooks.setWritable(can !== false);
        listen(saver, hooks, listeners(db));
      });
    }).catch(function () { hooks.saveState("Read-only: feedback can't be saved in this view."); });
  }

  function listen(saver, hooks, pairs) {
    var confirmed = pairs.map(function () { return false; });
    var timer = setTimeout(function () { hooks.saveState("Saved feedback can't be reached yet; what you see may be out of date."); }, 10000);
    var failed = function (error) {
      clearTimeout(timer);
      if (error && error.code === "revoked") { hooks.setWritable(false); hooks.saveState("Read-only"); }
      else hooks.saveState("Saved feedback stopped updating; reload the page to see others' changes.");
    };
    // Each listener is opened once; one the page's host dropped (unavailable) is opened again, once.
    pairs.forEach(function (pair, i) {
      var reopened = false;
      var open = function () {
        pair[0].onSnapshot(function (snap) {
          pair[1](snap);
          if (!snap.metadata.fromCache) confirmed[i] = true;
          if (confirmed.every(Boolean)) { clearTimeout(timer); saver.settle(); }
        }, function (error) {
          if (error && error.code === "unavailable" && !reopened) { reopened = true; open(); return; }
          failed(error);
        });
      };
      open();
    });
  }
`;

/** A page's script, with the helpers above in its scope. */
export const reviewScript = (body: string): string => `(function () {\n  "use strict";${KIT}${body}})();`;
