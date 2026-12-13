"use strict";

/* ===========================================================================
 * MenuCal UI: calendar (month/week/day with swipe), world clock and settings.
 * Talks to the Rust side through Tauri commands; falls back to localStorage
 * when opened in a plain browser, which is handy for UI work.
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
  switch (cmd) {
    case "get_settings": return { ...defaults, ...JSON.parse(localStorage.getItem(key) || "{}") };
    case "save_settings": localStorage.setItem(key, JSON.stringify(args.settings)); return args.settings;
    default: return null;
  }
}

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const state = {
  settings: null,
  tab: "calendar",
  view: "month",
  cursor: startOfDay(new Date()),
  pinned: null,          // ms timestamp the world clock is showing, or null for "now"
  hiddenAt: null,
  todayKey: dateKey(new Date()),
};

/* -------------------------------------------------------------- dates --- */

function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
function addMonths(d, n) {
  const target = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(d.getDate(), last));
  return target;
}
function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
function dateKey(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
function fromKey(k) { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); }
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - yearStart) / 86400000 + 1) / 7);
}
function dayOfYear(d) { return Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(d.getFullYear(), 0, 1)) / 86400000) + 1; }
function daysInYear(y) { return new Date(y, 1, 29).getMonth() === 1 ? 366 : 365; }
function weekStart(d) {
  const ws = state.settings.weekStartsMonday ? 1 : 0;
  return addDays(d, -((d.getDay() - ws + 7) % 7));
}
const fmt = (opts) => new Intl.DateTimeFormat(undefined, opts);
const F = {
  monthYear: fmt({ month: "long", year: "numeric" }),
  monthShort: fmt({ month: "short" }),
  monthLong: fmt({ month: "long" }),
  weekdayShort: fmt({ weekday: "short" }),
  weekdayLong: fmt({ weekday: "long" }),
  full: fmt({ weekday: "long", day: "numeric", month: "long", year: "numeric" }),
  dayMonth: fmt({ month: "short", day: "numeric" }),
  dayTitle: fmt({ weekday: "short", day: "numeric", month: "short", year: "numeric" }),
};

/* ----------------------------------------------------------- calendar --- */

const calBody = $("#cal-body");
const viewport = $("#cal-viewport");

