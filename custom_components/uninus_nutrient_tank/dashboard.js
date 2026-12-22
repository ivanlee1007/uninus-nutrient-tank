/* UNiNUS Nutrient Tank — Lovelace card (方案 C v3).
 *
 * Vanilla HTMLElement (the proven pattern of the shipped uninus-water-control
 * card — no Lit dependency): layout is header (identity left, anomaly pills
 * right, optional refill chip with switch_position: top) → tank hero (glass
 * cylinder gauge, shipped animation ported 1:1) + water-quality matrix
 * (pH / EC / DO / temperature) → refill control (switch_position: bottom row,
 * top chip, or a metric-grid tile).
 * Adapts to its own width via container queries (wide: hero left + matrix
 * right; narrow: stacked).
 *
 * Configuration lives in the integration (one entry per tank). The gear editor
 * renders the SAME shared field structure the backend serves (config_get →
 * fields + field_types) and saves through config_save with CAS — validation
 * always runs server-side (requirement 3).
 *
 * Display evaluation mirrors the backend alarm rules for rendering only; the
 * backend is authoritative for events, services and binary sensors.
 *
 * XSS note: every dynamic value interpolated into innerHTML/outerHTML passes
 * through esc() (or fmt() for numbers); SVG/icon constants are static literals.
 */
