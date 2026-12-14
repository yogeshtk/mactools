"use strict";

/* ===========================================================================
 * MenuCal UI: one view with the calendar on top and city clocks below.
 * Picking a date moves the clocks to that day; shifting the clocks past
 * midnight moves the calendar selection. Talks to Rust via Tauri commands
 * and falls back to localStorage when opened in a plain browser.
 * ======================================================================== */

const TAURI = window.__TAURI__;
const DEFAULT_SHORTCUT = "Control+L";
const invoke = TAURI ? TAURI.core.invoke : mockInvoke;

async function mockInvoke(cmd, args) {
  const key = "menucal-settings";
  const defaults = {
    shortcut: DEFAULT_SHORTCUT, use24h: true, showWeekNumbers: true, weekStartsMonday: false,
    launchAtLogin: true, calendarView: "month",
    cities: [
      { name: "London", tz: "Europe/London" },
      { name: "New York", tz: "America/New_York" },
      { name: "Tokyo", tz: "Asia/Tokyo" },
    ],
  };
  let stored = {};
  try { stored = JSON.parse(localStorage.getItem(key) || "{}"); } catch { /* storage unavailable */ }
  switch (cmd) {
    case "get_settings": return { ...defaults, ...stored };
    case "save_settings":
      try { localStorage.setItem(key, JSON.stringify(args.settings)); } catch { /* ignore */ }
      return args.settings;
    default: return null;
  }
}

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const state = {
  settings: null,
  view: "month",
  cursor: startOfDay(new Date()),
  pinned: null, // ms timestamp the clocks show, or null for live "now"
  hiddenAt: null,
  todayKey: "",
};

/* -------------------------------------------------------------- dates --- */

function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
function addMonths(d, n) {
  const t = new Date(d.getFullYear(), d.getMonth() + n, 1);
  t.setDate(Math.min(d.getDate(), new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate()));
  return t;
}
function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
function dateKey(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
function fromKey(k) { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); }
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
}
function dayOfYear(d) { return Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(d.getFullYear(), 0, 1)) / 86400000) + 1; }
function weekStart(d) { return addDays(d, -((d.getDay() - (state.settings.weekStartsMonday ? 1 : 0) + 7) % 7)); }
function rowWeek(rowStart) { return isoWeek(addDays(rowStart, state.settings.weekStartsMonday ? 0 : 1)); }

const fmt = (o) => new Intl.DateTimeFormat(undefined, o);
const F = {
  monthYear: fmt({ month: "long", year: "numeric" }),
  monthShort: fmt({ month: "short" }),
  wdShort: fmt({ weekday: "short" }),
  wdLong: fmt({ weekday: "long" }),
  full: fmt({ weekday: "long", day: "numeric", month: "long", year: "numeric" }),
  dayMonth: fmt({ month: "short", day: "numeric" }),
  short: fmt({ weekday: "short", month: "short", day: "numeric" }),
};

/* ----------------------------------------------------------- calendar --- */

const calBody = $("#cal-body");
const viewport = $("#cal-viewport");

