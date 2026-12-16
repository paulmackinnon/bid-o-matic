import React, { useState, useMemo, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";

/* ================= storage (Claude artifact storage or localStorage) ================= */
const store = {
  async get(k) {
    try {
      if (window.storage) { const r = await window.storage.get(k); return r ? r.value : null; }
      return window.localStorage.getItem(k);
    } catch { return null; }
  },
  async set(k, v) {
    try {
      if (window.storage) return await window.storage.set(k, v);
      window.localStorage.setItem(k, v);
    } catch {}
  },
};
const KEY = "bidomatic-v4";
const LEGACY_KEYS = ["bidomatic-v3"]; // read once, migrated, left untouched

/* ================= Springfield palette ================= */
const C = {
  sky: "#6fc9f5", sky2: "#a9e3fb", yellow: "#ffd90f", yellowDk: "#e0b400",
  ink: "#241a0c", cream: "#fff6dd", pink: "#ff8ac2", pinkDk: "#d64d99",
  brown: "#8a5a2b", red: "#d6291e", blue: "#1e6fa8", green: "#66bb3a",
  purple: "#7e57c2",
  disp: "'Luckiest Guy',system-ui,cursive", body: "'Nunito',system-ui,sans-serif",
};

/* ================= helpers ================= */
const fmtCache = {};
const gbp = (n, short) => {
  const v = isFinite(n) ? n : 0;
  // short: whole pounds for £1,000+ or round amounts (£380 rather than £380.00)
  const d = short && (Math.abs(v) >= 1000 || Math.abs(v - Math.round(v)) < 0.005) ? 0 : 2;
  const f = fmtCache[d] || (fmtCache[d] = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", minimumFractionDigits: d, maximumFractionDigits: d }));
  return f.format(v);
};
const num = (v) => { const n = parseFloat(String(v ?? "").replace(/,/g, "")); return isFinite(n) && n > 0 ? n : 0; };
const r2 = (n) => Math.round(n * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);
const safeHref = (u) => (/^https?:\/\//i.test(String(u || "").trim()) ? String(u).trim() : null);
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };

/* ================= bid increments ================= */
// Standard UK "2-5-8" ladder: £5 steps to £50, £10 to £200, then
// 220, 240 … 300, 320, 350, 380, 400, 420, 450, 480, 500, 550 … 1,000, 1,100 … 2,000, 2,200 …
const UK_BANDS = (() => {
  const b = [[0, 5], [50, 10]];
  for (let d = 10; d <= 1e6; d *= 10) {
    if (d > 10) b.push([10 * d, d]);
    b.push([20 * d, 2 * d], [32 * d, 3 * d], [38 * d, 2 * d], [42 * d, 3 * d], [48 * d, 2 * d], [50 * d, 5 * d]);
  }
  return b;
})();
const CUSTOM_DEFAULT = [[0, 5], [50, 10], [200, 20], [500, 50], [1000, 100], [2000, 200], [5000, 500]];

function bandsFor(inc) {
  if (!inc || inc.mode === "off") return null;
  if (inc.mode === "custom") {
    const b = (inc.bands || []).filter(([f, s]) => isFinite(f) && f >= 0 && isFinite(s) && s > 0).slice().sort((a, z) => a[0] - z[0]);
    return b.length ? b : null;
  }
  return UK_BANDS;
}
// Largest valid bid at or below x, and the bid after it.
function snapDown(x, inc) {
  const bands = bandsFor(inc);
  if (!bands || !(x > 0)) return { bid: Math.max(0, x || 0), next: null, snapped: false };
  if (x < bands[0][0]) return { bid: 0, next: bands[0][0], snapped: true };
  let i = bands.length - 1;
  while (i > 0 && bands[i][0] > x) i--;
  const [from, step] = bands[i];
  const bid = r2(from + Math.floor((x - from) / step + 1e-9) * step);
  let next = r2(bid + step);
  if (i + 1 < bands.length && next > bands[i + 1][0]) next = bands[i + 1][0];
  return { bid, next, snapped: true };
}

/* ================= fee maths ================= */
const BASE = { bpPct: 20, platPct: 4.95, flat: 0, vatRate: 20, vatHammer: false, vatBp: true, vatPlat: true, vatFlat: false, inc: { mode: "uk", bands: CUSTOM_DEFAULT } };
const SEED = [
  { id: "p1", name: "🍩 Standard", s: { ...BASE } },
  { id: "p2", name: "🚫 No platform fee", s: { ...BASE, platPct: 0 } },
  { id: "p3", name: "⚠️ VAT-able lot", s: { ...BASE, vatHammer: true } },
];
function compute(hIn, s) {
  const h = Math.max(0, hIn || 0);
  const r = (s.vatRate || 0) / 100;
  const bpAmt = h * ((s.bpPct || 0) / 100), platAmt = h * ((s.platPct || 0) / 100), flat = s.flat || 0;
  const vat = (s.vatHammer ? h * r : 0) + (s.vatBp ? bpAmt * r : 0) + (s.vatPlat ? platAmt * r : 0) + (s.vatFlat ? flat * r : 0);
  return { bpAmt, platAmt, flat, vat, total: h + bpAmt + platAmt + flat + vat };
}
function maxBid(b, s) {
  const r = (s.vatRate || 0) / 100;
  const m = 1 * (1 + (s.vatHammer ? r : 0)) + ((s.bpPct || 0) / 100) * (1 + (s.vatBp ? r : 0)) + ((s.platPct || 0) / 100) * (1 + (s.vatPlat ? r : 0));
  const f = (s.flat || 0) * (1 + (s.vatFlat ? r : 0));
  return m > 0 ? Math.max(0, (b - f) / m) : 0;
}
const lotHammer = (l) => (l.sold != null ? l.sold : l.max);

const STATUS = {
  watching: { label: "Watching", col: C.blue, fg: "#fff", emoji: "👀" },
  won: { label: "WON!", col: C.green, fg: C.ink, emoji: "🏆" },
  lost: { label: "Lost", col: C.red, fg: "#fff", emoji: "💀" },
};
const NEXT = { watching: "won", won: "lost", lost: "watching" };

/* ================= load / migrate / restore ================= */
const toNum = (v, def) => { const n = typeof v === "number" ? v : parseFloat(v); return isFinite(n) ? n : def; };
function cleanS(s = {}) {
  const b = (k) => (s[k] === undefined ? BASE[k] : !!s[k]);
  const inc = s.inc && typeof s.inc === "object"
    ? {
        mode: ["off", "uk", "custom"].includes(s.inc.mode) ? s.inc.mode : "uk",
        bands: Array.isArray(s.inc.bands)
          ? s.inc.bands.filter((x) => Array.isArray(x) && x.length === 2).map(([f, st]) => [Math.max(0, toNum(f, 0)), Math.max(0, toNum(st, 0))])
          : CUSTOM_DEFAULT,
      }
    : { mode: "uk", bands: CUSTOM_DEFAULT };
  return {
    bpPct: Math.max(0, toNum(s.bpPct, BASE.bpPct)), platPct: Math.max(0, toNum(s.platPct, BASE.platPct)),
    flat: Math.max(0, toNum(s.flat, 0)), vatRate: Math.max(0, toNum(s.vatRate, BASE.vatRate)),
    vatHammer: b("vatHammer"), vatBp: b("vatBp"), vatPlat: b("vatPlat"), vatFlat: b("vatFlat"), inc,
  };
}
function migrate(d = {}) {
  const presets = (Array.isArray(d.presets) ? d.presets : [])
    .filter((p) => p && typeof p === "object")
    .map((p, i) => ({ id: String(p.id || `p${Date.now()}${i}`), name: String(p.name || "Auction house").slice(0, 80), s: cleanS(p.s) }));
  const ps = presets.length ? presets : SEED;
  const lots = (Array.isArray(d.lots) ? d.lots : [])
    .filter((l) => l && typeof l === "object")
    .map((l, i) => {
      const { inc, ...fees } = cleanS(l.s);
      return {
        id: l.id ?? Date.now() + i,
        title: String(l.title ?? `Lot ${i + 1}`).slice(0, 200),
        url: String(l.url ?? "").slice(0, 2000),
        max: Math.max(0, toNum(l.max ?? l.hammer, 0)), // v3 stored the price you entered as "hammer"
        sold: l.sold == null || l.sold === "" ? null : Math.max(0, toNum(l.sold, 0)),
        status: STATUS[l.status] ? l.status : "watching",
        preset: String(l.preset ?? ""),
        s: fees,
      };
    });
  return {
    presets: ps,
    activeId: ps.some((p) => p.id === d.activeId) ? d.activeId : ps[0].id,
    lots,
    cap: Math.max(0, toNum(d.cap, 0)),
    muted: d.muted === true,
  };
}

/* ================= files out ================= */
async function saveFile(name, text, type) {
  const blob = new Blob([text], { type });
  try {
    const file = new File([blob], name, { type });
    if (window.matchMedia("(pointer: coarse)").matches && navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: name });
      return;
    }
  } catch (e) {
    if (e && e.name === "AbortError") return; // user closed the share sheet
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const csvCell = (v) => {
  if (typeof v === "number") return v.toFixed(2);
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop Excel treating text as a formula
  return `"${s.replace(/"/g, '""')}"`;
};

const QUOTES = [
  "Mmm… unforeseen fees.",
  "Money can be exchanged for goods and services.",
  "Operator! Give me the number for 911!",
  "I'm not saying it's a bargain. I'm saying it's shiny.",
  "Trying is the first step towards overbidding.",
  "That's a paddlin'.",
  "It's not a hoarding problem, it's a collection.",
  "Stupid sexy buyer's premium.",
  "My wallet! It's making the sad noise!",
  "Everything's coming up you!",
  "Can't someone else pay the VAT?",
  "Worst. Auction. Ever.",
];

/* ================= sound engine ================= */
function useSfx(muted) {
  const ref = useRef(null);
  const armed = useRef(false); // browsers block audio until the first tap
  useEffect(() => {
    const arm = () => { armed.current = true; };
    window.addEventListener("pointerdown", arm, { capture: true, once: true });
    window.addEventListener("keydown", arm, { capture: true, once: true });
    return () => { window.removeEventListener("pointerdown", arm, true); window.removeEventListener("keydown", arm, true); };
  }, []);
  const ac = () => {
    if (!ref.current) { const A = window.AudioContext || window.webkitAudioContext; ref.current = new A(); }
    if (ref.current.state === "suspended") ref.current.resume();
    return ref.current;
  };
  const note = (f, t0, dur, type = "square", vol = 0.1, f2) => {
    const c = ac(), o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f, c.currentTime + t0);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, c.currentTime + t0 + dur);
    g.gain.setValueAtTime(0, c.currentTime + t0);
    g.gain.linearRampToValueAtTime(vol, c.currentTime + t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0008, c.currentTime + t0 + dur);
    o.connect(g).connect(c.destination);
    o.start(c.currentTime + t0); o.stop(c.currentTime + t0 + dur + 0.06);
  };
  const guard = (fn) => (...a) => { if (!muted && armed.current) try { fn(...a); } catch {} };
  return {
    tick: guard(() => note(900, 0, 0.035, "square", 0.035)),
    boing: guard(() => note(330, 0, 0.24, "triangle", 0.14, 85)),
    woohoo: guard(() => { note(523, 0, 0.11, "square", 0.09); note(784, 0.09, 0.1, "square", 0.1); note(1046, 0.18, 0.22, "square", 0.11); }),
    doh: guard(() => note(225, 0, 0.3, "sawtooth", 0.11, 105)),
    chaching: guard(() => { note(1319, 0, 0.07, "square", 0.07); note(1568, 0.06, 0.07, "square", 0.07); note(2093, 0.13, 0.28, "triangle", 0.1); }),
    trombone: guard(() => { [330, 294, 262, 220].forEach((f, i) => note(f, i * 0.13, 0.16, "sawtooth", 0.09)); }),
    klaxon: guard(() => { note(440, 0, 0.22, "sawtooth", 0.09, 300); note(440, 0.25, 0.22, "sawtooth", 0.09, 300); }),
    swipe: guard(() => note(500, 0, 0.09, "sine", 0.06, 950)),
  };
}

