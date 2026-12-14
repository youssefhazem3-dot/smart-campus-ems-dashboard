/* Lab B-204 · Smart Room Tactile Hub (Vercel + Supabase Live Deployment) */
let authToken = null;
let authUser = null;
let latestState = null;
let camStream = null;
let camTimer = null;
let cocoModel = null;
let activeLogFilter = "ALL";
let toastTimer = null;

const $ = (id) => document.getElementById(id);
const ledger = new window.SupabaseLedger();
const sim = new window.WholeLabSimEngine(ledger);

// -------------------- Subtle Toast --------------------
function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2800);
}

// -------------------- Navigation Tabs --------------------
function switchTab(tabName) {
  document.querySelectorAll(".nav-pill").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-view").forEach((v) => {
    v.classList.toggle("active", v.id === `tab-${tabName}`);
  });
  if (tabName === "overview" && latestState) {
    drawForecastBars(latestState);
  }
}

document.querySelectorAll(".nav-pill").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});
$("btn-view-all-logs").addEventListener("click", () => switchTab("log"));

// -------------------- Slide-Over Simulator Drawer --------------------
function setSimDrawer(open) {
  $("sim-drawer").classList.toggle("open", open);
  $("sim-drawer-backdrop").classList.toggle("hidden", !open);
  $("btn-open-sim").classList.toggle("open", open);
}

$("btn-open-sim").addEventListener("click", () => {
  setSimDrawer(!$("sim-drawer").classList.contains("open"));
});
$("btn-close-sim").addEventListener("click", () => setSimDrawer(false));
$("sim-drawer-backdrop").addEventListener("click", () => setSimDrawer(false));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    setSimDrawer(false);
    $("override-modal").classList.add("hidden");
  }
});

