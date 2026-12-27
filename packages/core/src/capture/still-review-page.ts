// The Still Review page (#124): one round's frames, for the author to judge, published as a Claude
// artifact with the db and user capabilities, beside its frames/ folder (frames are referenced as
// frames/<file>). The round's data is carried in the page as JSON (#review-data); the author's
// choices are kept in the artifact's db, one document per thing they set:
//
//   shots/<n>       { verdict, tags, note, marks }   verdict: good or needs-work with one version,
//                   else a version's label or "no-change" (a page built before verdicts wrote best)
//                   marks: [{ box, corners, note, version }], places drawn round on the Shot's frame
//                   in the frame viewer, box [left, top, right, bottom] as fractions of the frame;
//                   a diagonal rectangle or a pen's shape also has corners, [{ x, y }, …] in order
//                   round it, and its box is the one round them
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

/** The frame viewer's tools, each with its key and its icon, drawn on a 24 by 24 grid. */
const TOOLS = [
  { id: "straight", name: "Straight", key: "S", icon: `<rect x="4" y="6" width="16" height="12"/>` },
  { id: "diagonal", name: "Diagonal", key: "D", icon: `<path d="M3 13 14 3 21 11 10 21Z"/>` },
  { id: "pen", name: "Pen", key: "P", icon: `<path d="M5 18 4 8 12 11 19 4 20 17Z"/><g fill="currentColor"><circle cx="5" cy="18" r="1.5"/><circle cx="4" cy="8" r="1.5"/><circle cx="12" cy="11" r="1.5"/><circle cx="19" cy="4" r="1.5"/><circle cx="20" cy="17" r="1.5"/></g>` },
];

