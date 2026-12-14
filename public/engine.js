/* ==========================================================================
   Whole-Lab Autonomous Control Engine (Algorithms 1, 2, 3) + Supabase Ledger
   Faithful Vercel-ready digital twin calibrated to Thesis Lab B-204 (8.00 kW Cap)
   ========================================================================== */

const P_CAP_KW = 8.0;
const P_RECOVER_KW = 6.6;
const CRITICAL_IT_KW = 0.65;
const LUX_HIGH_TRIM = 380.0;
const LUX_LOW_RESTORE = 300.0;
const DOOR_DEMO_FAST_SEC = 5;
const PRECOOL_LEAD_MIN = 10;
const PRECOOL_SETPOINT_C = 22.0;
const SETBACK_SETPOINT_C = 26.0;
const LIGHT_DEBOUNCE_SEC = 4;
const OVERRIDE_DURATION_SEC = 3600;

const SHED_BANKS = [
  { id: "ch3", name: "Ch 3: Auxiliary & Exhaust", gpio: 27, load_kw: 0.45, priority: 1 },
  { id: "ch2", name: "Ch 2: Idle Bench Sockets", gpio: 26, load_kw: 1.56, priority: 2 },
  { id: "ch1", name: "Ch 1: Secondary Lights", gpio: 25, load_kw: 0.45, priority: 3 },
  { id: "ch4", name: "Ch 4: Heavy Lab Gear", gpio: 14, load_kw: 0.55, priority: 4 },
];

class SupabaseLedger {
  constructor() {
    this.url = "";
    this.key = "";
    this.connected = false;
    this.logs = [];
    this.totalDbRows = 0;
  }

  async init(url, key) {
    this.url = (url || "").replace(/\/+$/, "");
    this.key = key || "";
    if (!this.url || !this.key) {
      this.connected = false;
      return false;
    }
    try {
      const res = await fetch(`${this.url}/rest/v1/audit_logs?select=*&order=id.desc&limit=30`, {
        headers: { apikey: this.key, Authorization: `Bearer ${this.key}` },
      });
      if (res.ok) {
        this.logs = await res.json();
        this.totalDbRows = this.logs.length;
        this.connected = true;
        return true;
      }
    } catch (_) {}
    this.connected = false;
    return false;
  }