// -------------------- Initialize Static SVG Geometry --------------------
function polarToXY(cx, cy, r, deg) {
  const rad = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

function describeArc(cx, cy, r, startDeg, endDeg) {
  const [sx, sy] = polarToXY(cx, cy, r, startDeg);
  const [ex, ey] = polarToXY(cx, cy, r, endDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${ex.toFixed(2)} ${ey.toFixed(2)}`;
}

function initThermostatGeometry() {
  const cx = 110, cy = 112, r = 78;
  const startDeg = 140, endDeg = 400;
  $("dial-track").setAttribute("d", describeArc(cx, cy, r, startDeg, endDeg));

  let ticksHtml = "";
  for (let i = 0; i <= 44; i++) {
    const a = startDeg + (i / 44) * (endDeg - startDeg);
    const r1 = i % 4 === 0 ? 89 : 91;
    const [x1, y1] = polarToXY(cx, cy, r1, a);
    const [x2, y2] = polarToXY(cx, cy, 96, a);
    ticksHtml += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" />`;
  }
  $("dial-ticks").innerHTML = ticksHtml;
}

function initSeatPills() {
  let html = "";
  for (let i = 0; i < 30; i++) html += `<span class="seat-pip"></span>`;
  $("seat-pills").innerHTML = html;
}

initThermostatGeometry();
initSeatPills();

// -------------------- Thermostat Dial Renderer & Controls --------------------
function updateThermostatDial(hvac) {
  const cx = 110, cy = 112, r = 78;
  const startDeg = 140, endDeg = 400;
  const isOff = hvac.mode === "OFF";
  const sp = isOff ? 18.0 : Math.max(18.0, Math.min(26.0, Number(hvac.setpoint_c || 21.5)));
  const frac = isOff ? 0.04 : (sp - 18.0) / 8.0;
  const activeEnd = startDeg + Math.max(0.03, frac) * (endDeg - startDeg);

  $("dial-arc").setAttribute("d", describeArc(cx, cy, r, startDeg, activeEnd));
  $("dial-arc").style.opacity = isOff ? "0.25" : "1";

  const [kx, ky] = polarToXY(cx, cy, r, activeEnd);
  const knob = $("dial-knob-outer");
  knob.setAttribute("cx", kx.toFixed(1));
  knob.setAttribute("cy", ky.toFixed(1));
  knob.style.opacity = isOff ? "0.35" : "1";

  const subMap = {
    COOL: `Cooling · Target ${sp.toFixed(1)} °C`,
    PRECOOL: `Pre-Cooling · Target ${sp.toFixed(1)} °C`,
    SETBACK_FAN: `Rest Fan · ${sp.toFixed(0)} °C Setback`,
    FAN_DOOR_OPEN: "Door Alert · Fan Only",
    MANUAL_OVERRIDE: `Manual Override · ${sp.toFixed(1)} °C`,
    OFF: "Idle · Long Vacancy",
  };
  $("dial-temp").textContent = isOff ? "OFF" : `${sp.toFixed(1)} °C`;
  $("dial-sub").textContent = subMap[hvac.mode] || `${hvac.mode}`;

  $("climate-room").innerHTML = `
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="5.5"/><path d="M8 4.5v4l2.2 1.2"/></svg>
    Room ${Number(hvac.indoor_temp_c).toFixed(1)} &deg;C`;

  const doorEl = $("climate-door");
  doorEl.className = hvac.door_open ? "meta-chip door-alert" : "meta-chip";
  doorEl.innerHTML = `
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="4" y="2.5" width="8" height="11" rx="1"/><circle cx="10" cy="8" r="0.8" fill="currentColor"/></svg>
    ${hvac.door_open ? "Door Open" : "Door Closed"}`;
}

function nudgeTemperature(delta) {
  const cur = latestState?.hvac?.setpoint_c ? Math.round(latestState.hvac.setpoint_c) : 22;
  const next = Math.max(18, Math.min(26, cur + delta));
  $("sl-ov-sp").value = next;
  $("lbl-ov-sp").textContent = next;

  if (authToken && authUser) {
    renderState(sim.setManualOverride(authUser.username, authUser.role, next));
    showToast(`Manual override applied: ${next} °C (1-hr bounded)`);
  } else {
    $("override-modal").classList.remove("hidden");
  }
}

$("btn-temp-down").addEventListener("click", () => nudgeTemperature(-1));
$("btn-temp-up").addEventListener("click", () => nudgeTemperature(1));

// -------------------- Segmented Donut Renderer --------------------
function renderDonut(electrical, offline) {
  const cap = electrical.p_cap_kw || 8.0;
  const total = offline ? 0 : (electrical.power_kw ?? 0);
  const bd = electrical.breakdown || { hvac_kw: 2.98, benches_kw: 2.34, critical_it_kw: 0.65, lighting_kw: 0.45 };

  $("hero-kw").textContent = offline ? "OFFLINE" : `${total.toFixed(2)} kW`;
  $("hero-cap").textContent = offline ? "NC Relays Held ON" : `of ${cap.toFixed(2)} kW cap`;
  $("hero-elec-meta").textContent = offline
    ? "Heartbeat Lost"
    : `${Number(electrical.voltage_v).toFixed(0)} V · PF ${Number(electrical.power_factor).toFixed(2)}`;

  $("bd-hvac").textContent = offline ? "—" : `${Number(bd.hvac_kw).toFixed(2)} kW`;
  $("bd-benches").textContent = offline ? "—" : `${Number(bd.benches_kw).toFixed(2)} kW`;
  $("bd-it").textContent = `${Number(bd.critical_it_kw).toFixed(2)} kW`;
  $("bd-light").textContent = offline ? "—" : `${Number(bd.lighting_kw).toFixed(2)} kW`;

  const segments = [
    { kw: offline ? 0 : Math.max(0, bd.hvac_kw), color: "#DC7641" },
    { kw: offline ? 0 : Math.max(0, bd.benches_kw), color: "#309B63" },
    { kw: Math.max(0.05, bd.critical_it_kw), color: "#EBE8DF" },
    { kw: offline ? 0 : Math.max(0, bd.lighting_kw), color: "#E3952D" },
  ];

  const sumKw = segments.reduce((acc, s) => acc + s.kw, 0);
  const r = 68;
  const circ = 2 * Math.PI * r;
  const activeCount = segments.filter((s) => s.kw > 0.02).length;
  const gapPx = activeCount > 1 ? 4.5 : 0;
  const usableCirc = Math.max(0, circ - activeCount * gapPx);

  let offset = 0;
  let html = "";
  segments.forEach((seg) => {
    if (seg.kw <= 0.02 || sumKw <= 0.01) return;
    const len = (seg.kw / sumKw) * usableCirc;
    html += `<circle cx="90" cy="90" r="${r}" fill="none" stroke="${seg.color}" stroke-width="18"
      stroke-dasharray="${len.toFixed(2)} ${(circ - len).toFixed(2)}"
      stroke-dashoffset="${(-offset).toFixed(2)}" />`;
    offset += len + gapPx;
  });
  $("donut-segments").innerHTML = html;
}

// -------------------- 15-Min Peak Forecast Rounded Bar Chart --------------------
function drawForecastBars(s) {
  const canvas = $("chart-forecast");
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 460;
  const cssH = 215;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);

  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cssW, cssH);

  const peak = s.peak_forecast || {};
  const cap = peak.p_cap_kw || 8.0;
  const elapsed = peak.elapsed_kw || [5.0, 5.3, 5.9, 6.2, 6.2, 6.4];
  const forecast = peak.forecast_kw || [];
  const totalSlots = 15;

  const bars = [];
  for (let i = 0; i < totalSlots; i++) {
    if (i < elapsed.length) {
      bars.push({ kw: elapsed[i], type: "measured" });
    } else {
      const fVal = forecast[i - elapsed.length] ?? elapsed[elapsed.length - 1] ?? 5.5;
      bars.push({ kw: fVal, type: "forecast" });
    }
  }

  const maxKw = Math.max(cap + 1.8, ...bars.map((b) => b.kw), 9.6);
  const padL = 10, padR = 10, padT = 28, padB = 26;
  const plotW = cssW - padL - padR;
  const plotH = cssH - padT - padB;
  const yOf = (kw) => padT + plotH * (1 - Math.max(0, kw) / maxKw);

  ctx.strokeStyle = "#ECE9E1";
  ctx.lineWidth = 1;
  [2, 4, 6].forEach((kw) => {
    const yy = Math.round(yOf(kw)) + 0.5;
    ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(cssW - padR, yy); ctx.stroke();
  });

  const capY = Math.round(yOf(cap)) + 0.5;
  ctx.strokeStyle = "#BEB9AE";
  ctx.lineWidth = 1.4;
  ctx.setLineDash([5, 4]);
  ctx.beginPath(); ctx.moveTo(padL, capY); ctx.lineTo(cssW - padR, capY); ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = "#667078";
  ctx.font = '600 11.5px "Plus Jakarta Sans", "Segoe UI", sans-serif';
  ctx.textAlign = "right";
  ctx.fillText(`${cap.toFixed(1)} kW Cap`, cssW - padR, capY - 7);

  const gap = 6;
  const barW = Math.max(8, (plotW - gap * (totalSlots - 1)) / totalSlots);
  const baseY = padT + plotH;

  bars.forEach((b, idx) => {
    const x = padL + idx * (barW + gap);
    const topY = yOf(b.kw);
    const h = Math.max(4, baseY - topY);
    const radius = Math.min(5, barW / 2, h / 2);

    ctx.fillStyle = b.type === "measured"
      ? (b.kw > cap ? "#C8433E" : "#155354")
      : (b.kw > cap ? "#D65645" : "#DF8331");

    ctx.beginPath();
    ctx.moveTo(x, baseY);
    ctx.lineTo(x, topY + radius);
    ctx.quadraticCurveTo(x, topY, x + radius, topY);
    ctx.lineTo(x + barW - radius, topY);
    ctx.quadraticCurveTo(x + barW, topY, x + barW, topY + radius);
    ctx.lineTo(x + barW, baseY);
    ctx.closePath();
    ctx.fill();
  });

  const nowIdx = Math.max(0, Math.min(totalSlots - 1, elapsed.length - 1));
  const labels = [
    { idx: 0, text: "m1" },
    { idx: 3, text: "m4" },
    { idx: nowIdx, text: "Now" },
    { idx: 11, text: "m12" },
    { idx: 14, text: "m15" },
  ];
  const seen = new Set();
  ctx.textAlign = "center";
  labels.forEach((l) => {
    if (seen.has(l.idx)) return;
    if (l.text !== "Now" && Math.abs(l.idx - nowIdx) <= 1) return;
    seen.add(l.idx);
    const cx = padL + l.idx * (barW + gap) + barW / 2;
    ctx.fillStyle = l.text === "Now" ? "#1C242B" : "#7D858C";
    ctx.font = l.text === "Now"
      ? '700 11px "Plus Jakarta Sans", "Segoe UI", sans-serif'
      : '500 11px "Plus Jakarta Sans", "Segoe UI", sans-serif';
    ctx.fillText(l.text, cx, cssH - 6);
  });
}