function renderCalendar(direction = 0) {
  const s = state.settings;
  const c = state.cursor;
  const today = startOfDay(new Date());
  let title = "", html = "";

  document.querySelectorAll("#views button").forEach((b) => b.classList.toggle("active", b.dataset.view === state.view));

  if (state.view === "month") {
    title = esc(F.monthYear.format(c));
    const first = new Date(c.getFullYear(), c.getMonth(), 1);
    const gridStart = weekStart(first);
    const wk = s.showWeekNumbers;
    html += `<div class="month${wk ? " with-wk" : ""}">`;
    if (wk) html += `<div class="dow" title="ISO week">Wk</div>`;
    for (let i = 0; i < 7; i++) html += `<div class="dow">${esc(F.weekdayShort.format(addDays(gridStart, i)).slice(0, 2))}</div>`;
    for (let r = 0; r < 6; r++) {
      const rowStart = addDays(gridStart, r * 7);
      // ISO weeks run Monday to Sunday; label each row by its Monday.
      if (wk) html += `<div class="wk">${isoWeek(addDays(rowStart, s.weekStartsMonday ? 0 : 1))}</div>`;
      for (let i = 0; i < 7; i++) {
        const d = addDays(rowStart, i);
        const cls = ["day"];
        if (d.getMonth() !== c.getMonth()) cls.push("other");
        if (d.getDay() === 0 || d.getDay() === 6) cls.push("weekend");
        if (sameDay(d, today)) cls.push("today");
        if (sameDay(d, c)) cls.push("selected");
        html += `<button class="${cls.join(" ")}" data-date="${dateKey(d)}" title="${esc(F.full.format(d))}"><span>${d.getDate()}</span></button>`;
      }
    }
    html += `</div>`;
  } else if (state.view === "week") {
    const start = weekStart(c);
    const end = addDays(start, 6);
    const sameMonth = start.getMonth() === end.getMonth();
    const range = sameMonth
      ? `${F.monthShort.format(start)} ${start.getDate()}–${end.getDate()}`
      : `${F.dayMonth.format(start)} – ${F.dayMonth.format(end)}`;
    title = `${esc(range)}, ${end.getFullYear()} <span class="sub">· Wk ${isoWeek(addDays(start, s.weekStartsMonday ? 0 : 1))}</span>`;
    html += `<div class="week">`;
    for (let i = 0; i < 7; i++) {
      const d = addDays(start, i);
      const cls = ["week-row"];
      if (sameDay(d, today)) cls.push("today");
      if (sameDay(d, c)) cls.push("selected");
      html += `<button class="${cls.join(" ")}" data-date="${dateKey(d)}">
        <span class="num">${d.getDate()}</span>
        <span class="name">${esc(F.weekdayLong.format(d))}<small>${esc(F.monthLong.format(d))} ${d.getDate()}</small></span>
        <span class="doy">Day ${dayOfYear(d)}</span>
      </button>`;
    }
    html += `</div>`;
  } else {
    title = esc(F.dayTitle.format(c));
    const diff = Math.round((c - today) / 86400000);
    const rel = diff === 0 ? "Today" : diff === 1 ? "Tomorrow" : diff === -1 ? "Yesterday"
      : diff > 0 ? `In ${diff} days` : `${-diff} days ago`;
    html += `<div class="dayview">
      <div class="big-card">
        <div class="mon">${esc(F.monthLong.format(c))} ${c.getFullYear()}</div>
        <div class="dnum">${c.getDate()}</div>
        <div class="dname">${esc(F.weekdayLong.format(c))}</div>
      </div>
      <div class="rel">${rel}</div>
      <div class="facts">
        <div class="fact"><b>${isoWeek(c)}</b><span>Week</span></div>
        <div class="fact"><b>${dayOfYear(c)}</b><span>of ${daysInYear(c.getFullYear())} days</span></div>
        <div class="fact"><b>Q${Math.floor(c.getMonth() / 3) + 1}</b><span>Quarter</span></div>
      </div>
    </div>`;
  }

  $("#cal-title").innerHTML = title;
  calBody.innerHTML = html;
  calBody.classList.remove("slide-next", "slide-prev");
  if (direction) {
    void calBody.offsetWidth; // restart the animation
    calBody.classList.add(direction > 0 ? "slide-next" : "slide-prev");
  }
}

function step(dir) {
  const c = state.cursor;
  state.cursor = state.view === "month" ? addMonths(c, dir) : state.view === "week" ? addDays(c, 7 * dir) : addDays(c, dir);
  renderCalendar(dir);
}

function goToday() {
  const today = startOfDay(new Date());
  const dir = Math.sign(today - state.cursor);
  state.cursor = today;
  renderCalendar(dir);
}

function setView(view) {
  if (state.view === view) return;
  state.view = view;
  renderCalendar();
  saveSettings({ calendarView: view }, { quiet: true });
}

calBody.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-date]");
  if (!btn) return;
  const d = fromKey(btn.dataset.date);
  if (state.view === "week") {
    state.cursor = d;
    state.view = "day";
    renderCalendar();
    saveSettings({ calendarView: "day" }, { quiet: true });
    return;
  }
  const dir = d.getMonth() !== state.cursor.getMonth() || d.getFullYear() !== state.cursor.getFullYear() ? Math.sign(d - state.cursor) : 0;
  state.cursor = d;
  renderCalendar(dir);
});
calBody.addEventListener("dblclick", (e) => {
  const btn = e.target.closest(".day[data-date]");
  if (!btn) return;
  state.cursor = fromKey(btn.dataset.date);
  setView("day");
});