/* ================= art ================= */
const Donut = ({ on, size = 26 }) => (
  <svg width={size} height={size} viewBox="0 0 26 26" aria-hidden="true">
    <circle cx="13" cy="13" r="11.5" fill={C.brown} />
    <circle cx="13" cy="13" r="10" fill={on ? C.pink : "#cd9f63"} style={{ transition: "fill .18s" }} />
    <circle cx="13" cy="13" r="3.8" fill="#fff6dd" />
    {on && [["7", "7", "30", "#3ac0ff"], ["17.5", "8", "-25", C.yellow], ["6", "16", "-45", C.green], ["17", "17", "15", "#fff"], ["12", "4.4", "65", C.red]].map(([x, y, rot, col], i) => (
      <rect key={i} x={x} y={y} width="3.2" height="1.5" rx=".75" fill={col} transform={`rotate(${rot} ${x} ${y})`} />
    ))}
  </svg>
);

const Towers = () => (
  <svg viewBox="0 0 320 90" preserveAspectRatio="none" aria-hidden="true"
    style={{ position: "absolute", bottom: 0, left: 0, width: "100%", height: 90, opacity: 0.16, pointerEvents: "none" }}>
    <path d="M40 90V46c0-8-8-8-8-16s8-8 8-16h34c0 8 8 8 8 16s-8 8-8 16v44z" fill={C.ink} />
    <path d="M110 90V52c0-7-7-7-7-14s7-7 7-14h28c0 7 7 7 7 14s-7 7-7 14v38z" fill={C.ink} />
    <rect x="175" y="62" width="120" height="28" fill={C.ink} />
    <rect x="196" y="48" width="9" height="16" fill={C.ink} />
    <rect x="232" y="42" width="9" height="22" fill={C.ink} />
  </svg>
);

/* ================= atoms ================= */
const lbl = { display: "block", fontFamily: C.body, fontWeight: 900, fontSize: 10.5, letterSpacing: ".1em", textTransform: "uppercase", color: C.blue, marginBottom: 3 };
const bigBtn = { width: "100%", padding: 12, borderRadius: 14, border: `3px solid ${C.ink}`, background: C.yellow, color: C.ink, fontFamily: C.disp, fontSize: 17, cursor: "pointer", boxShadow: `3px 3px 0 ${C.ink}` };