// -------------------- 2x2 Tactile Circuit Switch Tiles --------------------
const RELAY_META = {
  ch1: {
    label: "Secondary Lights",
    icon: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3a5 5 0 0 0-3 9v2h6v-2a5 5 0 0 0-3-9Z"/><path d="M7.5 16.5h5"/></svg>`,
  },
  ch2: {
    label: "Bench Sockets",
    icon: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="13" height="13" rx="3"/><circle cx="10" cy="10" r="3.8"/><circle cx="8.6" cy="10" r="0.6" fill="currentColor"/><circle cx="11.4" cy="10" r="0.6" fill="currentColor"/></svg>`,
  },
  ch3: {
    label: "Exhaust Fan",
    icon: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="6.5"/><circle cx="10" cy="10" r="1.6"/><path d="M10 3.5c1.5 1.8 1.5 4.2 0 4.9M16.5 10c-1.8 1.5-4.2 1.5-4.9 0M10 16.5c-1.5-1.8-1.5-4.2 0-4.9M3.5 10c1.8-1.5 4.2-1.5 4.9 0"/></svg>`,
  },
  ch4: {
    label: "Heavy Gear",
    icon: `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="2.7"/><path d="M10 3v2M10 15v2M3 10h2M15 10h2M5.1 5.1l1.4 1.4M13.5 13.5l1.4 1.4M14.9 5.1l-1.4 1.4M6.5 13.5l-1.4 1.4"/></svg>`,
  },
};