function renderCalendar(direction = 0) {
  const s = state.settings, c = state.cursor, today = startOfDay(new Date());
  let title = "", html = "";
  document.querySelectorAll("#views button").forEach((b) => b.classList.toggle("active", b.dataset.view === state.view));

  if (state.view === "month") {
    title = esc(F.monthYear.format(c));
    const start = weekStart(new Date(c.getFullYear(), c.getMonth(), 1));
    html = `<div class="month${s.showWeekNumbers ? " wk" : ""}">`;
    if (s.showWeekNumbers) html += `<div></div>`;
    for (let i = 0; i < 7; i++) html += `<div class="dow">${esc(F.wdShort.format(addDays(start, i)).slice(0, 2))}</div>`;
    for (let r = 0; r < 6; r++) {
      const rs = addDays(start, r * 7);
      if (s.showWeekNumbers) html += `<div class="wkn" title="Week ${rowWeek(rs)}">${rowWeek(rs)}</div>`;
      for (let i = 0; i < 7; i++) {
        const d = addDays(rs, i);
        const cls = ["day"];
        if (d.getMonth() !== c.getMonth()) cls.push("other");
        if (sameDay(d, today)) cls.push("today");
        if (sameDay(d, c)) cls.push("sel");
        html += `<button class="${cls.join(" ")}" data-date="${dateKey(d)}" title="${esc(F.full.format(d))}"><span>${d.getDate()}</span></button>`;
      }
    }
    html += `</div>`;
  } else if (state.view === "week") {
    const start = weekStart(c), end = addDays(start, 6);
    const range = start.getMonth() === end.getMonth()
      ? `${F.monthShort.format(start)} ${start.getDate()}–${end.getDate()}`
      : `${F.dayMonth.format(start)} – ${F.dayMonth.format(end)}`;
    title = `${esc(range)} <span class="wk">· W${rowWeek(start)}</span>`;
    html = `<div class="week">`;
    for (let i = 0; i < 7; i++) {
      const d = addDays(start, i);
      const cls = ["wrow"];
      if (sameDay(d, today)) cls.push("today");
      if (sameDay(d, c)) cls.push("sel");
      html += `<button class="${cls.join(" ")}" data-date="${dateKey(d)}"><span class="n">${d.getDate()}</span><span class="d">${esc(F.wdLong.format(d))}</span><span class="m">${esc(F.monthShort.format(d))}</span></button>`;
    }
    html += `</div>`;
  } else {
    title = esc(F.monthYear.format(c));
    const diff = Math.round((c - today) / 86400000);
    const rel = diff === 0 ? "Today" : diff === 1 ? "Tomorrow" : diff === -1 ? "Yesterday" : diff > 0 ? `In ${diff} days` : `${-diff} days ago`;
    html = `<div class="dayv">
      <div class="wd">${esc(F.wdLong.format(c))}</div>
      <div class="num">${c.getDate()}</div>
      <div class="facts">${rel} · Week ${isoWeek(c)} · Day ${dayOfYear(c)}</div>
    </div>`;
  }

  $("#cal-title").innerHTML = title;
  calBody.innerHTML = html;
  calBody.classList.remove("slide-next", "slide-prev");
  if (direction) { void calBody.offsetWidth; calBody.classList.add(direction > 0 ? "slide-next" : "slide-prev"); }
}

function step(dir) {
  const c = state.cursor;
  state.cursor = state.view === "month" ? addMonths(c, dir) : state.view === "week" ? addDays(c, 7 * dir) : addDays(c, dir);
  renderCalendar(dir);
}

function setView(view) {
  if (state.view === view) return;
  state.view = view;
  renderCalendar();
  saveSettings({ calendarView: view });
}

/** Select a date and show the clocks on that day at the current time of day. */
function selectDate(d, direction = 0) {
  state.cursor = d;
  const now = new Date();
  state.pinned = sameDay(d, now) ? null
    : new Date(d.getFullYear(), d.getMonth(), d.getDate(), now.getHours(), now.getMinutes()).getTime();
  renderCalendar(direction);
  updateClocks();
}

function goToday() {
  const t = startOfDay(new Date());
  selectDate(t, Math.sign(t - state.cursor));
}

calBody.addEventListener("click", (e) => {
  const b = e.target.closest("[data-date]");
  if (!b) return;
  const d = fromKey(b.dataset.date);
  const monthChange = state.view === "month" && (d.getMonth() !== state.cursor.getMonth() || d.getFullYear() !== state.cursor.getFullYear());
  selectDate(d, monthChange ? Math.sign(d - state.cursor) : 0);
});
calBody.addEventListener("dblclick", (e) => {
  const b = e.target.closest("[data-date]");
  if (b && state.view !== "day") setView("day");
});

$("#cal-prev").addEventListener("click", () => step(-1));
$("#cal-next").addEventListener("click", () => step(1));
$("#cal-title").addEventListener("click", goToday);
document.querySelectorAll("#views button").forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));

/* Two-finger trackpad swipes arrive as horizontal wheel events; one gesture,
 * momentum included, moves exactly one step. */