$("#cal-prev").addEventListener("click", () => step(-1));
$("#cal-next").addEventListener("click", () => step(1));
$("#cal-today").addEventListener("click", goToday);
document.querySelectorAll("#views button").forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));

/* Swipe: two-finger trackpad swipes arrive as horizontal wheel events. One
 * gesture (including its momentum tail) moves exactly one step. */
let wheelAcc = 0, wheelLocked = false, wheelTimer = null;
viewport.addEventListener("wheel", (e) => {
  if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
  e.preventDefault();
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => { wheelAcc = 0; wheelLocked = false; }, 200);
  if (wheelLocked) return;
  wheelAcc += e.deltaX;
  if (Math.abs(wheelAcc) > 40) {
    step(wheelAcc > 0 ? 1 : -1);
    wheelLocked = true;
    wheelAcc = 0;
  }
}, { passive: false });

/* Mouse / touch drag also swipes. */
let drag = null, suppressClick = false;
viewport.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  drag = { x: e.clientX, y: e.clientY, moved: false };
});
window.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x;
  if (!drag.moved && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(e.clientY - drag.y)) drag.moved = true;
  if (drag.moved) calBody.style.transform = `translateX(${dx * 0.4}px)`;
});
window.addEventListener("pointerup", (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x;
  calBody.style.transform = "";
  if (drag.moved) {
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 0);
    if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1);
  }
  drag = null;
});
viewport.addEventListener("click", (e) => {
  if (suppressClick) { e.stopPropagation(); e.preventDefault(); }
}, true);

/* ------------------------------------------------------- time zones --- */