(() => {
  "use strict";

  const TAG = "nutrient-tank-card";
  const DOMAIN = "uninus_nutrient_tank";
  const METRICS = ["ph", "ec", "do", "temp"];
  const MNAME = { ph: "pH", ec: "EC", do: "DO", temp: "水溫" };
  const DP = { ph: 2, ec: 2, do: 2, temp: 1, level: 2 };
  const LEVEL_UNITS = { m: 1.0, cm: 0.01, mm: 0.001 };
  const NUM_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
  const CONFIG_TTL_MS = 60000;
  // Bus event fired by the integration whenever stored tank settings change
  // (WS save / options flow / rename); cards refresh their cache on it.
  const CONFIG_UPDATED_EVENT = `${DOMAIN}_updated`;

  // ------------------------------------------------------------------ helpers
  const fmt = (v, dp) => Number(v).toFixed(dp);

  const esc = (s) => String(s === undefined || s === null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

  function parseNumber(sample) {
    if (!sample) return null;
    const raw = sample.state;
    if (typeof raw !== "string" || !NUM_RE.test(raw.trim())) return null;
    const value = Number(raw.trim());
    return Number.isFinite(value) ? value : null;
  }

  function parseLevel(sample) {
    const value = parseNumber(sample);
    if (value === null || !sample) return null;
    const unit = String(sample.unit || "").trim().toLowerCase();
    const factor = LEVEL_UNITS[unit];
    return factor === undefined ? null : value * factor;
  }

  function stateSample(hass, entityId) {
    if (!entityId || !hass || !hass.states) return null;
    const state = hass.states[entityId];
    if (!state) return null;
    return { state: state.state, unit: state.attributes && state.attributes.unit_of_measurement };
  }

  /** Display-only mirror of the backend alarm rules (alarm.py). */
  function evalDisplay(tank, hass) {
    const values = {};
    const alarms = {};
    for (const key of METRICS) {
      const entityId = tank[`${key}_sensor`];
      const value = parseNumber(stateSample(hass, entityId));
      values[key] = value;
      let fired = false;
      if (entityId && value !== null && tank[`${key}_enabled`] !== false) {
        const low = tank[`${key}_low`];
        const high = tank[`${key}_high`];
        if (low !== undefined && low !== null && value < low) fired = true;
        if (high !== undefined && high !== null && value > high) fired = true;
      }
      alarms[key] = fired;
    }
    const levelEntity = tank.level_sensor;
    const level = levelEntity ? parseLevel(stateSample(hass, levelEntity)) : null;
    values.level = level;
    let levelLow = false;
    let levelHigh = false;
    if (levelEntity && level !== null) {
      const low = tank.level_alarm_low;
      const high = tank.level_alarm_high;
      if (low !== undefined && low !== null && level < low) levelLow = true;
      if (high !== undefined && high !== null && level > high) levelHigh = true;
    }
    const bandLow = tank.refill_low;
    const bandHigh = tank.refill_high;
    let relation = "unknown";
    if (level === null) relation = "unknown";
    else if (bandLow == null || bandHigh == null) relation = "no_band";
    else if (level < bandLow) relation = "below_band";
    else if (level > bandHigh) relation = "above_band";
    else relation = "in_band";
    return { values, alarms, levelLow, levelHigh, relation };
  }

  function rbarGeom(lo, hi) {
    const span = hi - lo;
    const pad = span * 0.18;
    return { min: lo - pad, max: hi + pad, lo, hi };
  }

  function rbarPos(geom, v) {
    return Math.max(0, Math.min(100, ((v - geom.min) / (geom.max - geom.min)) * 100));
  }

  function mapError(err) {
    const text = String((err && err.message) || err || "");
    if (text.includes("unauthorized")) return "需要 Home Assistant 管理員權限才能載入養液桶設定。";
    if (text.includes("entry_not_loaded")) return "養液桶設定條目未載入，請在「裝置與服務」中重新載入。";
    if (text.includes("settings_unavailable")) return "養液桶設定無法讀取（組態損毀），請重新設定條目。";
    if (text.includes("stale_revision")) return "設定已被其他視窗修改，已重新載入最新設定。";
    return text || "無法載入養液桶設定。";
  }

  function animate(el, from, to, dp) {
    if (!el) return;
    const t0 = performance.now();
    const dur = 700;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      el.textContent = fmt(from + (to - from) * e, dp);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // --------------------------------------------------------------------- css
  const CARD_CSS = `
/* ===== palette: shipped water-control tokens (light + dark) + metric accents ===== */
.shell{
  --bg:#F4F6FA; --card:#FFFFFF; --ink:#202735; --muted:#8591A6; --muted-line:#6b7a8d;
  --line:#DCE3EF; --panel:#EDF1F7; --panel-line:#E6EBF3;
  --accent:#00AEEF; --cyan-bg:#DDF6FD; --good:#086352; --good-bg:#D9F4ED;
  --high:#FF3038; --high-bg:#F4DCDD; --high-border:#FF7078; --low:#175a92;
  --neutral:#5F6E82; --neutral-bg:#EDF1F7; --wait:#b45309; --wait-bg:#fbeed9;
  --ph:#6D5AE0; --ph-bg:#ECE9FB; --ec:#00AEEF; --ec-bg:#DDF6FD;
  --do:#0E9F6E; --do-bg:#D9F4ED; --temp:#D97706; --temp-bg:#FBEED9;
  container:card/inline-size;background:var(--bg);color:var(--ink);
  border:1px solid var(--line);border-radius:16px;
  padding:12px 14px 13px;box-shadow:0 14px 35px rgba(20,40,55,.16);
  transition:background .3s,color .3s;
  font:14px/1.45 system-ui,'Microsoft JhengHei',sans-serif;
  -webkit-font-smoothing:antialiased;position:relative;
}
.shell.dark{
  --bg:#17232e; --card:#243442; --ink:#e3eff9; --muted:#b5c7d8; --muted-line:#a3b7c9;
  --line:#496173; --panel:#233648; --panel-line:#39566e;
  --accent:#15638d; --cyan-bg:#25435c; --good:#b3efdc; --good-bg:#274c47;
  --high:#ffd1ca; --high-bg:#623635; --high-border:#8c4a4a; --low:#c3deff;
  --neutral:#d2e3f0; --neutral-bg:#354859; --wait:#ffe0aa; --wait-bg:#574127;
  --ph:#a99df5; --ph-bg:#33305a; --ec:#54c8f5; --ec-bg:#1d4459;
  --do:#4fd6a5; --do-bg:#1d4a41; --temp:#f5b455; --temp-bg:#4d3a20;
  box-shadow:0 14px 35px rgba(0,0,0,.45);
}
*,*::before,*::after{box-sizing:border-box}
[hidden]{display:none!important}
h2,h3,p{margin:0}
button{font:inherit;cursor:pointer}
.shell :focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}

/* ===== header: left identity (crop folded into subtitle) + right anomaly area ===== */
.head{display:flex;align-items:center;gap:9px;flex-wrap:wrap;margin-bottom:10px}
.dropicon{width:30px;height:30px;border-radius:50%;display:grid;place-items:center;flex:none;background:var(--cyan-bg)}
.dropicon svg{width:15px;height:19px}
.dropicon svg path{stroke:#202735;stroke-width:1.4;stroke-linejoin:round;fill:#08B4EE}
.shell.dark .dropicon svg path{stroke:#0e1a24}
.head h2{font-size:17px;font-weight:800;letter-spacing:-.01em}
.head .sub{font-size:11px;color:var(--muted);overflow-wrap:anywhere}
.pill{font-size:10.5px;line-height:1.3;font-weight:700;padding:3px 9px;border-radius:999px;
  background:var(--neutral-bg);color:var(--neutral);white-space:nowrap}
.pill.good{background:var(--good-bg);color:var(--good)}
.pill.high{background:var(--high-bg);color:var(--high)}
.pill.lowv{background:#E3EDF7;color:var(--low)}
.shell.dark .pill.lowv{background:#27405c;color:var(--low)}
.pill.wait{background:var(--wait-bg);color:var(--wait)}
.pill.run{background:var(--cyan-bg);color:#0097d8}
.shell.dark .pill.run{color:#7fd4f5}
.anom-area{margin-left:auto;display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;align-items:center;max-width:100%}

/* ===== header refill chip (switch_position: top, standard mode only) ===== */
/* Bare label+toggle on the shell background — no chip container (per user
   request 2026-12-11): the class remains as a structural/test hook. */
.head-switch{display:flex;align-items:center;gap:7px;flex:none}
.hs-label{font-size:11px;font-weight:700;color:var(--muted-line);white-space:nowrap}
.head-switch .mode-switch{margin-left:0;min-height:20px}

/* ===== layout: narrow = stacked; wide = hero left (width-capped) + metrics right ===== */
.layout{display:flex;flex-direction:column;gap:9px}
.mwrap{min-width:0}
@container card (min-width:720px){
  .layout{display:grid;grid-template-columns:340px minmax(0,1fr);
    grid-template-areas:"hero metrics""footer footer";align-items:stretch}
  .tank-hero{grid-area:hero;display:flex;flex-direction:column}
  .tank-hero .th-body{flex:1}
  .mwrap{grid-area:metrics}
  .t3{grid-area:footer}
  .layout.solo{grid-template-columns:minmax(0,1fr);grid-template-areas:"hero""footer"}
  .layout.nofe{grid-template-areas:"hero metrics"}
  .layout.solo.nofe{grid-template-areas:"hero"}
}

/* ===== cards ===== */
.panel,.mpanel{background:var(--card);border:1px solid var(--line);border-radius:14px;min-width:0;
  box-shadow:0 1px 3px rgba(20,40,55,.06),0 6px 18px rgba(20,40,55,.035)}

/* ===== tank hero card ===== */
.tank-hero{padding:11px 14px 12px}
.tank-hero.alarm{border-color:var(--high-border);box-shadow:0 0 0 1px rgba(255,112,120,.35),0 10px 28px rgba(20,40,55,.05)}
.tank-hero.refilling .th-ic{animation:drop-pulse 1.6s ease-in-out infinite, rise-flash .9s ease-out 1}
@keyframes drop-pulse{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(.88);opacity:.8}}
@keyframes rise-flash{0%{box-shadow:0 0 0 0 rgba(8,180,238,.55)}100%{box-shadow:0 0 0 12px rgba(8,180,238,0)}}
.th-head{display:flex;align-items:center;gap:8px;margin-bottom:2px}
.th-ic{width:27px;height:27px;border-radius:8px;background:var(--cyan-bg);display:grid;place-items:center;flex:none}
.th-ic svg{width:14px;height:18px}
.th-ic svg path{stroke:#202735;stroke-width:1.4;stroke-linejoin:round;fill:#08B4EE}
.shell.dark .th-ic svg path{stroke:#0e1a24}
.th-name{font-size:13.5px;font-weight:700;color:var(--muted-line)}
.th-head .pill{margin-left:auto}
.th-body{display:flex;align-items:center;gap:18px;flex-wrap:wrap}
.th-read{min-width:0;align-self:center}
.th-valrow{display:flex;align-items:baseline;gap:5px;font-variant-numeric:tabular-nums}
.th-valrow .value{font-size:38px;font-weight:800;letter-spacing:-.045em;line-height:1.05}
.th-valrow small{font-size:13px;font-weight:700;color:var(--muted)}
.relation{display:block;font-size:12px;font-weight:600;color:var(--neutral);margin-top:5px}
.relation[data-tone="alarm"]{color:var(--high);font-weight:800}
.relation[data-tone="limit"]{color:var(--low)}
.th-facts{display:flex;flex-direction:column;gap:3px;margin-top:8px;
  font-size:11.5px;color:var(--muted);font-variant-numeric:tabular-nums}
.th-facts b{color:var(--ink);font-weight:700}

/* ===== metric matrix: 2×2, 1-col when very narrow ===== */
.mgrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
@container card (max-width:319px){.mgrid{grid-template-columns:1fr}}
.mpanel{position:relative;padding:10px 13px 11px;overflow:hidden;display:flex;flex-direction:column;gap:7px;--band-c:var(--acc)}
.mpanel::before{content:'';position:absolute;top:0;left:0;right:0;height:3px;background:linear-gradient(90deg,var(--acc),transparent 88%)}
.mpanel[data-m="ph"]{--acc:var(--ph);--acc-bg:var(--ph-bg)}
.mpanel[data-m="ec"]{--acc:var(--ec);--acc-bg:var(--ec-bg)}
.mpanel[data-m="do"]{--acc:var(--do);--acc-bg:var(--do-bg)}
.mpanel[data-m="temp"]{--acc:var(--temp);--acc-bg:var(--temp-bg)}
.mpanel.alarm{border-color:var(--high-border);background:linear-gradient(180deg,var(--high-bg),var(--card) 55%);--band-c:var(--high)}
.mpanel.alarm .mp-val{color:var(--high)}
.mpanel.unbound{border-style:dashed}
.mp-top{display:flex;align-items:center;gap:7px}
.mp-ic{width:26px;height:26px;border-radius:8px;background:var(--acc-bg);color:var(--acc);display:grid;place-items:center;flex:none}
.mp-ic svg{width:15px;height:15px}
.mp-name{font-size:12.5px;font-weight:700;color:var(--muted-line);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.unbound-tag{font-size:9.5px;border:1px dashed var(--line);border-radius:5px;padding:0 4px;color:var(--muted)}
.mp-state{margin-left:auto;flex:none}
.mp-valrow{display:flex;align-items:baseline;gap:4px}
.mp-val{font-size:29px;font-weight:800;letter-spacing:-.045em;line-height:1;font-variant-numeric:tabular-nums}
.mp-unit{font-size:11px;font-weight:700;color:var(--muted)}
/* Two-zone direction indicator left of each value (semantic: rise → green ▲ in
   the upper-left zone, fall → amber ▼ in the lower-left zone). COLLAPSED (no
   blank gap) until a direction is known — the number shifts right when the
   arrow first appears; direction is sticky with a float loop until the next
   change; blanked on load and while a reading is missing. */
.valdir{display:none;grid-template-rows:1fr 1fr;place-items:center;flex:none;
  width:22px;height:40px;align-self:center}
.valdir.show-up,.valdir.show-down{display:inline-grid}
.valdir i{font-style:normal;font-size:15px;font-weight:800;line-height:1;opacity:0;transition:opacity .25s}
.valdir i.up{color:var(--good)}
.valdir i.down{color:var(--wait)}
.valdir.show-up i.up{opacity:1;animation:vd-float-up 1.8s ease-in-out infinite}
.valdir.show-down i.down{opacity:1;animation:vd-float-down 1.8s ease-in-out infinite}
@keyframes vd-float-up{0%,100%{transform:translateY(0);opacity:1}50%{transform:translateY(-2.5px);opacity:.55}}
@keyframes vd-float-down{0%,100%{transform:translateY(0);opacity:1}50%{transform:translateY(2.5px);opacity:.55}}
.mpanel .valdir{width:17px;height:30px}
.mpanel .valdir i{font-size:12px}
.rbar{margin-top:auto}
.rbar-track{position:relative;height:8px;border-radius:4px;background:var(--panel);border:1px solid var(--panel-line)}
/* Ambient layer: slow diagonal flow inside the threshold band, tinted by --band-c
   (accent, or --high when alarming, or --low in compact low state). */
.rbar-band{position:absolute;top:0;bottom:0;border-radius:3px;opacity:.3;
  background:repeating-linear-gradient(115deg,color-mix(in srgb,var(--band-c) 36%,transparent) 0 5px,color-mix(in srgb,var(--band-c) 11%,transparent) 5px 11px);
  animation:rbar-band-flow 3.4s linear infinite}
@keyframes rbar-band-flow{to{background-position:-22px 0}}
.mpanel.alarm .rbar-band{opacity:.35}
.rbar-mark{position:absolute;top:50%;width:13px;height:13px;border-radius:50%;background:var(--acc);color:var(--acc);
  border:2.5px solid var(--card);box-shadow:0 1px 3px rgba(20,40,55,.4);
  transform:translate(-50%,-50%);transition:left .7s cubic-bezier(.2,.7,.25,1),background .3s;
  animation:rbar-mark-breath 2.6s ease-in-out infinite}
/* Ambient layer: breathing halo radiating from the marker dot. */
@keyframes rbar-mark-breath{0%,100%{box-shadow:0 1px 3px rgba(20,40,55,.4),0 0 0 0 color-mix(in srgb,currentColor 42%,transparent)}
  50%{box-shadow:0 1px 3px rgba(20,40,55,.4),0 0 0 5px color-mix(in srgb,currentColor 0%,transparent)}}
.mpanel.alarm .rbar-mark{background:var(--high);color:var(--high);
  box-shadow:0 0 0 3px var(--high-bg),0 1px 4px rgba(20,40,55,.35);
  animation:rbar-mark-alarm 1.35s ease-in-out infinite}
/* Alarm layer: heartbeat pulse layered on the static alarm ring. */
@keyframes rbar-mark-alarm{0%,100%{box-shadow:0 0 0 3px var(--high-bg),0 1px 4px rgba(20,40,55,.35),0 0 0 0 color-mix(in srgb,var(--high) 0%,transparent)}
  50%{box-shadow:0 0 0 3px var(--high-bg),0 1px 4px rgba(20,40,55,.35),0 0 0 6px color-mix(in srgb,var(--high) 32%,transparent)}}
.rbar-ends{display:flex;justify-content:space-between;font-size:10px;color:var(--muted);font-variant-numeric:tabular-nums;margin-top:3px}
.mpanel.unbound .rbar{opacity:.4}
.mpanel.unbound .rbar-mark{animation:none}
/* Event layer (demo 5, bar-card-aligned): on value change the flash sweep LOOPS
   infinitely (4s cycle) until the next change flips its direction — mirroring
   bar-card's infinite ease-out animationbar persistence. (The ▲/▼ direction
   indicator moved to the .valdir zone left of each value.) */
.rbar-flash{position:absolute;inset:0;border-radius:inherit;background:var(--band-c);filter:brightness(.75);
  opacity:0;transform:scaleX(0);transform-origin:left;pointer-events:none}
.rbar-flash.run-inc{animation:rbar-flash-inc 4s ease-out infinite}
.rbar-flash.run-dec{animation:rbar-flash-dec 4s ease-out infinite}
@keyframes rbar-flash-inc{0%{opacity:.5;transform:scaleX(var(--from,.3))}100%{opacity:0;transform:scaleX(1)}}
@keyframes rbar-flash-dec{0%{opacity:0;transform:scaleX(1)}
  55%{opacity:.45;transform:scaleX(calc((1 + var(--to,.3)) / 2))}
  100%{opacity:0;transform:scaleX(var(--to,.3))}}

/* ===== refill switch tile (switch_position: tile) ===== */
/* Neutral accent = "control" semantics, distinct from the sensor accents. */
.mpanel[data-m="refill"]{--acc:var(--neutral);--acc-bg:var(--neutral-bg)}
.mgrid>.mpanel:only-child{grid-column:1/-1}
.rt-row{align-items:center;gap:12px}
.rt-state{font-size:29px}
.mpanel[data-m="refill"].rt-on .rt-state{color:var(--good)}
.rt-toggle{margin-left:0;min-height:30px}
.rt-track{width:46px;height:26px;border-radius:13px}
.rt-track::after{width:20px;height:20px}
.mode-switch[aria-checked="true"] .rt-track::after{transform:translateX(20px);background:#fff}
.rt-entity{margin-top:auto;font-size:10px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}
/* Compact modes: keep the tile's flex-column composition (the compact sensor
   panels switch .mpanel to grid + .mp-top to display:contents) with compact
   sizing. Higher specificity than COMPACT_CARD_CSS wins regardless of order. */
.shell[data-display-mode^="compact"] .mpanel[data-m="refill"]{display:flex;flex-direction:column;gap:5px;padding:5px 9px}
.shell[data-display-mode^="compact"] .mpanel[data-m="refill"] .mp-top{display:flex;align-items:center;gap:5px}
.shell[data-display-mode^="compact"] .mpanel[data-m="refill"] .mp-ic{width:20px;height:20px;border-radius:6px}
.shell[data-display-mode^="compact"] .rt-row{gap:8px}
.shell[data-display-mode^="compact"] .rt-state{font-size:20px}
.shell[data-display-mode^="compact"] .rt-toggle{min-height:24px}
.shell[data-display-mode^="compact"] .rt-track{width:38px;height:22px;border-radius:11px}
.shell[data-display-mode^="compact"] .rt-track::after{width:16px;height:16px}
.shell[data-display-mode^="compact"] .mode-switch[aria-checked="true"] .rt-track::after{transform:translateX(16px)}
.shell[data-display-mode^="compact"] .rt-entity{font-size:9px}

/* ===== footer control row ===== */
.t3{display:flex;gap:10px;align-items:center;flex-wrap:wrap;background:var(--panel);
  border:1px solid var(--panel-line);border-radius:12px;padding:8px 12px}
.sw-row{display:flex;align-items:center;gap:8px;flex:1;min-width:0}
.sw-ic{width:27px;height:27px;border-radius:8px;background:var(--cyan-bg);color:#0097d8;display:grid;place-items:center;flex:none}
.shell.dark .sw-ic{color:#7fd4f5}
.sw-ic svg{width:15px;height:15px}
.sw-name{font-weight:700;font-size:13px;white-space:nowrap}
.sw-mode{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw-state{font-size:11.5px;color:var(--muted-line);font-variant-numeric:tabular-nums;white-space:nowrap}
.mode-switch{display:flex;align-items:center;gap:6px;margin-left:auto;border:0;background:transparent;padding:0;min-height:30px;flex:none}
.mode-switch:disabled{opacity:.45;cursor:not-allowed}
.switch-track{width:34px;height:20px;border-radius:12px;background:var(--line);position:relative;flex:none;transition:background .15s ease}
.switch-track::after{content:'';position:absolute;top:3px;left:3px;width:14px;height:14px;border-radius:50%;background:var(--muted-line);transition:transform .15s ease,background .15s ease}
.mode-switch[aria-checked="true"] .switch-track{background:#155f55}
.mode-switch[aria-checked="true"] .switch-track::after{transform:translateX(14px);background:#fff}
.shell.dark .mode-switch[aria-checked="true"] .switch-track{background:#f4cf5a}
.shell.dark .mode-switch[aria-checked="true"] .switch-track::after{background:#10171b}
.mode-switch[aria-checked="true"] .sw-state{color:var(--good);font-weight:700}

/* ===== glass cylinder gauge — ported 1:1 from shipped water-control card ===== */
.vessel{--level:0%;
  position:relative; display:block; width:70px; height:88px; flex:none;
  border:1.6px solid #86a9af; border-radius:50%/9px;
  background:linear-gradient(180deg,#f8fcfc,#edf4f5);
  box-shadow:0 4px 10px rgba(30,60,70,.14),inset 0 1px 3px rgba(255,255,255,.65); }
.vclip{position:absolute; inset:0; border-radius:inherit; overflow:hidden; z-index:1;}
.water{--vt:#4abec6; --vm:#20a9b7; --vd:#0c768b;
  position:absolute; left:0; right:0; bottom:0;
  background:linear-gradient(180deg,var(--vt),var(--vm) 42%,var(--vd));
  transition:height .7s cubic-bezier(.2,.7,.25,1); }
.water.full{--vt:#2bc793; --vm:#10ae7a; --vd:#087955;}
.water.alert{--vt:#f8878a; --vm:#ee6166; --vd:#b53642;}
.water::before{content:''; position:absolute; inset:0; mix-blend-mode:screen; opacity:.45;
  background:radial-gradient(circle 10px at 34% 42%,rgba(255,255,255,.34),transparent 66%),
             radial-gradient(circle 8px at 68% 66%,rgba(255,255,255,.26),transparent 66%),
             radial-gradient(circle 13px at 50% 88%,rgba(255,255,255,.2),transparent 66%);
  animation:caustic-drift 7s ease-in-out infinite alternate;}
@keyframes caustic-drift{to{transform:translate(3px,-4px) scale(1.05);}}
.water::after{content:''; position:absolute; inset:0; opacity:0; transition:opacity .3s;
  background:repeating-linear-gradient(180deg,transparent 0 9px,rgba(255,255,255,.15) 9px 12px);}
.water.running::after{opacity:1; animation:flow-rise .75s linear infinite;}
@keyframes flow-rise{to{background-position:0 -24px;}}
.bub{position:absolute; left:26%; bottom:2%; width:3.6px; height:3.6px; border-radius:50%; opacity:0;
  background:radial-gradient(circle at 35% 35%,rgba(255,255,255,.95),rgba(255,255,255,.3) 65%,transparent 75%);
  animation:bub-rise 2.6s linear infinite; animation-play-state:paused;}
.bub.b2{left:60%; width:4.6px; height:4.6px; animation-duration:3.3s; animation-delay:-1.4s;}
.water.running .bub{animation-play-state:running;}
@keyframes bub-rise{
  0%{bottom:2%; transform:translateX(0); opacity:0;}
  12%{opacity:.9;}
  50%{transform:translateX(3px);}
  88%{opacity:.5;}
  100%{bottom:94%; transform:translateX(-2px); opacity:0;} }
.ripple{position:absolute; left:0; right:0; top:-6px; height:12px; border-radius:50%; z-index:1;
  background:radial-gradient(ellipse at 50% 38%,#c9f4f1,var(--vt) 74%);
  box-shadow:inset 0 -2px 3px rgba(0,0,0,.22),0 1px 0 rgba(255,255,255,.45);
  animation:surface-sheen 3s ease-in-out infinite alternate;
  transition:opacity .3s;}
.water.full .ripple{background:radial-gradient(ellipse at 50% 38%,#d9f9e8,var(--vt) 74%);}
.water.alert .ripple{background:radial-gradient(ellipse at 50% 38%,#ffe3e2,var(--vt) 74%);}
@keyframes surface-sheen{to{transform:scaleX(1.02); filter:brightness(1.07);}}
.vortex{position:absolute; left:50%; top:50%; width:38px; height:10px; margin:-5px 0 0 -19px; border-radius:50%;
  background:conic-gradient(from 0deg,rgba(255,255,255,0) 0 35deg,rgba(255,255,255,.6) 65deg,rgba(255,255,255,0) 110deg 175deg,rgba(255,255,255,.5) 205deg,rgba(255,255,255,0) 250deg 360deg);
  -webkit-mask:radial-gradient(ellipse 62% 62% at 50% 50%,#000 32%,transparent 78%);
  mask:radial-gradient(ellipse 62% 62% at 50% 50%,#000 32%,transparent 78%);
  animation:vortex-spin 1.15s linear infinite; opacity:0; transition:opacity .3s;}
.water.running .vortex{opacity:1;}
@keyframes vortex-spin{to{transform:rotate(360deg);}}
.sr{position:absolute; left:50%; top:50%; width:9px; height:3.4px; margin:-1.7px 0 0 -4.5px; border-radius:50%;
  border:1.3px solid rgba(255,255,255,.9); opacity:0;}
.water.running .sr{animation:sr-ping .9s ease-out infinite;}
.water.running .sr.s2{animation-delay:.45s;}
@keyframes sr-ping{0%{transform:scale(.4); opacity:.95;}100%{transform:scale(2.6); opacity:0;}}
.sheen{position:absolute; inset:0; border-radius:inherit; z-index:3; pointer-events:none;
  background:linear-gradient(90deg,rgba(255,255,255,.5) 2%,rgba(255,255,255,.06) 16%,transparent 40%,transparent 62%,rgba(255,255,255,.05) 84%,rgba(255,255,255,.42) 98%);}
.sheen::after{content:''; position:absolute; top:9%; bottom:12%; left:11%; width:1.8px; border-radius:2px; background:rgba(255,255,255,.65);}
.rim{position:absolute; left:0; right:0; top:-6.5px; height:14px; border-radius:50%; z-index:4; pointer-events:none;
  border:1.6px solid #86a9af;
  background:linear-gradient(180deg,rgba(255,255,255,.62),rgba(255,255,255,.1) 55%,rgba(140,180,188,.22));
  transition:box-shadow .3s,border-color .3s;}
.vessel.running .rim{border-color:#5fc8ec; box-shadow:0 0 9px rgba(0,174,239,.65);}
.stream{position:absolute; top:5px; left:50%; margin-left:-1.7px; width:3.4px; z-index:5; overflow:hidden;
  border-radius:0 0 2px 2px; opacity:0; transition:opacity .25s;
  background:linear-gradient(180deg,#bfeefc,#39b6e8);
  height:calc(100% - var(--level) + 3px); max-height:calc(100% - 6px);}
.vessel.running .stream{opacity:.95;}
.stream::after{content:''; position:absolute; inset:0;
  background:repeating-linear-gradient(180deg,transparent 0 3px,rgba(255,255,255,.75) 3px 5px,transparent 5px 8px);
  animation:stream-flow .4s linear infinite;}
@keyframes stream-flow{to{background-position:0 8px;}}
.vessel.dry .ripple{opacity:0;}
.vessel{
  --tick-start:6px; --stem-x:13px;
  --low-tick:clamp(1px, var(--low-mark), 100% - 1px);
  --high-tick:clamp(1px, var(--high-mark), 100% - 1px);
  --low-badge:clamp(9px, var(--low-mark), 100% - 9px);
  --high-badge-min:9px;
}
.vessel[data-both-markers]{
  --low-badge:clamp(9px, min(var(--low-mark), (var(--low-mark) + var(--high-mark)) / 2 - 9px), 100% - 27px);
  --high-badge-min:calc(var(--low-badge) + 18px);
}
.vessel .low{--ink:#a32938; --tick:var(--low-tick); --badge:var(--low-badge);}
.vessel .high{--ink:#086352; --tick:var(--high-tick); --badge:clamp(var(--high-badge-min), var(--high-mark), 100% - 9px);}
.vessel-marker{position:absolute; left:var(--tick-start); width:calc(var(--stem-x) - var(--tick-start) + 1px);
  height:2px; z-index:6; color:var(--ink); border-top:2px solid; bottom:calc(var(--tick) - 1px); pointer-events:none;}
.marker-connector{position:absolute; inset:0; z-index:6; pointer-events:none;}
.marker-connector::before,.marker-connector::after{content:''; position:absolute; left:var(--stem-x); background:var(--ink);}
.marker-connector::before{width:1px; bottom:min(var(--tick), var(--badge));
  height:calc(max(var(--tick), var(--badge)) - min(var(--tick), var(--badge)) + 1px);}
.marker-connector::after{right:50%; height:1px; bottom:var(--badge);}
.marker-label{position:absolute; left:50%; z-index:7; transform:translate(-50%,50%);
  font:700 8px/11px system-ui,sans-serif; font-variant-numeric:tabular-nums; color:white; padding:0 2px;
  border-radius:2px; white-space:nowrap; max-width:100%; box-sizing:border-box;
  bottom:var(--badge); background:var(--ink);}
.marker-label[data-value-length="6"]{font-size:8px;}
.marker-label[data-value-length="7"]{font-size:7px;}
.vessel.alert{border-color:var(--high-border); animation:vessel-throb 1.35s ease-in-out infinite;}
@keyframes vessel-throb{0%,100%{box-shadow:0 0 0 0 rgba(255,48,56,0);}50%{box-shadow:0 0 0 1px rgba(255,48,56,.55),0 0 14px rgba(255,48,56,.35);}}
/* Wrapper hugs the scaled vessel's true visual box (rim top -6.5 → base 88,
   ×1.6 = 151.2px) so flex align-items:center can center it against the
   readings column; origin -18px lands the visual at 0.4–151.6px inside. */
.vessel-wrap{position:relative;width:116px;height:152px;flex:none;margin:0 2px 0 0}
.vessel-wrap .vessel{transform:scale(1.6);transform-origin:0 -18px}

/* ===== status / picker / editor ===== */
.notice{padding:26px 16px;text-align:center;color:var(--muted);font-size:13px}
.notice b{color:var(--ink)}
.picker{display:flex;flex-direction:column;gap:6px;padding:8px 0}
.picker button{border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--ink);
  padding:9px 12px;text-align:left;font-weight:600}
.picker button:hover{border-color:var(--accent)}
.pickhint{font-size:11px;color:var(--muted);margin-top:6px}

@media (prefers-reduced-motion:reduce){
  .water,.ripple,.water::before,.water::after,.water.running::after,.water.running .sr,.bub,.vortex,.sr,.stream,.stream::after,.rim,.sheen,.vessel.alert,.tank-hero.refilling .th-ic{animation:none;transition:none}
  .rbar-mark{transition:none;animation:none}
  .rbar-band,.rbar-flash,.valdir i{animation:none}
  .switch-track,.switch-track::after{transition:none}
}
`;

  // Display preferences belong to the Lovelace card, not the tank entry.
  const DISPLAY_MODES = Object.freeze({
    standard: "標準（原版）",
    compact: "緊密・原卡動態",
    compact_tide: "緊密・淡色水位",
    compact_echo: "緊密・前值留影",
  });
  const displayMode = (value) => typeof value === "string" && Object.hasOwn(DISPLAY_MODES, value) ? value : "standard";

  // Card-level option: where the refill switch lives (all display modes).
  // "bottom" = footer strip (default, historical); "top" = compact chip in the
  // card header right (compact mode: the historical header switchbox);
  // "tile" = a switch tile as a member of the metric grid, sized like the
  // pH/EC/DO/temp panels. Only the toggle inside the tile/footer/chip is
  // clickable; placement never changes the switch semantics.
  const SWITCH_POSITIONS = Object.freeze({ bottom: "底下", top: "右上", tile: "網格 tile" });
  const switchPosition = (value) => typeof value === "string" && Object.hasOwn(SWITCH_POSITIONS, value) ? value : "bottom";

  // Scoped by mounting this stylesheet only for compact display modes.
  const COMPACT_CARD_CSS = `
:host{display:block; container:hostcard/inline-size}
.shell{padding:6px 8px 8px; display:flex; flex-direction:column; gap:5px; line-height:1.22; box-shadow:0 2px 7px rgba(28,46,69,.10); border-radius:15px}
.shell.dark{box-shadow:0 2px 7px #0003}
.shell[data-count='4']{min-height:181px}
.head{display:flex; flex-wrap:nowrap; gap:6px; margin:0; min-height:42px}
.head h2{font-size:16px; overflow-wrap:anywhere}
.head .sub{font-size:10.5px; color:var(--muted-line)}
.dropicon{width:29px; height:29px}
.identity{min-width:0; flex:1}
.head .t3{background:none; border:none; padding:0; flex:none}
.sw-name,.sw-mode,.sw-ic,.sw-state{display:none}
.mode-switch{min-height:44px; min-width:45px; justify-content:center}
.switchbox{display:flex; align-items:center; gap:4px; font-size:11px; color:var(--muted-line); font-weight:650}
.anom-area{margin:0; flex:none}
.pill{padding:2px 6px; font-size:10.5px}
.layout,.layout.solo,.layout.nofe,.layout.solo.nofe{flex:1;min-width:0;display:grid;grid-template-columns:minmax(190px,.75fr) minmax(0,1.75fr);grid-template-areas:'hero metrics';gap:6px}
.layout.solo,.layout.solo.nofe{grid-template-columns:1fr;grid-template-areas:'hero'}
/* switch_position bottom: slim refill strip as a grid row under the panels */
.layout.hasfe{grid-template-areas:'hero metrics' 'footer footer'}
.layout.solo.hasfe{grid-template-columns:1fr;grid-template-areas:'hero' 'footer'}
.layout.hasfe .t3{grid-area:footer;padding:3px 9px;border-radius:9px;min-height:0}
.layout.hasfe .mode-switch{min-height:30px}
.tank-hero{grid-area:hero; display:grid; grid-template-columns:70px minmax(0,1fr); align-content:center; gap:2px 9px; padding:6px 8px; border-radius:11px}
.th-body{display:contents}
.th-head{grid-column:2; grid-row:1; margin:0; gap:4px; flex-wrap:wrap}
.th-ic{display:none}
.th-head .pill{margin:0}
.th-name{font-size:11px}
.vessel-wrap{grid-area:1/1/3/2; width:70px; height:84px; margin:4px 0 1px; align-self:center}
.vessel-wrap .vessel{width:100%; height:100%; transform:none}
.th-read{grid-area:2/2/3/3}
.th-valrow{gap:3px}
.th-valrow .value{font-size:clamp(23px,4cqi,32px)}
.th-valrow small{font-size:12px}
.relation{font-size:11px; margin-top:3px}
.th-facts{margin-top:4px; font-size:10.5px; line-height:1.15}
.th-facts span:not(.refill-band){display:none}
.mwrap{grid-area:metrics; display:flex; min-width:0}
.mgrid{width:100%; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); grid-auto-rows:1fr; gap:5px}
.mpanel{display:grid; grid-template-columns:auto minmax(0,1fr) auto; grid-template-rows:min-content min-content; gap:5px 5px; align-content:center; padding:5px 8px; border-radius:10px; overflow:visible; isolation:isolate; background-clip:padding-box}
.mpanel:before{height:2px; left:8px; right:8px; border-radius:2px}
.mp-top{display:contents}
.mp-ic{grid-area:1/1; width:20px; height:20px; border-radius:6px}
.mp-ic svg{width:13px; height:13px}
.mp-name{grid-area:1/2; font-size:12px; align-self:center}
.mp-state{grid-area:1/3; align-self:center}
.mp-valrow{grid-area:2/1/3/4; gap:3px; flex-wrap:nowrap; align-items:baseline}
.mp-val{font-size:22px}
.mp-unit{font-size:10.5px; color:var(--muted-line)}
.rbar{position:absolute; right:9px; bottom:9px; width:30%; margin:0}
.rbar-track{height:5px}
.rbar-mark{width:9px; height:9px; border-width:1.5px}
.shell[data-display-mode^="compact"] .th-valrow .valdir{width:18px;height:28px}
.shell[data-display-mode^="compact"] .th-valrow .valdir i{font-size:13px}
.shell[data-display-mode^="compact"] .mpanel .valdir{width:15px;height:23px}
.shell[data-display-mode^="compact"] .mpanel .valdir i{font-size:10px}
/* Compact visibility boost: the 5px track can't carry the standard stripe recipe
   (diagonals unresolvable, alpha too low) so the bar animations read as "dead".
   Denser + more opaque stripes, faster drift, stronger flash peaks — geometry
   untouched (height comparisons unaffected). */
.shell[data-display-mode^="compact"] .rbar-band{opacity:.5;animation-duration:2.8s;
  background:repeating-linear-gradient(115deg,color-mix(in srgb,var(--band-c) 60%,transparent) 0 4px,color-mix(in srgb,var(--band-c) 22%,transparent) 4px 9px)}
.shell[data-display-mode^="compact"] .mpanel.alarm .rbar-band{opacity:.55}
.shell[data-display-mode^="compact"] .rbar-flash.run-inc{animation-name:rbar-flash-inc-c}
.shell[data-display-mode^="compact"] .rbar-flash.run-dec{animation-name:rbar-flash-dec-c}
@keyframes rbar-flash-inc-c{0%{opacity:.75;transform:scaleX(var(--from,.3))}100%{opacity:0;transform:scaleX(1)}}
@keyframes rbar-flash-dec-c{0%{opacity:0;transform:scaleX(1)}55%{opacity:.65;transform:scaleX(calc((1 + var(--to,.3)) / 2))}100%{opacity:0;transform:scaleX(var(--to,.3))}}
.rbar-ends{display:none}
.mpanel[data-state=low]{background:linear-gradient(180deg,color-mix(in srgb,var(--low) 16%,var(--card)),var(--card) 85%); border-color:color-mix(in srgb,var(--low) 45%,var(--line)); --band-c:var(--low)}
.mpanel[data-state=low] .mp-val{color:var(--low)}
.mpanel[data-state=low] .rbar-mark{background:var(--low);color:var(--low)}
.mpanel[data-state=missing] .rbar-mark{display:none}
.mpanel[data-state=missing]{border-style:dashed}
.tank-hero[data-missing] .water{visibility:hidden}
.tank-hero[data-missing] .vclip{background:repeating-linear-gradient(135deg,transparent 0 5px,#8294a55c 5px 7px)}
.mpanel.alarm .rbar-mark{animation:polite-halo 2.4s ease-in-out infinite}
@keyframes polite-halo{50%{box-shadow:0 0 0 4px color-mix(in srgb,var(--high) 20%,transparent)}
}
.mpanel[data-state=low] .rbar-mark{animation-name:low-halo}
@keyframes low-halo{50%{box-shadow:0 0 0 4px color-mix(in srgb,var(--low) 22%,transparent)}
}
.shell[data-display-mode="compact_tide"] .mpanel::after{content:''; position:absolute; pointer-events:none; z-index:-1; inset:auto 0 0; height:var(--tide,0%); max-height:95%; border-radius:0 0 9px 9px; background:linear-gradient(0deg,color-mix(in srgb,var(--acc) 20%,transparent),color-mix(in srgb,var(--acc) 8%,transparent)); border-top:1px solid color-mix(in srgb,var(--acc) 34%,transparent); transition:height .7s cubic-bezier(.2,.7,.25,1)}
.shell[data-display-mode="compact_tide"] .mpanel[data-state=missing]::after{display:none}
.shell[data-display-mode="compact_tide"] .mpanel[data-state=high]::after{--acc:var(--high)}
.shell[data-display-mode="compact_tide"] .mpanel[data-state=low]::after{--acc:var(--low)}
.wake{display:none}
.shell[data-display-mode="compact_echo"] .wake{display:block; position:absolute; top:50%; width:8px; height:8px; border:1.5px solid var(--acc); border-radius:50%; background:var(--card); opacity:.62; transform:translate(-50%,-50%); transition:left .95s ease}
.shell[data-display-mode="compact_echo"] .mpanel[data-state=missing] .wake{display:none}
.shell[data-display-mode="compact_echo"] .rbar-mark{z-index:1}
.shell[data-display-mode="compact_echo"] .mpanel:not(.alarm)[data-dir] .mp-ic{box-shadow:0 0 0 3px var(--acc-bg)}
@container hostcard (max-width:749px){.shell[data-count='4']{min-height:287px}
.layout,.layout.nofe{grid-template-columns:1fr;grid-template-areas:'hero' 'metrics';grid-template-rows:auto 1fr}
.layout.solo,.layout.solo.nofe{grid-template-areas:'hero';grid-template-rows:auto}
.layout.hasfe{grid-template-areas:'hero' 'metrics' 'footer';grid-template-rows:auto 1fr auto}
.layout.solo.hasfe{grid-template-areas:'hero' 'footer';grid-template-rows:auto auto}
.tank-hero{grid-template-columns:64px minmax(0,1fr); column-gap:12px}
.vessel-wrap{width:60px; height:69px}
.th-head{align-self:end}
.th-valrow .value{font-size:28px}
.mpanel{gap:3px 5px; padding:6px 8px}
.rbar{position:relative; grid-area:3/1/4/4; width:auto; right:auto; bottom:auto; margin:2px 3px 0}
.mp-val{font-size:22px}
.mp-valrow{grid-row:2}
.mpanel:only-child{grid-column:1/-1}
.mgrid{grid-template-columns:repeat(2,minmax(0,1fr))}
.shell:not([data-count='4']) .vessel-wrap{width:55px; height:61px}
.shell:not([data-count='4']) .tank-hero{padding:4px 7px}
.shell:not([data-count='4']) .mpanel{grid-template-columns:auto auto minmax(0,1fr) auto; grid-template-rows:auto auto}
.shell:not([data-count='4']) .mp-valrow{grid-area:1/3}
.shell:not([data-count='4']) .mp-state{grid-area:1/4}
.shell:not([data-count='4']) .rbar{grid-area:2/1/3/5}
}
@container hostcard (max-width:349px){.shell[data-count='4']{min-height:392px}
.shell[data-count='4'] .mgrid{grid-template-columns:1fr}
.shell[data-count='4'] .mpanel{grid-template-columns:21px 28px minmax(55px,1fr) minmax(26px,.75fr) auto; grid-template-rows:auto; gap:4px}
.shell[data-count='4'] .mp-valrow{grid-area:1/3}
.shell[data-count='4'] .rbar{grid-area:1/4; margin:0}
.shell[data-count='4'] .mp-state{grid-area:1/5}
.mp-val{font-size:19px}
.dropicon{width:23px; height:23px}
.switchbox{gap:1px}
.head{gap:4px}
.head h2{font-size:14px}
.marker-label{font-size:8px}
}
@container hostcard (min-width:350px) and (max-width:749px){.mpanel{padding:4px 8px; row-gap:2px}
.tank-hero{padding-block:4px}
.th-facts{margin-top:2px}
.rbar{margin-top:1px}
}
@container hostcard (max-width:310px){.shell[data-count='4'] .mpanel{grid-template-columns:18px 25px minmax(96px,1fr) minmax(14px,.42fr) auto; gap:3px}
.shell[data-count='4']{min-height:405px}
}
@container hostcard (min-width:750px){.mpanel{row-gap:3px}
.shell[data-count='1'],.shell[data-count='0']{min-height:169px}
}
@container hostcard (max-width:749px){.shell[data-count='1']{min-height:231px}
.shell[data-count='0']{min-height:169px}
.shell[data-count='4'] .tank-hero{grid-template-columns:77px minmax(0,1fr)}
.shell[data-count='4'] .vessel-wrap{width:72px; height:77px}
}
@container hostcard (max-width:349px){.shell[data-count='4']{min-height:414px}
}
@container hostcard (max-width:749px){
  .shell:is([data-count='2'],[data-count='3']) .mpanel{grid-template-columns:auto minmax(0,1fr) auto;grid-template-rows:auto auto auto}
  .shell:is([data-count='2'],[data-count='3']) .mp-state{grid-area:1/3}
  .shell:is([data-count='2'],[data-count='3']) .mp-valrow{grid-area:2/1/3/4}
  .shell:is([data-count='2'],[data-count='3']) .rbar{grid-area:3/1/4/4}
}
/* Compact typography: emphasize temperature/level, keep labels comfortably readable. */
.th-name{font-size:15px}
.th-valrow .value{font-size:30px}
.th-valrow small,.mp-unit{font-size:13px}
.mp-name{font-size:16px}
.mp-val{font-size:25px}
.mpanel[data-m='temp'] .mp-val{font-size:27px}
.mpanel{row-gap:1px;padding-block:3px}
@container hostcard (max-width:349px){
  .mp-name{font-size:15px}
  .mp-val{font-size:22px}
  .mpanel[data-m='temp'] .mp-val{font-size:24px}
  .mp-unit{font-size:12px}
  .shell[data-count='4'] .mpanel{grid-template-columns:18px 33px minmax(94px,1fr) minmax(14px,.48fr) auto;column-gap:3px}
}
/* Give the two-row, three-reading dashboard layout more breathing room. */
@container hostcard (min-width:400px) and (max-width:600px){
  .shell[data-count='3'] .layout{row-gap:8px}
  .shell[data-count='3'] .tank-hero{row-gap:4px;padding-block:5px}
  .shell[data-count='3'] .mgrid{row-gap:7px}
  .shell[data-count='3'] .mpanel{row-gap:5px;padding-block:5px}
}
@media(prefers-reduced-motion:reduce){.mpanel.alarm .rbar-mark,.wake,.mpanel:after,.rbar-band,.rbar-flash{animation:none!important; transition:none!important}}
`;

  // Static SVG literals (no dynamic content) — safe to inline.
  const DROP_SVG = `<svg viewBox="0 0 24 24"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>`;
  const METRIC_ICONS = {
    ph: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 3h6M12 3v6l-5.5 9A2 2 0 0 0 8.2 21h7.6a2 2 0 0 0 1.7-3L12 9V3"/><path d="M8 15h8" opacity=".5"/></svg>`,
    ec: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2 5 13h5l-1 9 8-12h-5l1-8z" stroke-linejoin="round"/></svg>`,
    do: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="8" cy="14" r="4"/><circle cx="16" cy="8" r="3"/><circle cx="17" cy="17" r="2"/></svg>`,
    temp: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13.5V5a2 2 0 1 1 4 0v8.5a4.5 4.5 0 1 1-4 0z"/><path d="M12 9v6" stroke-linecap="round"/></svg>`,
  };
  const SW_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10" cy="14" r="5"/><path d="M10 9V5h6v4M15 14h5a2 2 0 0 1 2 2v3" stroke-linecap="round"/><path d="M3 19h6" stroke-linecap="round"/></svg>`;
  const EDITOR_LABELS = {
    name: "養液桶名稱", subtitle: "副標題",
    ph_sensor: "pH 感測器", ec_sensor: "EC 感測器", do_sensor: "DO 感測器",
    temp_sensor: "水溫感測器", level_sensor: "液位感測器", refill_switch: "補水開關",
    scale_max: "量程上限（m）", refill_low: "補水帶下限（m）", refill_high: "補水帶上限（m）",
    level_alarm_low: "液位過低告警（m）", level_alarm_high: "液位過高告警（m）",
    ph_low: "pH 過低警戒", ph_high: "pH 過高警戒", ph_enabled: "啟用 pH 告警",
    ec_low: "EC 過低警戒", ec_high: "EC 過高警戒", ec_enabled: "啟用 EC 告警",
    do_low: "DO 過低警戒", do_high: "DO 過高警戒", do_enabled: "啟用 DO 告警",
    temp_low: "水溫過低警戒", temp_high: "水溫過高警戒", temp_enabled: "啟用水溫告警",
    event_enabled: "發出 HA 事件", event_type: "警報事件類型", recovery_event_type: "恢復事件類型",
    action_service: "動作服務（domain.service）", action_data: "動作資料（JSON 物件）",
  };

  // --------------------------------------------------------------------- card
  class NutrientTankCard extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._hass = null;
      this._config = null;
      this._cfg = null;
      this._meta = null;
      this._error = null;
      this._entries = null;
      this._entryId = null;
      this._displayed = {};
      this._lastDir = {};
      this._dirTimers = {};
      this._cfgFetchedAt = 0;
      this._configPromise = null;
      this._unsubConfigEvents = null;
      this._sig = null;
      this._bound = false;
    }

    static getConfigElement() {
      return document.createElement(EDITOR_TAG);
    }

    static getStubConfig() {
      return { type: `custom:${TAG}` };
    }

    set config(value) {
      this._config = value;
      if (value && value.entry) this._entryId = value.entry;
    }

    get config() {
      return this._config;
    }

    /** Lovelace lifecycle: the dashboard calls setConfig() on create/update. */
    setConfig(config) {
      const prevEntry = this._entryId;
      this.config = config;
      const nextEntry = config && config.entry ? config.entry : prevEntry;
      if (nextEntry !== prevEntry) {
        // Binding changed: drop the cached backend config and refetch.
        this._cfg = null;
        this._meta = null;
        this._cfgFetchedAt = 0;
        this._sig = null;
      }
      this._onHass();
    }

    getCardSize() {
      return 4;
    }

    set hass(value) {
      if (value !== this._hass) {
        this._teardownConfigEvents();
        this._hass = value;
        this._setUpConfigEvents();
      }
      this._onHass();
    }

    get hass() {
      return this._hass;
    }

    connectedCallback() {
      if (!this._bound) {
        // CARD_CSS is a static constant of this module — no dynamic content.
        this.shadowRoot.innerHTML = `<style>${CARD_CSS}</style><div id="root"></div>`;
        this._root = this.shadowRoot.getElementById("root");
        this._root.addEventListener("click", (e) => this._onClick(e));
        this._bound = true;
      }
      this._loadConfig(true);
    }

    disconnectedCallback() {
      for (const timer of Object.values(this._dirTimers)) clearTimeout(timer);
      this._dirTimers = {};
    }

    /** Refresh cached backend settings when any save path announces a change
     *  (EVENT_UPDATED on the bus) — the dialog preview then updates at once. */
    _setUpConfigEvents() {
      const conn = this._hass && this._hass.connection;
      if (!conn || typeof conn.subscribeEvents !== "function" || this._unsubConfigEvents) return;
      conn.subscribeEvents((event) => {
        const data = (event && event.data) || {};
        if (!data.entry_id || data.entry_id === this._entryId) {
          this._cfgFetchedAt = 0;
          this._loadConfig(true);
        }
      }, CONFIG_UPDATED_EVENT).then((unsub) => {
        if (this._unsubConfigEvents === null && this._hass && this._hass.connection === conn) {
          this._unsubConfigEvents = unsub;
        } else if (typeof unsub === "function") {
          try { unsub(); } catch (err) { /* superseded subscription */ }
        }
      }).catch(() => { /* TTL refresh still applies */ });
    }

    _teardownConfigEvents() {
      if (this._unsubConfigEvents) {
        try { this._unsubConfigEvents(); } catch (err) { /* ignore */ }
        this._unsubConfigEvents = null;
      }
    }

    // ---- backend transport -------------------------------------------------
    async _send(type, extra) {
      return this._hass.connection.sendMessagePromise({ type, version: 1, ...extra });
    }

    async _ensureEntries() {
      if (this._entries !== null) return;
      try {
        const res = await this._send(`${DOMAIN}/entries_get`);
        this._entries = res.entries || [];
      } catch (err) {
        this._entries = [];
        this._error = mapError(err);
      }
    }

    async _loadConfig(force) {
      if (!this._hass || !this._hass.connection) return;
      // No usable entry (empty list, or several without a chosen one): the
      // list is already known, so there is nothing to fetch. Returning here
      // (instead of via the promise/finally) breaks the _onHass -> _loadConfig
      // re-entry loop that otherwise spun forever in the picker preview.
      if (Array.isArray(this._entries) && !this._entryId && this._entries.length !== 1) {
        this._cfg = null;
        this._error = null;
        return;
      }
      const now = Date.now();
      if (!force && this._cfg && now - this._cfgFetchedAt < CONFIG_TTL_MS) return;
      if (this._configPromise) return this._configPromise;
      this._configPromise = (async () => {
        try {
          await this._ensureEntries();
          const entryId = this._entryId
            || (this._entries && this._entries.length === 1 ? this._entries[0].entry_id : null);
          if (!entryId) {
            this._cfg = null;
            this._error = null;
            return;
          }
          if (entryId !== this._entryId) this._entryId = entryId;
          const res = await this._send(`${DOMAIN}/config_get`, { entry_id: entryId });
          this._cfg = res.tank;
          this._meta = { revision: res.revision, fields: res.fields || [], field_types: res.field_types || {} };
          this._cfgFetchedAt = Date.now();
          this._error = null;
        } catch (err) {
          this._error = mapError(err);
          this._cfgFetchedAt = Date.now();
        } finally {
          this._configPromise = null;
          // Do NOT null _sig here: a content-identical reload must not force a
          // full re-render. It used to rebuild the DOM every CONFIG_TTL_MS and
          // killed running animations (the looping flash died ~60s after each
          // change). Changed content still re-renders via the natural
          // _signature() diff in _onHass; the picker's 'pick' path nulls _sig
          // explicitly at its call site.
          this._onHass();
        }
      })();
      return this._configPromise;
    }

    // ---- rendering -----------------------------------------------------------
    _title() {
      if (this._config && this._config.title) return String(this._config.title);
      if (this._cfg && this._cfg.name) return String(this._cfg.name);
      const entry = (this._entries || []).find((e) => e.entry_id === this._entryId);
      return entry ? entry.name : "養液桶";
    }

    _subtitle() {
      if (this._cfg && this._cfg.subtitle) return String(this._cfg.subtitle);
      return "水耕養液監測";
    }

    _isDark() {
      return Boolean(this._hass && this._hass.themes && this._hass.themes.darkMode);
    }

    _signature() {
      const t = this._cfg || {};
      return JSON.stringify([
        this._entryId, this._error, this._isDark(), displayMode(this._config?.display_mode),
        // Entries-list state: without it, the loading -> picker/empty view
        // transition after entries_get never re-renders (sig unchanged).
        Array.isArray(this._entries) ? this._entries.length : -1,
        switchPosition(this._config?.switch_position), this._title(),
        t.name, t.subtitle, t.scale_max, t.refill_low, t.refill_high,
        t.level_alarm_low, t.level_alarm_high,
        METRICS.map((k) => [t[`${k}_sensor`], t[`${k}_low`], t[`${k}_high`], t[`${k}_enabled`]]),
        t.level_sensor, t.refill_switch,
      ]);
    }

    _metricState(key, ev) {
      const bound = Boolean(this._cfg && this._cfg[`${key}_sensor`]);
      if (!bound) return "unbound";
      const value = ev.values[key];
      if (value === null) return "unavailable";
      if (ev.alarms[key]) {
        const low = this._cfg[`${key}_low`];
        return low !== undefined && low !== null && value < low ? "low" : "high";
      }
      return "ok";
    }

    _statePillHtml(state) {
      if (state === "ok") return `<span class="pill good mp-state">正常</span>`;
      if (state === "high") return `<span class="pill high mp-state">過高</span>`;
      if (state === "low") return `<span class="pill lowv mp-state">過低</span>`;
      if (state === "unavailable") return `<span class="pill wait mp-state">無讀值</span>`;
      return `<span class="pill mp-state">未綁定</span>`;
    }

    _anomaliesHtml(ev, refillOn) {
      if (displayMode(this._config?.display_mode) !== "standard") {
        const alarms = METRICS.filter((k) => ev.alarms[k]).length + Number(ev.levelLow || ev.levelHigh);
        const missing = ["level", ...METRICS].filter((k) => this._cfg?.[`${k}_sensor`] && ev.values[k] == null).length;
        const text = [alarms ? `${alarms} 項告警` : "", missing ? `${missing} 項無讀值` : ""].filter(Boolean).join(" · ")
          || (refillOn ? "補水中" : "正常");
        return `<span class="pill ${alarms ? "high" : missing ? "wait" : refillOn ? "run" : "good"}">${text}</span>`;
      }
      const pills = [];
      if (ev.levelLow) pills.push(`<span class="pill high">液位過低告警</span>`);
      if (ev.levelHigh) pills.push(`<span class="pill high">液位過高告警</span>`);
      if (refillOn) pills.push(`<span class="pill run">補水中</span>`);
      const active = METRICS.filter((k) => ev.alarms[k]);
      let count = pills.length;
      for (const key of active.slice(0, 2)) {
        const low = this._cfg ? this._cfg[`${key}_low`] : undefined;
        const isBelow = low !== undefined && low !== null && ev.values[key] < low;
        pills.push(`<span class="pill ${isBelow ? "lowv" : "high"}">${MNAME[key]} ${isBelow ? "低於" : "高於"}警戒</span>`);
        count += 1;
      }
      if (active.length > 2) {
        pills.push(`<span class="pill">+${active.length - 2}</span>`);
        count += 1;
      }
      if (count === 0) pills.push(`<span class="pill good">所有警戒正常</span>`);
      return pills.join("");
    }

    _relationFor(ev) {
      switch (ev.relation) {
        case "below_band": return { text: "↓ 低於補水門檻", tone: "alarm" };
        case "above_band": return { text: "↑ 高於補水門檻", tone: "limit" };
        case "in_band": return { text: "水位在補水門檻內", tone: "" };
        case "no_band": return { text: "補水帶未設定", tone: "" };
        default: return { text: "液位讀值無法解析", tone: "" };
      }
    }

    _levelPillHtml(tank, ev, level) {
      if (!tank.level_sensor) return `<span class="pill" data-slot="level-pill">未綁定</span>`;
      if (level === null) return `<span class="pill wait" data-slot="level-pill">無讀值</span>`;
      if (ev.levelLow) return `<span class="pill high" data-slot="level-pill">過低</span>`;
      if (ev.levelHigh) return `<span class="pill high" data-slot="level-pill">過高</span>`;
      return `<span class="pill good" data-slot="level-pill">正常</span>`;
    }

    _markerHtml(side, mark, labelText) {
      if (mark === null) return "";
      // Compact badge text ("低補水 0.30"); the full text with unit stays in
      // the tooltip. Keeps the marker footprint small on the vessel.
      const shortLabel = labelText.endsWith(" m") ? labelText.slice(0, -2) : labelText;
      return `
        <span class="vessel-marker ${side}" aria-hidden="true"></span>
        <span class="marker-connector ${side}" aria-hidden="true"></span>
        <span class="marker-label ${side}" aria-hidden="true" data-value-length="6" title="${esc(labelText)}">${esc(shortLabel)}</span>`;
    }

    _renderFull() {
      const root = this._root;
      if (!root) return;
      // Limit overrides to real tank views; loading/error/picker screens stay unchanged.
      if (this._compactStyle) this._compactStyle.remove();
      const dark = this._isDark();

      if (this._error && !this._cfg) {
        root.innerHTML = `<div class="shell${dark ? " dark" : ""}"><div class="notice"><b>養液桶狀態卡</b><br>${esc(this._error)}</div></div>`;
        return;
      }
      if (!this._entryId && this._entries && this._entries.length > 1) {
        root.innerHTML = `<div class="shell${dark ? " dark" : ""}">
          <div class="head"><span class="dropicon" aria-hidden="true">${DROP_SVG}</span>
            <div><h2>養液桶狀態卡</h2><div class="sub">請選擇要綁定的養液桶</div></div></div>
          <div class="picker">${this._entries.map((entry) =>
            `<button type="button" data-act="pick" data-entry="${esc(entry.entry_id)}">${esc(entry.name)}${entry.loaded ? "" : "（未載入）"}</button>`).join("")}</div>
          <div class="pickhint">提示：在卡片 YAML 加入 <code>entry: &lt;entry_id&gt;</code> 可固定綁定。</div>
        </div>`;
        return;
      }
      if (!this._cfg && Array.isArray(this._entries) && this._entries.length === 0) {
        root.innerHTML = `<div class="shell${dark ? " dark" : ""}"><div class="notice"><b>養液桶狀態卡</b><br>尚無養液桶設定。請先在「設定 → 裝置與服務 → UNiNUS Nutrient Tank」建立養液桶，再新增本卡。</div></div>`;
        return;
      }
      if (!this._cfg) {
        root.innerHTML = `<div class="shell${dark ? " dark" : ""}"><div class="notice">載入養液桶設定中…</div></div>`;
        return;
      }

      const tank = this._cfg;
      const mode = displayMode(this._config?.display_mode);
      const compact = mode !== "standard";
      const swPos = switchPosition(this._config?.switch_position);
      const ev = evalDisplay(tank, this._hass);
      const refillEntity = tank.refill_switch;
      const refillState = refillEntity && this._hass.states ? this._hass.states[refillEntity] : null;
      const refillOn = Boolean(refillState && refillState.state === "on");
      const scale = tank.scale_max;
      const level = ev.values.level;
      const bandLow = tank.refill_low;
      const bandHigh = tank.refill_high;
      const hasBand = bandLow != null && bandHigh != null;
      const pct = level !== null && scale ? Math.max(0, Math.min(100, (level / scale) * 100)) : 0;
      const lowMark = hasBand && scale ? Math.max(0, Math.min(100, (bandLow / scale) * 100)) : null;
      const highMark = hasBand && scale ? Math.max(0, Math.min(100, (bandHigh / scale) * 100)) : null;
      const rel = this._relationFor(ev);
      const levelAlarm = ev.levelLow || ev.levelHigh;
      const refilling = refillOn && !ev.levelLow;

      // Unbound metrics are hidden entirely (required items stay: header + level hero).
      const boundMetrics = METRICS.filter((key) => Boolean(tank[`${key}_sensor`]));
      const metricPanels = boundMetrics.map((key) => {
        const bound = Boolean(tank[`${key}_sensor`]);
        const state = this._metricState(key, ev);
        const value = ev.values[key];
        const sample = bound ? stateSample(this._hass, tank[`${key}_sensor`]) : null;
        const unit = sample && sample.unit ? sample.unit : "";
        const lo = tank[`${key}_low`];
        const hi = tank[`${key}_high`];
        const hasThr = lo != null && hi != null;
        const geom = hasThr ? rbarGeom(lo, hi) : null;
        const markPos = geom && value !== null ? rbarPos(geom, value) : 50;
        const bandStyle = geom
          ? `left:${rbarPos(geom, geom.lo)}%;width:${rbarPos(geom, geom.hi) - rbarPos(geom, geom.lo)}%`
          : "left:0;width:0";
        const endLo = hasThr ? fmt(lo, key === "temp" ? 0 : 1) : "–";
        const endHi = hasThr ? fmt(hi, key === "temp" ? 0 : 1) : "–";
        return `
        <div class="mpanel ${state === "unbound" ? "unbound" : ""} ${ev.alarms[key] ? "alarm" : ""}" data-m="${key}" title="${esc(MNAME[key])}">
          <div class="mp-top">
            <span class="mp-ic">${METRIC_ICONS[key]}</span>
            <span class="mp-name">${esc(MNAME[key])}${state === "unbound" ? `<span class="unbound-tag">未綁定</span>` : ""}</span>
            ${this._statePillHtml(state)}
          </div>
          <div class="mp-valrow">
            <span class="valdir${this._lastDir[key] ? ` show-${this._lastDir[key]}` : ""}" data-vk="${key}" aria-hidden="true"><i class="up">▲</i><i class="down">▼</i></span>
            <span class="mp-val" data-val="${key}">${state === "unbound" || value === null ? "—" : fmt(value, DP[key])}</span>
            <span class="mp-unit">${esc(unit)}</span>
          </div>
          <div class="rbar">
            <div class="rbar-track">
              <div class="rbar-band" style="${bandStyle}"></div>
              <div class="rbar-mark" style="left:${markPos}%;${value === null || !bound ? "opacity:.35" : ""}"></div>
              <span class="rbar-flash" aria-hidden="true"></span>
              ${mode === "compact_echo" && hasThr ? `<span class="wake" aria-hidden="true" style="left:${markPos}%"></span>` : ""}
            </div>
            <div class="rbar-ends"><span>${endLo}</span><span></span><span>${endHi}</span></div>
          </div>
        </div>`;
      }).join("");

      const alarmLow = tank.level_alarm_low;
      const alarmHigh = tank.level_alarm_high;
      const alarmFacts = alarmLow == null && alarmHigh == null
        ? "—"
        : `${alarmLow == null ? "" : `&lt;${fmt(alarmLow, 2)}`}${alarmLow != null && alarmHigh != null ? " / " : ""}${alarmHigh == null ? "" : `&gt;${fmt(alarmHigh, 2)}`}`;

      // Hide unset/unconfigured items; the header and the level hero are required.
      const factItems = [];
      if (scale != null) factItems.push(`<span>量程 <b>${fmt(0, 2)} – ${esc(fmt(scale, 2))} m</b></span>`);
      if (hasBand) factItems.push(`<span class="refill-band">補水帶 <b>${esc(fmt(bandLow, 2))} – ${esc(fmt(bandHigh, 2))} m</b></span>`);
      if (alarmLow != null || alarmHigh != null) factItems.push(`<span>告警 <b>${alarmFacts}</b></span>`);
      const factsHtml = factItems.length ? `<div class="th-facts">${factItems.join("")}</div>` : "";
      const showRel = Boolean(tank.level_sensor) && hasBand;
      // Switch placement (uniform across display modes):
      //   +top   → standard: header chip / compact: switchbox in the header
      //   +tile  → switch tile as a member of the metric grid (both modes)
      //   +bottom (default) → footer strip inside the layout (compact: hasfe row)
      const headerFooter = compact && swPos === "top";
      const headerChip = Boolean(refillEntity) && !compact && swPos === "top";
      const tileInGrid = Boolean(refillEntity) && swPos === "tile";
      const footerInLayout = Boolean(refillEntity) && swPos === "bottom";
      const refillTileHtml = tileInGrid
        ? `<div class="mpanel refill-tile" data-m="refill">
            <div class="mp-top">
              <span class="mp-ic">${SW_SVG}</span>
              <span class="mp-name">補水開關</span>
              <span class="pill mp-state">手動</span>
            </div>
            <div class="mp-valrow rt-row">
              <span class="mp-val rt-state" data-slot="sw-state">${refillOn ? "運轉中" : "關閉"}</span>
              <button class="mode-switch rt-toggle" type="button" role="switch" data-act="refill"
                aria-checked="${refillOn}" aria-label="補水開關">
                <span class="switch-track rt-track" aria-hidden="true"></span>
              </button>
            </div>
            <div class="rt-entity">${esc(refillEntity)}</div>
          </div>`
        : "";
      const mgridHtml = metricPanels + refillTileHtml;
      const mwrapHtml = mgridHtml ? `<div class="mwrap"><div class="mgrid">${mgridHtml}</div></div>` : "";
      const layoutCls = ["layout"];
      if (!boundMetrics.length && !tileInGrid) layoutCls.push("solo");
      if (!footerInLayout && !compact) layoutCls.push("nofe");
      if (footerInLayout) layoutCls.push("hasfe");
      const footerHtml = refillEntity
        ? `<footer class="t3">
            <div class="sw-row${compact ? " switchbox" : ""}">
              ${compact ? `<span aria-hidden="true">補水</span>` : ""}
              <span class="sw-ic" aria-hidden="true">${SW_SVG}</span>
              <span class="sw-name">補水開關</span>
              <span class="sw-mode">手動模式 · ${esc(refillEntity)}</span>
              <button class="mode-switch" type="button" role="switch" data-act="refill"
                aria-checked="${refillOn}" aria-label="補水開關">
                <span class="sw-state" data-slot="sw-state">${refillOn ? "運轉中" : "關閉"}</span>
                <span class="switch-track" aria-hidden="true"></span>
              </button>
            </div>
          </footer>`
        : "";
      // Standard mode + "top" position: compact refill chip in the header
      // (right of the anomaly pills); the footer strip is not rendered.
      const headerSwitchHtml = headerChip
        ? `<div class="head-switch" title="手動模式 · ${esc(refillEntity)}">
            <span class="hs-label" aria-hidden="true">補水</span>
            <button class="mode-switch" type="button" role="switch" data-act="refill"
              aria-checked="${refillOn}" aria-label="補水開關">
              <span class="switch-track" aria-hidden="true"></span>
            </button>
          </div>`
        : "";

      // All dynamic interpolations below pass through esc() or fmt(); the rest
      // is fixed markup of this module (see the XSS note in the file header).
      root.innerHTML = `
      <div class="shell${dark ? " dark" : ""}" data-display-mode="${mode}" data-switch-position="${swPos}" data-count="${boundMetrics.length}" aria-label="${esc(this._title())} 狀態卡">
        <header class="head">
          <span class="dropicon" aria-hidden="true">${DROP_SVG}</span>
          <div class="identity">
            <h2>${esc(this._title())}</h2>
            <div class="sub">${esc(this._subtitle())}</div>
          </div>
          <div class="anom-area" role="status" aria-live="polite">${this._anomaliesHtml(ev, refillOn)}</div>
          ${headerSwitchHtml}
          ${headerFooter ? footerHtml : ""}
        </header>
        <div class="${layoutCls.join(" ")}">
          <div class="panel tank-hero ${levelAlarm ? "alarm" : ""} ${refilling ? "refilling" : ""}">
            <div class="th-head">
              <span class="th-ic" aria-hidden="true">${DROP_SVG}</span>
              <span class="th-name">液位深度</span>
              ${this._levelPillHtml(tank, ev, level)}
            </div>
            <div class="th-body">
              <div class="vessel-wrap">
                <span class="vessel ${levelAlarm ? "alert" : ""} ${refilling ? "running" : ""} ${level !== null && level <= 0.01 ? "dry" : ""}"
                  data-slot="vessel" role="meter"
                  aria-valuemin="0"${scale != null ? ` aria-valuemax="${esc(fmt(scale, 2))}"` : ""}${level !== null ? ` aria-valuenow="${fmt(level, 2)}"` : ""}
                  aria-label="${scale != null ? `水位量程：0–${esc(fmt(scale, 2))} m` : "水位量程"}"
                  ${lowMark !== null && highMark !== null ? "data-both-markers" : ""}
                  style="--level:${pct}%;${lowMark !== null ? `--low-mark:${lowMark}%;` : ""}${highMark !== null ? `--high-mark:${highMark}%;` : ""}">
                  <span class="vclip"><span class="water ${level !== null && hasBand && level >= bandHigh ? "full" : ""} ${level !== null && hasBand && level < bandLow ? "alert" : ""} ${refilling ? "running" : ""}" data-slot="water" style="height:${pct}%">
                    <span class="bub b1"></span><span class="bub b2"></span>
                    <span class="ripple"><span class="vortex"></span><span class="sr"></span><span class="sr s2"></span></span>
                  </span></span>
                  <span class="sheen"></span><span class="stream"></span><span class="rim"></span>
                  ${this._markerHtml("low", lowMark, `低補水 ${bandLow != null ? fmt(bandLow, 2) : "?"} m`)}
                  ${this._markerHtml("high", highMark, `高補水 ${bandHigh != null ? fmt(bandHigh, 2) : "?"} m`)}
                </span>
              </div>
              <div class="th-read">
                <div class="th-valrow"><span class="valdir${this._lastDir.level ? ` show-${this._lastDir.level}` : ""}" data-vk="level" aria-hidden="true"><i class="up">▲</i><i class="down">▼</i></span><span class="value" data-val="level">${level === null ? "—" : fmt(level, DP.level)}</span><small> m</small></div>
                ${showRel ? `<span class="relation" data-slot="relation" data-tone="${rel.tone}">${esc(rel.text)}</span>` : ""}
                ${factsHtml}
              </div>
            </div>
          </div>
          ${mwrapHtml}
          ${footerInLayout ? footerHtml : ""}
        </div>
      </div>`;
      if (compact) {
        this._compactStyle ||= Object.assign(document.createElement("style"), { textContent: COMPACT_CARD_CSS });
        this.shadowRoot.append(this._compactStyle);
      }
      this._displayed = {};
    }

    _onHass() {
      if (!this._hass || !this._root) return;
      if (Date.now() - this._cfgFetchedAt > CONFIG_TTL_MS && !this._configPromise) {
        this._loadConfig(false);
      }
      const sig = this._signature();
      if (sig !== this._sig || !this._root.querySelector(".shell")) {
        this._sig = sig;
        this._renderFull();
      }
      if (this._cfg) this._updateLive();
    }

    /** Event pulse on a metric tile: the looping flash sweep (direction-aware
     *  ▲/▼ now lives in the .valdir zone left of the value, not on the bar). */
    _fireMetricPulse(panel, geom, value, up) {
      const position = rbarPos(geom, value);
      const flash = panel.querySelector(".rbar-flash");
      if (!flash) return;
      flash.style.setProperty("--from", (position / 100).toFixed(3));
      flash.style.setProperty("--to", (position / 100).toFixed(3));
      flash.classList.remove("run-inc", "run-dec");
      void flash.offsetWidth;
      flash.classList.add(up ? "run-inc" : "run-dec");
    }

    /** Apply the sticky two-zone direction indicator for one value key.
     *  `hidden` blanks the zone (missing reading) without forgetting the last
     *  direction; otherwise the class comes from _lastDir (survives re-renders). */
    _applyValDir(root, key, hidden) {
      const vd = root.querySelector(`.valdir[data-vk="${key}"]`);
      if (vd) vd.className = "valdir" + (!hidden && this._lastDir[key] ? ` show-${this._lastDir[key]}` : "");
    }

    /** Targeted updates that preserve CSS transitions and animations. */
    _updateLive() {
      const root = this._root;
      const tank = this._cfg;
      const ev = evalDisplay(tank, this._hass);
      const compact = displayMode(this._config?.display_mode) !== "standard";
      const scale = tank.scale_max;
      const level = ev.values.level;
      const bandLow = tank.refill_low;
      const bandHigh = tank.refill_high;
      const hasBand = bandLow != null && bandHigh != null;
      const refillEntity = tank.refill_switch;
      const refillState = refillEntity && this._hass.states ? this._hass.states[refillEntity] : null;
      const refillOn = Boolean(refillState && refillState.state === "on");
      const refilling = refillOn && !ev.levelLow;
      const levelAlarm = ev.levelLow || ev.levelHigh;

      const vessel = root.querySelector('[data-slot="vessel"]');
      const water = root.querySelector('[data-slot="water"]');
      if (vessel && water) {
        const pct = level !== null && scale ? Math.max(0, Math.min(100, (level / scale) * 100)) : 0;
        vessel.style.setProperty("--level", `${pct}%`);
        water.style.height = `${pct}%`;
        if (level !== null) vessel.setAttribute("aria-valuenow", fmt(level, 2));
        water.classList.toggle("full", level !== null && hasBand && level >= bandHigh);
        water.classList.toggle("alert", level !== null && hasBand && level < bandLow);
        water.classList.toggle("running", refilling);
        vessel.classList.toggle("alert", levelAlarm);
        vessel.classList.toggle("running", refilling);
        vessel.classList.toggle("dry", level !== null && level <= 0.01);
        const hero = root.querySelector(".tank-hero");
        if (hero) {
          hero.classList.toggle("refilling", refilling);
          if (compact) {
            hero.classList.toggle("alarm", levelAlarm);
            hero.toggleAttribute("data-missing", level === null);
            if (level === null) vessel.removeAttribute("aria-valuenow");
          }
        }
      }
      const relEl = root.querySelector('[data-slot="relation"]');
      if (relEl) {
        const rel = this._relationFor(ev);
        relEl.textContent = rel.text;
        relEl.dataset.tone = rel.tone;
      }
      const pillSlot = root.querySelector('[data-slot="level-pill"]');
      if (pillSlot) pillSlot.outerHTML = this._levelPillHtml(tank, ev, level);

      const anom = root.querySelector(".anom-area");
      if (anom) anom.innerHTML = this._anomaliesHtml(ev, refillOn);

      for (const key of METRICS) {
        const panel = root.querySelector(`.mpanel[data-m="${key}"]`);
        if (!panel) continue;
        const value = ev.values[key];
        const state = this._metricState(key, ev);
        panel.classList.toggle("alarm", Boolean(ev.alarms[key]));
        if (compact) panel.dataset.state = state === "unavailable" ? "missing" : state;
        const stateEl = panel.querySelector(".mp-state");
        if (stateEl) stateEl.outerHTML = this._statePillHtml(state);
        const valEl = panel.querySelector("[data-val]");
        const prev = this._displayed[key];
        let changed = false;
        if (value === null || value === undefined) {
          if (valEl) valEl.textContent = "—";
          this._displayed[key] = null;
          if (compact) delete panel.dataset.dir;
          // No reading: stop the looping flash — a sweeping bar over a missing
          // sensor is noise (bar-card keeps looping on NaN; we deliberately don't).
          const looping = panel.querySelector(".rbar-flash.run-inc, .rbar-flash.run-dec");
          if (looping) looping.classList.remove("run-inc", "run-dec");
          this._applyValDir(root, key, true); // blank the zone, keep _lastDir
        } else if (prev === undefined || prev === null) {
          if (valEl) valEl.textContent = fmt(value, DP[key]);
          this._displayed[key] = value;
          this._applyValDir(root, key); // restore sticky direction (re-render/recovery)
        } else if (Math.abs(prev - value) > 1e-9) {
          animate(valEl, prev, value, DP[key]);
          panel.dataset.dir = value > prev ? "up" : "down";
          clearTimeout(this._dirTimers[key]);
          this._dirTimers[key] = setTimeout(() => { delete panel.dataset.dir; }, 2600);
          this._displayed[key] = value;
          this._lastDir[key] = value > prev ? "up" : "down";
          this._applyValDir(root, key);
          changed = true;
        }
        const lo = tank[`${key}_low`];
        const hi = tank[`${key}_high`];
        if (lo != null && hi != null) {
          const geom = rbarGeom(lo, hi);
          const mark = panel.querySelector(".rbar-mark");
          if (mark && value !== null) {
            const position = `${rbarPos(geom, value)}%`;
            if (compact) {
              panel.style.setProperty("--tide", position);
              const wake = panel.querySelector(".wake");
              if (wake && (prev == null || mark.style.left !== position)) {
                wake.style.left = prev == null ? position : mark.style.left;
              }
            }
            mark.style.left = position;
            mark.style.opacity = "1";
            if (changed) this._fireMetricPulse(panel, geom, value, value > prev);
          }
        }
      }

      const lvlEl = root.querySelector('[data-val="level"]');
      if (lvlEl) {
        const prev = this._displayed.level;
        if (level === null || level === undefined) {
          lvlEl.textContent = "—";
          this._displayed.level = null;
          this._applyValDir(root, "level", true);
        } else if (prev !== undefined && prev !== null && Math.abs(prev - level) > 1e-9) {
          animate(lvlEl, prev, level, DP.level);
          this._displayed.level = level;
          this._lastDir.level = level > prev ? "up" : "down";
          this._applyValDir(root, "level");
        } else if (prev === undefined || prev === null) {
          lvlEl.textContent = fmt(level, DP.level);
          this._displayed.level = level;
          this._applyValDir(root, "level");
        }
      }

      const swBtn = root.querySelector('[data-act="refill"]');
      const swState = root.querySelector('[data-slot="sw-state"]');
      if (swBtn) swBtn.setAttribute("aria-checked", String(refillOn));
      if (swState) swState.textContent = refillEntity ? (refillOn ? "運轉中" : "關閉") : "—";
      const rtTile = root.querySelector('.mpanel[data-m="refill"]');
      if (rtTile) rtTile.classList.toggle("rt-on", refillOn);
    }

    // ---- events ----------------------------------------------------------------
    _onClick(e) {
      const target = e.target.closest("[data-act]");
      if (!target) return;
      const act = target.dataset.act;
      if (act === "pick") {
        this._entryId = target.dataset.entry;
        this._cfg = null;
        this._sig = null;
        this._loadConfig(true);
      } else if (act === "refill") {
        const entity = this._cfg && this._cfg.refill_switch;
        if (!entity || target.disabled) return;
        const state = this._hass.states[entity];
        const on = Boolean(state && state.state === "on");
        this._hass.callService("switch", on ? "turn_off" : "turn_on", { entity_id: entity });
      }
    }

  }

  // ------------------------------------------------------------------- editor
  // Native HA settings UI: rendered inside Lovelace's card editor dialog (the
  // pencil icon in dashboard edit mode) via getConfigElement() — the standard
  // HA pattern, same as uninus-water-control. Per development requirement 3,
  // the editor uses the BACKEND's field structure and settings logic: the
  // fields/field_types come from the integration's single schema table and
  // saves go through the same WS API + CAS validation the options flow uses.
  // Entry binding and display mode are card-level fields saved through config-changed.
  const EDITOR_TAG = `${TAG}-editor`;

  const EDITOR_CSS = `
:host{display:block}
.settings{container:editor/inline-size;color:var(--primary-text-color,#1c2b36);font-size:14px;line-height:1.5;padding:2px}
.notice{padding:18px 6px;color:var(--secondary-text-color,#5b7286);font-size:13px}
.notice.err{color:var(--error-color,#b3261e)}
.esec{margin-bottom:14px}
/* ---- tab bar ---- */
.etabs{display:flex;flex-wrap:wrap;gap:0;border-bottom:1px solid var(--divider-color,#cddce7);margin:0 0 14px}
.etabs button{flex:1 0 auto;appearance:none;background:transparent;border:none;border-bottom:2px solid transparent;padding:8px 10px 7px;color:var(--secondary-text-color,#5b7286);font-weight:600;font-size:13px;font-family:inherit;cursor:pointer}
.etabs button:hover:not([aria-selected=true]){color:var(--primary-text-color,#1c2b36)}
.etabs button[aria-selected=true]{border-bottom-color:var(--primary-color,#075f92);color:var(--primary-text-color,#1c2b36)}
.etabs button:focus-visible{outline:2px solid var(--primary-color,#075f92);outline-offset:-2px;border-radius:4px}
.epane{min-width:0}
/* ---- field grid ---- */
.efields{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:6px}
.efield{display:flex;flex-direction:column;gap:5px;min-width:0}
.efield>label{font-size:12px;color:var(--secondary-text-color,#5b7286);font-weight:600;overflow-wrap:anywhere}
.efield input[type=text],.efield input[type=number],.efield textarea{width:100%;box-sizing:border-box;border:1px solid var(--divider-color,#cddce7);border-radius:8px;padding:8px 9px;font-size:13px;font-family:inherit;background:var(--card-background-color,#fff);color:var(--primary-text-color,#1c2b36)}
.efield input:focus,.efield textarea:focus{outline:2px solid var(--primary-color,#075f92);outline-offset:1px}
.efield textarea{min-height:72px;resize:vertical;font-family:ui-monospace,Consolas,monospace}
.edisplay{margin-bottom:12px}
.edisplay label:not(:first-child){margin-top:8px}
.edisplay select{width:100%;min-height:44px;border:1px solid var(--divider-color,#cddce7);border-radius:8px;
  padding:6px 9px;background:var(--card-background-color,#fff);color:var(--primary-text-color,#1c2b36);font:inherit}
.efield.wide{grid-column:1/-1}
.efields.stack{grid-template-columns:1fr}
.eservice{grid-column:1/-1;min-width:0;max-width:100%;--service-control-padding:0;--settings-row-content-width:100%}
.eservice ha-service-control{display:block;max-width:100%;min-width:0}
.efield ha-entity-picker,.efield ha-selector{display:block;width:100%;min-width:0;min-height:42px}
.boolwrap{display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--secondary-text-color,#5b7286);min-height:38px}
/* ---- metric blocks (水質警戒) ---- */
.emetric{margin-bottom:16px}
.emetric:last-child{margin-bottom:4px}
.emetric-name{font-size:12.5px;font-weight:800;color:var(--primary-text-color,#1c2b36);margin-bottom:7px}
.emetric-fields{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.ef{display:flex;flex-direction:column;gap:5px;min-width:0}
.ef>span{font-size:11.5px;color:var(--secondary-text-color,#5b7286);font-weight:600}
.ef input[type=number]{width:100%;box-sizing:border-box;border:1px solid var(--divider-color,#cddce7);border-radius:8px;padding:8px 9px;font-size:13px;font-family:inherit;background:var(--card-background-color,#fff);color:var(--primary-text-color,#1c2b36)}
.ef input[type=number]:focus{outline:2px solid var(--primary-color,#075f92);outline-offset:1px}
@container editor (max-width:470px){.emetric-fields{grid-template-columns:1fr}}
/* ---- entry binding ---- */
.eentries{display:flex;flex-direction:column;gap:7px}
.eentries label{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--primary-text-color,#1c2b36)}
.erow-static{font-size:13px;font-weight:600;color:var(--primary-text-color,#1c2b36);background:var(--secondary-background-color,#f4f7f9);border:1px solid var(--divider-color,#cddce7);border-radius:8px;padding:8px 11px;display:inline-block}
.ehint{font-size:11.5px;color:var(--secondary-text-color,#5b7286);margin:8px 0 0}
/* ---- save bar ---- */
.esave{position:sticky;bottom:0;display:flex;align-items:center;gap:12px;margin-top:14px;padding:12px 2px;border-top:1px solid var(--divider-color,#cddce7);background:var(--card-background-color,#fff);flex-wrap:wrap}
.esave button{border:1px solid var(--primary-color,#075f92);border-radius:9px;padding:8px 16px;background:var(--primary-color,#075f92);color:#fff;font-size:13px;font-weight:700;font-family:inherit;cursor:pointer}
.esave button:disabled{opacity:.5;cursor:not-allowed}
.estatus{font-size:12.5px;color:var(--secondary-text-color,#5b7286);overflow-wrap:anywhere}
.estatus.err{color:var(--error-color,#b3261e)}
.estatus.ok{color:var(--success-color,#2e7d32)}
`;

  // Tab layout: 分門別類、分標籤顯示. Fields not listed in any tab fall into a
  // defensive 其他 pane so backend-added fields stay reachable.
  const EDITOR_TABS = [
    { id: "display", label: "顯示", entry: true, fields: ["name", "subtitle"] },
    { id: "sensors", label: "感測器", fields: ["ph_sensor", "ec_sensor", "do_sensor", "temp_sensor", "level_sensor"] },
    { id: "level", label: "液位與補水", fields: ["scale_max", "refill_low", "refill_high", "level_alarm_low", "level_alarm_high", "refill_switch"] },
    { id: "water", label: "水質警戒", metrics: ["ph", "ec", "do", "temp"] },
    { id: "automation", label: "事件與服務", stack: true, fields: ["event_enabled", "event_type", "recovery_event_type", "action_service", "action_data"] },
  ];

  function fieldCell(key, type, value) {
    const label = esc(EDITOR_LABELS[key] || key);
    const id = `f_${key}`;
    const wide = type === "json" ? " wide" : "";
    let control;
    if (type === "bool") {
      control = `<span class="boolwrap"><input type="checkbox" id="${id}" data-field="${esc(key)}"${value ? " checked" : ""}><span>啟用</span></span>`;
    } else if (type === "json") {
      const text = value === undefined || value === null ? "" : JSON.stringify(value, null, 1);
      control = `<textarea id="${id}" data-field="${esc(key)}" placeholder='{"message": "DO {value}"}'>${esc(text)}</textarea>`;
    } else {
      const inputType = type === "number" ? "number" : "text";
      const text = value === undefined || value === null ? "" : String(value);
      const placeholder = type === "entity" ? "sensor.xxx" : type === "switch" ? "switch.xxx" : type === "service" ? "domain.service" : "";
      control = `<input type="${inputType}" step="any" id="${id}" data-field="${esc(key)}" value="${esc(text)}" placeholder="${esc(placeholder)}">`;
    }
    return `<div class="efield${wide}"><label for="${id}">${label}</label>${control}</div>`;
  }

  function metricBlock(metric, types, tank) {
    const numCell = (suffix, label) => {
      const key = `${metric}_${suffix}`;
      const id = `f_${key}`;
      const value = tank[key];
      const text = value === undefined || value === null ? "" : esc(String(value));
      return `<label class="ef" for="${id}"><span>${label}</span><input type="number" step="any" id="${id}" data-field="${esc(key)}" value="${text}"></label>`;
    };
    const enabledKey = `${metric}_enabled`;
    const enabledId = `f_${enabledKey}`;
    const enabled = tank[enabledKey] ? " checked" : "";
    return `<div class="emetric"><div class="emetric-name">${esc(MNAME[metric] || metric)}</div>
      <div class="emetric-fields">${numCell("low", "過低警戒")}${numCell("high", "過高警戒")}
      <span class="ef"><span>啟用警戒</span><span class="boolwrap"><input type="checkbox" id="${enabledId}" data-field="${esc(enabledKey)}"${enabled}></span></span></div></div>`;
  }

  class NutrientTankCardEditor extends HTMLElement {
    constructor() {
      super();
      const root = this.attachShadow({ mode: "open" });
      const css = document.createElement("style");
      css.textContent = EDITOR_CSS;
      this._shell = document.createElement("div");
      this._shell.className = "settings";
      this._shell.innerHTML = `<div class="notice">載入養液桶設定中…</div>`;
      root.append(css, this._shell);
      this._hass = null;
      this._config = null;
      this._entries = null;
      this._entryId = null;
      this._tank = null;
      this._meta = null;
      this._error = null;
      this._saving = false;
      this._tab = "display";
      this._serviceControl = null;
      this._serviceValue = null;
      this._shell.addEventListener("click", (event) => this._onClick(event));
      this._shell.addEventListener("change", (event) => this._onChange(event));
    }

    setConfig(config) {
      const next = config || {};
      const same = this._config && JSON.stringify(next) === JSON.stringify(this._config);
      this._config = next;
      // Re-setting the same config (the dialog syncs on every render) must not
      // re-render: that would steal focus from an open entity picker.
      const modeControl = this._shell.querySelector("[data-display-mode-control]");
      if (modeControl) modeControl.value = displayMode(next.display_mode);
      if (!same || !this._tank) this._load();
    }

    set hass(value) {
      const hadHass = Boolean(this._hass);
      this._hass = value;
      if (!hadHass && this._config) {
        this._load(); // hass arrived after the first setConfig
        return;
      }
      // Later hass updates keep controls alive in place — the Lovelace dialog
      // re-syncs hass on every state change, and a full re-render here would
      // close an open entity-picker dropdown and drop focus (the
      // uninus-greenhouse-fan card guards the same way).
      for (const control of this._shell.querySelectorAll("ha-entity-picker,ha-selector,ha-service-control")) {
        control.hass = value;
      }
    }

    _send(type, extra) {
      return this._hass.connection.sendMessagePromise({ type, version: 1, ...extra });
    }

    async _load() {
      if (!this._hass || !this._hass.connection) return;
      try {
        if (this._entries === null) {
          const res = await this._send(`${DOMAIN}/entries_get`);
          this._entries = res.entries || [];
        }
        const entryId = (this._config && this._config.entry)
          || (this._entries.length === 1 ? this._entries[0].entry_id : null);
        if (!entryId) {
          this._entryId = null;
          this._tank = null;
          this._meta = null;
          this._error = null;
          this._render();
          return;
        }
        this._entryId = entryId;
        const res = await this._send(`${DOMAIN}/config_get`, { entry_id: entryId });
        this._tank = res.tank;
        this._meta = { revision: res.revision, fields: res.fields || [], field_types: res.field_types || {} };
        this._error = null;
        this._render();
      } catch (err) {
        this._error = mapError(err);
        this._render();
      }
    }

    _displaySection() {
      const current = displayMode(this._config?.display_mode);
      const swPos = switchPosition(this._config?.switch_position);
      return `<section class="efield edisplay">
        <label for="display-mode">顯示模式</label>
        <select id="display-mode" data-display-mode-control>
          ${Object.entries(DISPLAY_MODES).map(([key, label]) =>
            `<option value="${key}"${key === current ? " selected" : ""}>${label}</option>`).join("")}
        </select>
        <label for="switch-position">補水開關位置</label>
        <select id="switch-position" data-switch-position-control>
          ${Object.entries(SWITCH_POSITIONS).map(([key, label]) =>
            `<option value="${key}"${key === swPos ? " selected" : ""}>${label}</option>`).join("")}
        </select>
        <p class="ehint">僅套用於這張卡片，使用儀表板的「儲存」保留變更。開關位置套用於所有顯示模式：底下＝卡片底部列，右上＝標題列，網格 tile＝與水質感測並列的開關卡片。</p>
      </section>`;
    }

    _entrySection() {
      const entries = this._entries || [];
      if (!entries.length) {
        return `<section class="esec"><div class="erow-static">尚未建立條目——請至「設定 → 裝置與服務」新增 UNiNUS Nutrient Tank。</div></section>`;
      }
      if (entries.length === 1) {
        const entry = entries[0];
        return `<section class="esec"><div class="erow-static">${esc(entry.name)}${entry.loaded ? "" : "（未載入）"}</div></section>`;
      }
      const rows = entries.map((entry) => `
        <label><input type="radio" name="tank-entry" data-entry="${esc(entry.entry_id)}"${entry.entry_id === this._entryId ? " checked" : ""}>${esc(entry.name)}${entry.loaded ? "" : "（未載入）"}</label>`).join("");
      return `<section class="esec"><div data-entry-picker><div class="eentries">${rows}</div></div></section>`;
    }

    _gridHtml(keys, types, tank, stack) {
      return `<div class="efields${stack ? " stack" : ""}">${keys.map((key) => fieldCell(key, types[key] || "text", tank[key])).join("")}</div>`;
    }

    _render() {
      const shell = this._shell;
      this._serviceControl = null;
      this._serviceValue = null;
      if (this._error && !this._tank) {
        shell.innerHTML = this._displaySection() + `<div class="notice err">${esc(this._error)}</div>`;
        return;
      }
      if (!this._entryId) {
        shell.innerHTML = this._displaySection() + this._entrySection()
          + `<p class="ehint">請選擇要綁定的養液桶，或到「設定 → 裝置與服務」新增條目。</p>`;
        this._enhanceControls();
        return;
      }
      if (!this._tank || !this._meta) {
        shell.innerHTML = this._displaySection() + `<div class="notice">載入養液桶設定中…</div>`;
        return;
      }
      const fields = this._meta.fields || [];
      const types = this._meta.field_types || {};
      const tank = this._tank;
      const assigned = new Set();
      const tabs = [];
      const panes = [];
      for (const tab of EDITOR_TABS) {
        let inner = "";
        if (tab.id === "display") inner += this._displaySection();
        if (tab.entry) inner += this._entrySection();
        if (tab.metrics) {
          const metricKeys = tab.metrics
            .flatMap((m) => [`${m}_low`, `${m}_high`, `${m}_enabled`])
            .filter((k) => fields.includes(k));
          if (metricKeys.length) {
            metricKeys.forEach((k) => assigned.add(k));
            const shown = tab.metrics.filter((m) =>
              [`${m}_low`, `${m}_high`, `${m}_enabled`].some((k) => fields.includes(k)));
            inner += shown.map((m) => metricBlock(m, types, tank)).join("");
          }
        }
        if (tab.fields) {
          const keys = tab.fields.filter((k) => fields.includes(k));
          if (keys.length) {
            keys.forEach((k) => assigned.add(k));
            inner += this._gridHtml(keys, types, tank, tab.stack);
          }
        }
        if (!inner) continue;
        tabs.push(tab);
        panes.push({ id: tab.id, inner });
      }
      const rest = fields.filter((k) => !assigned.has(k));
      if (rest.length) {
        rest.forEach((k) => assigned.add(k));
        tabs.push({ id: "other", label: "其他" });
        panes.push({ id: "other", inner: this._gridHtml(rest, types, tank) });
      }
      if (!tabs.some((t) => t.id === this._tab)) this._tab = tabs[0] ? tabs[0].id : "display";
      const tabbar = `<div class="etabs" role="tablist">${tabs.map((t) =>
        `<button type="button" role="tab" id="etab-${t.id}" aria-controls="epane-${t.id}" aria-selected="${t.id === this._tab}" tabindex="${t.id === this._tab ? 0 : -1}" data-tab="${t.id}">${esc(t.label)}</button>`).join("")}</div>`;
      const panesHtml = panes.map((pane) =>
        `<section class="epane" id="epane-${pane.id}" data-pane="${pane.id}" role="tabpanel"${pane.id === this._tab ? "" : " hidden"}>${pane.inner}</section>`).join("");
      shell.innerHTML = tabbar + panesHtml
        + `<div class="esave">
            <span class="estatus" data-slot="estatus" role="status"></span>
            <button type="button" data-act="esave">儲存設定</button>
          </div>
          <p class="ehint">與後台「設定」流程共用同一欄位結構；清空欄位＝清除該項。儲存時由後端驗證（CAS）。</p>`;
      this._enhanceControls();
      this._syncTabs();
    }

    _syncTabs() {
      for (const btn of this._shell.querySelectorAll("[data-tab]")) {
        const on = btn.dataset.tab === this._tab;
        btn.setAttribute("aria-selected", String(on));
        btn.tabIndex = on ? 0 : -1;
      }
      for (const pane of this._shell.querySelectorAll("[data-pane]")) {
        pane.hidden = pane.dataset.pane !== this._tab;
      }
    }

    /** Upgrade controls to native HA components inside the Lovelace editor.
     *  Patterns proven in uninus-irrigation-control / -greenhouse-fan cards. */
    _enhanceControls() {
      // Entity/switch text inputs -> ha-entity-picker with domain filter.
      if (customElements.get("ha-entity-picker")) {
        for (const input of this._shell.querySelectorAll("input[data-field]")) {
          const key = input.dataset.field;
          const type = this._meta ? this._meta.field_types[key] : null;
          if (type !== "entity" && type !== "switch") continue;
          const picker = document.createElement("ha-entity-picker");
          picker.hass = this._hass;
          picker.selector = { entity: { domain: type === "switch" ? ["switch"] : ["sensor"], multiple: false } };
          picker.value = input.value || undefined;
          picker.dataset.field = key;
          input.replaceWith(picker);
        }
      }
      // action_service + action_data -> native ha-service-control: service
      // picker plus per-service data fields (value shape {action,target,data}).
      if (customElements.get("ha-service-control") && this._meta
          && this._meta.field_types.action_service === "service"
          && !this._serviceControl) {
        const svcInput = this._shell.querySelector('[data-field="action_service"]');
        const dataInput = this._shell.querySelector('[data-field="action_data"]');
        if (svcInput && dataInput) {
          const holder = document.createElement("div");
          holder.className = "eservice";
          const ctrl = document.createElement("ha-service-control");
          ctrl.hass = this._hass;
          // The dialog's editor pane is narrow: stack field labels above
          // their controls (wide-mode rows squeeze in ~450px panes).
          ctrl.narrow = !(this._shell.clientWidth >= 620);
          ctrl.value = {
            action: this._tank.action_service || undefined,
            data: this._tank.action_data || undefined,
          };
          ctrl.addEventListener("value-changed", (event) => {
            this._serviceValue = event.detail ? event.detail.value : null;
          });
          holder.appendChild(ctrl);
          const svcCell = svcInput.closest(".efield");
          const dataCell = dataInput.closest(".efield");
          if (svcCell && dataCell) {
            svcCell.replaceWith(holder);
            dataCell.remove();
            this._serviceControl = ctrl;
            this._serviceValue = null;
          }
        }
      }
      // Checkboxes -> ha-switch.
      if (customElements.get("ha-switch")) {
        for (const box of this._shell.querySelectorAll('input[type="checkbox"][data-field]')) {
          const sw = document.createElement("ha-switch");
          sw.checked = box.checked;
          const label = box.id ? this._shell.querySelector(`label[for="${box.id}"]`) : null;
          if (label && "accessibleLabel" in sw) sw.accessibleLabel = label.textContent;
          sw.dataset.field = box.dataset.field;
          box.replaceWith(sw);
        }
      }
      // Entry picker (multiple entries) -> ha-selector dropdown.
      const holder = this._shell.querySelector("[data-entry-picker]");
      if (holder && customElements.get("ha-selector") && (this._entries || []).length > 1) {
        const sel = document.createElement("ha-selector");
        sel.hass = this._hass;
        sel.label = "養液桶";
        sel.placeholder = "請選擇養液桶";
        sel.required = false;
        sel.selector = {
          select: {
            options: this._entries.map((e) => ({ value: e.entry_id, label: `${e.name}${e.loaded ? "" : "（未載入）"}` })),
            mode: "dropdown",
          },
        };
        sel.value = this._entryId || undefined;
        sel.addEventListener("value-changed", (event) => this._pickEntry(event.detail?.value));
        holder.replaceWith(sel);
      }
    }

    _onChange(event) {
      const target = event.target;
      if (target?.matches("[data-display-mode-control]")) {
        const config = { ...this._config, display_mode: displayMode(target.value) };
        this._config = config;
        this.dispatchEvent(new CustomEvent("config-changed", {
          detail: { config: structuredClone(config) }, bubbles: true, composed: true,
        }));
        return;
      }
      if (target?.matches("[data-switch-position-control]")) {
        const config = { ...this._config, switch_position: switchPosition(target.value) };
        this._config = config;
        this.dispatchEvent(new CustomEvent("config-changed", {
          detail: { config: structuredClone(config) }, bubbles: true, composed: true,
        }));
        return;
      }
      const radio = target && target.closest ? target.closest("input[type=radio][data-entry]") : null;
      if (!radio) return;
      this._pickEntry(radio.dataset.entry);
    }

    _pickEntry(entryId) {
      if (!entryId) return;
      const config = { ...(this._config || {}), entry: entryId };
      this._config = config;
      this.dispatchEvent(new CustomEvent("config-changed", {
        detail: { config: structuredClone(config) }, bubbles: true, composed: true,
      }));
      this._entryId = entryId;
      this._load();
    }

    _onClick(event) {
      const tabBtn = event.target.closest("[data-tab]");
      if (tabBtn) {
        this._tab = tabBtn.dataset.tab;
        this._syncTabs();
        return;
      }
      const target = event.target.closest("[data-act]");
      if (!target || target.dataset.act !== "esave") return;
      this._save();
    }

    async _save() {
      if (this._saving || !this._meta || !this._entryId) return;
      const btn = this._shell.querySelector('[data-act="esave"]');
      this._saving = true;
      const status = this._shell.querySelector('[data-slot="estatus"]');
      if (status) { status.textContent = "儲存中…"; status.className = "estatus"; }
      if (btn) btn.disabled = true;
      try {
        const changes = {};
        for (const input of this._shell.querySelectorAll("[data-field]")) {
          const key = input.dataset.field;
          const type = this._meta.field_types[key] || "text";
          const current = this._tank ? this._tank[key] : undefined;
          let value = null;
          if (type === "bool") {
            value = Boolean(input.checked);
          } else if (type === "number") {
            const text = String(input.value ?? "").trim();
            if (text !== "") {
              const num = Number(text);
              if (!Number.isFinite(num)) throw new Error(`${EDITOR_LABELS[key] || key} 必須是數字`);
              value = num;
            }
          } else if (type === "json") {
            const text = String(input.value ?? "").trim();
            if (text !== "") {
              let parsed;
              try { parsed = JSON.parse(text); } catch { throw new Error(`${EDITOR_LABELS[key] || key} 必須是合法 JSON`); }
              if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
                throw new Error(`${EDITOR_LABELS[key] || key} 必須是 JSON 物件`);
              }
              value = parsed;
            }
          } else {
            const text = String(input.value ?? "").trim();
            value = text === "" ? null : text;
          }
          const same = (value === null && (current === undefined || current === null || current === ""))
            || (value !== null && current === value)
            || (type === "json" && value !== null && current !== undefined
              && JSON.stringify(value) === JSON.stringify(current));
          if (!same) changes[key] = value;
        }
        if (this._serviceControl && this._serviceControl.isConnected) {
          const v = this._serviceValue !== null && this._serviceValue !== undefined
            ? this._serviceValue
            : (this._serviceControl.value || {});
          const action = v.action || null;
          const target = v.target || null;
          const data = v.data || null;
          // Target keys (entity_id/area_id/...) ride inside service_data for
          // the engine's async_call(domain, service, data) — same effect.
          const merged = (data || target) ? { ...(data || {}), ...(target || {}) } : null;
          const curAction = this._tank ? this._tank.action_service : undefined;
          const curData = this._tank ? this._tank.action_data : undefined;
          if (action !== (curAction || null)) changes.action_service = action;
          const sameData = (merged === null && (curData === undefined || curData === null))
            || (merged !== null && curData !== undefined && curData !== null
              && JSON.stringify(merged) === JSON.stringify(curData));
          if (!sameData) changes.action_data = merged;
        }
        await this._send(`${DOMAIN}/config_save`, {
          entry_id: this._entryId,
          if_revision: this._meta.revision,
          changes,
        });
        await this._load(); // read back the new revision (CAS confirm)
        const done = this._shell.querySelector('[data-slot="estatus"]');
        if (done) {
          done.textContent = Object.keys(changes).length ? "已儲存並重新讀回。" : "沒有變更。";
          done.className = "estatus ok";
        }
      } catch (err) {
        const text = mapError(err);
        const status = this._shell.querySelector('[data-slot="estatus"]');
        if (status) { status.textContent = text; status.className = "estatus err"; }
        if (text.includes("重新載入")) await this._load();
      } finally {
        this._saving = false;
        const again = this._shell.querySelector('[data-act="esave"]');
        if (again) again.disabled = false;
      }
    }
  }

  if (!customElements.get(EDITOR_TAG)) customElements.define(EDITOR_TAG, NutrientTankCardEditor);

  if (!customElements.get(TAG)) customElements.define(TAG, NutrientTankCard);

  window.customCards = window.customCards || [];
  window.customCards.push({
    type: TAG,
    name: "UNiNUS Nutrient Tank",
    description: "養液桶狀態卡：液位動畫、水質警戒（pH/EC/DO/水溫）與補水控制",
  });
})();