let wheelAcc = 0, wheelLocked = false, wheelTimer = null;
viewport.addEventListener("wheel", (e) => {
  if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
  e.preventDefault();
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => { wheelAcc = 0; wheelLocked = false; }, 200);
  if (wheelLocked) return;
  wheelAcc += e.deltaX;
  if (Math.abs(wheelAcc) > 40) { step(wheelAcc > 0 ? 1 : -1); wheelLocked = true; wheelAcc = 0; }
}, { passive: false });

/* Mouse or touch drag on the calendar swipes too. */
let calDrag = null, suppressClick = false;
viewport.addEventListener("pointerdown", (e) => { if (e.button === 0) calDrag = { x: e.clientX, y: e.clientY, moved: false }; });
window.addEventListener("pointermove", (e) => {
  if (!calDrag) return;
  const dx = e.clientX - calDrag.x;
  if (!calDrag.moved && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(e.clientY - calDrag.y)) calDrag.moved = true;
  if (calDrag.moved) calBody.style.transform = `translateX(${dx * 0.4}px)`;
});
window.addEventListener("pointerup", (e) => {
  if (!calDrag) return;
  const dx = e.clientX - calDrag.x;
  calBody.style.transform = "";
  if (calDrag.moved) {
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 0);
    if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1);
  }
  calDrag = null;
});
viewport.addEventListener("click", (e) => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); } }, true);

/* ------------------------------------------------------- time zones --- */

const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const pf = new Map();
function wall(tz, ms) {
  if (!pf.has(tz)) pf.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }));
  const p = {};
  for (const { type, value } of pf.get(tz).formatToParts(new Date(ms))) p[type] = value;
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute };
}
function tzOffset(tz, ms) {
  const w = wall(tz, ms);
  return Math.round((Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) - Math.floor(ms / 60000) * 60000) / 60000);
}
function wallToInstant(tz, y, mo, d, h, mi) {
  const utc = Date.UTC(y, mo - 1, d, h, mi);
  return utc - tzOffset(tz, utc - tzOffset(tz, utc) * 60000) * 60000;
}
function isValidTz(tz) { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } }
function dur(min, signed = true) {
  const a = Math.abs(min), h = Math.floor(a / 60), m = a % 60;
  const body = h && m ? `${h}h${m}m` : h ? `${h}h` : `${m}m`;
  return signed ? (min < 0 ? "−" : "+") + body : body;
}
function tzName(tz) {
  const known = (window.CITIES || []).find((c) => c.tz === tz && tz.endsWith(c.name.replace(/ /g, "_")));
  return known ? known.name : tz.split("/").pop().replace(/_/g, " ");
}
function timeParts(tz, ms) {
  const h12 = !state.settings.use24h;
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: h12 ? "numeric" : "2-digit", minute: "2-digit", hourCycle: h12 ? "h12" : "h23" });
  let time = "", period = "";
  for (const { type, value } of f.formatToParts(new Date(ms))) {
    if (type === "dayPeriod") period = value;
    else if (type === "hour" || type === "minute" || (type === "literal" && value.trim() === ":")) time += value;
  }
  return { time, period };
}
const round15 = (ms) => Math.round(ms / 900000) * 900000;

/* ------------------------------------------------------------ cities --- */

const cityList = $("#city-list");
const scrub = $("#scrub");
let scrubbing = false, editingIndex = null;

function allCities() { return [{ name: tzName(localTz), tz: localTz, local: true }, ...state.settings.cities]; }
function shown() { return state.pinned ?? Date.now(); }

function renderCityList() {
  cityList.innerHTML = allCities().map((c, i) => `
    <li class="city" data-index="${i}">
      <div class="l"><span class="nm">${esc(c.name)}</span><span class="mt"></span></div>
      ${c.local ? "" : `<button class="x" data-remove="${i}" title="Remove" aria-label="Remove ${esc(c.name)}">×</button>`}
      <button class="tm" title="Click to type a time"></button>
    </li>`).join("");
  editingIndex = null;
  updateClocks();
}

