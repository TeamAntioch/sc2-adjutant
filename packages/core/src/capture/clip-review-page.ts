// The Clip Review page (#222): one round's clips, for the author to judge, published as a Claude
// artifact with the db and user capabilities, beside its clips/ folder (videos and posters are
// referenced as clips/<file>). The round's data is carried in the page as JSON (#review-data); the
// author's choices are kept in the artifact's db, one document per thing they set:
//
//   clips/<n>       { verdict, tags, note }   verdict: good or needs-work with one version, else a
//                                             version's label or "no-change"
//   review/overall  { note }
//   review/status   { done }
//
// Each card is a clip: its label and description, a looping video per version (its poster until
// played, preload metadata; muted unless it has sound, #224) or a gap saying why there is none, the
// verdict, tags and a note, and the last round's feedback on the clip of that label. When the round
// says which clips are expected to change, they come first and the rest are in a closed <details>
// below, which J and K pass over until it is opened. J and K move
// to the next and previous clip, and Space plays or pauses the clip's videos together, from the
// start, with the sound of the first video that has any, so two tracks never play over each
// other; paused, each has its own sound back. The helpers and the db's writing are
// review-page-kit.ts's, shared with the Still Review page.

import type { ClipPageData } from "./clip-review.js";
import { escapeHtml, REVIEW_BASE_STYLE, REVIEW_HEADER, REVIEW_OVERALL, reviewDataScript, reviewScript } from "./review-page-kit.js";

