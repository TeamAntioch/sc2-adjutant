// The Still Review page (#124): one round's frames, for the author to judge, published as a Claude
// artifact with the db and user capabilities, beside its frames/ folder (frames are referenced as
// frames/<file>). The round's data is carried in the page as JSON (#review-data); the author's
// choices are kept in the artifact's db, one document per thing they set:
//
//   shots/<n>       { verdict, tags, note, marks }   verdict: good or needs-work with one version,
//                   else a version's label or "no-change" (a page built before verdicts wrote best)
//                   marks: [{ box, note, version }], rectangles drawn on the Shot's frame in the
//                   frame viewer, box [left, top, right, bottom] as fractions of the frame
//   review/overall  { note }
//   review/status   { done }
//
// (A db document path has an even number of segments, so the round-wide documents sit under review/.)
// Each is written on change, debounced, one write at a time. Where the view has no db, or the
// viewer can't write, the page is read-only. The page script follows the artifact runtime's
// contract: capabilities come only from `await claude.use(name)`, which may resolve null, and
// anything the author typed is set with textContent or a control's value, never as HTML.
// After a previous round, each Shot shows how much it changed since then, and "Changed first"
// (view state, not kept) orders the Shots by that change, most first.

import { escapeHtml, REVIEW_BASE_STYLE, REVIEW_HEADER, REVIEW_OVERALL, reviewDataScript, reviewScript } from "./review-page-kit.js";
import type { StillPageData } from "./still-review.js";