function updateClocks() {
  const ms = shown(), now = Date.now(), cities = allCities();
  const lw = wall(localTz, ms), lo = tzOffset(localTz, ms);

  cityList.querySelectorAll(".city").forEach((li) => {
    const i = +li.dataset.index, c = cities[i];
    if (!c) return;
    const w = wall(c.tz, ms);
    const dd = Math.round((Date.UTC(w.y, w.mo - 1, w.d) - Date.UTC(lw.y, lw.mo - 1, lw.d)) / 86400000);
    const day = F.wdShort.format(new Date(w.y, w.mo - 1, w.d)) + " " + w.d;
    const diff = tzOffset(c.tz, ms) - lo;
    const rel = dd === 0 ? "" : dd > 0 ? " · next day" : " · prev day";
    li.querySelector(".mt").textContent = c.local ? `Local · ${day}` : `${diff === 0 ? "±0" : dur(diff)} · ${day}${rel}`;
    if (editingIndex !== i) {
      const { time, period } = timeParts(c.tz, ms);
      li.querySelector(".tm").innerHTML = esc(time) + (period ? `<small>${esc(period)}</small>` : "");
    }
  });

  const on = state.pinned !== null;
  const label = $("#scrub-label");
  if (!on) label.textContent = "now";
  else {
    const m = Math.round((state.pinned - now) / 60000);
    const sameDate = sameDay(new Date(state.pinned), new Date(now));
    label.textContent = sameDate ? (Math.abs(m) < 1 ? "now" : dur(m)) : F.short.format(new Date(state.pinned));
  }
  label.classList.toggle("on", on);
  scrub.classList.toggle("on", on);
  cityList.classList.toggle("on", on);
  if (!scrubbing) {
    const v = on ? Math.round((state.pinned - now) / 900000) * 15 : 0;
    scrub.value = String(Math.max(-1440, Math.min(1440, v)));
  }
}

/** Show the clocks at an instant (null = now) and keep the calendar in step. */
function setPinned(ms) {
  state.pinned = ms;
  const d = startOfDay(new Date(shown()));
  if (!sameDay(d, state.cursor)) {
    const dir = state.view === "month" && d.getMonth() !== state.cursor.getMonth() ? Math.sign(d - state.cursor) : 0;
    state.cursor = d;
    renderCalendar(dir);
  }
  updateClocks();
}

scrub.addEventListener("pointerdown", () => (scrubbing = true));
window.addEventListener("pointerup", () => (scrubbing = false));
scrub.addEventListener("input", () => {
  const v = +scrub.value;
  setPinned(v === 0 ? null : round15(Date.now()) + v * 60000);
});
$("#scrub-label").addEventListener("click", () => setPinned(null));

/* Drag sideways across the city list to shift time: full width = 12 hours. */
let listDrag = null;
cityList.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || e.target.closest("button, input")) return;
  listDrag = { x: e.clientX, start: shown(), w: cityList.clientWidth, moved: false, id: e.pointerId };
});
cityList.addEventListener("pointermove", (e) => {
  if (!listDrag) return;
  const dx = e.clientX - listDrag.x;
  if (!listDrag.moved && Math.abs(dx) > 6) {
    listDrag.moved = true;
    cityList.setPointerCapture(listDrag.id);
    cityList.classList.add("dragging");
  }
  if (listDrag.moved) setPinned(round15(listDrag.start + (dx / listDrag.w) * 12 * 3600000));
});
const endListDrag = () => { listDrag = null; cityList.classList.remove("dragging"); };
cityList.addEventListener("pointerup", endListDrag);
cityList.addEventListener("pointercancel", endListDrag);

/* Click a time to type one, e.g. 14:30, 2:30pm or 9. */
function parseTime(text) {
  const m = text.trim().toLowerCase().match(/^(\d{1,2})(?:[:.h]?(\d{2}))?\s*(am|pm|a|p)?$/);
  if (!m) return null;
  let h = +m[1];
  const mi = m[2] ? +m[2] : 0;
  if (m[3]) { if (h < 1 || h > 12) return null; h = (h % 12) + (m[3].startsWith("p") ? 12 : 0); }
  return h > 23 || mi > 59 ? null : { h, mi };
}