const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const partsFmtCache = new Map();
function partsFmt(tz) {
  if (!partsFmtCache.has(tz)) {
    partsFmtCache.set(tz, new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
    }));
  }
  return partsFmtCache.get(tz);
}
/** Wall-clock fields of an instant in a time zone. */
function wall(tz, ms) {
  const p = {};
  for (const { type, value } of partsFmt(tz).formatToParts(new Date(ms))) p[type] = value;
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute };
}
/** Minutes the zone is ahead of UTC at an instant. */
function tzOffset(tz, ms) {
  const w = wall(tz, ms);
  const asUtc = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi);
  return Math.round((asUtc - Math.floor(ms / 60000) * 60000) / 60000);
}
/** The instant at which a zone's clock reads the given wall time. */
function wallToInstant(tz, y, mo, d, h, mi) {
  const utc = Date.UTC(y, mo - 1, d, h, mi);
  let guess = utc - tzOffset(tz, utc) * 60000;
  guess = utc - tzOffset(tz, guess) * 60000;
  return guess;
}
function isValidTz(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}
function formatDuration(min, { signed = true } = {}) {
  const sign = min < 0 ? "−" : "+";
  const a = Math.abs(min);
  const h = Math.floor(a / 60), m = a % 60;
  const body = h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`;
  return signed ? sign + body : body;
}
function tzName(tz) {
  const known = (window.CITIES || []).find((c) => c.tz === tz && tz.endsWith(c.name.replace(/ /g, "_")));
  if (known) return known.name;
  return tz.split("/").pop().replace(/_/g, " ");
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

function hourColor(h) {
  if (h >= 9 && h < 18) return "var(--work)";
  if (h === 8 || h === 18) return "var(--day)";
  if ((h >= 6 && h < 8) || (h > 18 && h < 21)) return "var(--dawn)";
  return "var(--night)";
}
/** 24h bar centred on the shown instant, coloured by the city's local hours. */
function stripGradient(tz, ms) {
  const start = ms - 12 * 3600000;
  const w = wall(tz, start);
  const lm = w.h * 60 + w.mi;
  let t = 0, hour = w.h, seg = 60 - (lm % 60);
  const stops = [];
  while (t < 1440) {
    const end = Math.min(1440, t + seg);
    stops.push(`${hourColor(hour % 24)} ${(t / 14.4).toFixed(2)}% ${(end / 14.4).toFixed(2)}%`);
    t = end; hour++; seg = 60;
  }
  return `linear-gradient(to right, ${stops.join(", ")})`;
}

/* -------------------------------------------------------- world clock --- */

const cityList = $("#city-list");
const scrub = $("#scrub");
let scrubbing = false;
let editingIndex = null;

function allCities() {
  return [{ name: tzName(localTz), tz: localTz, local: true }, ...state.settings.cities];
}
function shownInstant() { return state.pinned ?? Date.now(); }

function renderCityList() {
  cityList.innerHTML = allCities().map((c, i) => `
    <li class="city${c.local ? "" : " removable"}" data-index="${i}">
      ${c.local ? "" : `<button class="remove" title="Remove ${esc(c.name)}" data-remove="${i}">×</button>`}
      <div class="nm"><span class="label">${esc(c.name)}</span>${c.local ? `<span class="badge">LOCAL</span>` : ""}</div>
      <div class="meta"></div>
      <div class="tm"><button class="time" title="Click to set a time in ${esc(c.name)}"></button></div>
      <div class="strip" title="Drag to shift time"></div>
    </li>`).join("");
  editingIndex = null;
  updateClocks();
}

function updateClocks() {
  const ms = shownInstant();
  const now = Date.now();
  const cities = allCities();
  const localWall = wall(localTz, ms);
  const localOff = tzOffset(localTz, ms);

  cityList.querySelectorAll(".city").forEach((li) => {
    const i = +li.dataset.index;
    const c = cities[i];
    if (!c) return;
    const w = wall(c.tz, ms);
    const dayDiff = Math.round((Date.UTC(w.y, w.mo - 1, w.d) - Date.UTC(localWall.y, localWall.mo - 1, localWall.d)) / 86400000);
    const rel = dayDiff === 0 ? "Today" : dayDiff === 1 ? "Tomorrow" : dayDiff === -1 ? "Yesterday" : dayDiff > 0 ? `+${dayDiff} days` : `${dayDiff} days`;
    const diff = tzOffset(c.tz, ms) - localOff;
    const wd = F.weekdayShort.format(new Date(w.y, w.mo - 1, w.d));
    const date = `${wd}, ${F.dayMonth.format(new Date(w.y, w.mo - 1, w.d))}`;
    li.querySelector(".meta").textContent = c.local ? `${rel} · ${date}` : `${rel} · ${date} · ${diff === 0 ? "same time" : formatDuration(diff)}`;
    if (editingIndex !== i) {
      const { time, period } = timeParts(c.tz, ms);
      li.querySelector(".tm").innerHTML = `<button class="time" title="Click to set a time in ${esc(c.name)}">${esc(time)}${period ? `<span class="ampm">${esc(period)}</span>` : ""}</button>`;
    }
    li.querySelector(".strip").style.background = stripGradient(c.tz, ms);
  });

  const label = $("#scrub-label");
  if (state.pinned === null) {
    label.textContent = "Now";
    label.classList.remove("shifted");
    $("#scrub-now").disabled = true;
  } else {
    const diffMin = Math.round((state.pinned - now) / 60000);
    label.textContent = Math.abs(diffMin) < 1 ? "Now (pinned)" : `${formatDuration(Math.abs(diffMin), { signed: false })} ${diffMin > 0 ? "from now" : "ago"}`;
    label.classList.add("shifted");
    $("#scrub-now").disabled = false;
  }
  if (!scrubbing) {
    const v = state.pinned === null ? 0 : Math.round((state.pinned - now) / 60000 / 15) * 15;
    scrub.value = String(Math.max(-1440, Math.min(1440, v)));
  }
}

function setPinned(ms) {
  state.pinned = ms;
  updateClocks();
}

scrub.addEventListener("pointerdown", () => (scrubbing = true));
window.addEventListener("pointerup", () => (scrubbing = false));
scrub.addEventListener("input", () => {
  const v = +scrub.value;
  setPinned(v === 0 ? null : round15(Date.now()) + v * 60000);
});
$("#scrub-now").addEventListener("click", () => setPinned(null));

/* Drag (or click) a city's 24-hour bar to move time. */
let stripDrag = null;
cityList.addEventListener("pointerdown", (e) => {
  const strip = e.target.closest(".strip");
  if (!strip || e.button !== 0) return;
  strip.setPointerCapture(e.pointerId);
  stripDrag = { strip, x: e.clientX, start: shownInstant(), width: strip.getBoundingClientRect().width, moved: false };
});
cityList.addEventListener("pointermove", (e) => {
  if (!stripDrag) return;
  const dx = e.clientX - stripDrag.x;
  if (Math.abs(dx) > 3) stripDrag.moved = true;
  if (!stripDrag.moved) return;
  // Dragging right moves the bar's content right, i.e. back in time.
  setPinned(round15(stripDrag.start - (dx / stripDrag.width) * 86400000));
});
cityList.addEventListener("pointerup", (e) => {
  if (!stripDrag) return;
  if (!stripDrag.moved) {
    const r = stripDrag.strip.getBoundingClientRect();
    const p = (e.clientX - r.left) / r.width;
    setPinned(round15(stripDrag.start + (p - 0.5) * 86400000));
  }
  stripDrag = null;
});

/* Click a time to type a new one for that city. */
function parseTime(text) {
  const m = text.trim().toLowerCase().match(/^(\d{1,2})(?:[:.h]?(\d{2}))?\s*(am|pm|a|p)?$/);
  if (!m) return null;
  let h = +m[1];
  const mi = m[2] ? +m[2] : 0;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3].startsWith("p") ? 12 : 0);
  }
  if (h > 23 || mi > 59) return null;
  return { h, mi };
}

cityList.addEventListener("click", (e) => {
  const rm = e.target.closest("[data-remove]");
  if (rm) { removeCity(+rm.dataset.remove - 1); return; }
  const btn = e.target.closest("button.time");
  if (!btn) return;
  const li = btn.closest(".city");
  const i = +li.dataset.index;
  const c = allCities()[i];
  const { time, period } = timeParts(c.tz, shownInstant());
  editingIndex = i;
  const tm = li.querySelector(".tm");
  tm.innerHTML = `<input type="text" value="${esc(time + (period ? " " + period : ""))}" aria-label="Time in ${esc(c.name)}" />`;
  const input = tm.querySelector("input");
  input.focus();
  input.select();
  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    editingIndex = null;
    if (commit) {
      const t = parseTime(input.value);
      if (t) {
        const w = wall(c.tz, shownInstant());
        setPinned(wallToInstant(c.tz, w.y, w.mo, w.d, t.h, t.mi));
        return;
      }
    }
    updateClocks();
  };
  input.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (ev.key === "Enter") finish(true);
    else if (ev.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
});

/* Right-click menu on a city. */
const ctx = $("#ctx-menu");
function hideCtx() { ctx.classList.add("hidden"); }
cityList.addEventListener("contextmenu", (e) => {
  const li = e.target.closest(".city");
  if (!li) return;
  e.preventDefault();
  const i = +li.dataset.index;
  const n = state.settings.cities.length;
  if (i === 0) {
    ctx.innerHTML = `<button disabled>Local time is always shown</button>`;
  } else {
    ctx.innerHTML = `
      <button data-act="up" ${i <= 1 ? "disabled" : ""}>Move up</button>
      <button data-act="down" ${i >= n ? "disabled" : ""}>Move down</button>
      <button data-act="remove" class="danger">Remove</button>`;
  }
  ctx.dataset.index = i;
  ctx.classList.remove("hidden");
  const panel = $("#panel").getBoundingClientRect();
  const x = Math.min(e.clientX - panel.left, panel.width - ctx.offsetWidth - 6);
  const y = Math.min(e.clientY - panel.top, panel.height - ctx.offsetHeight - 6);
  ctx.style.left = `${x}px`;
  ctx.style.top = `${y}px`;
});
ctx.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-act]");
  if (!b) return;
  const idx = +ctx.dataset.index - 1; // index into settings.cities
  const cities = [...state.settings.cities];
  if (b.dataset.act === "remove") { hideCtx(); removeCity(idx); return; }
  const j = b.dataset.act === "up" ? idx - 1 : idx + 1;
  [cities[idx], cities[j]] = [cities[j], cities[idx]];
  hideCtx();
  saveSettings({ cities }).then(renderCityList);
});
document.addEventListener("pointerdown", (e) => { if (!ctx.contains(e.target)) hideCtx(); });

function removeCity(idx) {
  const cities = state.settings.cities.filter((_, k) => k !== idx);
  saveSettings({ cities }).then(renderCityList);
}

/* ------------------------------------------------------------ add city --- */

const addOverlay = $("#add-overlay");
const search = $("#city-search");
const results = $("#search-results");
let resultItems = [], activeResult = 0;
const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

let zoneCandidates = null;
function candidates() {
  if (zoneCandidates) return zoneCandidates;
  const list = (window.CITIES || []).map((c) => ({ ...c }));
  const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  const named = new Set(list.map((c) => norm(c.name)));
  for (const tz of zones) {
    const name = tz.split("/").pop().replace(/_/g, " ");
    if (!named.has(norm(name)) && tz.includes("/")) list.push({ name, country: tz.split("/")[0], tz });
  }
  list.sort((a, b) => a.name.localeCompare(b.name));
  zoneCandidates = list;
  return list;
}

function utcLabel(tz) {
  const off = tzOffset(tz, Date.now());
  if (off === 0) return "UTC";
  const a = Math.abs(off);
  return `UTC${off < 0 ? "−" : "+"}${Math.floor(a / 60)}${a % 60 ? ":" + String(a % 60).padStart(2, "0") : ""}`;
}

function renderResults() {
  const q = norm(search.value.trim());
  const have = new Set(state.settings.cities.map((c) => c.name + "|" + c.tz));
  resultItems = candidates()
    .filter((c) => !have.has(c.name + "|" + c.tz) && isValidTz(c.tz))
    .filter((c) => !q || norm(c.name).includes(q) || norm(c.country).includes(q) || norm(c.tz).includes(q))
    .sort((a, b) => (q ? (norm(b.name).startsWith(q) - norm(a.name).startsWith(q)) : 0))
    .slice(0, 60);
  activeResult = 0;
  results.innerHTML = resultItems.length
    ? resultItems.map((c, i) => `<li data-i="${i}" class="${i === 0 ? "active" : ""}"><span>${esc(c.name)} <small>${esc(c.country)}</small></span><small>${esc(utcLabel(c.tz))}</small></li>`).join("")
    : `<li class="empty">No matching city or time zone</li>`;
}

function openAdd() {
  addOverlay.classList.remove("hidden");
  search.value = "";
  renderResults();
  search.focus();
}
function closeAdd() { addOverlay.classList.add("hidden"); }
function addCity(c) {
  const cities = [...state.settings.cities, { name: c.name, tz: c.tz }];
  closeAdd();
  saveSettings({ cities }).then(renderCityList);
}

$("#add-city").addEventListener("click", openAdd);
$("#add-cancel").addEventListener("click", closeAdd);
search.addEventListener("input", renderResults);
search.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!resultItems.length) return;
    activeResult = (activeResult + (e.key === "ArrowDown" ? 1 : -1) + resultItems.length) % resultItems.length;
    results.querySelectorAll("li").forEach((li, i) => li.classList.toggle("active", i === activeResult));
    results.children[activeResult]?.scrollIntoView({ block: "nearest" });
  } else if (e.key === "Enter" && resultItems[activeResult]) {
    addCity(resultItems[activeResult]);
  }
});
results.addEventListener("click", (e) => {
  const li = e.target.closest("li[data-i]");
  if (li) addCity(resultItems[+li.dataset.i]);
});

/* ------------------------------------------------------------ settings --- */

const settingsOverlay = $("#settings-overlay");
const shortcutBtn = $("#shortcut-btn");
let recording = false;

const MOD_ORDER = ["Control", "Alt", "Shift", "Command"];
const MOD_SYMBOL = { Control: "⌃", Alt: "⌥", Shift: "⇧", Command: "⌘" };
const KEY_SYMBOL = {
  Space: "Space", Enter: "↩", Tab: "⇥", Backspace: "⌫", Delete: "⌦", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→",
  Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Backslash: "\\",
  Backquote: "`", Minus: "-", Equal: "=", Home: "↖", End: "↘", PageUp: "⇞", PageDown: "⇟",
};
const MOD_ALIASES = { ctrl: "Control", control: "Control", alt: "Alt", option: "Alt", shift: "Shift", cmd: "Command", command: "Command", super: "Command", meta: "Command" };