const Chip = ({ on, onClick, children, tiny, color, fg }) => (
  <button onClick={onClick} aria-pressed={on} style={{
    padding: tiny ? "6px 11px" : "8px 13px", minHeight: tiny ? 34 : 40, borderRadius: 999, cursor: "pointer", whiteSpace: "nowrap", flexShrink: 0,
    border: `${on ? 3.5 : 2.5}px solid ${C.ink}`, background: color || (on ? C.pink : "#fff"),
    color: color ? fg || "#fff" : C.ink, fontFamily: C.body, fontWeight: 900, fontSize: tiny ? 12 : 13.5,
    boxShadow: on ? `2px 2px 0 ${C.ink}` : "none", transform: on ? "translateY(-1px)" : "none", transition: "all .12s",
  }}>{children}</button>
);

const Tab = ({ on, onClick, children }) => (
  <button onClick={onClick} aria-pressed={on} style={{
    flex: 1, padding: "8px 4px", minHeight: 38, borderRadius: 10, cursor: "pointer", border: "none",
    background: on ? C.ink : "transparent", color: on ? C.yellow : "rgba(36,26,12,.6)",
    fontFamily: C.disp, fontSize: 14, letterSpacing: ".02em", transition: "all .15s",
  }}>{children}</button>
);

const inputStyle = { flex: 1, minWidth: 0, width: "100%", background: "none", border: "none", outline: "none", color: C.ink, fontFamily: C.body, fontWeight: 900, fontSize: 16, padding: "9px 4px", fontVariantNumeric: "tabular-nums" };
const shellStyle = { display: "flex", alignItems: "center", background: "#fff", border: `3px solid ${C.ink}`, borderRadius: 12, padding: "0 10px", boxShadow: `3px 3px 0 rgba(36,26,12,.3)` };
const unit = { color: C.brown, fontWeight: 900, fontSize: 16 };
const cleanNum = (v) => v.replace(/,/g, "").replace(/[^0-9.]/g, "");

// Free-text money/percent field backed by a string (hammer, budget, cap)
const Field = ({ label, value, onChange, prefix, suffix, sfx, placeholder }) => (
  <label style={{ display: "block", minWidth: 0 }}>
    <span style={lbl}>{label}</span>
    <span style={shellStyle}>
      {prefix && <span style={unit}>{prefix}</span>}
      <input type="text" inputMode="decimal" autoComplete="off" value={value} placeholder={placeholder}
        onChange={(e) => { onChange(cleanNum(e.target.value)); sfx && sfx.tick(); }} style={inputStyle} />
      {suffix && <span style={unit}>{suffix}</span>}
    </span>
  </label>
);

// Number field backed by a stored number: keeps what you type while editing, tidies up on blur
const NumField = ({ label, value, onCommit, prefix, suffix, sfx, allowEmpty, placeholder, inputRef }) => {
  const fmt = (v) => (v === null || v === undefined ? "" : String(v));
  const [draft, setDraft] = useState(fmt(value));
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setDraft(fmt(value)); }, [value]);
  return (
    <label style={{ display: "block", minWidth: 0 }}>
      <span style={lbl}>{label}</span>
      <span style={shellStyle}>
        {prefix && <span style={unit}>{prefix}</span>}
        <input ref={inputRef} type="text" inputMode="decimal" autoComplete="off" value={draft} placeholder={placeholder}
          onFocus={() => { focused.current = true; }}
          onBlur={() => { focused.current = false; setDraft(fmt(value)); }}
          onChange={(e) => {
            const raw = cleanNum(e.target.value);
            setDraft(raw);
            if (raw === "") onCommit(allowEmpty ? null : 0);
            else { const n = parseFloat(raw); if (isFinite(n)) onCommit(n); }
            sfx && sfx.tick();
          }}
          style={inputStyle} />
        {suffix && <span style={unit}>{suffix}</span>}
      </span>
    </label>
  );
};

const Text = (p) => (
  <input {...p} style={{ width: "100%", boxSizing: "border-box", background: "#fff", border: `3px solid ${C.ink}`, borderRadius: 12, color: C.ink, fontFamily: C.body, fontWeight: 800, fontSize: 16, padding: "10px 11px", outline: "none", ...(p.style || {}) }} />
);

const VatToggle = ({ on, onChange, label, sfx }) => (
  <button onClick={() => { onChange(!on); sfx.boing(); }} aria-pressed={on} style={{
    display: "flex", alignItems: "center", gap: 9, width: "100%", padding: "8px 10px", minHeight: 42,
    background: on ? "#fff0f8" : "#f3ecdb", border: `3px solid ${on ? C.pinkDk : "rgba(36,26,12,.25)"}`,
    borderRadius: 13, cursor: "pointer", fontFamily: C.body, fontWeight: 900, fontSize: 13, color: C.ink, textAlign: "left",
  }}>
    <Donut on={on} size={24} />
    <span style={{ flex: 1 }}>{label}</span>
    <span style={{ fontSize: 11.5, color: on ? C.pinkDk : "rgba(36,26,12,.55)" }}>{on ? "ON" : "OFF"}</span>
  </button>
);

const Sheet = ({ title, sub, onClose, children }) => (
  <div style={{ position: "fixed", inset: 0, background: "rgba(36,26,12,.55)", zIndex: 30 }} onClick={onClose}>
    <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()} style={{
      position: "absolute", left: 0, right: 0, bottom: 0, background: C.cream, borderRadius: "22px 22px 0 0",
      border: `4px solid ${C.ink}`, borderBottom: "none", padding: "16px 16px calc(16px + env(safe-area-inset-bottom))",
      maxHeight: "92%", overflowY: "auto", animation: "rise .22s ease", maxWidth: 640, margin: "0 auto",
    }}>
      <div style={{ width: 40, height: 5, borderRadius: 99, background: "rgba(36,26,12,.25)", margin: "0 auto 12px" }} />
      <div style={{ fontFamily: C.disp, fontSize: 20, color: C.blue }}>{title}</div>
      {sub && <div style={{ fontWeight: 800, fontSize: 12.5, color: C.brown, margin: "3px 0 0" }}>{sub}</div>}
      <div style={{ marginTop: 12 }}>{children}</div>
    </div>
  </div>
);