cityList.addEventListener("click", (e) => {
  const rm = e.target.closest("[data-remove]");
  if (rm) { removeCity(+rm.dataset.remove - 1); return; }
  const btn = e.target.closest("button.tm");
  if (!btn) return;
  const i = +btn.closest(".city").dataset.index, c = allCities()[i];
  const { time, period } = timeParts(c.tz, shown());
  editingIndex = i;
  btn.outerHTML = `<input class="tm-in" type="text" value="${esc(time + (period ? " " + period : ""))}" aria-label="Time in ${esc(c.name)}" />`;
  const input = cityList.querySelector(`.city[data-index="${i}"] input`);
  input.focus();
  input.select();
  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    editingIndex = null;
    const t = commit && parseTime(input.value);
    input.outerHTML = `<button class="tm" title="Click to type a time"></button>`;
    if (t) { const w = wall(c.tz, shown()); setPinned(wallToInstant(c.tz, w.y, w.mo, w.d, t.h, t.mi)); }
    else updateClocks();
  };
  input.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (ev.key === "Enter") finish(true);
    else if (ev.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
});

/* Right-click a city: move or remove it. */
const ctx = $("#ctx-menu");
const hideCtx = () => ctx.classList.add("hidden");
cityList.addEventListener("contextmenu", (e) => {
  const li = e.target.closest(".city");
  if (!li) return;
  e.preventDefault();
  const i = +li.dataset.index, n = state.settings.cities.length;
  ctx.innerHTML = i === 0
    ? `<button disabled>Local time</button>`
    : `<button data-act="up" ${i <= 1 ? "disabled" : ""}>Move up</button>
       <button data-act="down" ${i >= n ? "disabled" : ""}>Move down</button>
       <button data-act="remove">Remove</button>`;
  ctx.dataset.index = i;
  ctx.classList.remove("hidden");
  const p = $("#panel").getBoundingClientRect();
  ctx.style.left = `${Math.min(e.clientX - p.left, p.width - ctx.offsetWidth - 6)}px`;
  ctx.style.top = `${Math.min(e.clientY - p.top, p.height - ctx.offsetHeight - 6)}px`;
});
ctx.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-act]");
  if (!b) return;
  const idx = +ctx.dataset.index - 1;
  hideCtx();
  if (b.dataset.act === "remove") { removeCity(idx); return; }
  const cities = [...state.settings.cities], j = b.dataset.act === "up" ? idx - 1 : idx + 1;
  [cities[idx], cities[j]] = [cities[j], cities[idx]];
  saveSettings({ cities }).then(renderCityList);
});
document.addEventListener("pointerdown", (e) => { if (!ctx.contains(e.target)) hideCtx(); });

function removeCity(idx) {
  saveSettings({ cities: state.settings.cities.filter((_, k) => k !== idx) }).then(renderCityList);
}

/* ---------------------------------------------------------- add city --- */

const addOverlay = $("#add-overlay"), search = $("#city-search"), results = $("#search-results");
let found = [], active = 0, pool = null;
const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function candidates() {
  if (pool) return pool;
  const list = (window.CITIES || []).map((c) => ({ ...c }));
  const named = new Set(list.map((c) => norm(c.name)));
  const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  for (const tz of zones) {
    const name = tz.split("/").pop().replace(/_/g, " ");
    if (tz.includes("/") && !named.has(norm(name))) list.push({ name, country: tz.split("/")[0], tz });
  }
  return (pool = list.sort((a, b) => a.name.localeCompare(b.name)));
}
function utc(tz) {
  const o = tzOffset(tz, Date.now()), a = Math.abs(o);
  return o === 0 ? "UTC" : `UTC${o < 0 ? "−" : "+"}${Math.floor(a / 60)}${a % 60 ? ":" + String(a % 60).padStart(2, "0") : ""}`;
}
function renderResults() {
  const q = norm(search.value.trim());
  const have = new Set(state.settings.cities.map((c) => c.name + "|" + c.tz));
  found = candidates()
    .filter((c) => !have.has(c.name + "|" + c.tz) && isValidTz(c.tz))
    .filter((c) => !q || norm(c.name).includes(q) || norm(c.country).includes(q) || norm(c.tz).includes(q))
    .sort((a, b) => (q ? norm(b.name).startsWith(q) - norm(a.name).startsWith(q) : 0))
    .slice(0, 60);
  active = 0;
  results.innerHTML = found.length
    ? found.map((c, i) => `<li data-i="${i}" class="${i ? "" : "active"}"><span>${esc(c.name)} <small>${esc(c.country)}</small></span><small>${esc(utc(c.tz))}</small></li>`).join("")
    : `<li class="empty">No match</li>`;
}
function openAdd() { addOverlay.classList.remove("hidden"); search.value = ""; renderResults(); search.focus(); }
function closeAdd() { addOverlay.classList.add("hidden"); }
function addCity(c) { closeAdd(); saveSettings({ cities: [...state.settings.cities, { name: c.name, tz: c.tz }] }).then(renderCityList); }