function displayShortcut(accel) {
  const parts = accel.split("+");
  const key = parts.pop();
  const mods = parts.map((p) => MOD_ALIASES[p.toLowerCase()] || p).sort((a, b) => MOD_ORDER.indexOf(a) - MOD_ORDER.indexOf(b));
  return mods.map((m) => MOD_SYMBOL[m] || m).join("") + (KEY_SYMBOL[key] || key.replace(/^Key/, "").replace(/^Digit/, ""));
}

function keyFromCode(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return KEY_SYMBOL[code] ? code : null;
}

function renderSettings() {
  const s = state.settings;
  shortcutBtn.textContent = displayShortcut(s.shortcut);
  shortcutBtn.classList.remove("recording");
  $("#shortcut-reset").classList.toggle("hidden", s.shortcut === DEFAULT_SHORTCUT);
  document.querySelectorAll("[data-setting]").forEach((el) => (el.checked = !!s[el.dataset.setting]));
}

function showError(el, msg) {
  el.textContent = msg || "";
  el.classList.toggle("hidden", !msg);
}

function startRecording() {
  if (recording) return;
  recording = true;
  showError($("#shortcut-error"), "");
  shortcutBtn.classList.add("recording");
  shortcutBtn.textContent = "Press keys…";
  $("#shortcut-help").textContent = "Press the new combination. Esc cancels.";
  invoke("pause_shortcut");
}
function stopRecording() {
  if (!recording) return;
  recording = false;
  $("#shortcut-help").textContent = "Click the shortcut to record a new one.";
  invoke("resume_shortcut");
  renderSettings();
}