function renderRelayTiles(relays, offline) {
  const ordered = ["ch1", "ch2", "ch3", "ch4"];
  const html = ordered
    .map((id) => {
      const r = relays.find((x) => x.id === id);
      if (!r) return "";
      const meta = RELAY_META[id];
      const isClosed = offline ? true : r.nc_closed_energized;
      const isTrim = !isClosed && !r.reason.includes("Peak") && !r.reason.includes("Anomaly");
      const tileCls = isClosed ? "" : (isTrim ? "trimmed" : "shed");
      const pillCls = isClosed ? "on" : (isTrim ? "trim" : "off");
      const pillTxt = offline ? "SAFE" : (isClosed ? "ON" : (isTrim ? "TRIM" : "SHED"));
      const kwTxt = offline ? "Held ON" : `${Number(r.live_kw ?? r.load_kw).toFixed(2)} kW`;

      return `
        <button class="relay-tile ${tileCls}" type="button" data-reason="${r.reason.replace(/"/g, "&quot;")}" data-label="${meta.label}">
          <div class="tile-icon-box">${meta.icon}</div>
          <div class="tile-name">${meta.label}</div>
          <div class="tile-bottom">
            <span class="tile-kw">${kwTxt}</span>
            <span class="toggle-pill ${pillCls}"><span>${pillTxt}</span><i class="knob"></i></span>
          </div>
        </button>`;
    })
    .join("");

  const grid = $("relay-grid");
  grid.innerHTML = html;
  grid.querySelectorAll(".relay-tile").forEach((tile) => {
    tile.addEventListener("click", () => {
      showToast(`${tile.dataset.label}: ${tile.dataset.reason}`);
    });
  });
}

// -------------------- Scenarios & Sensor Sliders --------------------
document.querySelectorAll(".sc-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".sc-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    renderState(sim.applyScenario(btn.dataset.sc));
    showToast(`Scenario active: ${btn.textContent.trim()}`);
  });
});

$("btn-pause").addEventListener("click", () => {
  sim.sim_paused = !sim.sim_paused;
  renderState(sim.getState());
});

function bindSlider(id, labelId, onValue, isFloat = false) {
  const el = $(id);
  el.addEventListener("input", () => {
    $(labelId).textContent = isFloat ? Number(el.value).toFixed(1) : el.value;
    onValue(isFloat ? parseFloat(el.value) : parseInt(el.value, 10));
    renderState(sim.step(false));
  });
}