$("#add-city").addEventListener("click", openAdd);
$("#add-cancel").addEventListener("click", closeAdd);
search.addEventListener("input", renderResults);
search.addEventListener("keydown", (e) => {
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && found.length) {
    e.preventDefault();
    active = (active + (e.key === "ArrowDown" ? 1 : -1) + found.length) % found.length;
    results.querySelectorAll("li").forEach((li, i) => li.classList.toggle("active", i === active));
    results.children[active]?.scrollIntoView({ block: "nearest" });
  } else if (e.key === "Enter" && found[active]) addCity(found[active]);
});
results.addEventListener("click", (e) => { const li = e.target.closest("li[data-i]"); if (li) addCity(found[+li.dataset.i]); });

/* ---------------------------------------------------------- settings --- */

const settingsOverlay = $("#settings-overlay"), keyBtn = $("#shortcut-btn");
let recording = false;
const MOD_ORDER = ["Control", "Alt", "Shift", "Command"];
const MOD_SYM = { Control: "⌃", Alt: "⌥", Shift: "⇧", Command: "⌘" };
const KEY_SYM = {
  Space: "Space", Enter: "↩", Tab: "⇥", Backspace: "⌫", Delete: "⌦", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→",
  Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Backslash: "\\",
  Backquote: "`", Minus: "-", Equal: "=", Home: "↖", End: "↘", PageUp: "⇞", PageDown: "⇟",
};
const MOD_ALIAS = { ctrl: "Control", control: "Control", alt: "Alt", option: "Alt", shift: "Shift", cmd: "Command", command: "Command", super: "Command", meta: "Command" };

function showShortcut(accel) {
  const parts = accel.split("+"), key = parts.pop();
  const mods = parts.map((p) => MOD_ALIAS[p.toLowerCase()] || p).sort((a, b) => MOD_ORDER.indexOf(a) - MOD_ORDER.indexOf(b));
  return mods.map((m) => MOD_SYM[m] || m).join("") + (KEY_SYM[key] || key.replace(/^Key|^Digit/, ""));
}
function keyFromCode(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return KEY_SYM[code] ? code : null;
}
function showErr(el, msg) { el.textContent = msg || ""; el.classList.toggle("hidden", !msg); }

function renderSettings() {
  const s = state.settings;
  keyBtn.textContent = showShortcut(s.shortcut);
  keyBtn.classList.remove("rec");
  $("#shortcut-reset").classList.toggle("hidden", s.shortcut === DEFAULT_SHORTCUT);
  document.querySelectorAll("[data-setting]").forEach((el) => (el.checked = !!s[el.dataset.setting]));
}
function startRecording() {
  if (recording) return;
  recording = true;
  showErr($("#shortcut-error"), "");
  keyBtn.classList.add("rec");
  keyBtn.textContent = "…";
  $("#shortcut-help").textContent = "Press keys · Esc cancels";
  invoke("pause_shortcut");
}
function stopRecording() {
  if (!recording) return;
  recording = false;
  $("#shortcut-help").textContent = "Click to record a new one";
  invoke("resume_shortcut");
  renderSettings();
}
async function applyShortcut(accel) {
  try {
    await invoke("validate_shortcut", { shortcut: accel });
    await saveSettings({ shortcut: accel }, $("#shortcut-error"));
  } catch (err) { showErr($("#shortcut-error"), String(err)); }
}