async function applyShortcut(accel) {
  try {
    await invoke("validate_shortcut", { shortcut: accel });
    await saveSettings({ shortcut: accel }, { errorEl: $("#shortcut-error") });
  } catch (err) {
    showError($("#shortcut-error"), String(err));
  }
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
  if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) {
    shortcutBtn.textContent = mods.map((m) => MOD_SYMBOL[m]).join("") + "…";
    return;
  }
  const key = keyFromCode(e.code);
  if (!key) { showError($("#shortcut-error"), `"${e.key}" can't be used in a shortcut.`); return; }
  if (!mods.length && !/^F\d+$/.test(key)) {
    showError($("#shortcut-error"), "Use at least one modifier: ⌘ ⌃ ⌥ or ⇧.");
    return;
  }
  const accel = [...mods, key].join("+");
  recording = false; // keep the shortcut paused until saved, then resume
  await applyShortcut(accel);
  recording = true;
  stopRecording();
}, true);

shortcutBtn.addEventListener("click", startRecording);
$("#shortcut-reset").addEventListener("click", () => applyShortcut(DEFAULT_SHORTCUT));

document.querySelectorAll("[data-setting]").forEach((el) => {
  el.addEventListener("change", async () => {
    const ok = await saveSettings({ [el.dataset.setting]: el.checked }, { errorEl: $("#settings-error") });
    if (!ok) el.checked = !el.checked;
    renderCalendar();
    updateClocks();
  });
});