bindSlider("sl-students", "lbl-students", (v) => {
  sim.student_count = v;
  sim.pir_motion = v > 0;
  sim.cv_mode = "SIMULATED";
  sim.last_cv_backend = "Simulated Occupancy (Slider/Scenario)";
}, false);
bindSlider("sl-lux", "lbl-lux", (v) => { sim.lux = v; }, false);
bindSlider("sl-outtemp", "lbl-outtemp", (v) => { sim.outdoor_temp_c = v; }, true);
bindSlider("sl-gap", "lbl-gap", (v) => {
  sim.minutes_to_next_session = v;
  sim.in_scheduled_session = v === 0;
}, false);
bindSlider("sl-surge", "lbl-surge", (v) => { sim.extra_surge_kw = v; }, true);
bindSlider("sl-phantom", "lbl-phantom", (v) => { sim.phantom_load_kw = v; }, true);

$("chk-door").addEventListener("change", (e) => {
  sim.door_open = e.target.checked;
  if (!sim.door_open) sim.door_open_sec = 0;
  renderState(sim.step(false));
});
$("chk-offline").addEventListener("change", (e) => {
  sim.esp32_offline_fault = e.target.checked;
  renderState(sim.step(true));
});

// -------------------- Audit Log Filter Pills --------------------
document.querySelectorAll(".filter-pill").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".filter-pill").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    activeLogFilter = btn.dataset.filter;
    if (latestState) renderAuditTable(latestState.audit_logs || []);
  });
});

function renderAuditTable(logs) {
  const filtered = activeLogFilter === "ALL"
    ? logs
    : logs.filter((r) => (r.subsystem || "").toLowerCase().includes(activeLogFilter.toLowerCase()));

  $("tbl-audit").innerHTML = filtered.slice(0, 30)
    .map((r) => `
      <tr>
        <td><code>${String(r.ts || "").slice(11, 19) || "--:--:--"}</code></td>
        <td><strong>${r.subsystem}</strong></td>
        <td>${r.reason}</td>
        <td><code>${r.command_value}</code> <span class="subtle-tag">(${r.target_actuator})</span></td>
        <td>${r.outcome}</td>
      </tr>`)
    .join("") || `<tr><td colspan="5" class="subtle-tag">No events in this filter yet.</td></tr>`;
}

// -------------------- RBAC Override Modal (Vercel /api/auth + Supabase) --------------------
$("btn-open-override").addEventListener("click", () => $("override-modal").classList.remove("hidden"));
$("btn-close-modal").addEventListener("click", () => $("override-modal").classList.add("hidden"));
$("override-modal").addEventListener("click", (e) => {
  if (e.target.id === "override-modal") $("override-modal").classList.add("hidden");
});

$("btn-login").addEventListener("click", async () => {
  const username = $("auth-user").value.trim();
  const password = $("auth-pass").value;
  try {
    const res = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json();
    if (data.ok && data.token) {
      authToken = data.token;
      authUser = data.user;
      $("rbac-login-box").classList.add("hidden");
      $("rbac-override-box").classList.remove("hidden");
      $("rbac-user-info").textContent = `Authenticated: ${data.user.username} (${data.user.role})`;
      $("auth-msg").textContent = "";
    } else {
      $("auth-msg").textContent = data.detail || "Authentication failed";
    }
  } catch (_) {
    $("auth-msg").textContent = "Unable to reach RBAC auth endpoint";
  }
});

$("sl-ov-sp").addEventListener("input", (e) => { $("lbl-ov-sp").textContent = e.target.value; });
$("btn-set-override").addEventListener("click", () => {
  if (!authUser) return;
  const sp = parseInt($("sl-ov-sp").value, 10);
  renderState(sim.setManualOverride(authUser.username, authUser.role, sp));
  $("override-modal").classList.add("hidden");
  showToast(`HVAC Override set to ${sp} °C for 60 min (logged to Supabase)`);
});
$("btn-cancel-override").addEventListener("click", () => {
  if (!authUser) return;
  renderState(sim.cancelManualOverride(authUser.username, authUser.role));
  $("override-modal").classList.add("hidden");
  showToast("Returned to autonomous CV + timetable HVAC");
});

// -------------------- RAM-Only In-Browser Webcam CV (Zero Upload / Zero Disk) --------------------
const videoEl = $("cam-video");
const overlayCanvas = $("cam-overlay");

function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = reject;
    document.head.appendChild(s);
  });
}