/** The page, with its data. */
export function clipReviewPage(data: ClipPageData): string {
  const title = `Clips ${data.set} ${data.round}`;
  return [
    `<!DOCTYPE html>`,
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="claude:search" content="${escapeHtml(SEARCH)}">`,
    `<meta name="claude:viewport-fit-sides" content="cover">`,
    `<style>${REVIEW_BASE_STYLE}${STYLE}</style>`,
    `<div id="app">`,
    REVIEW_HEADER,
    `<div class="bar" id="bar"><div class="wrap bar-row">`,
    `<span class="hint">${escapeHtml(hint(data))}</span>`,
    `<span class="save" id="save-state" role="status" aria-live="polite"></span>`,
    `</div></div>`,
    `<main class="wrap"><section class="summary" id="summary"></section><div id="clips"></div>${REVIEW_OVERALL}</main>`,
    `</div>`,
    reviewDataScript(data),
    `<script>${reviewScript(SCRIPT)}</script>`,
  ].join("\n");
}

/** The bar's line on the keys, and on sound: which videos have it, and which one Space plays it from. */
function hint(data: ClipPageData): string {
  const entries = data.clips.flatMap((clip) => clip.versions.filter((entry) => entry.video));
  const withSound = entries.filter((entry) => entry.audio).length;
  const keys = "J / K: next and previous clip · Space: play the clip's videos together";
  if (withSound === 0) return `${keys} · videos have no sound`;
  return `${keys}, with the sound of the first version that has it${withSound < entries.length ? " · videos without sound are muted" : ""}`;
}

/** What the page is, for the artifact's search: no data of the round's, which every viewer can read. */
const SEARCH =
  "A review page of short game video clips from a StarCraft II test map, one card per clip with a looping video, with the game's sound when it was filmed with it, for each version of the map. The reviewer gives each clip a verdict, tags and a note, then marks the round done. A video review sheet, like a dailies review.";

const STYLE = `
/* Layout: one column of cards, each a row of its versions' videos. */
.clip { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 16px; display: grid; gap: 12px; scroll-margin-top: 64px; }
.clip.current { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
.clip:focus { outline: none; }
.clip-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; }
.clip-head .num { font-family: var(--mono); color: var(--muted); font-variant-numeric: tabular-nums; }
.clip-head .secs { color: var(--muted); font-size: 0.85rem; }
.description { margin: 0; max-width: 80ch; }
.videos { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr)); }
figure { margin: 0; display: grid; gap: 4px; min-width: 0; }
figcaption { display: flex; gap: 8px; align-items: center; font-size: 0.85rem; color: var(--muted); }
figcaption b { color: var(--fg); font-family: var(--mono); font-weight: 600; }
.part { margin: 0 0 12px; }
.rest { margin-top: 24px; }
.rest > summary { cursor: pointer; font-size: 1.2rem; font-weight: 600; margin-bottom: 12px; }
.rest > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
video { width: 100%; height: auto; aspect-ratio: 16 / 9; display: block; border-radius: 4px; background: #000; }
`;

// Plain JavaScript, with no template literals of its own, so it sits in this one unescaped.
const SCRIPT = `
  var data = JSON.parse(document.getElementById("review-data").textContent);
  var NO_CHANGE = data.noChange;
  var TAG_NAMES = { "no-sound": "No sound", "wrong-sound": "Wrong sound", "marker-mismatch": "Marker mismatch", "hit-after-dodge": "Hit after dodge", "too-fast": "Too fast", "too-slow": "Too slow", "hard-to-read": "Hard to read" };
  var VERDICT_NAMES = { "good": "Good", "needs-work": "Needs work" };
  VERDICT_NAMES[NO_CHANGE] = "No change";
  // Why a version has no video of a clip, for its gap and the summary.
  var WHY = { missing: "the run's mark for it wasn't seen", failed: "its cut failed", absent: "not in this version's captures", skipped: "not filmed for this version, as it wasn't expected to change" };
  var verdictName = function (verdict) { return VERDICT_NAMES[verdict] || verdict; };
  var clipName = function (clip) { return "Clip " + clip.clip + " (" + clip.label + ")"; };
  var seconds = function (value) { return (Math.round(value * 10) / 10) + " s"; };

  // What the author has set, as the db holds it (or will, once written).
  var feedback = {};
  data.clips.forEach(function (clip) { feedback[clip.clip] = { verdict: "", tags: [], note: "" }; });
  var writable = false;
  var controls = {};

  // Header and summary.
  var facts = [["Map", data.map], ["Round", data.round], ["Clips", String(data.clips.length)]];
  if (data.previous) facts.push(["After", "round " + data.previous.round]);
  fillHeader("Clip Review · set " + data.set, data.title + ", round " + data.round, facts, data.versions.map(function (version) {
    return { label: version.label, note: version.note, hint: version.lighting ? "  lighting " + version.lighting : "" };
  }));
  var summary = $("summary");
  if (data.gaps.length) {
    summary.appendChild(el("p", { text: data.gaps.length + " video(s) are missing from the page:" }));
    summary.appendChild(el("ul", null, data.gaps.map(function (gap) {
      return el("li", { text: gap.version + ": " + clipName(gap) + ": " + WHY[gap.status] });
    })));
  }
  // Clips left out of a version's filming on purpose: said, so a change there isn't taken as ruled out.
  var skips = 0;
  data.versions.forEach(function (version, v) {
    var count = data.clips.filter(function (clip) { return clip.versions[v].status === "skipped"; }).length;
    if (!count) return;
    skips += count;
    summary.appendChild(el("p", { text: version.label + ": " + count + " clip(s) weren't filmed, as they weren't expected to change." }));
  });
  if (!data.gaps.length && !skips) summary.appendChild(el("p", { text: data.versions.length > 1 ? "Every version has a video of every clip." : "Every clip has its video." }));

  // The cards: those expected to change first, when the round says which, the rest closed below.
  var restCount = data.clips.filter(function (clip) { return clip.notExpected; }).length;
  var rest = null;
  if (restCount) {
    $("clips").appendChild(el("h2", { class: "part", text: "Expected to change (" + (data.clips.length - restCount) + ")" }));
    rest = el("details", { class: "rest" }, [el("summary", { text: "Not expected to change (" + restCount + ")" })]);
  }
  data.clips.forEach(function (clip) {
    var c = { videos: [], verdict: {}, tags: {}, note: null };
    controls[clip.clip] = c;
    var head = el("div", { class: "clip-head" }, [el("span", { class: "num", text: "Clip " + clip.clip }), el("h3", { text: clip.label }), el("span", { class: "secs", text: seconds(clip.seconds) })]);
    var videos = el("div", { class: "videos" });
    clip.versions.forEach(function (entry) {
      var caption = el("figcaption", null, [el("b", { text: entry.version })]);
      if (!entry.video) { videos.appendChild(el("figure", null, [el("div", { class: "gap", text: "No video: " + (WHY[entry.status] || "none was cut") }), caption])); return; }
      var props = { src: entry.video, loop: "", controls: "", playsinline: "", preload: clip.notExpected ? "none" : "metadata", "aria-label": clipName(clip) + ", " + entry.version };
      if (!entry.audio) props.muted = "";
      if (entry.poster) props.poster = entry.poster;
      var video = el("video", props);
      video.muted = !entry.audio;
      video.hasSound = !!entry.audio;
      c.videos.push(video);
      videos.appendChild(el("figure", null, [video, caption]));
    });
    var pick = el("fieldset", { class: "pick" }, [el("legend", { text: data.versions.length > 1 ? "Best" : "Verdict" })]);
    data.verdicts.forEach(function (value, i) {
      var id = "verdict-" + clip.clip + "-" + i;
      var input = el("input", { type: "radio", name: "verdict-" + clip.clip, id: id, value: value });
      input.addEventListener("change", function () { if (input.checked) change(clip.clip, { verdict: value }); });
      c.verdict[value] = input;
      pick.appendChild(el("label", { for: id }, [input, document.createTextNode(verdictName(value))]));
    });
    var tags = el("div", { class: "tags", role: "group", "aria-label": "Tags" });
    data.tags.forEach(function (tag) {
      var button = tagButton(TAG_NAMES[tag] || tag, function () {
        var now = feedback[clip.clip].tags.slice();
        var at = now.indexOf(tag);
        if (at >= 0) now.splice(at, 1); else now.push(tag);
        change(clip.clip, { tags: now });
      });
      c.tags[tag] = button;
      tags.appendChild(button);
    });
    var noteId = "note-" + clip.clip;
    var note = el("textarea", { id: noteId, rows: "2" });
    note.addEventListener("input", function () { change(clip.clip, { note: note.value }, true); });
    c.note = note;
    var parts = [head, el("p", { class: "description", text: clip.description }), videos, pick, tags, el("label", { class: "field", for: noteId, text: "Note" }), note];
    if (clip.previous) {
      var before = [];
      if (clip.previous.verdict) before.push(verdictName(clip.previous.verdict));
      if (clip.previous.tags.length) before.push(clip.previous.tags.map(function (t) { return TAG_NAMES[t] || t; }).join(", "));
      if (clip.previous.note) before.push(clip.previous.note);
      if (before.length) parts.push(el("p", { class: "prev", text: "Round " + (data.previous ? data.previous.round : "before") + ": " + before.join(" · ") }));
    }
    (clip.notExpected ? rest : $("clips")).appendChild(el("section", { class: "clip", id: "clip-" + clip.clip, tabindex: "-1", "aria-label": clipName(clip) }, parts));
  });
  if (rest) $("clips").appendChild(rest);

  // Keys: J and K move between cards, Space plays or pauses the current card's videos together.
  // A card in the closed part is passed over.
  var cards = function () { return Array.prototype.slice.call(document.querySelectorAll(".clip")).filter(function (card) { return !card.closest("details:not([open])"); }); };
  var current = null;
  function setCurrent(card) {
    if (current) current.classList.remove("current");
    current = card;
    card.classList.add("current");
    var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    card.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
    card.focus({ preventScroll: true });
  }
  // The card in view: the current one while it is on screen, else the first whose bottom is below the bar.
  function inView() {
    var top = $("bar").getBoundingClientRect().bottom;
    if (current) { var box = current.getBoundingClientRect(); if (box.bottom > top && box.top < window.innerHeight) return current; }
    return cards().filter(function (card) { return card.getBoundingClientRect().bottom > top + 8; })[0] || null;
  }
  function togglePlay(card) {
    var videos = controls[Number(card.id.slice(5))].videos;
    if (!videos.length) return;
    var playing = videos.some(function (video) { return !video.paused; });
    // Played together, only the first video with sound is heard.
    var heard = videos.filter(function (video) { return video.hasSound; })[0];
    videos.forEach(function (video) {
      // Paused, each video has its own sound back, for playing it alone.
      if (playing) { video.pause(); video.muted = !video.hasSound; }
      else {
        if (video.hasSound) video.muted = video !== heard;
        video.currentTime = 0;
        var started = video.play();
        if (started && started.catch) started.catch(function () {});
      }
    });
  }
  // J and K work from a verdict or a tag just picked, but not while typing; Space leaves a focused
  // control (a tag, a radio, a video's own controls) to do its own thing.
  var typing = function (target) { return target && (target.tagName === "TEXTAREA" || (target.tagName === "INPUT" && target.type !== "radio" && target.type !== "checkbox")); };
  var control = function (target) { return target && (target.tagName === "BUTTON" || target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "SUMMARY" || target.tagName === "VIDEO"); };
  document.addEventListener("keydown", function (event) {
    var target = event.target;
    if (typing(target) || event.metaKey || event.ctrlKey || event.altKey) return;
    var list = cards(), card = inView();
    if (!list.length) return;
    var at = card ? list.indexOf(card) : -1;
    var move = function (step) {
      event.preventDefault();
      // The first key, or one after scrolling away, picks the card in view; later ones move from it.
      if (card && current !== card) setCurrent(card);
      else setCurrent(list[Math.min(list.length - 1, Math.max(0, at + step))]);
    };
    if (event.key === "j" || event.key === "J") move(1);
    else if (event.key === "k" || event.key === "K") move(-1);
    else if (event.key === " " && card && !control(target)) { event.preventDefault(); if (current !== card) setCurrent(card); togglePlay(card); }
  });

  // Showing what the author has set.
  function showClip(n) {
    var f = feedback[n], c = controls[n];
    Object.keys(c.verdict).forEach(function (value) { c.verdict[value].checked = f.verdict === value; });
    Object.keys(c.tags).forEach(function (tag) { c.tags[tag].setAttribute("aria-pressed", String(f.tags.indexOf(tag) >= 0)); });
    if (document.activeElement !== c.note) c.note.value = f.note;
  }
  function setWritable(yes) {
    writable = yes;
    var nodes = document.querySelectorAll(".pick input, .tag, .clip textarea, #overall-note, #done");
    Array.prototype.forEach.call(nodes, function (node) { node.disabled = !yes; });
  }
  var hooks = { saveState: function (text) { $("save-state").textContent = text; }, setWritable: setWritable, writable: function () { return writable; } };
  var saver = createSaver(hooks);
  var round = createRound(saver, hooks, data.previous);
  var clipBody = function (f) { return { verdict: f.verdict, tags: f.tags.slice(), note: f.note }; };
  function change(n, patch, typing) {
    if (!writable) return;
    var f = feedback[n];
    Object.keys(patch).forEach(function (key) { f[key] = patch[key]; });
    showClip(n);
    saver.queue("clips/" + n, clipBody(f), typing);
  }

  data.clips.forEach(function (clip) { showClip(clip.clip); });

  // The db, when this view has one.
  connectDb(saver, hooks, function (db) {
    return [[db.collection("clips"), function (snap) {
      snap.docs.forEach(function (doc) {
        var n = Number(doc.id);
        if (!feedback[n] || !doc.exists || saver.pending("clips/" + doc.id)) return;
        var body = doc.data() || {};
        var next = { verdict: typeof body.verdict === "string" ? body.verdict : "", tags: Array.isArray(body.tags) ? body.tags.filter(function (t) { return typeof t === "string"; }) : [], note: typeof body.note === "string" ? body.note : "" };
        feedback[n] = next;
        saver.landed("clips/" + doc.id, clipBody(next));
        showClip(n);
      });
    }]].concat(round.listeners(db));
  });
`;