function openSettings() {
  hideCtx();
  closeAdd();
  showError($("#shortcut-error"), "");
  showError($("#settings-error"), "");
  renderSettings();
  settingsOverlay.classList.remove("hidden");
}
function closeSettings() {
  stopRecording();
  settingsOverlay.classList.add("hidden");
}
$("#settings-btn").addEventListener("click", openSettings);
$("#settings-back").addEventListener("click", closeSettings);
$("#quit-btn").addEventListener("click", () => invoke("quit_app"));

async function saveSettings(patch, { errorEl = null, quiet = false } = {}) {
  const next = { ...state.settings, ...patch };
  try {
    state.settings = await invoke("save_settings", { settings: next });
    if (errorEl) showError(errorEl, "");
    if (!quiet && !settingsOverlay.classList.contains("hidden")) renderSettings();
    return true;
  } catch (err) {
    if (errorEl) showError(errorEl, String(err));
    else console.error(err);
    return false;
  }
}

/* ---------------------------------------------------------------- tabs --- */

function setTab(tab) {
  state.tab = tab;
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  $("#page-calendar").classList.toggle("hidden", tab !== "calendar");
  $("#page-clock").classList.toggle("hidden", tab !== "clock");
  hideCtx();
  if (tab === "clock") updateClocks();
}
document.querySelectorAll("#tabs button").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));