$("btn-start-cam").addEventListener("click", async () => {
  try {
    $("cam-placeholder").textContent = "Requesting local camera & loading in-browser RAM CV model...";
    camStream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 400 }, audio: false });
    videoEl.srcObject = camStream;
    $("btn-start-cam").disabled = true;
    $("btn-stop-cam").disabled = false;

    if (!cocoModel) {
      await loadScriptOnce("https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js");
      await loadScriptOnce("https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js");
      cocoModel = await window.cocoSsd.load({ base: "lite_mobilenet_v2" });
    }

    $("cam-placeholder").classList.add("hidden");
    sim.cv_mode = "WEBCAM";
    sim.last_cv_backend = "TensorFlow.js COCO-SSD (Browser RAM Only)";

    camTimer = setInterval(async () => {
      if (!videoEl.videoWidth || !cocoModel) return;
      const t0 = performance.now();
      const preds = await cocoModel.detect(videoEl);
      const dt = Number((performance.now() - t0).toFixed(1));
      const people = preds.filter((p) => p.class === "person" && p.score >= 0.45);

      sim.student_count = Math.min(30, people.length);
      sim.pir_motion = people.length > 0;
      sim.last_cv_latency_ms = dt;
      sim.total_frames_processed += 1;

      drawCamBoxes(people);
      renderState(sim.getState());
    }, 900);
  } catch (err) {
    $("cam-placeholder").textContent = `Camera error: ${err.message}`;
    $("btn-start-cam").disabled = false;
    $("btn-stop-cam").disabled = true;
  }
});

$("btn-stop-cam").addEventListener("click", () => {
  if (camTimer) clearInterval(camTimer);
  if (camStream) camStream.getTracks().forEach((t) => t.stop());
  camStream = null;
  videoEl.srcObject = null;
  overlayCanvas.getContext("2d").clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
  $("cam-placeholder").textContent = "Camera inactive · Using simulated occupancy";
  $("cam-placeholder").classList.remove("hidden");
  $("btn-start-cam").disabled = false;
  $("btn-stop-cam").disabled = true;
  sim.cv_mode = "SIMULATED";
  sim.last_cv_backend = "Simulated Occupancy (Edge Twin)";
  renderState(sim.getState());
});

function drawCamBoxes(people) {
  const rect = overlayCanvas.getBoundingClientRect();
  overlayCanvas.width = rect.width || 640;
  overlayCanvas.height = rect.height || 400;
  const ctx = overlayCanvas.getContext("2d");
  ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
  const sx = overlayCanvas.width / (videoEl.videoWidth || 640);
  const sy = overlayCanvas.height / (videoEl.videoHeight || 400);

  ctx.strokeStyle = "#309B63";
  ctx.lineWidth = 2.5;
  ctx.font = '600 12px "Plus Jakarta Sans", sans-serif';
  people.forEach((p, idx) => {
    const [bx, by, bw, bh] = p.bbox;
    const x = bx * sx, y = by * sy, w = bw * sx, h = bh * sy;
    ctx.strokeRect(x, y, w, h);
    ctx.fillStyle = "rgba(15, 61, 62, 0.9)";
    ctx.fillRect(x, Math.max(0, y - 20), 102, 20);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(`Person #${idx + 1} ${Math.round(p.score * 100)}%`, x + 5, Math.max(14, y - 6));
  });
}