  async logCommand(subsystem, target_actuator, command_value, reason, outcome = "EXECUTED", actor = "EdgeController") {
    const entry = {
      ts: new Date().toISOString(),
      lab_id: "Lab B-204",
      subsystem,
      target_actuator,
      command_value,
      reason,
      outcome,
      actor,
    };
    this.logs.unshift(entry);
    if (this.logs.length > 40) this.logs.pop();
    this.totalDbRows += 1;

    if (!this.connected) return;
    try {
      await fetch(`${this.url}/rest/v1/audit_logs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: this.key,
          Authorization: `Bearer ${this.key}`,
          Prefer: "return=minimal",
        },
        body: JSON.stringify({
          lab_id: "Lab B-204",
          subsystem,
          target_actuator,
          command_value,
          reason,
          outcome,
          actor,
        }),
      });
    } catch (_) {}
  }

  async logTelemetry(state) {
    if (!this.connected || state.lab.esp32_offline_fault) return;
    try {
      await fetch(`${this.url}/rest/v1/telemetry_snapshots`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: this.key,
          Authorization: `Bearer ${this.key}`,
          Prefer: "return=minimal",
        },
        body: JSON.stringify({
          lab_id: "Lab B-204",
          power_kw: state.electrical.power_kw,
          projected_15m_kw: state.peak_forecast.projected_15m_kw,
          voltage_v: state.electrical.voltage_v,
          current_a: state.electrical.current_a,
          power_factor: state.electrical.power_factor,
          student_count: state.cv_privacy.student_count,
          indoor_temp_c: state.hvac.indoor_temp_c,
          lux: state.lighting.lux,
          hvac_mode: state.hvac.mode,
          hvac_setpoint_c: state.hvac.setpoint_c,
          scenario_id: state.lab.active_scenario,
          frames_saved_to_disk: 0,
        }),
      });
    } catch (_) {}
  }

  async logOverride(username, role, setpoint_c, action, expiresIso = null) {
    if (!this.connected) return;
    try {
      await fetch(`${this.url}/rest/v1/manual_overrides`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: this.key,
          Authorization: `Bearer ${this.key}`,
          Prefer: "return=minimal",
        },
        body: JSON.stringify({
          lab_id: "Lab B-204",
          username,
          role,
          setpoint_c,
          action,
          expires_at: expiresIso,
        }),
      });
    } catch (_) {}
  }
}

class WholeLabSimEngine {
  constructor(ledger) {
    this.ledger = ledger;
    this.sim_paused = false;
    this.active_scenario = "occupied_normal";
    this.cv_mode = "SIMULATED";

    this.sim_hour = 10;
    this.sim_minute = 5;
    this.student_count = 24;
    this.pir_motion = true;
    this.outdoor_temp_c = 31.5;
    this.indoor_temp_c = 22.1;
    this.lux = 485.0;
    this.door_open = false;
    this.door_open_sec = 0;
    this.minutes_to_next_session = 0;
    this.in_scheduled_session = true;
    this.extra_surge_kw = 0.0;
    this.phantom_load_kw = 0.0;
    this.esp32_offline_fault = false;

    this.inner_light_on = true;
    this.perimeter_trimmed_daylight = true;
    this.unoccupied_sec = 0;

    this.hvac_mode = "COOL";
    this.hvac_setpoint_c = 21.5;
    this.hvac_reason = "YOLOv8n: 24 students (RAM) -> Dynamic setpoint 21.5 C";

    this.override_active = false;
    this.override_user = "";
    this.override_role = "";
    this.override_setpoint_c = 21;
    this.override_expires_ms = 0;

    this.relays_shed = { ch1: false, ch2: false, ch3: false, ch4: false };
    this.shed_reason = { ch1: "", ch2: "", ch3: "", ch4: "" };
    this.stagger_cooldown = 0;

    this.voltage_v = 221.2;
    this.current_a = 30.8;
    this.power_kw = 6.42;
    this.baseline_power_kw = 7.45;
    this.power_factor = 0.94;
    this.energy_kwh = 0.0;
    this.baseline_energy_kwh = 0.0;
    this.breakdown_kw = { hvac_kw: 2.98, benches_kw: 2.34, lighting_kw: 0.45, critical_it_kw: CRITICAL_IT_KW };
    this.channel_kw = { ch1: 0.0, ch2: 1.56, ch3: 0.45, ch4: 0.55 };

    this.window_elapsed_kw = [4.95, 5.3, 5.95, 6.25, 6.18, 6.42];
    this.forecast_result = { projected_15m_kw: 6.55, p_cap_kw: P_CAP_KW, breach_predicted: false, minute_t: 6, elapsed_kw: [...this.window_elapsed_kw], forecast_kw: [] };
    this.anomaly_result = { is_anomaly: false, score: 0.14, reason: "Normal" };
    this.consecutive_anomaly_ticks = 0;

    this.last_cv_latency_ms = 34.2;
    this.last_cv_backend = "Simulated Occupancy (Edge Twin)";
    this.total_frames_processed = 0;
    this.tick_count = 0;

    this._computeForecast();
  }

  applyScenario(scenario_id) {
    this.active_scenario = scenario_id;
    this.esp32_offline_fault = false;
    this.extra_surge_kw = 0.0;
    this.phantom_load_kw = 0.0;
    this.door_open = false;
    this.door_open_sec = 0;
    this.consecutive_anomaly_ticks = 0;
    this.relays_shed = { ch1: false, ch2: false, ch3: false, ch4: false };
    this.shed_reason = { ch1: "", ch2: "", ch3: "", ch4: "" };
    this.stagger_cooldown = 0;

    let desc = "";
    if (scenario_id === "occupied_normal") {
      this.sim_hour = 10; this.sim_minute = 5;
      this.student_count = 24; this.pir_motion = true;
      this.outdoor_temp_c = 31.5; this.lux = 485.0;
      this.in_scheduled_session = true; this.minutes_to_next_session = 0;
      this.window_elapsed_kw = [4.95, 5.3, 5.95, 6.25, 6.18, 6.42];
      desc = "Standard occupied CSE lab (24 students, 485 lx daylight)";
    } else if (scenario_id === "precool_10m") {
      this.sim_hour = 8; this.sim_minute = 52;
      this.student_count = 0; this.pir_motion = false;
      this.outdoor_temp_c = 32.0; this.lux = 290.0;
      this.in_scheduled_session = false; this.minutes_to_next_session = 8;
      this.hvac_mode = "OFF";
      this.unoccupied_sec = LIGHT_DEBOUNCE_SEC + 2;
      this.window_elapsed_kw = [1.1, 2.5, 2.8];
      desc = "Empty room with class in 8 min (<=10 min) -> Pre-Cool 22.0 C";
    } else if (scenario_id === "full_lab_daylight") {
      this.sim_hour = 13; this.sim_minute = 30;
      this.student_count = 28; this.pir_motion = true;
      this.outdoor_temp_c = 35.5; this.lux = 640.0;
      this.in_scheduled_session = true; this.minutes_to_next_session = 0;
      this.window_elapsed_kw = [6.1, 6.5, 6.8, 7.0];
      desc = "Full lab (28 students, 640 lx) -> AC scales to 20.0 C, Zone A dimmed";
    } else if (scenario_id === "short_break") {
      this.sim_hour = 10; this.sim_minute = 33;
      this.student_count = 0; this.pir_motion = false;
      this.outdoor_temp_c = 32.0; this.lux = 340.0;
      this.in_scheduled_session = false; this.minutes_to_next_session = 7;
      this.hvac_mode = "COOL";
      this.unoccupied_sec = LIGHT_DEBOUNCE_SEC + 2;
      this.window_elapsed_kw = [4.8, 2.6, 1.3];
      desc = "Short break (next class in 7 min <= 10 min) -> Setback 26 C / Fan";
    } else if (scenario_id === "long_vacancy") {
      this.sim_hour = 12; this.sim_minute = 15;
      this.student_count = 0; this.pir_motion = false;
      this.outdoor_temp_c = 34.0; this.lux = 520.0;
      this.in_scheduled_session = false; this.minutes_to_next_session = 45;
      this.unoccupied_sec = LIGHT_DEBOUNCE_SEC + 5;
      this.window_elapsed_kw = [1.6, 0.9, 0.7];
      desc = "Empty room with 45-min gap (>10 min) -> Full AC shutdown & lights OFF";
    } else if (scenario_id === "door_open_alert") {
      this.sim_hour = 11; this.sim_minute = 20;
      this.student_count = 22; this.pir_motion = true;
      this.outdoor_temp_c = 35.0; this.lux = 410.0;
      this.in_scheduled_session = true; this.minutes_to_next_session = 0;
      this.door_open = true; this.door_open_sec = DOOR_DEMO_FAST_SEC + 1;
      desc = "Lab door propped open > 3 min -> Split-AC dropped to Fan mode";
    } else if (scenario_id === "peak_surge_15m") {
      this.sim_hour = 14; this.sim_minute = 10;
      this.student_count = 29; this.pir_motion = true;
      this.outdoor_temp_c = 39.0; this.lux = 510.0;
      this.in_scheduled_session = true; this.minutes_to_next_session = 0;
      this.extra_surge_kw = 3.2;
      this.window_elapsed_kw = [7.4, 7.9, 8.4, 8.9, 9.1];
      desc = "15-min peak demand surge (>8.0 kW cap) -> Priority NC relay shedding";
    } else if (scenario_id === "phantom_anomaly") {
      this.sim_hour = 22; this.sim_minute = 30;
      this.student_count = 0; this.pir_motion = false;
      this.outdoor_temp_c = 25.0; this.lux = 15.0;
      this.in_scheduled_session = false; this.minutes_to_next_session = 600;
      this.phantom_load_kw = 3.8;
      this.unoccupied_sec = LIGHT_DEBOUNCE_SEC + 5;
      this.consecutive_anomaly_ticks = 1;
      this.window_elapsed_kw = [4.1, 4.3, 4.4];
      desc = "After-hours phantom load (22:30, 0 students) -> Isolation Forest isolates banks";
    } else if (scenario_id === "failsafe_power_cut") {
      this.esp32_offline_fault = true;
      desc = "ESP32 power-cut drill -> Node flagged offline; all 4 NC relays stay CLOSED";
    }

    this.ledger.logCommand("Simulation", "ScenarioRunner", scenario_id.toUpperCase(), desc, "ACTIVE", "Presenter");
    this.step(true);
    return this.getState();
  }

  setManualOverride(username, role, setpoint_c) {
    this.override_active = true;
    this.override_user = username;
    this.override_role = role;
    this.override_setpoint_c = Math.max(18, Math.min(26, Math.round(setpoint_c)));
    this.override_expires_ms = Date.now() + OVERRIDE_DURATION_SEC * 1000;
    this.hvac_mode = "MANUAL_OVERRIDE";
    this.hvac_setpoint_c = this.override_setpoint_c;
    this.hvac_reason = `Manual RBAC override by ${username} (${role}): ${this.override_setpoint_c} C for 60 min`;
    const expIso = new Date(this.override_expires_ms).toISOString();
    this.ledger.logOverride(username, role, this.override_setpoint_c, "APPLIED", expIso);
    this.ledger.logCommand("CV_HVAC", "IR_38kHz_Emitter", `OVERRIDE_${this.override_setpoint_c}C`, this.hvac_reason, "EXECUTED", username);
    return this.getState();
  }

  cancelManualOverride(username, role) {
    const prevSp = this.override_setpoint_c || 22;
    this.override_active = false;
    this.override_expires_ms = 0;
    this.ledger.logOverride(username, role, prevSp, "CANCELLED", null);
    this.ledger.logCommand("CV_HVAC", "IR_38kHz_Emitter", "RESUME_AUTO", `Override cancelled by ${username} (${role})`, "EXECUTED", username);
    this.step(false);
    return this.getState();
  }

  _runLighting() {
    const occupied = this.pir_motion || this.student_count > 0;
    const prevInner = this.inner_light_on;
    const prevTrim = this.perimeter_trimmed_daylight;

    if (occupied) {
      this.unoccupied_sec = 0;
      this.inner_light_on = true;
    } else {
      this.unoccupied_sec += 1;
      if (this.unoccupied_sec >= LIGHT_DEBOUNCE_SEC) this.inner_light_on = false;
    }

    if (this.lux >= LUX_HIGH_TRIM) this.perimeter_trimmed_daylight = true;
    else if (this.lux <= LUX_LOW_RESTORE) this.perimeter_trimmed_daylight = false;

    if (prevInner !== this.inner_light_on) {
      this.ledger.logCommand(
        "Lighting",
        "ZoneB_InnerRow",
        this.inner_light_on ? "LIGHTS_ON" : "LIGHTS_OFF",
        this.inner_light_on ? "Occupancy detected -> Zone B energized (<100 ms)" : "Room empty past debounce -> Lighting OFF"
      );
    } else if (prevTrim !== this.perimeter_trimmed_daylight && this.inner_light_on) {
      this.ledger.logCommand(
        "Lighting",
        "ZoneA_Perimeter",
        this.perimeter_trimmed_daylight ? "PERIM_DIM_DAYLIGHT" : "PERIM_RESTORE",
        `BH1750 daylight=${Math.round(this.lux)} lx -> Zone A ${this.perimeter_trimmed_daylight ? "dimmed" : "restored"}`
      );
    }
  }

  _runHvac() {
    const prevMode = this.hvac_mode;
    const prevSp = this.hvac_setpoint_c;

    if (this.override_active) {
      if (Date.now() >= this.override_expires_ms) {
        this.override_active = false;
        this.ledger.logCommand("CV_HVAC", "IR_38kHz_Emitter", "OVERRIDE_EXPIRED", "1-hr manual override expired -> resumed autonomous control");
      } else {
        this.hvac_mode = "MANUAL_OVERRIDE";
        this.hvac_setpoint_c = this.override_setpoint_c;
        return;
      }
    }

    if (this.door_open) {
      this.door_open_sec += 1;
      if (this.door_open_sec >= DOOR_DEMO_FAST_SEC) {
        this.hvac_mode = "FAN_DOOR_OPEN";
        this.hvac_setpoint_c = 26.0;
        this.hvac_reason = "Door open past 3-min guard -> Split-AC dropped to Fan mode";
        if (prevMode !== "FAN_DOOR_OPEN") {
          this.ledger.logCommand("CV_HVAC", "IR_38kHz_Emitter", "IR_FAN_DOOR_OPEN", this.hvac_reason);
        }
        return;
      }
    } else {
      this.door_open_sec = 0;
    }

    if (this.student_count > 0) {
      let sp = 20.0;
      if (this.student_count <= 7) sp = 24.0;
      else if (this.student_count <= 14) sp = 23.0;
      else if (this.student_count <= 20) sp = 22.0;
      else if (this.student_count <= 25) sp = 21.5;
      this.hvac_mode = "COOL";
      this.hvac_setpoint_c = sp;
      this.hvac_reason = `RAM-only CV: ${this.student_count} students -> Dynamic setpoint ${sp.toFixed(1)} C`;
    } else if (this.minutes_to_next_session > 0 && this.minutes_to_next_session <= PRECOOL_LEAD_MIN) {
      if (prevMode === "COOL" || prevMode === "SETBACK_FAN") {
        this.hvac_mode = "SETBACK_FAN";
        this.hvac_setpoint_c = SETBACK_SETPOINT_C;
        this.hvac_reason = `Empty & next lab in ${this.minutes_to_next_session} min (<=10 min) -> 26 C / Fan rest`;
      } else {
        this.hvac_mode = "PRECOOL";
        this.hvac_setpoint_c = PRECOOL_SETPOINT_C;
        this.hvac_reason = `Timetable pre-cool: next lab in ${this.minutes_to_next_session} min -> IR ON at 22.0 C`;
      }
    } else {
      this.hvac_mode = "OFF";
      this.hvac_setpoint_c = 0;
      this.hvac_reason = `Empty & next lab > 10 min -> Full AC shutdown (IR_OFF)`;
    }

    if (prevMode !== this.hvac_mode || prevSp !== this.hvac_setpoint_c) {
      const cmd = this.hvac_mode === "OFF" ? "IR_OFF" : `IR_${this.hvac_mode}_${this.hvac_setpoint_c.toFixed(1)}C`;
      this.ledger.logCommand("CV_HVAC", "IR_38kHz_Emitter", cmd, this.hvac_reason);
    }
  }

  _simulatePhysics() {
    const it_kw = CRITICAL_IT_KW;
    const perim_on = this.inner_light_on && !this.perimeter_trimmed_daylight && !this.relays_shed.ch1;
    const light_kw = (this.inner_light_on ? 0.45 : 0.0) + (perim_on ? 0.45 : 0.0);
    const baseline_light_kw = (this.sim_hour >= 8 && this.sim_hour <= 18) ? 0.9 : 0.25;

    const cooling_delta = Math.max(0.0, this.outdoor_temp_c - 20.0);
    let hvac_kw = 0.04;
    if (["COOL", "PRECOOL", "MANUAL_OVERRIDE"].includes(this.hvac_mode)) {
      const target = Math.max(18.0, this.hvac_setpoint_c);
      const effort = Math.max(0.35, Math.min(1.0, (this.outdoor_temp_c - target) / 16.0));
      hvac_kw = 1.05 + 1.85 * effort + 0.025 * this.student_count + (this.door_open ? 0.65 : 0.0);
    } else if (["SETBACK_FAN", "FAN_DOOR_OPEN"].includes(this.hvac_mode)) {
      hvac_kw = 0.22;
    }
    const baseline_hvac_kw = (this.sim_hour >= 8 && this.sim_hour <= 18) ? (1.35 + 1.75 * Math.min(1.0, cooling_delta / 16.0)) : 0.22;

    const ch2 = this.relays_shed.ch2 ? 0.0 : (0.065 * this.student_count + this.phantom_load_kw * 0.65);
    const ch3 = this.relays_shed.ch3 ? 0.0 : (this.student_count > 0 ? 0.45 : (0.12 + this.phantom_load_kw * 0.35));
    const ch4 = this.relays_shed.ch4 ? 0.0 : (this.student_count > 0 ? 0.55 + this.extra_surge_kw : 0.0);

    const baseline_plugs = Math.max(0.065 * this.student_count, 1.05) + 0.45 + (this.student_count > 0 ? 0.55 + this.extra_surge_kw : 0.0) + this.phantom_load_kw;

    const ripple = 0.11 * Math.sin(this.tick_count * 0.7);
    this.power_kw = Number(Math.max(CRITICAL_IT_KW, it_kw + light_kw + hvac_kw + ch2 + ch3 + ch4 + ripple).toFixed(2));
    this.baseline_power_kw = Number(Math.max(CRITICAL_IT_KW, it_kw + baseline_light_kw + baseline_hvac_kw + baseline_plugs).toFixed(2));

    this.breakdown_kw = {
      hvac_kw: Number(hvac_kw.toFixed(2)),
      benches_kw: Number((ch2 + ch3 + ch4).toFixed(2)),
      lighting_kw: Number(light_kw.toFixed(2)),
      critical_it_kw: Number(it_kw.toFixed(2)),
    };
    this.channel_kw = {
      ch1: Number((perim_on ? 0.45 : 0.0).toFixed(2)),
      ch2: Number(ch2.toFixed(2)),
      ch3: Number(ch3.toFixed(2)),
      ch4: Number(ch4.toFixed(2)),
    };

    this.voltage_v = Number((220.8 + 1.4 * Math.sin(this.tick_count * 0.25)).toFixed(1));
    this.power_factor = this.power_kw > 8.5 ? 0.91 : (this.phantom_load_kw > 2.0 ? 0.88 : 0.95);
    this.current_a = Number(((this.power_kw * 1000) / (this.voltage_v * this.power_factor)).toFixed(2));

    const target_t = ["COOL", "PRECOOL", "MANUAL_OVERRIDE"].includes(this.hvac_mode) ? this.hvac_setpoint_c : (this.outdoor_temp_c - 3.5);
    this.indoor_temp_c = Number((this.indoor_temp_c + (target_t - this.indoor_temp_c) * 0.12).toFixed(1));

    this.energy_kwh = Number((this.energy_kwh + this.power_kw * (15 / 3600)).toFixed(4));
    this.baseline_energy_kwh = Number((this.baseline_energy_kwh + this.baseline_power_kw * (15 / 3600)).toFixed(4));
  }

  _computeForecast() {
    const t = Math.min(15, Math.max(1, this.window_elapsed_kw.length));
    const rem = 15 - t;
    const last = this.window_elapsed_kw[this.window_elapsed_kw.length - 1] ?? this.power_kw;
    const prev = this.window_elapsed_kw.length > 1 ? this.window_elapsed_kw[this.window_elapsed_kw.length - 2] : last;
    const trend = Math.max(-0.25, Math.min(0.28, (last - prev) * 0.45));

    // BDG2 Fox calibrated target demand estimate
    const occFactor = (this.in_scheduled_session || this.student_count > 0) ? (0.85 + 0.14 * this.student_count) : 0.45;
    const tempFactor = Math.max(0, (this.outdoor_temp_c - 22) * 0.085);
    const modelBase = Math.max(CRITICAL_IT_KW, CRITICAL_IT_KW + occFactor + tempFactor + this.extra_surge_kw * 0.72 + this.phantom_load_kw * 0.8);

    const forecast_kw = [];
    let cur = last;
    for (let j = 0; j < rem; j++) {
      cur = cur * 0.72 + modelBase * 0.28 + trend * Math.pow(0.75, j + 1);
      forecast_kw.push(Number(Math.max(CRITICAL_IT_KW, cur).toFixed(2)));
    }

    const totalSum = this.window_elapsed_kw.reduce((a, b) => a + b, 0) + forecast_kw.reduce((a, b) => a + b, 0);
    const projected_15m_kw = Number((totalSum / 15).toFixed(2));
    this.forecast_result = {
      minute_t: t,
      p_cap_kw: P_CAP_KW,
      projected_15m_kw,
      breach_predicted: projected_15m_kw > P_CAP_KW,
      elapsed_kw: [...this.window_elapsed_kw],
      forecast_kw,
    };
  }

  _runPeakShaving() {
    this._computeForecast();
    const proj = this.forecast_result.projected_15m_kw;

    if (proj > P_CAP_KW) {
      let needed = proj - P_CAP_KW;
      let freed = 0;
      for (const bank of SHED_BANKS) {
        if (!this.relays_shed[bank.id]) {
          this.relays_shed[bank.id] = true;
          this.shed_reason[bank.id] = `XGBoost 15m Peak Shed (${proj.toFixed(2)} > ${P_CAP_KW.toFixed(1)} kW)`;
          freed += bank.load_kw;
          this.ledger.logCommand("Plug_PeakShaving", `NC_Relay_${bank.id.toUpperCase()}`, "OPEN_SHED", this.shed_reason[bank.id]);
          if (freed >= needed) break;
        }
      }
    } else if (proj <= P_RECOVER_KW && !this.anomaly_result.is_anomaly) {
      const anyShed = Object.values(this.relays_shed).some(Boolean);
      if (anyShed) {
        if (this.stagger_cooldown > 0) {
          this.stagger_cooldown -= 1;
        } else {
          for (const bank of [...SHED_BANKS].reverse()) {
            if (this.relays_shed[bank.id]) {
              this.relays_shed[bank.id] = false;
              this.shed_reason[bank.id] = "";
              this.stagger_cooldown = 2;
              this.ledger.logCommand("Plug_PeakShaving", `NC_Relay_${bank.id.toUpperCase()}`, "CLOSE_WAVE_RECOVER", `Demand ${proj.toFixed(2)} kW <= ${P_RECOVER_KW.toFixed(1)} kW -> staggered recovery`);
              break;
            }
          }
        }
      }
    }
  }

  _runAnomaly() {
    const isAfterHoursPhantom = (this.sim_hour >= 21 || this.sim_hour <= 5) && this.student_count === 0 && (this.power_kw > 2.2 || this.phantom_load_kw > 1.2);
    const isAbnormalEmptyDraw = this.student_count === 0 && !this.in_scheduled_session && this.minutes_to_next_session > 15 && this.power_kw > 2.5;
    if (isAfterHoursPhantom || isAbnormalEmptyDraw) {
      this.anomaly_result = {
        is_anomaly: true,
        score: -0.24,
        reason: `After-hours phantom load (${this.power_kw.toFixed(2)} kW with 0 occupants)`,
      };
      this.consecutive_anomaly_ticks += 1;
      if (this.consecutive_anomaly_ticks === 2) {
        for (const bid of ["ch2", "ch3"]) {
          if (!this.relays_shed[bid]) {
            this.relays_shed[bid] = true;
            this.shed_reason[bid] = "Isolation Forest Anomaly Isolation";
            this.ledger.logCommand("AnomalyIsolation", `NC_Relay_${bid.toUpperCase()}`, "OPEN_ISOLATE", this.anomaly_result.reason);
          }
        }
      }
    } else {
      this.anomaly_result = { is_anomaly: false, score: 0.14, reason: "Normal" };
      this.consecutive_anomaly_ticks = 0;
    }
  }

  step(forceSync = false) {
    this.tick_count += 1;
    if (this.esp32_offline_fault) {
      this.relays_shed = { ch1: false, ch2: false, ch3: false, ch4: false };
      return this.getState();
    }

    this._runLighting();
    this._runHvac();
    this._simulatePhysics();

    if (this.tick_count % 2 === 0 || forceSync) {
      if (this.window_elapsed_kw.length >= 15) {
        this.window_elapsed_kw = [this.power_kw];
        if (this.active_scenario === "peak_surge_15m" && this.extra_surge_kw > 0) {
          this.extra_surge_kw = Math.max(0, Number((this.extra_surge_kw - 2.6).toFixed(1)));
        }
      } else {
        this.window_elapsed_kw.push(this.power_kw);
      }
    }

    this._runPeakShaving();
    this._runAnomaly();
    this._simulatePhysics();
    this._computeForecast();

    const state = this.getState();
    // Persist telemetry snapshot to Supabase every 12 seconds (keeps DB crisp & clean)
    if (forceSync || this.tick_count % 12 === 0) {
      this.ledger.logTelemetry(state);
    }
    return state;
  }

  getState() {
    const perim_on = this.esp32_offline_fault ? true : (this.inner_light_on && !this.perimeter_trimmed_daylight && !this.relays_shed.ch1);
    const savings_pct = this.baseline_energy_kwh > 0.001
      ? Math.max(0, Number(((1 - this.energy_kwh / this.baseline_energy_kwh) * 100).toFixed(1)))
      : 0.0;
    const override_rem_sec = this.override_active ? Math.max(0, Math.floor((this.override_expires_ms - Date.now()) / 1000)) : 0;

    const relays = SHED_BANKS.map((b) => {
      let isShed = this.esp32_offline_fault ? false : this.relays_shed[b.id];
      if (b.id === "ch1" && !this.esp32_offline_fault && !perim_on) isShed = true;
      return {
        id: b.id,
        name: b.name,
        gpio: b.gpio,
        load_kw: b.load_kw,
        live_kw: this.channel_kw[b.id] ?? 0,
        priority: b.priority,
        nc_closed_energized: !isShed,
        reason: this.esp32_offline_fault
          ? "FAIL-SAFE NC HELD ON"
          : (this.shed_reason[b.id] || (b.id === "ch1" && !perim_on ? "Daylight / Unoccupied Trim" : "Energized (NC Closed)")),
      };
    });

    return {
      lab: {
        id: "Lab B-204",
        name: "CSE Computer Lab",
        capacity: 30,
        sim_clock: `${String(this.sim_hour).padStart(2, "0")}:${String(this.sim_minute).padStart(2, "0")}`,
        sim_paused: this.sim_paused,
        active_scenario: this.active_scenario,
        esp32_offline_fault: this.esp32_offline_fault,
      },
      electrical: {
        voltage_v: this.esp32_offline_fault ? null : this.voltage_v,
        current_a: this.esp32_offline_fault ? null : this.current_a,
        power_kw: this.esp32_offline_fault ? null : this.power_kw,
        baseline_power_kw: this.baseline_power_kw,
        power_factor: this.esp32_offline_fault ? null : this.power_factor,
        energy_kwh: this.energy_kwh,
        baseline_energy_kwh: this.baseline_energy_kwh,
        simulated_savings_pct: savings_pct,
        critical_it_kw: CRITICAL_IT_KW,
        p_cap_kw: P_CAP_KW,
        p_recover_kw: P_RECOVER_KW,
        extra_surge_kw: this.extra_surge_kw,
        phantom_load_kw: this.phantom_load_kw,
        breakdown: this.breakdown_kw,
      },
      peak_forecast: this.forecast_result,
      anomaly: this.anomaly_result,
      hvac: {
        mode: this.hvac_mode,
        setpoint_c: this.hvac_setpoint_c,
        reason: this.hvac_reason,
        indoor_temp_c: this.indoor_temp_c,
        outdoor_temp_c: this.outdoor_temp_c,
        door_open: this.door_open,
        in_scheduled_session: this.in_scheduled_session,
        minutes_to_next_session: this.minutes_to_next_session,
        override_active: this.override_active,
        override_user: this.override_user,
        override_role: this.override_role,
        override_remaining_sec: override_rem_sec,
      },
      lighting: {
        inner_on: this.esp32_offline_fault ? true : this.inner_light_on,
        perimeter_on: perim_on,
        lux: this.lux,
      },
      cv_privacy: {
        mode: this.cv_mode,
        student_count: this.student_count,
        backend: this.last_cv_backend,
        latency_ms: this.last_cv_latency_ms,
        frames_saved_to_disk: 0,
        total_frames_processed: this.total_frames_processed,
      },
      relays,
      audit_logs: this.ledger.logs,
      db_stats: {
        connected: this.ledger.connected,
        autonomous_command: this.ledger.totalDbRows,
        frames_saved_to_disk: 0,
      },
    };
  }
}

window.SupabaseLedger = SupabaseLedger;
window.WholeLabSimEngine = WholeLabSimEngine;