/* ------------------------------------------------------------ keyboard --- */

document.addEventListener("keydown", (e) => {
  const typing = e.target.matches("input[type=text], input[type=search]");
  if (e.key === "Escape") {
    if (!ctx.classList.contains("hidden")) hideCtx();
    else if (!addOverlay.classList.contains("hidden")) closeAdd();
    else if (!settingsOverlay.classList.contains("hidden")) closeSettings();
    else invoke("close_popover");
    return;
  }
  if (e.metaKey && e.key === ",") { e.preventDefault(); openSettings(); return; }
  if (e.metaKey && (e.key === "1" || e.key === "2")) { e.preventDefault(); setTab(e.key === "1" ? "calendar" : "clock"); return; }
  if (e.metaKey && e.key === "q") { invoke("quit_app"); return; }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (!addOverlay.classList.contains("hidden") || !settingsOverlay.classList.contains("hidden")) return;
  if (state.tab === "calendar") {
    if (e.key === "ArrowLeft") step(-1);
    else if (e.key === "ArrowRight") step(1);
    else if (e.key.toLowerCase() === "t") goToday();
    else if (e.key.toLowerCase() === "m") setView("month");
    else if (e.key.toLowerCase() === "w") setView("week");
    else if (e.key.toLowerCase() === "d") setView("day");
  } else if (e.key.toLowerCase() === "n") {
    setPinned(null);
  }
});

/* ---------------------------------------------------------------- init --- */

window.addEventListener("blur", () => {
  state.hiddenAt = Date.now();
  stopRecording();
  hideCtx();
});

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
  // Drop any saved city whose time zone this system doesn't know.
  state.settings.cities = (state.settings.cities || []).filter((c) => isValidTz(c.tz));
  state.view = ["month", "week", "day"].includes(state.settings.calendarView) ? state.settings.calendarView : "month";
  renderCalendar();
  renderCityList();

  setInterval(() => {
    const key = dateKey(new Date());
    if (key !== state.todayKey) { state.todayKey = key; renderCalendar(); }
    if (state.tab === "clock") updateClocks();
  }, 1000);

  if (TAURI) TAURI.event.listen("popover-shown", onShown);
}

init();