// -------------------- Master State Render --------------------
function renderState(s) {
  latestState = s;
  const { lab, electrical, peak_forecast, anomaly, hvac, lighting, cv_privacy, relays } = s;

  $("ws-clock").textContent = lab.sim_clock;
  $("btn-pause").textContent = lab.sim_paused ? "Resume" : "Pause";

  const badge = $("mode-badge");
  const cDot = $("circuits-dot");
  if (lab.esp32_offline_fault) {
    badge.textContent = "ESP32 Offline · Fail-Safe";
    badge.className = "status-pill pill-danger";
    cDot.className = "live-dot danger";
  } else if (hvac.override_active) {
    const mins = Math.floor(hvac.override_remaining_sec / 60);
    badge.textContent = `Manual Override · ${mins}m`;
    badge.className = "status-pill pill-warn";
    cDot.className = "live-dot warn";
  } else if (peak_forecast?.breach_predicted || anomaly?.is_anomaly) {
    badge.textContent = "Active Protection";
    badge.className = "status-pill pill-warn";
    cDot.className = "live-dot warn";
  } else {
    badge.textContent = "Autonomous";
    badge.className = "status-pill pill-auto";
    cDot.className = "live-dot";
  }

  const banner = $("alert-banner");
  if (lab.esp32_offline_fault) {
    banner.textContent = "Fail-Safe Drill Active: ESP32 heartbeat lost. Node flagged offline (zero fake 0 W logged) and all 4 NC relays remain closed.";
    banner.className = "alert-banner";
  } else if (hvac.mode === "FAN_DOOR_OPEN") {
    banner.textContent = "Door-Open Guard: Lab door open past threshold. Split-AC switched to Fan mode to avoid wasted cooling.";
    banner.className = "alert-banner warn";
  } else if (peak_forecast?.breach_predicted) {
    banner.textContent = `15-Min Peak Shaving: XGBoost projects ${peak_forecast.projected_15m_kw.toFixed(2)} kW above ${peak_forecast.p_cap_kw.toFixed(1)} kW cap — shedding lowest-priority NC relays.`;
    banner.className = "alert-banner";
  } else if (anomaly?.is_anomaly) {
    banner.textContent = `Isolation Forest Alert: ${anomaly.reason} — non-critical plug circuits isolated.`;
    banner.className = "alert-banner";
  } else {
    banner.className = "alert-banner hidden";
  }

  updateThermostatDial(hvac);
  const ovBtn = $("btn-open-override");
  if (hvac.override_active) {
    const mins = Math.floor(hvac.override_remaining_sec / 60);
    ovBtn.textContent = `Override (${mins}m)`;
    ovBtn.classList.add("override-on");
    $("override-status").textContent = `Active: ${hvac.setpoint_c} °C by ${hvac.override_user} (${mins}m remaining)`;
  } else {
    ovBtn.textContent = "Override";
    ovBtn.classList.remove("override-on");
    $("override-status").textContent = "Autonomous CV + Timetable control active";
  }

  const luxVal = Math.round(lighting.lux);
  $("light-lux-tag").textContent = `${luxVal} lx`;
  const zoneAPct = !lighting.inner_on ? 0 : (lighting.perimeter_on ? 100 : 60);
  const zoneBPct = lighting.inner_on ? 100 : 0;

  $("zone-a-val").textContent = zoneAPct === 0 ? "Off · Empty" : (zoneAPct === 60 ? `60% · ${luxVal} lx` : `100% · ${luxVal} lx`);
  $("zone-a-fill").style.width = `${zoneAPct}%`;
  $("zone-a-thumb").style.left = `${zoneAPct}%`;

  $("zone-b-val").textContent = zoneBPct === 0 ? "Off · Empty" : "100%";
  $("zone-b-fill").style.width = `${zoneBPct}%`;
  $("zone-b-thumb").style.left = `${zoneBPct}%`;

  const count = Math.max(0, Math.min(30, cv_privacy.student_count));
  $("occ-count-label").textContent = `${count} / ${lab.capacity} Students`;
  $("occ-privacy-label").textContent = cv_privacy.mode === "WEBCAM" ? "Live Webcam · 0 saved" : "RAM-only · 0 saved";
  const pips = $("seat-pills").children;
  for (let i = 0; i < pips.length; i++) pips[i].classList.toggle("filled", i < count);

  renderDonut(electrical, lab.esp32_offline_fault);

  const cap = electrical.p_cap_kw;
  const proj = peak_forecast?.projected_15m_kw ?? 0;
  const fPill = $("forecast-pill");
  if (proj > cap) {
    fPill.textContent = `Projected ${proj.toFixed(2)} kW · Shedding`;
    fPill.className = "forecast-pill breach";
  } else {
    fPill.textContent = `Projected ${proj.toFixed(2)} kW · Safe`;
    fPill.className = "forecast-pill safe";
  }
  drawForecastBars(s);

  renderRelayTiles(relays, lab.esp32_offline_fault);
  $("crit-bus-sub").textContent = `Always On · Hardwired · ${Number(electrical.critical_it_kw).toFixed(2)} kW`;

  const logs = s.audit_logs || [];
  $("mini-feed-list").innerHTML = logs.slice(0, 3)
    .map((r) => {
      const cleanMsg = (r.reason || r.command_value || "").replace(/->/g, "·");
      return `
      <div class="feed-item">
        <span class="feed-ts">${String(r.ts || "").slice(11, 16) || "--:--"}</span>
        <span class="feed-msg" title="${cleanMsg.replace(/"/g, "&quot;")}">${cleanMsg}</span>
      </div>`;
    })
    .join("");

  $("savings-pill").textContent = `Digital Twin vs Static Baseline: ${electrical.simulated_savings_pct.toFixed(1)}% saved (${electrical.energy_kwh.toFixed(3)} vs ${electrical.baseline_energy_kwh.toFixed(3)} kWh)`;
  const cmp = proj > cap ? "&gt;" : "&le;";
  $("eq-live").innerHTML = `P&#772;<sub>15m</sub> = <strong>${proj.toFixed(2)} kW</strong> ${cmp} ${cap.toFixed(2)} kW (Min ${peak_forecast?.minute_t || 1}/15)`;
  $("elec-meta").textContent = lab.esp32_offline_fault
    ? "ESP32 Offline · Fail-Safe NC Held Closed"
    : `${electrical.voltage_v} V · ${electrical.current_a} A · PF ${electrical.power_factor} · iForest: ${anomaly.is_anomaly ? "ANOMALY" : "Normal"}`;

  if (document.activeElement?.id !== "sl-students") { $("sl-students").value = cv_privacy.student_count; $("lbl-students").textContent = cv_privacy.student_count; }
  if (document.activeElement?.id !== "sl-lux") { $("sl-lux").value = Math.round(lighting.lux); $("lbl-lux").textContent = Math.round(lighting.lux); }
  if (document.activeElement?.id !== "sl-outtemp") { $("sl-outtemp").value = hvac.outdoor_temp_c; $("lbl-outtemp").textContent = hvac.outdoor_temp_c; }
  if (document.activeElement?.id !== "sl-gap") { $("sl-gap").value = hvac.minutes_to_next_session; $("lbl-gap").textContent = hvac.minutes_to_next_session; }
  if (document.activeElement?.id !== "sl-surge") { $("sl-surge").value = electrical.extra_surge_kw; $("lbl-surge").textContent = electrical.extra_surge_kw.toFixed(1); }
  if (document.activeElement?.id !== "sl-phantom") { $("sl-phantom").value = electrical.phantom_load_kw; $("lbl-phantom").textContent = electrical.phantom_load_kw.toFixed(1); }
  $("chk-door").checked = hvac.door_open;
  $("chk-offline").checked = lab.esp32_offline_fault;

  document.querySelectorAll(".sc-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.sc === lab.active_scenario);
  });

  $("cv-backend").textContent = cv_privacy.backend;
  $("cv-count").textContent = `${cv_privacy.student_count} students`;
  $("cv-latency").textContent = `${cv_privacy.latency_ms} ms`;
  $("cv-saved").textContent = `${cv_privacy.frames_saved_to_disk} frames (0 bytes)`;
  $("cv-total").textContent = `${cv_privacy.total_frames_processed}`;
  $("cv-hvac-effect").textContent = hvac.mode === "OFF" ? "OFF (Long Vacancy)" : `${hvac.mode} · ${Number(hvac.setpoint_c).toFixed(1)} °C`;

  const ds = s.db_stats || {};
  $("audit-count-meta").textContent = ds.connected
    ? `Supabase Postgres · ${ds.autonomous_command || 0} cmds · 0 Frames Saved`
    : `Local Session · ${ds.autonomous_command || 0} cmds · 0 Frames Saved`;
  renderAuditTable(logs);
}

window.addEventListener("resize", () => {
  if (latestState) drawForecastBars(latestState);
});

// -------------------- Bootstrap Supabase Config & 1 Hz Loop --------------------
async function bootstrap() {
  renderState(sim.getState());
  try {
    const cfgRes = await fetch("/api/config");
    if (cfgRes.ok) {
      const cfg = await cfgRes.json();
      await ledger.init(cfg.supabaseUrl, cfg.supabasePublishableKey);
      renderState(sim.getState());
    }
  } catch (_) {}

  setInterval(() => {
    if (!sim.sim_paused) {
      renderState(sim.step(false));
    }
  }, 1000);
}

bootstrap();