/** The page, with its data. */
export function stillReviewPage(data: StillPageData): string {
  const title = `Stills ${data.set} ${data.round}`;
  return [
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="claude:viewport-fit-sides" content="cover">`,
    `<style>${REVIEW_BASE_STYLE}${STYLE}</style>`,
    `<div id="app">`,
    REVIEW_HEADER,
    `<div class="bar" id="bar"><div class="wrap bar-row">`,
    `<div class="seg" role="group" aria-label="Layout"><button type="button" id="mode-side" aria-pressed="true">Side by side</button><button type="button" id="mode-flip" aria-pressed="false">Flip</button></div>`,
    `<div class="seg" role="group" aria-label="Version shown" id="flip-picks" hidden></div>`,
    `<label class="check"><input type="checkbox" id="lift"> Lift shadows</label>`,
    `<label class="check" id="changed-row" hidden><input type="checkbox" id="changed-first"> Changed first</label>`,
    `<span class="hint">Keys 1–9 flip to a version · open a frame to mark a place on it</span>`,
    `<span class="save" id="save-state" role="status" aria-live="polite"></span>`,
    `</div></div>`,
    `<main class="wrap"><section class="summary" id="summary"></section><div id="shots"></div>${REVIEW_OVERALL}</main>`,
    `</div>`,
    `<div class="lightbox" id="lightbox" role="dialog" aria-modal="true" aria-labelledby="lightbox-caption" hidden><button type="button" class="close" id="lightbox-close">Close</button>`,
    `<div class="lb-body"><div class="lb-view"><div class="stage" id="lightbox-stage"><img id="lightbox-img" alt="" draggable="false"><div class="marks" id="lightbox-marks"></div><div class="mark-box draft" id="lightbox-draft" hidden></div></div></div>`,
    `<aside class="lb-side"><p class="lb-caption" id="lightbox-caption"></p><p class="lb-hint" id="lightbox-hint"></p><ol class="mark-list" id="lightbox-list"></ol></aside></div></div>`,
    reviewDataScript(data),
    `<script>${reviewScript(SCRIPT)}</script>`,
  ].join("\n");
}

const STYLE = `
/* Layout: one column of Shots, each a row of its versions' frames; a sticky bar of view controls. */
.seg { display: inline-flex; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; }
.seg button { border: 0; background: transparent; color: var(--fg); padding: 6px 12px; font: inherit; cursor: pointer; }
.seg button + button { border-left: 1px solid var(--line); }
.seg button[aria-pressed="true"] { background: var(--accent); color: var(--accent-fg); }
.notice { background: var(--warn-bg); color: var(--warn); border-radius: 6px; padding: 8px 12px; }
.shot { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 16px; display: grid; gap: 12px; }
.shot-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; }
.shot-head .num { font-family: var(--mono); color: var(--muted); font-variant-numeric: tabular-nums; }
.frames { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); }
.frames.flip { grid-template-columns: 1fr; }
figure { margin: 0; display: grid; gap: 4px; min-width: 0; }
figcaption { display: flex; gap: 8px; align-items: center; font-size: 0.85rem; color: var(--muted); }
figcaption b { color: var(--fg); font-family: var(--mono); font-weight: 600; }
.shotframe { position: relative; border-radius: 4px; overflow: hidden; background: var(--gap); }
.frame { width: 100%; height: auto; max-width: 100%; display: block; cursor: zoom-in; }
.lifted .frame, .lifted #lightbox-img { filter: brightness(1.45) contrast(0.88); }
.badge { background: var(--warn-bg); color: var(--warn); border-radius: 999px; padding: 0 8px; font-size: 0.75rem; }
.change { border: 1px solid var(--line); color: var(--muted); border-radius: 999px; padding: 0 8px; font-size: 0.75rem; }
.change.on { border-color: var(--accent); background: var(--accent); color: var(--accent-fg); }
figcaption .since { color: var(--muted); font-size: 0.75rem; }
.lightbox { position: fixed; inset: 0; z-index: 20; background: rgba(0, 0, 0, 0.88); display: grid; place-items: center; gap: 8px; overflow: auto; padding: calc(env(safe-area-inset-top, 0px) + 48px) max(16px, env(safe-area-inset-right, 0px)) calc(env(safe-area-inset-bottom, 0px) + 16px) max(16px, env(safe-area-inset-left, 0px)); }
.lightbox img { max-width: 100%; max-height: 80vh; display: block; }
.lightbox p { margin: 0; }
.lightbox .close { position: absolute; top: calc(env(safe-area-inset-top, 0px) + 12px); right: max(16px, env(safe-area-inset-right, 0px)); background: #e6e9ed; color: #111418; border: 0; border-radius: 6px; padding: 6px 12px; font: inherit; cursor: pointer; }
/* Marks: rectangles over a frame, placed in fractions of it, so they sit on every version's frame alike. */
.marks { position: absolute; inset: 0; pointer-events: none; }
.mark-box { position: absolute; box-sizing: border-box; border: 2px solid #ffd400; box-shadow: 0 0 0 1px #111, inset 0 0 0 1px #111; }
.mark-box span { position: absolute; left: -2px; top: -2px; min-width: 1.4em; padding: 0 3px; background: #ffd400; color: #111; font: 700 0.75rem/1.4 var(--font); text-align: center; }
.mark-box.previous { border-style: dashed; border-color: #8fd3ff; }
.mark-box.previous span { background: #8fd3ff; }
.mark-box.active { border-width: 3px; background: rgba(255, 212, 0, 0.14); }
.mark-box.draft { border-style: dashed; }
.mark-list { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px; }
.mark-list li { display: grid; grid-template-columns: auto 1fr auto; gap: 8px; align-items: start; }
.mark-num { background: #ffd400; color: #111; font-weight: 700; border-radius: 4px; min-width: 1.6em; text-align: center; padding: 2px 4px; }
.mark-list textarea { min-height: 2.4em; }
.remove { border: 1px solid var(--line); background: transparent; color: var(--fg); border-radius: 6px; padding: 4px 8px; font: inherit; font-size: 0.85rem; cursor: pointer; }
.lightbox .lb-body { display: grid; gap: 16px; width: 100%; max-width: 1800px; grid-template-columns: minmax(0, 1fr); align-items: start; }
@media (min-width: 1000px) { .lightbox .lb-body { grid-template-columns: minmax(0, 1fr) 340px; } }
.lb-view { display: grid; place-items: center; min-width: 0; }
.stage { position: relative; display: inline-block; max-width: 100%; touch-action: none; user-select: none; -webkit-user-select: none; line-height: 0; }
.stage.drawable { cursor: crosshair; }
.lb-side { background: var(--surface); color: var(--fg); border-radius: 8px; padding: 12px; display: grid; gap: 8px; max-height: 80vh; overflow: auto; }
.lb-side .lb-caption { color: var(--fg); font-weight: 600; }
.lb-side .lb-hint { color: var(--muted); font-size: 0.85rem; }
@media (prefers-reduced-motion: no-preference) { .frame { transition: filter 0.15s; } }
`;

/**
 * The page's function restoredShot(body, data): a Shot's feedback { verdict, tags, note, marks } from
 * its db row, as the page shows it and the author's next edit saves it. Plain JavaScript, exported so
 * a test can run it.
 */
export const RESTORED_SHOT = `
  function restoredShot(body, data) {
    var marks = Array.isArray(body.marks) ? body.marks.filter(function (mark) {
      return mark && Array.isArray(mark.box) && mark.box.length === 4 && mark.box.every(function (v) { return typeof v === "number" && v >= 0 && v <= 1; });
    }).map(function (mark) { return { box: mark.box.slice(), note: typeof mark.note === "string" ? mark.note : "", version: typeof mark.version === "string" ? mark.version : "" }; }) : [];
    var tags = Array.isArray(body.tags) ? body.tags.filter(function (t) { return typeof t === "string"; }) : [];
    // A round rebuilt over a page from before verdicts has its pick as best, and may have the Good
    // tag, which is a verdict now: with one version it becomes the Good verdict, where a Best of the
    // one version said nothing. What this page doesn't offer is dropped, since the author couldn't
    // clear it and record_still_feedback would refuse the row.
    var verdict = typeof body.verdict === "string" ? body.verdict : typeof body.best === "string" ? body.best : "";
    if (data.verdicts.indexOf(verdict) < 0) verdict = tags.indexOf("good") >= 0 && data.verdicts.indexOf("good") >= 0 ? "good" : "";
    tags = tags.filter(function (t) { return data.tags.indexOf(t) >= 0; });
    return { verdict: verdict, tags: tags, note: typeof body.note === "string" ? body.note : "", marks: marks };
  }
`;

// Plain JavaScript, with no template literals of its own, so it sits in this one unescaped.
const SCRIPT = `${RESTORED_SHOT}
  var data = JSON.parse(document.getElementById("review-data").textContent);
  var NO_CHANGE = data.noChange;
  var sinceRound = data.previous ? "round " + data.previous.round : "the last round";
  var percent = function (share) { return Math.round(share * 100) + "%"; };
  var TAG_NAMES = { "too-busy": "Too busy", "too-flat": "Too flat", "seams": "Seams", "wrong-colour": "Wrong colour", "good": "Good" };
  var VERDICT_NAMES = { "good": "Good", "needs-work": "Needs work" };
  VERDICT_NAMES[NO_CHANGE] = "No change";
  var verdictName = function (verdict) { return VERDICT_NAMES[verdict] || verdict; };
  var WHY = { missing: "No frame", late: "Captured late, so left off", wrong: "Shows another Shot's place, so left off" };
  var shotName = function (shot) { return "Shot " + shot.shot + (shot.label ? " (" + shot.label + ")" : ""); };

  // What the author has set, as the db holds it (or will, once written).
  var feedback = { shots: {} };
  data.shots.forEach(function (shot) { feedback.shots[shot.shot] = { verdict: "", tags: [], note: "", marks: [] }; });
  var writable = false;
  var mode = "side";
  var flipIndex = 0;
  var controls = {};
  // The frame viewer's Shot and version, while it is open.
  var viewing = null;

  // Header and summary.
  var facts = [["Map", data.map], ["Round", data.round], ["Lighting", data.lighting || "the map's own"], ["Shots", String(data.shots.length)]];
  if (data.previous) facts.push(["After", "round " + data.previous.round]);
  fillHeader("Still Review · set " + data.set, data.map + ", round " + data.round, facts, data.versions.map(function (version, i) {
    return { label: version.label, note: version.note, hint: i < 9 ? "  key " + (i + 1) : "" };
  }));
  var summary = $("summary");
  if (data.problems.length) {
    summary.appendChild(el("p", { text: data.problems.length + " frame(s) are left off the page and need a retake:" }));
    summary.appendChild(el("ul", null, data.problems.map(function (problem) {
      var why = problem.status === "wrong" ? "shows Shot " + problem.shows + "'s place" : problem.status === "late" ? "was captured late" : "has no frame";
      return el("li", { text: problem.version + ": " + shotName(problem) + " " + why });
    })));
  } else summary.appendChild(el("p", { text: "Every version has a frame of every Shot." }));
  if (data.unconfirmed.length) summary.appendChild(el("p", { text: data.unconfirmed.length + " frame(s) carry a badge: the check couldn't confirm they show their Shot's place, which a big repaint of the ground can cause." }));

  // The flip view's version buttons.
  data.versions.forEach(function (version, i) {
    var button = el("button", { type: "button", "aria-pressed": i === 0 ? "true" : "false", text: version.label });
    button.addEventListener("click", function () { setFlip(i); });
    $("flip-picks").appendChild(button);
  });

  // The Shots.
  data.shots.forEach(function (shot) {
    var framesBox = el("div", { class: "frames" });
    var c = { frames: framesBox, verdict: {}, tags: {}, note: null, overlays: [], markList: null, markHint: null, active: -1 };
    controls[shot.shot] = c;
    var head = el("div", { class: "shot-head" }, [el("span", { class: "num", text: "Shot " + shot.shot }), el("h3", { text: shot.label || "" })]);
    if (shot.change !== undefined) {
      var changedOne = shot.change >= data.changed;
      head.appendChild(el("span", { class: changedOne ? "change on" : "change", text: changedOne ? "changed " + percent(shot.change) + " since " + sinceRound : "no change seen since " + sinceRound }));
    }
    var pick = el("fieldset", { class: "pick" }, [el("legend", { text: data.versions.length > 1 ? "Best" : "Verdict" })]);
    data.verdicts.forEach(function (value, i) {
      var id = "verdict-" + shot.shot + "-" + i;
      var input = el("input", { type: "radio", name: "verdict-" + shot.shot, id: id, value: value });
      input.addEventListener("change", function () { if (input.checked) change(shot.shot, { verdict: value }); });
      c.verdict[value] = input;
      pick.appendChild(el("label", { for: id }, [input, document.createTextNode(verdictName(value))]));
    });
    var tags = el("div", { class: "tags", role: "group", "aria-label": "Tags" });
    data.tags.forEach(function (tag) {
      var button = tagButton(TAG_NAMES[tag] || tag, function () {
        var now = feedback.shots[shot.shot].tags.slice();
        var at = now.indexOf(tag);
        if (at >= 0) now.splice(at, 1); else now.push(tag);
        change(shot.shot, { tags: now });
      });
      c.tags[tag] = button;
      tags.appendChild(button);
    });
    var noteId = "note-" + shot.shot;
    var note = el("textarea", { id: noteId, rows: "2" });
    note.addEventListener("input", function () { change(shot.shot, { note: note.value }, true); });
    c.note = note;
    c.markList = el("ol", { class: "mark-list", "aria-label": "Marks on " + shotName(shot) });
    c.markHint = el("p", { class: "hint" });
    var parts = [head, framesBox, pick, tags, el("label", { class: "field", for: noteId, text: "Note" }), note, el("p", { class: "field", text: "Marks" }), c.markHint, c.markList];
    if (shot.previous) {
      var before = [];
      if (shot.previous.verdict) before.push(VERDICT_NAMES[shot.previous.verdict] || "best " + shot.previous.verdict);
      if (shot.previous.tags.length) before.push(shot.previous.tags.map(function (t) { return TAG_NAMES[t] || t; }).join(", "));
      if (shot.previous.note) before.push(shot.previous.note);
      (shot.previous.marks || []).forEach(function (mark, i) { before.push("mark " + (i + 1) + (mark.note ? ": " + mark.note : "")); });
      if (before.length) parts.push(el("p", { class: "prev", text: "Round " + (data.previous ? data.previous.round : "before") + ": " + before.join(" · ") }));
    }
    $("shots").appendChild(el("section", { class: "shot", id: "shot-" + shot.shot }, parts));
  });

  function frameNode(shot, entry) {
    var caption = el("figcaption", null, [el("b", { text: entry.version })]);
    if (!entry.frame) return el("figure", null, [el("div", { class: "gap", text: WHY[entry.status] || "No frame" }), caption]);
    var img = el("img", { class: "frame", src: entry.frame, alt: shotName(shot) + ", " + entry.version, loading: "lazy", tabindex: "0" });
    var open = function () { openLightbox(shot, entry); };
    img.addEventListener("click", open);
    img.addEventListener("keydown", function (event) { if (event.key === "Enter") open(); });
    if (entry.status === "unconfirmed") caption.appendChild(el("span", { class: "badge", text: "unconfirmed place" }));
    if (entry.change !== undefined) caption.appendChild(el("span", { class: "since", text: percent(entry.change) + (entry.changeFrom ? " changed from " + entry.changeFrom : " changed") }));
    var overlay = el("div", { class: "marks", "aria-hidden": "true" });
    controls[shot.shot].overlays.push(overlay);
    return el("figure", null, [el("div", { class: "shotframe" }, [img, overlay]), caption]);
  }
  function renderFrames() {
    data.shots.forEach(function (shot) {
      var c = controls[shot.shot];
      var box = c.frames;
      box.className = mode === "flip" ? "frames flip" : "frames";
      box.textContent = "";
      c.overlays = [];
      var entries = mode === "flip" ? [shot.frames[flipIndex]] : shot.frames;
      entries.forEach(function (entry) { box.appendChild(frameNode(shot, entry)); });
      drawMarks(shot.shot);
    });
  }

  // Marks: drawn over every frame of their Shot, the last round's dashed, and listed with their notes.
  var shotOf = function (n) { return data.shots.filter(function (shot) { return shot.shot === n; })[0]; };
  function placeBox(node, box) {
    node.style.left = (box[0] * 100) + "%";
    node.style.top = (box[1] * 100) + "%";
    node.style.width = ((box[2] - box[0]) * 100) + "%";
    node.style.height = ((box[3] - box[1]) * 100) + "%";
  }
  function markBox(box, text, kind) {
    var node = el("div", { class: "mark-box" + (kind ? " " + kind : "") }, [el("span", { text: text })]);
    placeBox(node, box);
    return node;
  }
  function fillOverlay(overlay, n) {
    var shot = shotOf(n), c = controls[n];
    overlay.textContent = "";
    var previous = (shot.previous && shot.previous.marks) || [];
    var round = data.previous ? data.previous.round : "before";
    previous.forEach(function (mark, i) { overlay.appendChild(markBox(mark.box, round + "·" + (i + 1), "previous")); });
    feedback.shots[n].marks.forEach(function (mark, i) { overlay.appendChild(markBox(mark.box, String(i + 1), i === c.active ? "active" : "")); });
  }
  function drawMarks(n) {
    controls[n].overlays.forEach(function (overlay) { fillOverlay(overlay, n); });
    if (viewing && viewing.shot === n) fillOverlay($("lightbox-marks"), n);
  }
  function setActive(n, i) { controls[n].active = i; drawMarks(n); }
  // A list is rebuilt when its Marks are added or removed, else only its notes are refreshed, so typing keeps its place.
  function syncList(list, n, where) {
    var marks = feedback.shots[n].marks;
    if (list.children.length !== marks.length) {
      list.textContent = "";
      marks.forEach(function (mark, i) {
        var id = where + "-mark-" + n + "-" + i;
        var note = el("textarea", { id: id, rows: "2", "aria-label": "Mark " + (i + 1) + ": what to do there" });
        note.addEventListener("input", function () { setMark(n, i, { note: note.value }, true); });
        note.addEventListener("focus", function () { setActive(n, i); });
        note.addEventListener("blur", function () { setActive(n, -1); });
        var remove = el("button", { type: "button", class: "remove", text: "Remove", "aria-label": "Remove mark " + (i + 1) });
        remove.addEventListener("click", function () { removeMark(n, i); });
        note.disabled = remove.disabled = !writable;
        list.appendChild(el("li", null, [el("span", { class: "mark-num", text: String(i + 1) }), note, remove]));
      });
    }
    Array.prototype.forEach.call(list.querySelectorAll("textarea"), function (note, i) { if (document.activeElement !== note) note.value = marks[i].note; });
  }
  function showMarks(n) {
    var c = controls[n], count = feedback.shots[n].marks.length;
    syncList(c.markList, n, "card");
    c.markHint.textContent = count ? "" : "None yet. Open a frame and drag on it to mark a place, then say what to do there.";
    c.markHint.hidden = count > 0;
    if (viewing && viewing.shot === n) {
      syncList($("lightbox-list"), n, "viewer");
      $("lightbox-hint").textContent = !writable ? "Marks can't be drawn in this view." : count ? "Drag on the picture to mark another place." : "Drag on the picture to mark a place, then say what to do there.";
    }
    drawMarks(n);
  }
  function setMark(n, i, patch, typing) {
    var marks = feedback.shots[n].marks.map(function (mark) { return { box: mark.box, note: mark.note, version: mark.version }; });
    Object.keys(patch).forEach(function (key) { marks[i][key] = patch[key]; });
    change(n, { marks: marks }, typing);
  }
  function removeMark(n, i) {
    var marks = feedback.shots[n].marks.filter(function (mark, at) { return at !== i; });
    controls[n].active = -1;
    change(n, { marks: marks });
  }
  function setMode(next) {
    mode = next;
    $("mode-side").setAttribute("aria-pressed", String(mode === "side"));
    $("mode-flip").setAttribute("aria-pressed", String(mode === "flip"));
    $("flip-picks").hidden = mode !== "flip";
    renderFrames();
  }
  function setFlip(i) {
    flipIndex = i;
    Array.prototype.forEach.call($("flip-picks").children, function (button, at) { button.setAttribute("aria-pressed", String(at === i)); });
    setMode("flip");
  }
  $("mode-side").addEventListener("click", function () { setMode("side"); });
  $("mode-flip").addEventListener("click", function () { setFlip(flipIndex); });
  $("lift").addEventListener("change", function () { document.body.classList.toggle("lifted", $("lift").checked); });

  // Changed first: the Shots in order of their change since the last round, most first; off, in Shot order.
  if (data.shots.some(function (shot) { return shot.change !== undefined; })) {
    $("changed-row").hidden = false;
    $("changed-first").addEventListener("change", function () {
      var order = data.shots.slice();
      if ($("changed-first").checked) order.sort(function (a, b) { return (b.change || 0) - (a.change || 0) || a.shot - b.shot; });
      order.forEach(function (shot) { $("shots").appendChild($("shot-" + shot.shot)); });
    });
  }
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && drawing) { cancelDraw(); return; }
    if (event.key === "Escape" && !$("lightbox").hidden) { closeLightbox(); return; }
    if (!$("lightbox").hidden) return;
    var target = event.target;
    if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT")) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    var n = Number(event.key);
    if (n >= 1 && n <= 9 && n <= data.versions.length) setFlip(n - 1);
  });
  var opener = null;
  function openLightbox(shot, entry) {
    var caption = shotName(shot) + " · " + entry.version;
    opener = document.activeElement;
    viewing = { shot: shot.shot, version: entry.version };
    $("lightbox-img").src = entry.frame; $("lightbox-img").alt = caption; $("lightbox-caption").textContent = caption;
    $("lightbox-list").textContent = "";
    $("lightbox").hidden = false;
    showMarks(shot.shot);
    $("lightbox-close").focus();
  }
  function closeLightbox() {
    cancelDraw();
    var n = viewing && viewing.shot;
    viewing = null;
    $("lightbox").hidden = true;
    $("lightbox-marks").textContent = "";
    if (n) showMarks(n);
    if (opener && opener.focus) opener.focus();
  }

  // Drawing a Mark: drag on the frame viewer's picture. A rectangle smaller than 1% of the frame each way is dropped as a slip.
  var drawing = null;
  var clamp = function (value) { return Math.min(1, Math.max(0, value)); };
  function framePoint(event) {
    var rect = $("lightbox-img").getBoundingClientRect();
    return [clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height)];
  }
  var boxOf = function (a, b) { return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]; };
  function cancelDraw() { drawing = null; $("lightbox-draft").hidden = true; }
  $("lightbox-stage").addEventListener("pointerdown", function (event) {
    if (!writable || !viewing || event.button !== 0) return;
    event.preventDefault();
    drawing = { start: framePoint(event), pointer: event.pointerId };
    $("lightbox-stage").setPointerCapture(event.pointerId);
    placeBox($("lightbox-draft"), boxOf(drawing.start, drawing.start));
    $("lightbox-draft").hidden = false;
  });
  $("lightbox-stage").addEventListener("pointermove", function (event) {
    if (!drawing || event.pointerId !== drawing.pointer) return;
    placeBox($("lightbox-draft"), boxOf(drawing.start, framePoint(event)));
  });
  $("lightbox-stage").addEventListener("pointerup", function (event) {
    if (!drawing || event.pointerId !== drawing.pointer) return;
    var box = boxOf(drawing.start, framePoint(event)).map(function (value) { return Math.round(value * 10000) / 10000; });
    cancelDraw();
    if (box[2] - box[0] < 0.01 || box[3] - box[1] < 0.01) return;
    var n = viewing.shot;
    var marks = feedback.shots[n].marks.concat([{ box: box, note: "", version: viewing.version }]);
    change(n, { marks: marks });
    var notes = $("lightbox-list").querySelectorAll("textarea");
    if (notes.length) notes[notes.length - 1].focus();
  });
  $("lightbox-stage").addEventListener("pointercancel", cancelDraw);
  $("lightbox-close").addEventListener("click", closeLightbox);
  $("lightbox").addEventListener("click", function (event) { if (event.target === $("lightbox")) closeLightbox(); });
  renderFrames();

  // Showing what the author has set.
  function showShot(n) {
    var f = feedback.shots[n], c = controls[n];
    Object.keys(c.verdict).forEach(function (value) { c.verdict[value].checked = f.verdict === value; });
    Object.keys(c.tags).forEach(function (tag) { c.tags[tag].setAttribute("aria-pressed", String(f.tags.indexOf(tag) >= 0)); });
    if (document.activeElement !== c.note) c.note.value = f.note;
    showMarks(n);
  }
  function setWritable(yes) {
    writable = yes;
    var nodes = document.querySelectorAll(".pick input, .tag, .shot textarea, .mark-list textarea, .mark-list button, #overall-note, #done");
    Array.prototype.forEach.call(nodes, function (node) { node.disabled = !yes; });
    $("lightbox-stage").classList.toggle("drawable", yes);
    if (viewing) showMarks(viewing.shot);
  }
  var hooks = { saveState: function (text) { $("save-state").textContent = text; }, setWritable: setWritable, writable: function () { return writable; } };
  var saver = createSaver(hooks);
  var round = createRound(saver, hooks, data.previous);
  // A Mark's version is left out when it has none, since the db takes no undefined.
  function shotBody(f) {
    return { verdict: f.verdict, tags: f.tags.slice(), note: f.note, marks: f.marks.map(function (mark) {
      var body = { box: mark.box.slice(), note: mark.note };
      if (mark.version) body.version = mark.version;
      return body;
    }) };
  }
  function change(n, patch, typing) {
    if (!writable) return;
    var f = feedback.shots[n];
    Object.keys(patch).forEach(function (key) { f[key] = patch[key]; });
    showShot(n);
    saver.queue("shots/" + n, shotBody(f), typing);
  }

  data.shots.forEach(function (shot) { showShot(shot.shot); });

  // The db, when this view has one.
  connectDb(saver, hooks, function (db) {
    return [[db.collection("shots"), function (snap) {
      snap.docs.forEach(function (doc) {
        var n = Number(doc.id);
        if (!feedback.shots[n] || !doc.exists || saver.pending("shots/" + doc.id)) return;
        var next = restoredShot(doc.data() || {}, data);
        feedback.shots[n] = next;
        saver.landed("shots/" + doc.id, shotBody(next));
        showShot(n);
      });
    }]].concat(round.listeners(db));
  });
`;