/* ================= app ================= */
function BidOMatic() {
  const [data, setData] = useState(() => migrate({}));
  const { presets, activeId, lots, cap, muted } = data;
  const update = (fn) => setData((d) => ({ ...d, ...fn(d) }));
  const [ready, setReady] = useState(false);

  const [tab, setTab] = useState("calc");
  const [mode, setMode] = useState("cost");
  const [hammer, setHammer] = useState("100");
  const [budget, setBudget] = useState("500");
  const [filter, setFilter] = useState("all");
  const [sheet, setSheet] = useState(null);
  const [editId, setEditId] = useState(null);
  const [focusSold, setFocusSold] = useState(false);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [capDraft, setCapDraft] = useState("");
  const [newName, setNewName] = useState("");
  const [nameDraft, setNameDraft] = useState("");
  const [quote, setQuote] = useState(0);
  const [toast, setToast] = useState(null);
  const soldRef = useRef(null);
  const fileRef = useRef(null);
  const sfx = useSfx(muted);

  /* load (v4, else migrate v3) */
  useEffect(() => {
    (async () => {
      let raw = await store.get(KEY);
      for (const k of LEGACY_KEYS) if (!raw) raw = await store.get(k);
      if (raw) try { setData(migrate(JSON.parse(raw))); } catch {}
      setReady(true);
    })();
  }, []);
  /* save */
  useEffect(() => { if (ready) store.set(KEY, JSON.stringify({ v: 4, ...data })); }, [data, ready]);

  const active = presets.find((p) => p.id === activeId) || presets[0];
  const s = active.s;
  const setFee = (patch) => update((d) => ({ presets: d.presets.map((p) => (p.id === active.id ? { ...p, s: { ...p.s, ...patch } } : p)) }));

  // keep the name box in step with the saved name (fixes the stale "🍩 Standard" after reload)
  useEffect(() => { setNameDraft(active.name); }, [active.id, active.name]);

  const renameActive = () => {
    const t = nameDraft.trim();
    if (!t || t === active.name) { setNameDraft(active.name); return; }
    const old = active.name, id = active.id;
    update((d) => ({
      presets: d.presets.map((p) => (p.id === id ? { ...p, name: t } : p)),
      lots: d.lots.map((l) => (l.preset === old ? { ...l, preset: t } : l)),
    }));
  };

  /* calculator */
  const exact = mode === "budget" ? maxBid(num(budget), s) : 0;
  const snap = mode === "budget" ? snapDown(exact, s.inc) : null;
  const H = mode === "cost" ? num(hammer) : snap.bid;
  const res = useMemo(() => compute(H, s), [H, s]);
  const shown = mode === "cost" ? res.total : H;
  const feesPct = H > 0 ? ((res.total - H) / H) * 100 : 0;

  /* basket */
  const shownLots = lots.filter((l) => filter === "all" || l.status === filter);
  const totalOf = (l) => compute(lotHammer(l), l.s).total;
  const committed = lots.filter((l) => l.status === "won").reduce((a, l) => a + totalOf(l), 0);
  const exposure = lots.filter((l) => l.status !== "lost").reduce((a, l) => a + totalOf(l), 0);
  const overCap = cap > 0 && exposure > cap;

  /* reactive sound on total change */
  const lastTotal = useRef(0);
  useEffect(() => {
    if (lastTotal.current === res.total) return;
    lastTotal.current = res.total;
    const id = setTimeout(() => {
      feesPct > 35 ? sfx.doh() : sfx.chaching();
      setQuote((q) => (q + 1) % QUOTES.length);
    }, 650);
    return () => clearTimeout(id);
  }, [res.total]); // eslint-disable-line

  const wasOver = useRef(false);
  useEffect(() => {
    if (overCap && !wasOver.current) sfx.klaxon();
    wasOver.current = overCap;
  }, [overCap]); // eslint-disable-line

  /* toast */
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.ms || 5000);
    return () => clearTimeout(t);
  }, [toast]);

  /* sheets */
  const closeSheet = () => { setSheet(null); sfx.swipe(); };
  useEffect(() => {
    if (!sheet) return;
    const h = (e) => { if (e.key === "Escape") setSheet(null); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [sheet]);
  const openLot = (id, wantSold) => { setEditId(id); setSheet("lot"); setFocusSold(!!wantSold); sfx.swipe(); };
  useEffect(() => {
    if (sheet === "lot" && focusSold) {
      setFocusSold(false);
      setTimeout(() => soldRef.current && soldRef.current.focus(), 260);
    }
  }, [sheet, focusSold]);

  /* actions */
  const addLot = () => {
    const { inc, ...fees } = s;
    update((d) => ({ lots: [...d.lots, { id: Date.now(), title: title.trim() || `Lot ${d.lots.length + 1}`, url: url.trim(), max: r2(H), sold: null, status: "watching", preset: active.name, s: fees }] }));
    setTitle(""); setUrl(""); setSheet(null); setTab("basket"); sfx.woohoo();
  };
  const setLot = (id, patch) => update((d) => ({ lots: d.lots.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));
  const setStatus = (id, n) => {
    const l = lots.find((x) => x.id === id);
    if (!l) return;
    n === "won" ? sfx.woohoo() : n === "lost" ? sfx.trombone() : sfx.boing();
    setLot(id, { status: n });
    return l;
  };
  const cycle = (id) => {
    const l = lots.find((x) => x.id === id);
    const n = NEXT[l.status];
    setStatus(id, n);
    if (n === "won" && l.sold == null) setToast({ msg: "🏆 Won! What did it go for?", action: { label: "Set price", fn: () => openLot(id, true) }, ms: 7000 });
  };
  const binLot = (id) => {
    const idx = lots.findIndex((l) => l.id === id);
    const lot = lots[idx];
    if (!lot) return;
    update((d) => ({ lots: d.lots.filter((l) => l.id !== id) }));
    setSheet(null); sfx.trombone();
    setToast({ msg: `Binned “${lot.title}”`, action: { label: "Undo", fn: () => update((d) => { const ls = [...d.lots]; ls.splice(Math.min(idx, ls.length), 0, lot); return { lots: ls }; }) } });
  };
  const deleteHouse = () => {
    const idx = presets.findIndex((p) => p.id === active.id);
    const house = active;
    update((d) => { const rest = d.presets.filter((p) => p.id !== house.id); return { presets: rest, activeId: rest[0].id }; });
    sfx.trombone();
    setToast({ msg: `Deleted ${house.name}`, action: { label: "Undo", fn: () => update((d) => { const ps = [...d.presets]; ps.splice(Math.min(idx, ps.length), 0, house); return { presets: ps, activeId: house.id }; }) } });
  };
  const exportCsv = () => {
    if (!lots.length) return;
    sfx.chaching();
    const head = ["Lot", "Status", "Auction house", "URL", "Max bid", "Went for", "Hammer used", "Premium", "Platform", "Flat", "VAT", "Total"];
    const rows = lots.map((l) => {
      const h = lotHammer(l), c = compute(h, l.s);
      return [l.title, l.status, l.preset || "", l.url || "", l.max, l.sold == null ? "" : l.sold, h, c.bpAmt, c.platAmt, c.flat, c.vat, c.total];
    });
    saveFile(`lots-${today()}.csv`, "﻿" + [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n"), "text/csv");
  };
  const backup = () => {
    sfx.chaching();
    saveFile(`bid-o-matic-backup-${today()}.json`, JSON.stringify({ app: "bid-o-matic", v: 4, exported: new Date().toISOString(), ...data }, null, 2), "application/json");
  };
  const restore = async (file) => {
    try {
      const d = JSON.parse(await file.text());
      if (!d || typeof d !== "object" || (!Array.isArray(d.lots) && !Array.isArray(d.presets))) throw new Error("not a backup");
      const prev = data;
      const next = migrate(d);
      setData(next); sfx.woohoo();
      setToast({ msg: `Restored ${next.lots.length} lot${next.lots.length !== 1 ? "s" : ""} and ${next.presets.length} house${next.presets.length !== 1 ? "s" : ""}`, action: { label: "Undo", fn: () => setData(prev) }, ms: 9000 });
    } catch {
      sfx.doh();
      setToast({ msg: "That file isn't a Bid-O-Matic backup." });
    }
  };

  const incMode = (s.inc && s.inc.mode) || "uk";
  const bands = (s.inc && s.inc.bands) || CUSTOM_DEFAULT;
  const setBands = (b) => setFee({ inc: { mode: "custom", bands: b } });
  const editLot = sheet === "lot" ? lots.find((l) => l.id === editId) : null;
  const smallBtn = { ...bigBtn, flex: 1, width: "auto", background: "#fff", fontSize: 13.5, padding: "11px 6px", boxShadow: `2px 2px 0 ${C.ink}` };

  return (
    <div style={{
      height: "100%", overflow: "hidden", position: "relative", display: "flex", flexDirection: "column",
      background: `linear-gradient(180deg,${C.sky} 0%,${C.sky2} 46%,${C.yellow} 46.2%,${C.yellow} 100%)`,
      fontFamily: C.body, color: C.ink,
      paddingLeft: "env(safe-area-inset-left)", paddingRight: "env(safe-area-inset-right)",
    }}>
      {/* clouds */}
      {[0, 1, 2].map((i) => (
        <div key={i} aria-hidden style={{
          position: "absolute", top: 16 + i * 40, left: 0, width: 92 - i * 16, height: 28, background: "#fff",
          borderRadius: 999, boxShadow: "20px -9px 0 -4px #fff,-18px -7px 0 -6px #fff", opacity: .92,
          animation: `drift ${64 + i * 22}s linear infinite`, animationDelay: `${-i * 21}s`, pointerEvents: "none",
        }} />
      ))}
      <Towers />

      <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, width: "100%", maxWidth: 640, margin: "0 auto", position: "relative" }}>
        {/* ---------- header ---------- */}
        <div style={{ padding: "calc(14px + env(safe-area-inset-top)) 14px 8px", flexShrink: 0, position: "relative" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 16 }}>
            <h1 style={{ margin: 0, fontWeight: 400, fontFamily: C.disp, fontSize: 24, color: C.yellow, WebkitTextStroke: `2px ${C.ink}`, textShadow: `3px 3px 0 ${C.red}`, lineHeight: 1 }}>
              BID-O-MATIC
            </h1>
            <div style={{ display: "flex", gap: 6 }}>
              <button onClick={() => update((d) => ({ muted: !d.muted }))} aria-label={muted ? "Unmute" : "Mute"}
                style={{ background: "#fff", border: `2.5px solid ${C.ink}`, borderRadius: 10, minWidth: 44, minHeight: 44, fontSize: 16, cursor: "pointer" }}>
                {muted ? "🔇" : "🔊"}
              </button>
              <button onClick={() => { setSheet("fees"); sfx.swipe(); }} aria-label="Auction house fees and settings"
                style={{ background: "#fff", border: `2.5px solid ${C.ink}`, borderRadius: 10, minHeight: 44, padding: "0 12px", fontFamily: C.body, fontWeight: 900, fontSize: 12.5, cursor: "pointer", color: C.ink }}>
                {s.bpPct}%+{s.platPct}% ⚙
              </button>
            </div>
          </div>

          <div style={{ display: "flex", gap: 3, background: "rgba(255,255,255,.75)", border: `3px solid ${C.ink}`, borderRadius: 13, padding: 3, marginTop: 9, boxShadow: `3px 3px 0 rgba(36,26,12,.25)` }}>
            <Tab on={tab === "calc"} onClick={() => { setTab("calc"); sfx.swipe(); }}>Calculator</Tab>
            <Tab on={tab === "basket"} onClick={() => { setTab("basket"); sfx.swipe(); }}>Basket{lots.length ? ` (${lots.length})` : ""}</Tab>
          </div>
        </div>

        {/* ---------- CALC ---------- */}
        {tab === "calc" && (
          <div style={{ flex: 1, display: "flex", flexDirection: "column", padding: "0 14px calc(14px + env(safe-area-inset-bottom))", minHeight: 0, position: "relative" }}>
            <div style={{ display: "flex", gap: 6, marginBottom: 8, flexShrink: 0 }}>
              <Chip on={mode === "cost"} onClick={() => { setMode("cost"); sfx.swipe(); }}>What'll it cost?</Chip>
              <Chip on={mode === "budget"} onClick={() => { setMode("budget"); sfx.swipe(); }}>Max bid</Chip>
            </div>

            <div style={{ position: "relative", marginBottom: 9, flexShrink: 0 }}>
              <select
                aria-label="Auction house"
                value={activeId}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === "__new__") { setSheet("fees"); sfx.swipe(); return; }
                  update(() => ({ activeId: v })); sfx.boing();
                }}
                style={{
                  width: "100%", boxSizing: "border-box", appearance: "none", WebkitAppearance: "none", MozAppearance: "none",
                  background: "#fff", border: `3px solid ${C.ink}`, borderRadius: 12, padding: "10px 36px 10px 13px",
                  fontFamily: C.body, fontWeight: 900, fontSize: 16, color: C.ink, cursor: "pointer",
                  boxShadow: `3px 3px 0 rgba(36,26,12,.3)`,
                }}
              >
                {presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                <option value="__new__">+ Add new auction house</option>
              </select>
              <span aria-hidden style={{ position: "absolute", right: 14, top: "50%", transform: "translateY(-50%)", pointerEvents: "none", fontWeight: 900, fontSize: 12, color: C.brown }}>▾</span>
            </div>

            <div style={{ flexShrink: 0 }}>
              <Field label={mode === "cost" ? "Hammer price" : "Your all-in budget"} prefix="£" sfx={sfx}
                value={mode === "cost" ? hammer : budget} onChange={mode === "cost" ? setHammer : setBudget} />
            </div>

            <div style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", padding: "4px 0" }}>
              <div style={{ margin: "auto 0", display: "flex", flexDirection: "column", alignItems: "center", width: "100%" }}>
                <div style={{ fontFamily: C.body, fontWeight: 900, fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", color: C.ink, opacity: .75 }}>
                  {mode === "cost" ? "You'll actually pay" : "Stop bidding at"}
                </div>
                <div key={mode + shown.toFixed(2)} style={{
                  fontFamily: C.disp, fontSize: "clamp(36px,12.5vw,54px)", lineHeight: 1.08,
                  color: mode === "cost" ? "#fff" : C.green, WebkitTextStroke: `2.5px ${C.ink}`,
                  textShadow: `4px 4px 0 ${mode === "cost" ? C.red : C.ink}`, animation: "pop .3s ease",
                }}>{gbp(shown)}</div>
                <div style={{ fontWeight: 900, fontSize: 12.5, color: C.ink, opacity: .75, marginTop: 3 }}>
                  +{feesPct.toFixed(1)}% in fees{feesPct > 35 ? " · D'OH!" : ""}
                </div>
                {mode === "budget" && (
                  <div style={{ fontWeight: 800, fontSize: 12.5, color: C.ink, marginTop: 6, textAlign: "center", lineHeight: 1.45 }}>
                    {gbp(res.total)} all-in{snap.snapped && exact - H > 0.005 ? ` · exact limit ${gbp(exact)}` : ""}
                    {snap.next != null && (
                      <><br /><span style={{ color: C.red }}>Next bid {gbp(snap.next, true)} would be {gbp(compute(snap.next, s).total)}</span></>
                    )}
                  </div>
                )}

                <div style={{ display: "flex", width: "100%", height: 12, borderRadius: 999, overflow: "hidden", marginTop: 11, border: `2.5px solid ${C.ink}`, background: "#fff" }}>
                  {[[H, C.yellow], [res.bpAmt, C.purple], [res.platAmt, "#ff9b3d"], [res.flat, C.brown], [res.vat, C.pink]].map(([v, col], i) => (
                    <div key={i} style={{ width: `${res.total > 0 ? (v / res.total) * 100 : 0}%`, background: col, transition: "width .25s" }} />
                  ))}
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "3px 11px", marginTop: 7, justifyContent: "center", fontSize: 11, fontWeight: 900, color: C.ink }}>
                  {[["Hammer", H, C.yellow], ["Premium", res.bpAmt, C.purple], ["Platform", res.platAmt, "#ff9b3d"], ...(res.flat ? [["Flat", res.flat, C.brown]] : []), ["VAT", res.vat, C.pink]].map(([n, v, col]) => (
                    <span key={n} style={{ display: "flex", alignItems: "center", gap: 4 }}>
                      <i style={{ width: 8, height: 8, borderRadius: 999, background: col, border: `1.5px solid ${C.ink}`, display: "inline-block" }} />{n} {gbp(v, true)}
                    </span>
                  ))}
                </div>

                {/* speech bubble */}
                <div style={{ position: "relative", marginTop: 12, marginBottom: 12, background: "#fff", border: `3px solid ${C.ink}`, borderRadius: 14, padding: "7px 12px", fontWeight: 800, fontSize: 13, fontStyle: "italic", maxWidth: "100%", textAlign: "center" }}>
                  “{QUOTES[quote]}”
                  <span style={{ position: "absolute", bottom: -11, left: 22, width: 0, height: 0, borderLeft: "9px solid transparent", borderRight: "9px solid transparent", borderTop: `11px solid ${C.ink}` }} />
                </div>
              </div>
            </div>

            <button onClick={() => { setSheet("add"); sfx.swipe(); }} style={{ ...bigBtn, background: C.pink, flexShrink: 0 }}>
              🛒 Add to basket
            </button>
          </div>
        )}

        {/* ---------- BASKET ---------- */}
        {tab === "basket" && (
          <div style={{ flex: 1, display: "flex", flexDirection: "column", padding: "0 14px calc(14px + env(safe-area-inset-bottom))", minHeight: 0, position: "relative" }}>
            <button onClick={() => { setCapDraft(cap ? String(cap) : ""); setSheet("cap"); sfx.swipe(); }} style={{
              textAlign: "left", padding: "11px 13px", borderRadius: 16, cursor: "pointer", flexShrink: 0, color: C.ink,
              background: overCap ? C.red : "#fff", border: `4px solid ${C.ink}`, boxShadow: `4px 4px 0 rgba(36,26,12,.3)`,
              animation: overCap ? "shake .4s ease" : "none",
            }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                <span style={{ fontWeight: 900, fontSize: 10.5, letterSpacing: ".12em", textTransform: "uppercase", color: overCap ? "#ffe9e7" : C.brown }}>
                  On the hook for
                </span>
                <span style={{ fontWeight: 900, fontSize: 11.5, color: overCap ? "#ffe9e7" : C.blue }}>{cap > 0 ? `cap ${gbp(cap, true)}` : "tap to set cap"}</span>
              </div>
              <div style={{ fontFamily: C.disp, fontSize: 30, lineHeight: 1.12, color: overCap ? "#fff" : C.ink, WebkitTextStroke: overCap ? `2px ${C.ink}` : "none" }}>
                {gbp(exposure, true)}
              </div>
              {cap > 0 && (
                <div style={{ height: 8, borderRadius: 999, background: "rgba(36,26,12,.12)", overflow: "hidden", marginTop: 4, border: `2px solid ${C.ink}` }}>
                  <div style={{ width: `${Math.min(100, (exposure / cap) * 100)}%`, height: "100%", background: overCap ? C.yellow : C.green, transition: "width .3s" }} />
                </div>
              )}
              <div style={{ fontWeight: 800, fontSize: 12, color: overCap ? "#ffe9e7" : C.brown, marginTop: 4 }}>
                {gbp(committed, true)} committed on won lots{overCap ? ` · ${gbp(exposure - cap, true)} OVER. D'oh!` : ""}
              </div>
            </button>

            <div style={{ display: "flex", gap: 5, margin: "9px 0 7px", overflowX: "auto", flexShrink: 0, paddingBottom: 2 }}>
              {["all", "watching", "won", "lost"].map((f) => (
                <Chip key={f} tiny on={filter === f} color={f === "all" ? undefined : STATUS[f].col} fg={f === "all" ? undefined : STATUS[f].fg} onClick={() => { setFilter(f); sfx.swipe(); }}>
                  {f === "all" ? "🍩 All" : `${STATUS[f].emoji} ${STATUS[f].label}`}
                </Chip>
              ))}
            </div>

            <div style={{ flex: 1, overflowY: "auto", minHeight: 0 }}>
              {!ready ? <p style={{ textAlign: "center", fontWeight: 800, color: C.brown, marginTop: 20 }}>Loading…</p>
                : shownLots.length === 0 ? (
                  <p style={{ textAlign: "center", fontWeight: 800, color: C.brown, marginTop: 20, lineHeight: 1.6, fontSize: 13.5 }}>
                    Nothing here.<br />Go work out a lot, you magnificent bidder.
                  </p>
                ) : (() => {
                  const groups = [];
                  const idx = new Map();
                  shownLots.forEach((l) => {
                    const house = l.preset || "Unlabelled";
                    if (!idx.has(house)) { idx.set(house, groups.length); groups.push({ house, items: [] }); }
                    groups[idx.get(house)].items.push(l);
                  });
                  return groups.map((g, gi) => {
                    const subtotal = g.items.reduce((a, l) => a + totalOf(l), 0);
                    return (
                      <div key={g.house}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", margin: gi === 0 ? "0 2px 6px" : "16px 2px 6px", paddingTop: gi === 0 ? 0 : 10, borderTop: gi === 0 ? "none" : `2.5px dashed rgba(36,26,12,.25)` }}>
                          <span style={{ fontFamily: C.disp, fontSize: 15, color: C.blue }}>🏛️ {g.house}</span>
                          <span style={{ fontWeight: 900, fontSize: 12, color: C.brown, flexShrink: 0, marginLeft: 8 }}>
                            {g.items.length} lot{g.items.length !== 1 ? "s" : ""} · {gbp(subtotal, true)}
                          </span>
                        </div>
                        {g.items.map((l) => {
                          const c = compute(lotHammer(l), l.s); const st = STATUS[l.status]; const href = safeHref(l.url);
                          return (
                            <div key={l.id} style={{
                              display: "flex", alignItems: "center", gap: 9, padding: "8px 8px 8px 11px", background: "#fff",
                              border: `3px solid ${C.ink}`, borderRadius: 14, marginBottom: 7, boxShadow: `3px 3px 0 rgba(36,26,12,.22)`,
                              opacity: l.status === "lost" ? .6 : 1,
                            }}>
                              <button onClick={() => cycle(l.id)} aria-label={`Status ${st.label}, tap to change`}
                                style={{ background: st.col, border: `2.5px solid ${C.ink}`, borderRadius: 10, width: 42, height: 42, fontSize: 17, cursor: "pointer", flexShrink: 0, padding: 0 }}>
                                {st.emoji}
                              </button>
                              <button onClick={() => openLot(l.id)} aria-label={`Edit ${l.title}`} style={{ flex: 1, minWidth: 0, textAlign: "left", background: "none", border: "none", padding: "2px 0", cursor: "pointer", color: C.ink, fontFamily: C.body }}>
                                <div style={{ fontWeight: 900, fontSize: 14, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", textDecoration: l.status === "lost" ? "line-through" : "none" }}>{l.title}</div>
                                <div style={{ fontWeight: 800, fontSize: 11.5, color: C.brown, marginTop: 1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                                  {gbp(l.max, true)} max{l.sold != null ? <> → <b style={{ color: l.sold <= l.max ? "#3b7d1c" : C.red }}>went {gbp(l.sold, true)}</b></> : ""} · {l.preset || "Unlabelled"}{href ? ` · ${host(href)}` : ""}
                                </div>
                              </button>
                              <div style={{ textAlign: "right", flexShrink: 0 }}>
                                <div style={{ fontFamily: C.disp, fontSize: 16, lineHeight: 1.2 }}>{gbp(c.total, true)}</div>
                                <div style={{ display: "flex", gap: 2, justifyContent: "flex-end" }}>
                                  <button onClick={() => openLot(l.id)} style={{ background: "none", border: "none", color: C.blue, fontSize: 11.5, fontWeight: 900, cursor: "pointer", padding: "7px 6px", fontFamily: C.body }}>edit ✎</button>
                                  {href && <a href={href} target="_blank" rel="noreferrer noopener" style={{ fontSize: 11.5, fontWeight: 900, color: C.blue, textDecoration: "none", padding: "7px 6px" }}>open ↗</a>}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  });
                })()}
            </div>

            <div style={{ display: "flex", gap: 7, marginTop: 7, flexShrink: 0 }}>
              <button onClick={exportCsv} disabled={!lots.length} style={{ ...smallBtn, opacity: lots.length ? 1 : .45, cursor: lots.length ? "pointer" : "default" }}>📄 CSV</button>
              <button onClick={backup} style={smallBtn}>💾 Backup</button>
              <button onClick={() => fileRef.current && fileRef.current.click()} style={smallBtn}>📂 Restore</button>
              <input ref={fileRef} type="file" hidden onChange={(e) => { const f = e.target.files && e.target.files[0]; e.target.value = ""; if (f) restore(f); }} />
            </div>
          </div>
        )}
      </div>

      {/* ---------- FEES SHEET ---------- */}
      {sheet === "fees" && (
        <Sheet title="Auction houses" onClose={closeSheet}>
          <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 4, marginBottom: 11 }}>
            {presets.map((p) => <Chip key={p.id} tiny on={p.id === activeId} onClick={() => { update(() => ({ activeId: p.id })); sfx.boing(); }}>{p.name}</Chip>)}
          </div>
          <div style={{ display: "flex", gap: 7, marginBottom: 13 }}>
            <Text value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New house (e.g. Wessex)" aria-label="New auction house name" />
            <button onClick={() => {
              if (!newName.trim()) return;
              const id = "p" + Date.now();
              update((d) => ({ presets: [...d.presets, { id, name: newName.trim(), s: { ...s } }], activeId: id }));
              setNewName(""); sfx.woohoo();
            }} style={{ padding: "0 15px", borderRadius: 12, border: `3px solid ${C.ink}`, background: C.green, color: C.ink, fontFamily: C.disp, fontSize: 15, cursor: "pointer", flexShrink: 0 }}>Save</button>
          </div>

          <label style={{ display: "block", marginBottom: 10 }}>
            <span style={lbl}>Editing this auction house</span>
            <Text
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              onBlur={renameActive}
              onKeyDown={(e) => { if (e.key === "Enter") e.target.blur(); }}
              placeholder="Auction house name"
            />
          </label>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 9, marginBottom: 10 }}>
            <NumField label="Buyer's premium" suffix="%" value={s.bpPct} sfx={sfx} onCommit={(v) => setFee({ bpPct: v })} />
            <NumField label="Platform fee" suffix="%" value={s.platPct} sfx={sfx} onCommit={(v) => setFee({ platPct: v })} />
            <NumField label="Flat lot fee" prefix="£" value={s.flat} sfx={sfx} onCommit={(v) => setFee({ flat: v })} />
            <NumField label="VAT rate" suffix="%" value={s.vatRate} sfx={sfx} onCommit={(v) => setFee({ vatRate: v })} />
          </div>
          <div style={{ display: "grid", gap: 6 }}>
            <VatToggle on={s.vatHammer} sfx={sfx} onChange={(v) => setFee({ vatHammer: v })} label="VAT on hammer (VAT-able lot)" />
            <VatToggle on={s.vatBp} sfx={sfx} onChange={(v) => setFee({ vatBp: v })} label="VAT on buyer's premium" />
            <VatToggle on={s.vatPlat} sfx={sfx} onChange={(v) => setFee({ vatPlat: v })} label="VAT on platform fee" />
            <VatToggle on={s.vatFlat} sfx={sfx} onChange={(v) => setFee({ vatFlat: v })} label="VAT on flat fee" />
          </div>

          {/* bid increments */}
          <div style={{ marginTop: 14 }}>
            <span style={lbl}>Bid increments (used by Max bid)</span>
            <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
              {[["off", "Off"], ["uk", "UK standard"], ["custom", "Custom"]].map(([k, t]) => (
                <Chip key={k} tiny on={incMode === k} onClick={() => { setFee({ inc: { mode: k, bands } }); sfx.boing(); }}>{t}</Chip>
              ))}
            </div>
            {incMode === "off" && <div style={{ fontWeight: 800, fontSize: 12.5, color: C.brown }}>Max bid shows the exact figure, to the penny.</div>}
            {incMode === "uk" && (
              <div style={{ fontWeight: 800, fontSize: 12.5, color: C.brown, lineHeight: 1.45 }}>
                £5 steps to £50, £10 to £200, then the usual 2-5-8 ladder: £220, £240 … £320, £350, £380, £400, £420, £450, £480, £500, £550 … £1,000, £1,100 …
              </div>
            )}
            {incMode === "custom" && (
              <div>
                <div style={{ fontWeight: 800, fontSize: 12.5, color: C.brown, marginBottom: 7 }}>Copy the house's table: from each price, bids go up by the step.</div>
                {bands.map(([from, step], i) => (
                  <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 1fr 44px", gap: 7, alignItems: "end", marginBottom: 6 }}>
                    <NumField label={i === 0 ? "From" : ""} prefix="£" value={from} onCommit={(v) => setBands(bands.map((b, j) => (j === i ? [v, b[1]] : b)))} />
                    <NumField label={i === 0 ? "Step" : ""} prefix="£" value={step} onCommit={(v) => setBands(bands.map((b, j) => (j === i ? [b[0], v] : b)))} />
                    <button aria-label={`Remove band from £${from}`} onClick={() => { setBands(bands.filter((_, j) => j !== i)); sfx.boing(); }}
                      style={{ height: 44, borderRadius: 12, border: `3px solid ${C.ink}`, background: "#fff", color: C.red, fontWeight: 900, fontSize: 16, cursor: "pointer" }}>✕</button>
                  </div>
                ))}
                <button onClick={() => {
                  const last = bands[bands.length - 1] || [0, 5];
                  setBands([...bands, bands.length ? [last[0] ? last[0] * 2 : 100, last[1] * 2] : [0, 5]]); sfx.boing();
                }} style={{ ...bigBtn, background: "#fff", fontSize: 14, padding: 9, boxShadow: "none" }}>+ Add band</button>
              </div>
            )}
          </div>

          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            {presets.length > 1 && (
              <button onClick={deleteHouse}
                style={{ padding: "11px 15px", borderRadius: 13, border: `3px solid ${C.ink}`, background: "#fff", color: C.red, fontFamily: C.disp, fontSize: 15, cursor: "pointer" }}>Delete</button>
            )}
            <button onClick={closeSheet} style={{ ...bigBtn, flex: 1 }}>Done</button>
          </div>
        </Sheet>
      )}

      {/* ---------- ADD SHEET ---------- */}
      {sheet === "add" && (
        <Sheet title="Track this lot" sub={`${gbp(H)} max bid on ${active.name} · ${gbp(res.total)} all-in. You can change it later.`} onClose={closeSheet}>
          <label style={{ display: "block", marginBottom: 9 }}>
            <span style={lbl}>Name</span>
            <Text value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Lot 214 — oak sideboard" />
          </label>
          <label style={{ display: "block" }}>
            <span style={lbl}>Listing URL (optional)</span>
            <Text value={url} onChange={(e) => setUrl(e.target.value)} placeholder="paste the i-bidder link" inputMode="url" autoCapitalize="off" autoCorrect="off" />
          </label>
          <button onClick={addLot} style={{ ...bigBtn, marginTop: 13, background: C.pink }}>Save to basket</button>
        </Sheet>
      )}

      {/* ---------- EDIT LOT SHEET ---------- */}
      {editLot && (() => {
        const l = editLot, h = lotHammer(l), c = compute(h, l.s);
        const diff = l.sold != null ? compute(l.max, l.s).total - c.total : 0;
        return (
          <Sheet title="Edit lot" onClose={closeSheet}>
            <label style={{ display: "block", marginBottom: 9 }}>
              <span style={lbl}>Name</span>
              <Text value={l.title} onChange={(e) => setLot(l.id, { title: e.target.value })} onBlur={() => { if (!l.title.trim()) setLot(l.id, { title: "Untitled lot" }); }} />
            </label>
            <label style={{ display: "block", marginBottom: 11 }}>
              <span style={lbl}>Listing URL</span>
              <Text value={l.url} onChange={(e) => setLot(l.id, { url: e.target.value })} placeholder="paste the i-bidder link" inputMode="url" autoCapitalize="off" autoCorrect="off" />
            </label>

            <span style={lbl}>Status</span>
            <div style={{ display: "flex", gap: 6, marginBottom: 11 }}>
              {["watching", "won", "lost"].map((k) => (
                <Chip key={k} tiny on={l.status === k} color={l.status === k ? STATUS[k].col : undefined} fg={STATUS[k].fg}
                  onClick={() => { setStatus(l.id, k); if (k === "won" && l.sold == null) setTimeout(() => soldRef.current && soldRef.current.focus(), 50); }}>
                  {STATUS[k].emoji} {STATUS[k].label}
                </Chip>
              ))}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 9 }}>
              <NumField label="Your max bid" prefix="£" value={l.max} onCommit={(v) => setLot(l.id, { max: v })} />
              <NumField label="Went for" prefix="£" value={l.sold} allowEmpty placeholder="not yet" inputRef={soldRef} onCommit={(v) => setLot(l.id, { sold: v })} />
            </div>

            <div style={{ marginTop: 11, background: "#fff", border: `3px solid ${C.ink}`, borderRadius: 14, padding: "10px 12px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                <span style={{ fontWeight: 900, fontSize: 11, letterSpacing: ".1em", textTransform: "uppercase", color: C.brown }}>
                  {l.sold != null ? "All-in at the actual price" : "All-in at your max"}
                </span>
                <span style={{ fontFamily: C.disp, fontSize: 22 }}>{gbp(c.total)}</span>
              </div>
              <div style={{ fontWeight: 800, fontSize: 12, color: C.brown, marginTop: 2, lineHeight: 1.45 }}>
                {gbp(h)} hammer + {gbp(c.bpAmt)} premium + {gbp(c.platAmt)} platform{c.flat ? ` + ${gbp(c.flat)} flat` : ""} + {gbp(c.vat)} VAT
              </div>
              {l.sold != null && Math.abs(diff) > 0.004 && (
                <div style={{ fontWeight: 900, fontSize: 12.5, marginTop: 4, color: diff > 0 ? "#3b7d1c" : C.red }}>
                  {diff > 0 ? `${gbp(diff)} under your max, all-in` : `${gbp(-diff)} over your max, all-in`}
                </div>
              )}
              <div style={{ fontWeight: 800, fontSize: 11.5, color: "rgba(36,26,12,.6)", marginTop: 4 }}>
                Fees as set for {l.preset || "this house"} when you added it: {l.s.bpPct}% premium + {l.s.platPct}% platform.
              </div>
            </div>

            <div style={{ display: "flex", gap: 8, marginTop: 13 }}>
              <button onClick={() => binLot(l.id)}
                style={{ padding: "11px 15px", borderRadius: 13, border: `3px solid ${C.ink}`, background: "#fff", color: C.red, fontFamily: C.disp, fontSize: 15, cursor: "pointer" }}>Bin it</button>
              <button onClick={closeSheet} style={{ ...bigBtn, flex: 1 }}>Done</button>
            </div>
          </Sheet>
        );
      })()}

      {/* ---------- CAP SHEET ---------- */}
      {sheet === "cap" && (
        <Sheet title="Spending cap" sub="Total all-in across everything you haven't lost. Go over and the app shouts at you. Set 0 to switch it off." onClose={closeSheet}>
          <Field label="Cap" prefix="£" value={capDraft} onChange={setCapDraft} sfx={sfx} />
          <button onClick={() => { update(() => ({ cap: num(capDraft) })); setSheet(null); sfx.woohoo(); }} style={{ ...bigBtn, marginTop: 13 }}>Set it</button>
        </Sheet>
      )}

      {/* ---------- TOAST ---------- */}
      {toast && (
        <div role="status" style={{
          position: "fixed", left: 12, right: 12, bottom: "calc(14px + env(safe-area-inset-bottom))", zIndex: 50, maxWidth: 616, margin: "0 auto",
          background: C.ink, color: C.cream, borderRadius: 14, padding: "8px 8px 8px 14px", display: "flex", alignItems: "center", gap: 10,
          fontWeight: 900, fontSize: 14, boxShadow: "0 6px 18px rgba(0,0,0,.25)", animation: "rise .2s ease",
        }}>
          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{toast.msg}</span>
          {toast.action && (
            <button onClick={() => { const fn = toast.action.fn; setToast(null); fn(); }} style={{ background: C.yellow, color: C.ink, border: `2.5px solid ${C.cream}`, borderRadius: 10, minHeight: 40, padding: "0 14px", fontFamily: C.disp, fontSize: 15, cursor: "pointer", flexShrink: 0 }}>
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")).render(<BidOMatic />);

if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol) && !window.storage) {
  window.addEventListener("load", () => { navigator.serviceWorker.register("./sw.js").catch(() => {}); });
}