/** The palette beside the frame viewer's picture: a tool for each way to draw a Mark, and what the pen can do to the shape being drawn. */
const TOOL_PALETTE = [
  `<div class="tools" id="lightbox-tools"><div class="tool-group" role="group" aria-label="Tool for a new mark">`,
  ...TOOLS.map(({ id, name, key, icon }, i) => `<button type="button" id="tool-${id}" aria-pressed="${i === 0}" aria-keyshortcuts="${key}"><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg><span>${name} <kbd>${key}</kbd></span></button>`),
  `</div><div class="tool-group" role="group" aria-label="Shape being drawn" id="pen-actions" hidden>`,
  `<button type="button" id="pen-finish" aria-keyshortcuts="Enter"><span>Finish <kbd>Enter</kbd></span></button>`,
  `<button type="button" id="pen-undo" aria-keyshortcuts="Backspace"><span>Undo corner <kbd>Bksp</kbd></span></button>`,
  `<button type="button" id="pen-drop" aria-keyshortcuts="Escape"><span>Drop <kbd>Esc</kbd></span></button>`,
  `</div></div>`,
].join("");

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
    `<div class="lb-body"><div class="lb-view">${TOOL_PALETTE}<div class="stage" id="lightbox-stage" tabindex="-1"><img id="lightbox-img" alt="" draggable="false"><div class="marks" id="lightbox-marks"></div><div class="marks" id="lightbox-draft" hidden></div></div></div>`,
    `<aside class="lb-side"><p class="lb-caption" id="lightbox-caption"></p><p class="why" id="lightbox-why" hidden></p><p class="lb-hint" id="lightbox-hint"></p><p class="lb-hint" id="lightbox-keys"></p><ol class="mark-list" id="lightbox-list"></ol></aside></div></div>`,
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
.frames { display: grid; gap: 12px; align-items: start; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); }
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
.why { margin: 6px 0 0; font-size: 0.9rem; line-height: 1.45; max-width: 65ch; overflow-wrap: anywhere; }
figcaption .since { color: var(--muted); font-size: 0.75rem; }
.lightbox { position: fixed; inset: 0; z-index: 20; background: rgba(0, 0, 0, 0.88); display: grid; place-items: center; gap: 8px; overflow: auto; padding: calc(env(safe-area-inset-top, 0px) + 48px) max(16px, env(safe-area-inset-right, 0px)) calc(env(safe-area-inset-bottom, 0px) + 16px) max(16px, env(safe-area-inset-left, 0px)); }
.lightbox img { max-width: 100%; max-height: 80vh; display: block; }
.lightbox p { margin: 0; }
.lightbox .close { position: absolute; top: calc(env(safe-area-inset-top, 0px) + 12px); right: max(16px, env(safe-area-inset-right, 0px)); background: #e6e9ed; color: #111418; border: 0; border-radius: 6px; padding: 6px 12px; font: inherit; cursor: pointer; }
/* Marks: outlines over the frame they were drawn on, placed in fractions of it. */
.marks { position: absolute; inset: 0; pointer-events: none; }
.mark-box { position: absolute; box-sizing: border-box; border: 2px solid #ffd400; box-shadow: 0 0 0 1px #111, inset 0 0 0 1px #111; }
.mark-box span { position: absolute; left: -2px; top: -2px; min-width: 1.4em; padding: 0 3px; background: #ffd400; color: #111; font: 700 0.75rem/1.4 var(--font); text-align: center; }
.mark-box.previous { border-style: dashed; border-color: #8fd3ff; }
.mark-box.previous span { background: #8fd3ff; }
.mark-box.active { border-width: 3px; background: rgba(255, 212, 0, 0.14); }
.mark-box.draft { border-style: dashed; }
/* A Mark with corners covers the whole frame, its outline a polygon in it, or an open line while the pen draws it. */
.mark-box.shaped { inset: 0; border: 0; box-shadow: none; background: none; }
.mark-box.shaped svg { position: absolute; inset: 0; width: 100%; height: 100%; }
.mark-box.shaped :is(polygon, polyline) { fill: none; stroke: #ffd400; stroke-width: 2px; vector-effect: non-scaling-stroke; }
.mark-box.shaped .edge { stroke: #111; stroke-width: 4px; }
.mark-box.shaped span { transform: translateX(-50%); }
.mark-box.shaped.bad polyline:not(.edge) { stroke: #ff6b5e; }
.mark-box.shaped i { position: absolute; width: 8px; height: 8px; margin: -4px 0 0 -4px; box-sizing: border-box; border: 1px solid #111; border-radius: 50%; background: #ffd400; }
.mark-box.shaped i.closes { width: 16px; height: 16px; margin: -8px 0 0 -8px; border-width: 2px; }
.mark-box.shaped.previous polygon:not(.edge) { stroke: #8fd3ff; }
.mark-box.shaped.previous polygon, .mark-box.shaped.draft :is(polygon, polyline) { stroke-dasharray: 6 4; }
.mark-box.shaped.active polygon:not(.edge) { stroke-width: 3px; fill: rgba(255, 212, 0, 0.14); }
.mark-list { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px; }
.mark-list li { display: grid; grid-template-columns: auto 1fr auto; gap: 8px; align-items: start; }
.mark-num { background: #ffd400; color: #111; font-weight: 700; border-radius: 4px; min-width: 1.6em; text-align: center; padding: 2px 4px; }
.mark-list textarea { min-height: 2.4em; }
.remove { border: 1px solid var(--line); background: transparent; color: var(--fg); border-radius: 6px; padding: 4px 8px; font: inherit; font-size: 0.85rem; cursor: pointer; }
.lightbox .lb-body { display: grid; gap: 16px; width: 100%; max-width: 1800px; grid-template-columns: minmax(0, 1fr); align-items: start; }
@media (min-width: 1000px) { .lightbox .lb-body { grid-template-columns: minmax(0, 1fr) 340px; } }
.lb-view { display: flex; flex-direction: column; align-items: center; gap: 8px; min-width: 0; }
/* The tool palette: a row over the picture, or, where there's room, a column at its left. */
.tools { flex: none; display: flex; flex-wrap: wrap; gap: 4px 12px; padding: 4px; border-radius: 8px; background: var(--surface); color: var(--fg); }
.tool-group { display: flex; flex-wrap: wrap; gap: 4px; }
.tools button { display: flex; align-items: center; justify-content: center; gap: 6px; border: 0; border-radius: 6px; padding: 6px 10px; background: transparent; color: inherit; font: inherit; font-size: 0.85rem; cursor: pointer; }
.tools button:hover:not(:disabled) { background: var(--line); }
.tools button[aria-pressed="true"], .tools button[aria-pressed="true"]:hover { background: var(--accent); color: var(--accent-fg); }
.tools button:disabled { opacity: 0.45; cursor: default; }
.tools svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linejoin: round; }
.tools svg g { stroke: none; }
.tools kbd { font: 0.75rem var(--mono); opacity: 0.75; }
/* From the top there, so a hint that wraps to another line doesn't move the picture mid-shape. */
@media (max-width: 999px) { .lightbox { align-items: start; } }
@media (min-width: 1000px) {
  .lb-view { flex-direction: row; justify-content: center; align-items: flex-start; }
  .tools, .tool-group { flex-direction: column; flex-wrap: nowrap; }
  /* Wide enough for the pen's buttons, so the picture stays put when they show. */
  .tools { box-sizing: border-box; width: 108px; }
  .tools button { flex-direction: column; gap: 2px; padding: 6px 8px; }
  .tools button span { display: grid; justify-items: center; line-height: 1.3; }
  #pen-actions { border-top: 1px solid var(--line); padding-top: 4px; }
}
.stage { position: relative; display: inline-block; min-width: 0; max-width: 100%; outline: 0; touch-action: none; user-select: none; -webkit-user-select: none; line-height: 0; }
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
  // Whether a line through points { x, y }, or the shape it closes, crosses, touches or doubles back
  // on itself. In whole ten-thousandths of the frame, as Marks are kept, so the sums are exact.
  function sidesCross(points, closed) {
    var at = points.map(function (p) { return [Math.round(p.x * 10000), Math.round(p.y * 10000)]; });
    var sides = at.slice(0, closed ? at.length : -1).map(function (p, i) { return [p, at[(i + 1) % at.length]]; });
    var turn = function (o, p, q) { return (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]); };
    var on = function (o, p, q) { return turn(o, p, q) === 0 && Math.min(o[0], p[0]) <= q[0] && q[0] <= Math.max(o[0], p[0]) && Math.min(o[1], p[1]) <= q[1] && q[1] <= Math.max(o[1], p[1]); };
    var back = function (a, b, c) { return turn(a, b, c) === 0 && (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) < 0; };
    var apart = function (o, p, q, r) { var a = turn(o, p, q), b = turn(o, p, r); return (a > 0 && b < 0) || (a < 0 && b > 0); };
    return sides.some(function (s, i) {
      return sides.some(function (t, j) {
        if (j <= i) return false;
        // Neighbours share a corner, so they only cross by doubling back.
        if (j === i + 1) return back(s[0], s[1], t[1]);
        if (closed && i === 0 && j === sides.length - 1) return back(t[0], s[0], s[1]);
        return (apart(s[0], s[1], t[0], t[1]) && apart(t[0], t[1], s[0], s[1])) || on(s[0], s[1], t[0]) || on(s[0], s[1], t[1]) || on(t[0], t[1], s[0]) || on(t[0], t[1], s[1]);
      });
    });
  }
  // Whether these are the corners of a Mark's shape: three or more points on the frame, in order round it.
  function goodCorners(corners) {
    return Array.isArray(corners) && corners.length >= 3 && corners.every(function (p) { return p && [p.x, p.y].every(function (v) { return typeof v === "number" && v >= 0 && v <= 1; }); }) && !sidesCross(corners, true);
  }
  function restoredShot(body, data) {
    var marks = Array.isArray(body.marks) ? body.marks.filter(function (mark) {
      return mark && Array.isArray(mark.box) && mark.box.length === 4 && mark.box.every(function (v) { return typeof v === "number" && v >= 0 && v <= 1; });
    }).map(function (mark) { return { box: mark.box.slice(), corners: goodCorners(mark.corners) ? mark.corners.map(function (p) { return { x: p.x, y: p.y }; }) : null, note: typeof mark.note === "string" ? mark.note : "", version: typeof mark.version === "string" ? mark.version : "" }; }) : [];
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

/**
 * The page's function diagonalCorners(a, b, to, width, height): the corners of the rectangle with one
 * side from a to b, reaching out to the point to, on a frame shown width by height pixels. Points
 * and corners are fractions of the frame, [x, y] and { x, y }. The rectangle is square in pixels, and
 * its width stops where a corner would leave the frame. Plain JavaScript, exported so a test can run it.
 */
export const DIAGONAL_CORNERS = `
  function diagonalCorners(a, b, to, width, height) {
    var A = [a[0] * width, a[1] * height], B = [b[0] * width, b[1] * height];
    var dx = B[0] - A[0], dy = B[1] - A[1], length = Math.sqrt(dx * dx + dy * dy) || 1;
    var normal = [-dy / length, dx / length];
    var out = (to[0] * width - A[0]) * normal[0] + (to[1] * height - A[1]) * normal[1];
    if (out < 0) { out = -out; normal = [-normal[0], -normal[1]]; }
    [A, B].forEach(function (p) {
      [width, height].forEach(function (size, axis) {
        if (normal[axis] > 0) out = Math.min(out, (size - p[axis]) / normal[axis]);
        if (normal[axis] < 0) out = Math.min(out, p[axis] / -normal[axis]);
      });
    });
    var fraction = function (value) { return Math.round(Math.min(1, Math.max(0, value)) * 10000) / 10000; };
    return [A, B, [B[0] + normal[0] * out, B[1] + normal[1] * out], [A[0] + normal[0] * out, A[1] + normal[1] * out]].map(function (p) {
      return { x: fraction(p[0] / width), y: fraction(p[1] / height) };
    });
  }
`;

/**
 * The frame viewer's arrow keys, as the page's functions: shotBeside(order, at, step), the next Shot
 * of `order` that way with a frame of the version on show, and versionBeside(shot, version, step), the
 * Shot's next version that has a frame. Both give null at the end. Plain JavaScript, exported so a
 * test can run it.
 */
export const FRAME_BESIDE = `
  function frameOf(shot, version) { return shot.frames.filter(function (entry) { return entry.version === version && entry.frame; })[0] || null; }
  function shotBeside(order, at, step) {
    var from = order.map(function (shot) { return shot.shot; }).indexOf(at.shot);
    for (var i = from + step; i >= 0 && i < order.length; i += step) if (frameOf(order[i], at.version)) return order[i];
    return null;
  }
  function versionBeside(shot, version, step) {
    var entries = shot.frames.filter(function (entry) { return entry.frame; });
    return entries[entries.map(function (entry) { return entry.version; }).indexOf(version) + step] || null;
  }
`;

/**
 * The page's function marksOn(marks, version): the Marks drawn on a version's frame, each as
 * { mark, i }, i its place among all the Shot's Marks, which numbers it. A Mark with no version (from a
 * page built before they had one) is on every frame. Plain JavaScript, exported so a test can run it.
 */
export const MARKS_ON = `
  function marksOn(marks, version) {
    return marks.map(function (mark, i) { return { mark: mark, i: i }; }).filter(function (entry) { return !entry.mark.version || entry.mark.version === version; });
  }
`;

// Plain JavaScript, with no template literals of its own, so it sits in this one unescaped.
const SCRIPT = `${RESTORED_SHOT}${DIAGONAL_CORNERS}${FRAME_BESIDE}${MARKS_ON}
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
  // The tool a new Mark is drawn with, straight, diagonal or pen, kept from one frame to the next, and the Mark being drawn.
  var tool = "straight";
  var drawing = null;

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
      (shot.previous.marks || []).forEach(function (mark, i) { before.push("mark " + (i + 1) + (mark.version && data.versions.length > 1 ? " on " + mark.version : "") + (mark.note ? ": " + mark.note : "")); });
      if (before.length) parts.push(el("p", { class: "prev", text: "Round " + (data.previous ? data.previous.round : "before") + ": " + before.join(" · ") }));
    }
    $("shots").appendChild(el("section", { class: "shot", id: "shot-" + shot.shot, tabindex: "-1" }, parts));
  });

  function frameNode(shot, entry) {
    var caption = el("figcaption", null, [el("b", { text: entry.version })]);
    if (!entry.frame) return el("figure", null, [el("div", { class: "gap", text: WHY[entry.status] || "No frame" }), caption]);
    var img = el("img", { class: "frame", src: entry.frame, alt: shotName(shot) + ", " + entry.version, loading: "lazy", tabindex: "0" });
    var open = function () { openLightbox(shot, entry); };
    img.addEventListener("click", open);
    img.addEventListener("keydown", function (event) {
      if (event.key !== "Enter") return;
      // Or the same press goes on to the viewer's Close button, which takes the focus.
      event.preventDefault();
      open();
    });
    if (entry.status === "unconfirmed") caption.appendChild(el("span", { class: "badge", text: "unconfirmed place" }));
    if (entry.change !== undefined) caption.appendChild(el("span", { class: "since", text: percent(entry.change) + (entry.changeFrom ? " changed from " + entry.changeFrom : " changed") }));
    var overlay = el("div", { class: "marks", "aria-hidden": "true" });
    controls[shot.shot].overlays.push({ node: overlay, version: entry.version });
    return el("figure", null, [el("div", { class: "shotframe" }, [img, overlay]), caption].concat(entry.why ? [el("p", { class: "why", text: entry.why })] : []));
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

  // Marks: each drawn over the frame it was drawn on, and listed with its note. The last round's are
  // dashed, over every frame of their Shot, so each version shows whether the place was dealt with.
  var shotOf = function (n) { return data.shots.filter(function (shot) { return shot.shot === n; })[0]; };
  function placeBox(node, box) {
    node.style.left = (box[0] * 100) + "%";
    node.style.top = (box[1] * 100) + "%";
    node.style.width = ((box[2] - box[0]) * 100) + "%";
    node.style.height = ((box[3] - box[1]) * 100) + "%";
  }
  var SVG = "http://www.w3.org/2000/svg";
  // Corners as a polygon, or an open polyline, over the whole frame, drawn dark and then coloured.
  function outline(kind, corners) {
    var svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 1000 1000");
    svg.setAttribute("preserveAspectRatio", "none");
    ["edge", ""].forEach(function (part) {
      var line = document.createElementNS(SVG, kind);
      line.setAttribute("points", corners.map(function (p) { return (p.x * 1000) + "," + (p.y * 1000); }).join(" "));
      if (part) line.setAttribute("class", part);
      svg.appendChild(line);
    });
    return svg;
  }
  function placeAt(node, p) { node.style.left = (p.x * 100) + "%"; node.style.top = (p.y * 100) + "%"; }
  // A Mark's node: a box placed on the frame, or, for one with corners, its outline, with its number
  // under its top corner.
  function markBox(mark, text, kind) {
    var name = el("span", { text: text });
    var node = el("div", { class: "mark-box" + (mark.corners ? " shaped" : "") + (kind ? " " + kind : "") });
    if (mark.corners) {
      node.appendChild(outline("polygon", mark.corners));
      placeAt(name, mark.corners.reduce(function (highest, p) { return p.y < highest.y ? p : highest; }));
    } else placeBox(node, mark.box);
    if (text) node.appendChild(name);
    return node;
  }
  function fillOverlay(overlay, n, version) {
    var shot = shotOf(n), c = controls[n];
    overlay.textContent = "";
    var previous = (shot.previous && shot.previous.marks) || [];
    var round = data.previous ? data.previous.round : "before";
    previous.forEach(function (mark, i) { overlay.appendChild(markBox(mark, round + "·" + (i + 1), "previous")); });
    marksOn(feedback.shots[n].marks, version).forEach(function (entry) { overlay.appendChild(markBox(entry.mark, String(entry.i + 1), entry.i === c.active ? "active" : "")); });
  }
  function drawMarks(n) {
    controls[n].overlays.forEach(function (overlay) { fillOverlay(overlay.node, n, overlay.version); });
    if (viewing && viewing.shot === n) fillOverlay($("lightbox-marks"), n, viewing.version);
  }
  function setActive(n, i) { controls[n].active = i; drawMarks(n); }
  // A Shot's Marks under it, each with the version it's on when there are several, or, in the viewer, those
  // on the frame shown. A list is rebuilt when its Marks are added or removed, else only its notes are
  // refreshed, so typing keeps its place.
  function syncList(list, n, where) {
    var marks = feedback.shots[n].marks;
    var listed = where === "viewer" ? marksOn(marks, viewing.version) : marks.map(function (mark, i) { return { mark: mark, i: i }; });
    var key = JSON.stringify([n, listed.map(function (entry) { return [entry.i, entry.mark.version]; })]);
    if (list.children.length !== listed.length || list.getAttribute("data-marks") !== key) {
      list.textContent = "";
      list.setAttribute("data-marks", key);
      listed.forEach(function (entry) {
        var i = entry.i, on = where === "card" && data.versions.length > 1 ? entry.mark.version : "";
        var id = where + "-mark-" + n + "-" + i;
        var note = el("textarea", { id: id, rows: "2", "aria-label": "Mark " + (i + 1) + (on ? " on " + on : "") + ": what to do there" });
        note.addEventListener("input", function () { setMark(n, i, { note: note.value }, true); });
        note.addEventListener("focus", function () { setActive(n, i); });
        note.addEventListener("blur", function () { setActive(n, -1); });
        var remove = el("button", { type: "button", class: "remove", text: "Remove", "aria-label": "Remove mark " + (i + 1) });
        remove.addEventListener("click", function () { removeMark(n, i); });
        note.disabled = remove.disabled = !writable;
        list.appendChild(el("li", null, [el("span", { class: "mark-num", text: (i + 1) + (on ? " · " + on : "") }), note, remove]));
      });
    }
    Array.prototype.forEach.call(list.querySelectorAll("textarea"), function (note, i) { if (document.activeElement !== note) note.value = listed[i].mark.note; });
  }
  function showMarks(n) {
    var c = controls[n], count = feedback.shots[n].marks.length;
    syncList(c.markList, n, "card");
    c.markHint.textContent = count ? "" : "None yet. Open a frame and draw on it to mark a place, then say what to do there.";
    c.markHint.hidden = count > 0;
    if (viewing && viewing.shot === n) {
      syncList($("lightbox-list"), n, "viewer");
      showDrawHint();
    }
    drawMarks(n);
  }
  // How to draw the next Mark with the tool picked, or how to go on with the one being drawn; and what
  // the pen can do now.
  function showDrawHint() {
    var another = viewing && marksOn(feedback.shots[viewing.shot].marks, viewing.version).length > 0;
    var place = another ? "another place" : "a place";
    var say = another ? "." : ", then say what to do there.";
    var corners = (drawing && drawing.corners) || [];
    var closes = corners.length >= 3 && !sidesCross(corners, true);
    $("lightbox-hint").textContent = !writable ? "Marks can't be drawn in this view."
      : drawing && drawing.end ? "Now move out to the other side and click. Esc drops it."
      : drawing && drawing.crosses ? "That side would cross the shape. Put the corner somewhere else."
      : corners.length >= 3 && !closes ? "Closing the shape here would cross it. Add a corner, or undo one."
      : closes ? "Click the first corner, double-click or press Enter to finish the shape, or go on clicking corners."
      : corners.length ? "Click the next corner. A shape needs at least three."
      : tool === "pen" ? "To mark " + place + ", click each corner round it. Click the first corner again to finish" + say
      : tool === "diagonal" ? "To mark " + place + ", drag along one side of it, at any angle. Then move out to the other side and click" + say
      : "Drag on the picture to mark " + place + say;
    $("pen-actions").hidden = tool !== "pen";
    $("pen-finish").disabled = !writable || !closes;
    $("pen-undo").disabled = $("pen-drop").disabled = !writable || !corners.length;
  }
  function setMark(n, i, patch, typing) {
    var marks = feedback.shots[n].marks.map(function (mark) { return { box: mark.box, corners: mark.corners, note: mark.note, version: mark.version }; });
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
    var target = event.target;
    if (target && target.tagName === "TEXTAREA") return;
    // Before the check for inputs: on a verdict just picked, the browser's own left and right would change it.
    if (arrowKey(event)) { event.preventDefault(); return; }
    if (target && target.tagName === "INPUT") return;
    if (!$("lightbox").hidden) { toolKey(event); return; }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    var n = Number(event.key);
    if (n >= 1 && n <= 9 && n <= data.versions.length) setFlip(n - 1);
  });
  // The frame viewer's keys: a tool's letter, and the pen's Enter, Backspace and undo.
  var TOOL_KEYS = { s: "straight", d: "diagonal", p: "pen" };
  function toolKey(event) {
    if (!writable || event.altKey) return;
    var key = event.key.toLowerCase(), penning = !!(drawing && drawing.corners);
    if (event.metaKey || event.ctrlKey) {
      if (key !== "z" || event.shiftKey || !penning) return;
      undoCorner();
    } else if (TOOL_KEYS[key]) setTool(TOOL_KEYS[key]);
    else if (penning && (key === "backspace" || key === "delete")) undoCorner();
    // Enter on a button is that button's.
    else if (penning && key === "enter" && event.target.tagName !== "BUTTON") finishPen();
    else return;
    event.preventDefault();
  }
  // The arrow keys. Left and right go to the Shot before or after, in the order the page shows them, in
  // the frame viewer or down the page; in the viewer, up and down go through the Shot's versions. True
  // when the key was used.
  function arrowKey(event) {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
    var across = { ArrowLeft: -1, ArrowRight: 1 }[event.key], down = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!across && !down) return false;
    if ($("lightbox").hidden) {
      if (across) stepPage(across);
      return !!across;
    }
    // A Mark being drawn stays where it is.
    if (drawing) return true;
    if (across) stepShot(across);
    return across ? true : stepVersion(down);
  }
  function shotsInOrder() {
    return Array.prototype.map.call($("shots").children, function (section) { return shotOf(Number(section.id.slice(5))); });
  }
  function stepShot(step) {
    var next = shotBeside(shotsInOrder(), viewing, step);
    if (next) showFrame(next, frameOf(next, viewing.version));
  }
  function stepVersion(step) {
    var shot = shotOf(viewing.shot), next = versionBeside(shot, viewing.version, step);
    if (next) showFrame(shot, next);
    return shot.frames.filter(function (entry) { return entry.frame; }).length > 1;
  }
  // Down the page: from the Shot with the focus while it is on screen (the one just judged, or the one
  // the arrows last went to), else by which Shot's top is next below or above the bar.
  function pageLine() {
    var bar = document.querySelector(".bar");
    return bar.offsetHeight + (parseFloat(getComputedStyle(bar).top) || 0) + 8;
  }
  function stepPage(step) {
    var line = pageLine(), order = Array.prototype.slice.call($("shots").children);
    var next, from = document.activeElement && document.activeElement.closest(".shot");
    var box = from && from.getBoundingClientRect();
    if (box && box.bottom > line && box.top < window.innerHeight) next = order[order.indexOf(from) + step];
    else {
      var beyond = order.filter(function (section) { return (section.getBoundingClientRect().top - line) * step > 4; });
      next = step > 0 ? beyond[0] : beyond[beyond.length - 1];
    }
    if (next) goToShot(next);
  }
  // The Shot's first frame takes the focus, so Enter opens it; with no frame to show, the Shot itself
  // does, so the next arrow goes on from there.
  function goToShot(section) {
    window.scrollBy(0, section.getBoundingClientRect().top - pageLine());
    (section.querySelector("img.frame") || section).focus({ preventScroll: true });
  }
  $("lightbox-keys").textContent = [
    data.shots.length > 1 ? "← → previous or next Shot" : "",
    data.versions.length > 1 ? "↑ ↓ its other versions" : ""
  ].filter(Boolean).join(" · ");
  var opener = null;
  var opened = null;
  function openLightbox(shot, entry) {
    opener = document.activeElement;
    opened = shot.shot;
    showFrame(shot, entry);
    $("lightbox-close").focus();
  }
  function showFrame(shot, entry) {
    var caption = shotName(shot) + " · " + entry.version;
    var left = viewing && viewing.shot;
    viewing = { shot: shot.shot, version: entry.version };
    $("lightbox-img").src = entry.frame; $("lightbox-img").alt = caption; $("lightbox-caption").textContent = caption;
    $("lightbox-why").textContent = entry.why || ""; $("lightbox-why").hidden = !entry.why;
    $("lightbox-list").textContent = "";
    $("lightbox").hidden = false;
    if (left && left !== shot.shot) showMarks(left);
    showMarks(shot.shot);
    // The frames the arrows reach next, fetched ahead so they show at once.
    var order = shotsInOrder();
    [shotBeside(order, viewing, -1), shotBeside(order, viewing, 1)].forEach(function (beside) { if (beside) new Image().src = frameOf(beside, entry.version).frame; });
    shot.frames.forEach(function (other) { if (other.frame && other !== entry) new Image().src = other.frame; });
  }
  function closeLightbox() {
    cancelDraw();
    var n = viewing && viewing.shot;
    viewing = null;
    $("lightbox").hidden = true;
    $("lightbox-marks").textContent = "";
    if (n) showMarks(n);
    // Moved to another Shot with the arrows: the page follows.
    if (n && n !== opened) goToShot($("shot-" + n));
    else if (opener && opener.focus) opener.focus();
  }

  // Drawing a Mark on the frame viewer's picture. Straight: drag from corner to corner. Diagonal: drag
  // along one side, then move out to the other side and click (or, by touch, drag to it and let go).
  // Pen: click each corner, then the first again (or the last twice, or Enter). A side that would cross
  // the shape is refused, since its ground couldn't be worked out. A rectangle smaller than 1% of the frame each way, or a side shorter than that, is dropped as a slip.
  var clamp = function (value) { return Math.min(1, Math.max(0, value)); };
  function framePoint(event) {
    var rect = $("lightbox-img").getBoundingClientRect();
    return [clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height)];
  }
  var corner = function (point) { return { x: Math.round(point[0] * 10000) / 10000, y: Math.round(point[1] * 10000) / 10000 }; };
  var boxOf = function (a, b) { return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]; };
  function cancelDraw() { drawing = null; $("lightbox-draft").hidden = true; showDrawHint(); }
  function boxRound(corners) {
    var xs = corners.map(function (p) { return p.x; }), ys = corners.map(function (p) { return p.y; });
    return [Math.min.apply(null, xs), Math.min.apply(null, ys), Math.max.apply(null, xs), Math.max.apply(null, ys)];
  }
  // The draft, as a Mark, for the pointer at a point: a diagonal's side is a rectangle with no width yet.
  function draftTo(point) {
    if (drawing.tool !== "diagonal") return { box: boxOf(drawing.start, point) };
    var rect = $("lightbox-img").getBoundingClientRect();
    var corners = diagonalCorners(drawing.start, drawing.end || point, point, rect.width, rect.height);
    return { box: boxRound(corners), corners: corners };
  }
  // What a pen's click at a point does: "add" a corner, or, back at its "first" corner or again at its
  // "last", finish the shape, once it has three. A finger is given more room.
  function penClick(point, touch) {
    var corners = drawing.corners, n = corners.length;
    var near = function (p, pixels) { return away([p.x, p.y], point) <= pixels * (touch ? 2 : 1); };
    return n && near(corners[0], 12) ? "first" : n && near(corners[n - 1], 5) ? "last" : "add";
  }
  // The pen's shape so far, with a side out to the pointer when it's over the picture.
  function penDraft(point, touch) {
    var click = point ? penClick(point, touch) : "";
    var path = click === "add" ? drawing.corners.concat([corner(point)]) : click === "first" ? drawing.corners.concat([drawing.corners[0]]) : drawing.corners;
    drawing.crosses = click === "add" && sidesCross(path, false);
    var bad = drawing.crosses || (click === "first" && drawing.corners.length >= 3 && sidesCross(drawing.corners, true));
    var node = el("div", { class: "mark-box shaped draft" + (bad ? " bad" : "") }, [outline("polyline", path)]);
    drawing.corners.forEach(function (p, i) {
      var dot = el("i", i === 0 && drawing.corners.length >= 3 ? { class: "closes" } : null);
      placeAt(dot, p);
      node.appendChild(dot);
    });
    showDrawHint();
    return node;
  }
  function showDraft(point, touch) {
    var node = drawing.corners ? penDraft(point, touch) : markBox(draftTo(point), "", "draft");
    $("lightbox-draft").textContent = "";
    $("lightbox-draft").appendChild(node);
    $("lightbox-draft").hidden = false;
  }
  // The pixels between two points of the frame as shown, and those as a share of its width.
  function away(a, b) {
    var rect = $("lightbox-img").getBoundingClientRect();
    var x = (b[0] - a[0]) * rect.width, y = (b[1] - a[1]) * rect.height;
    return Math.sqrt(x * x + y * y);
  }
  function apart(a, b) { return away(a, b) / $("lightbox-img").getBoundingClientRect().width; }
  // Another tool drops what is being drawn; the same one again changes nothing.
  function setTool(next) {
    if (next === tool) return;
    tool = next;
    ["straight", "diagonal", "pen"].forEach(function (name) { $("tool-" + name).setAttribute("aria-pressed", String(name === tool)); });
    cancelDraw();
  }
  ["straight", "diagonal", "pen"].forEach(function (name) { $("tool-" + name).addEventListener("click", function () { setTool(name); }); });
  function addMark(box, corners) {
    var n = viewing.shot;
    change(n, { marks: feedback.shots[n].marks.concat([{ box: box, corners: corners, note: "", version: viewing.version }]) });
    var notes = $("lightbox-list").querySelectorAll("textarea");
    if (notes.length) notes[notes.length - 1].focus();
  }
  function finishPen() {
    var corners = drawing.corners;
    if (!goodCorners(corners)) return;
    cancelDraw();
    addMark(boxRound(corners), corners);
  }
  function undoCorner() {
    drawing.corners.pop();
    if (drawing.corners.length) showDraft(null); else cancelDraw();
  }
  $("pen-finish").addEventListener("click", finishPen);
  $("pen-undo").addEventListener("click", function () { undoCorner(); $("lightbox-stage").focus({ preventScroll: true }); });
  $("pen-drop").addEventListener("click", cancelDraw);
  // A Mark starts on the picture. A diagonal's width, or the pen's next corner, can be set from
  // anywhere round it too, so overshooting the picture's edge isn't lost, and that press doesn't
  // close the viewer.
  var CONTROLS = ".lb-side, .tools, .close";
  var goingOn = false;
  // Between a diagonal's two steps, or a pen's corners.
  var started = function () { return !!(drawing && (drawing.end || (drawing.corners && drawing.corners.length))); };
  $("lightbox").addEventListener("pointerdown", function (event) {
    goingOn = false;
    if (!writable || !viewing || event.button !== 0) return;
    if (started() ? event.target.closest(CONTROLS) : !$("lightbox-stage").contains(event.target)) return;
    event.preventDefault();
    goingOn = started();
    if (goingOn) drawing.pointer = event.pointerId;
    else drawing = { tool: tool, start: framePoint(event), end: null, corners: tool === "pen" ? [] : null, pointer: event.pointerId };
    // Out of a note or off a button, so the keys are the picture's.
    $("lightbox-stage").focus({ preventScroll: true });
    $("lightbox-stage").setPointerCapture(event.pointerId);
    showDraft(framePoint(event), event.pointerType === "touch");
  });
  $("lightbox").addEventListener("pointermove", function (event) {
    // Between steps no button is down, and the draft follows the pointer; the pen's not over the controls.
    if (!drawing || (drawing.pointer !== null && event.pointerId !== drawing.pointer)) return;
    var off = drawing.corners && drawing.pointer === null && event.target.closest(CONTROLS);
    showDraft(off ? null : framePoint(event), event.pointerType === "touch");
  });
  $("lightbox").addEventListener("pointerup", function (event) {
    if (!drawing || event.pointerId !== drawing.pointer) return;
    var point = framePoint(event);
    if (drawing.corners) {
      var touch = event.pointerType === "touch", click = penClick(point, touch);
      drawing.pointer = null;
      if (click !== "add" && goodCorners(drawing.corners)) { finishPen(); return; }
      var next = drawing.corners.concat([corner(point)]);
      if (click === "add" && !sidesCross(next, false)) { drawing.corners = next; showDraft(null); } else showDraft(point, touch);
      return;
    }
    if (drawing.tool === "diagonal" && !drawing.end) {
      if (apart(drawing.start, point) < 0.01) { cancelDraw(); return; }
      drawing.end = point;
      drawing.pointer = null;
      showDrawHint();
      return;
    }
    var drawn = draftTo(point);
    if (drawn.corners) {
      var c = drawn.corners;
      // No width yet, as after a double click: the side stays, waiting for it.
      if (apart([c[1].x, c[1].y], [c[2].x, c[2].y]) < 0.01) { drawing.pointer = null; return; }
    }
    var box = drawn.box.map(function (value) { return Math.round(value * 10000) / 10000; });
    cancelDraw();
    if (!drawn.corners && (box[2] - box[0] < 0.01 || box[3] - box[1] < 0.01)) return;
    addMark(box, drawn.corners || null);
  });
  // A press the browser takes over, to scroll say, leaves what was already drawn.
  $("lightbox").addEventListener("pointercancel", function (event) {
    if (!drawing || event.pointerId !== drawing.pointer) return;
    if (started()) drawing.pointer = null; else cancelDraw();
  });
  $("lightbox-close").addEventListener("click", closeLightbox);
  $("lightbox").addEventListener("click", function (event) { if (event.target === $("lightbox") && !goingOn) closeLightbox(); });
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
    var nodes = document.querySelectorAll(".pick input, .tag, .shot textarea, .mark-list textarea, .mark-list button, .tools button, #overall-note, #done");
    Array.prototype.forEach.call(nodes, function (node) { node.disabled = !yes; });
    $("lightbox-stage").classList.toggle("drawable", yes);
    if (viewing) showMarks(viewing.shot);
  }
  var hooks = { saveState: function (text) { $("save-state").textContent = text; }, setWritable: setWritable, writable: function () { return writable; } };
  var saver = createSaver(hooks);
  var round = createRound(saver, hooks, data.previous);
  // A Mark's corners and version are left out when it has none, since the db takes no undefined.
  function shotBody(f) {
    return { verdict: f.verdict, tags: f.tags.slice(), note: f.note, marks: f.marks.map(function (mark) {
      var body = { box: mark.box.slice(), note: mark.note };
      if (mark.corners) body.corners = mark.corners.map(function (p) { return { x: p.x, y: p.y }; });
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