document.addEventListener("keydown", async (e) => {
  if (!recording) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const mods = [];
  if (e.ctrlKey) mods.push("Control");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (e.metaKey) mods.push("Command");
  if (e.key === "Escape" && !mods.length) { stopRecording(); return; }
  if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) { keyBtn.textContent = mods.map((m) => MOD_SYM[m]).join("") + "…"; return; }
  const key = keyFromCode(e.code);
  if (!key) { showErr($("#shortcut-error"), `"${e.key}" can't be used`); return; }
  if (!mods.length && !/^F\d+$/.test(key)) { showErr($("#shortcut-error"), "Add a modifier: ⌘ ⌃ ⌥ or ⇧"); return; }
  await applyShortcut([...mods, key].join("+"));
  stopRecording();
}, true);

keyBtn.addEventListener("click", startRecording);
$("#shortcut-reset").addEventListener("click", () => applyShortcut(DEFAULT_SHORTCUT));
document.querySelectorAll("[data-setting]").forEach((el) => el.addEventListener("change", async () => {
  if (!(await saveSettings({ [el.dataset.setting]: el.checked }, $("#settings-error")))) el.checked = !el.checked;
  renderCalendar();
  updateClocks();
}));

function openSettings() { hideCtx(); closeAdd(); showErr($("#shortcut-error"), ""); showErr($("#settings-error"), ""); renderSettings(); settingsOverlay.classList.remove("hidden"); }
function closeSettings() { stopRecording(); settingsOverlay.classList.add("hidden"); }
$("#settings-btn").addEventListener("click", openSettings);
$("#settings-back").addEventListener("click", closeSettings);
$("#quit-btn").addEventListener("click", () => invoke("quit_app"));

async function saveSettings(patch, errEl = null) {
  try {
    state.settings = await invoke("save_settings", { settings: { ...state.settings, ...patch } });
    if (errEl) showErr(errEl, "");
    if (!settingsOverlay.classList.contains("hidden") && !recording) renderSettings();
    return true;
  } catch (err) {
    if (errEl) showErr(errEl, String(err)); else console.error(err);
    return false;
  }
}

/* ---------------------------------------------------------- keyboard --- */

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!ctx.classList.contains("hidden")) hideCtx();
    else if (!addOverlay.classList.contains("hidden")) closeAdd();
    else if (!settingsOverlay.classList.contains("hidden")) closeSettings();
    else invoke("close_popover");
    return;
  }
  if (e.metaKey && e.key === ",") { e.preventDefault(); openSettings(); return; }
  if (e.metaKey && e.key === "q") { invoke("quit_app"); return; }
  if (e.target.matches("input[type=text], input[type=search]") || e.metaKey || e.ctrlKey || e.altKey) return;
  if (!addOverlay.classList.contains("hidden") || !settingsOverlay.classList.contains("hidden")) return;
  const k = e.key.toLowerCase();
  if (e.key === "ArrowLeft") step(-1);
  else if (e.key === "ArrowRight") step(1);
  else if (k === "t") goToday();
  else if (k === "n") setPinned(null);
  else if (k === "m") setView("month");
  else if (k === "w") setView("week");
  else if (k === "d") setView("day");
});

/* -------------------------------------------------------------- init --- */

window.addEventListener("blur", () => { state.hiddenAt = Date.now(); stopRecording(); hideCtx(); });

function onShown() {
  // After a while away, come back to today and the current time.
  if (state.hiddenAt && Date.now() - state.hiddenAt > 2 * 60 * 1000) {
    state.cursor = startOfDay(new Date());
    state.pinned = null;
    closeAdd();
  }
  renderCalendar();
  updateClocks();
}

async function init() {
  state.settings = await invoke("get_settings");
  state.settings.cities = (state.settings.cities || []).filter((c) => isValidTz(c.tz));
  state.view = ["month", "week", "day"].includes(state.settings.calendarView) ? state.settings.calendarView : "month";
  state.todayKey = dateKey(new Date());
  renderCalendar();
  renderCityList();
  setInterval(() => {
    const k = dateKey(new Date());
    if (k !== state.todayKey) {
      // Midnight passed: keep "today" selected if it was.
      if (state.pinned === null) state.cursor = startOfDay(new Date());
      state.todayKey = k;
      renderCalendar();
    }
    updateClocks();
  }, 1000);
  if (TAURI) TAURI.event.listen("popover-shown", onShown);
}

init();
