/* HomeSense dashboard
 * Talks only to the existing REST API of backend.py:
 *   POST /auth/login                       -> JWT
 *   GET  /health                           -> { status, mqttConnected }
 *   GET  /devices/{id}/readings?limit=N    -> history
 *   GET  /devices/{id}/readings/latest     -> newest reading
 *   POST /devices/{id}/commands            -> { command: heater_on | heater_off }
 */
(() => {
  "use strict";

  const DEVICE_ID = new URLSearchParams(location.search).get("device") || "livingroom-01";
  const POLL_MS = 3000;
  const HISTORY = 60;          // 60 readings x 5 s = last 5 minutes
  const STALE_MS = 20000;      // device sends every 5 s, 20 s without data = stale
  const CONFIRM_TIMEOUT_MS = 20000;
  const T_MIN = 15, T_MAX = 28; // simulator range

  const $ = (id) => document.getElementById(id);
  const el = {
    app: $("app"), login: $("login"), loginForm: $("loginForm"), loginUser: $("loginUser"),
    loginPass: $("loginPass"), loginError: $("loginError"), loginBtn: $("loginBtn"),
    link: $("link"), linkState: $("linkState"), mqtt: $("mqttState"), deviceId: $("deviceId"),
    updatedAt: $("updatedAt"), refreshBtn: $("refreshBtn"),
    tempInt: $("tempInt"), tempDec: $("tempDec"), tempTrend: $("tempTrend"),
    rulerTicks: $("rulerTicks"), rulerMarker: $("rulerMarker"),
    humVal: $("humVal"), humBar: $("humBar"),
    motionBox: $("motionBox"), motionVal: $("motionVal"), motionNote: $("motionNote"),
    heaterPanel: $("heaterPanel"), heaterSwitch: $("heaterSwitch"), heaterReported: $("heaterReported"),
    heaterLastCmd: $("heaterLastCmd"), heaterStatus: $("heaterStatus"),
    chart: $("chart"), chartEmpty: $("chartEmpty"), chartRange: $("chartRange"),
    insp: $("inspector"), inspToggle: $("inspectorToggle"), inspLast: $("inspectorLast"),
    inspCount: $("inspectorCount"), inspList: $("inspectorList"),
    detailLine: $("detailLine"), detailBody: $("detailBody"), followBtn: $("followBtn"),
  };

  const state = {
    token: sessionStorage.getItem("hs_token"),
    readings: [],          // oldest -> newest
    reported: null,        // heaterOn as reported by the device
    pending: null,         // { target, phase: "sending" | "waiting", since }
    lastOkAt: 0,
    lastReadingAt: 0,
    failed: false,
    timer: null,
    tick: 0,
    chart: null,
    log: [],
    selected: null,
    follow: true,
    reqCount: 0,
  };

  el.deviceId.textContent = DEVICE_ID;

  /* ---------- formatting ---------- */
  const pad = (n) => String(n).padStart(2, "0");
  const clock = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const STATUS_TEXT = { 0: "Network error", 200: "OK", 201: "Created", 400: "Bad Request", 401: "Unauthorized", 404: "Not Found", 500: "Internal Server Error", 503: "Service Unavailable" };

  /* ---------- API client (every call is logged to the inspector) ---------- */
  async function api(method, path, body) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (state.token && path !== "/auth/login") headers.Authorization = `Bearer ${state.token}`;

    const entry = { id: ++state.reqCount, at: new Date(), method, path, reqBody: body, status: 0, ms: 0, resBody: null };
    if (path === "/auth/login" && body) entry.reqBody = { ...body, password: "••••••" };
    const t0 = performance.now();
    let res, data = null;
    try {
      res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store" });
      const text = await res.text();
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      entry.status = res.status;
    } catch (err) {
      entry.resBody = { error: String(err.message || err) };
      entry.ms = Math.round(performance.now() - t0);
      logRequest(entry);
      throw Object.assign(new Error("network"), { status: 0 });
    }
    entry.ms = Math.round(performance.now() - t0);
    entry.resBody = data && data.access_token
      ? { ...data, access_token: data.access_token.slice(0, 16) + "…(hidden)" }
      : data;
    logRequest(entry);

    if (res.status === 401 && path !== "/auth/login") {
      signOut("Your session expired. Sign in again.");
    }
    if (!res.ok) throw Object.assign(new Error((data && data.error) || res.statusText), { status: res.status, data });
    return data;
  }

  /* ---------- auth ---------- */
  function showApp(on) {
    el.app.hidden = !on;
    el.login.hidden = on;
  }

  function signOut(message) {
    state.token = null;
    sessionStorage.removeItem("hs_token");
    clearInterval(state.timer);
    state.timer = null;
    el.loginError.textContent = message || "";
    setLink("idle", "Signed out");
    showApp(false);
    el.loginPass.value = "";
    el.loginUser.focus();
  }

  el.loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    el.loginError.textContent = "";
    el.loginBtn.disabled = true;
    el.loginBtn.textContent = "Signing in…";
    try {
      const data = await api("POST", "/auth/login", { username: el.loginUser.value.trim(), password: el.loginPass.value });
      state.token = data.access_token;
      sessionStorage.setItem("hs_token", state.token);
      sessionStorage.setItem("hs_user", el.loginUser.value.trim());
      start();
    } catch (err) {
      el.loginError.textContent = err.status === 401 ? "Wrong username or password."
        : err.status === 0 ? "The backend is not reachable. Is docker compose running?"
        : `Sign-in failed: ${err.message}`;
    } finally {
      el.loginBtn.disabled = false;
      el.loginBtn.textContent = "Sign in";
    }
  });

  /* ---------- connection status ---------- */
  function setLink(kind, text) {
    el.link.dataset.state = kind;
    el.linkState.textContent = text;
  }

  function updateLink() {
    if (state.failed) return setLink("offline", "Offline");
    if (!state.lastReadingAt) return setLink("idle", "Waiting for data");
    if (Date.now() - state.lastReadingAt > STALE_MS) return setLink("stale", "No new data");
    setLink("live", "Live");
  }

  /* ---------- data loading ---------- */
  async function loadHistory() {
    try {
      const list = await api("GET", `/devices/${encodeURIComponent(DEVICE_ID)}/readings?limit=${HISTORY}`);
      state.readings = Array.isArray(list) ? list : [];
    } catch (err) {
      if (err.status === 401) return;
      state.readings = [];
    }
  }

  async function poll() {
    state.tick++;
    try {
      if (state.tick % 5 === 1) checkHealth();
      const r = await api("GET", `/devices/${encodeURIComponent(DEVICE_ID)}/readings/latest`);
      state.failed = false;
      state.lastOkAt = Date.now();
      addReading(r);
    } catch (err) {
      if (err.status === 401) return;
      if (err.status === 404) { state.failed = false; renderEmpty(); }
      else state.failed = true;
    }
    el.updatedAt.textContent = clock(new Date());
    updateLink();
    checkPendingTimeout();
  }

  async function checkHealth() {
    try {
      const h = await api("GET", "/health");
      el.mqtt.textContent = h.mqttConnected ? "MQTT ok" : "MQTT down";
      el.mqtt.dataset.ok = String(!!h.mqttConnected);
    } catch { el.mqtt.textContent = ""; }
  }

  function addReading(r) {
    if (!r || r.timestamp === undefined) return;
    const last = state.readings[state.readings.length - 1];
    const isNew = !last || last.timestamp !== r.timestamp;
    if (isNew) {
      state.readings.push(r);
      if (state.readings.length > HISTORY) state.readings.shift();
      const dot = el.link.querySelector(".dot");
      dot.classList.remove("blink"); void dot.offsetWidth; dot.classList.add("blink");
    }
    state.lastReadingAt = new Date(r.timestamp).getTime() || Date.now();
    render();
  }

  /* ---------- rendering ---------- */
  function buildRuler() {
    const frag = document.createDocumentFragment();
    for (let t = T_MIN * 2; t <= T_MAX * 2; t++) {   // half-degree ticks
      const i = document.createElement("i");
      if (t % 10 === 0 || t === T_MIN * 2 || t === T_MAX * 2) i.className = "major";
      else if (t % 2 !== 0) i.style.height = "3px";
      frag.appendChild(i);
    }
    el.rulerTicks.appendChild(frag);
  }

  function renderEmpty() {
    if (state.readings.length) return;
    el.chartEmpty.hidden = false;
    el.chart.parentElement.hidden = true;
  }

  function render() {
    const rs = state.readings;
    const r = rs[rs.length - 1];
    if (!r) return renderEmpty();
    el.chartEmpty.hidden = true;
    el.chart.parentElement.hidden = false;

    // temperature
    const t = Number(r.temperature);
    const [ti, td] = t.toFixed(1).split(".");
    el.tempInt.textContent = ti;
    el.tempDec.textContent = "." + td;
    const pct = Math.max(0, Math.min(1, (t - T_MIN) / (T_MAX - T_MIN)));
    el.rulerMarker.style.left = `${pct * 100}%`;

    // trend over the last minute (12 readings)
    const ref = rs[Math.max(0, rs.length - 13)];
    if (ref && ref !== r) {
      const d = t - Number(ref.temperature);
      const secs = Math.round((new Date(r.timestamp) - new Date(ref.timestamp)) / 1000);
      const sign = d > 0.05 ? "+" : d < -0.05 ? "−" : "±";
      const word = d > 0.05 ? "rising" : d < -0.05 ? "falling" : "steady";
      el.tempTrend.innerHTML = `<b>${sign}${Math.abs(d).toFixed(1)} °C</b> in ${secs} s, ${word}`;
    } else {
      el.tempTrend.textContent = "Collecting trend…";
    }

    // humidity
    const h = Number(r.humidity);
    el.humVal.textContent = h.toFixed(1);
    el.humBar.style.width = `${Math.max(0, Math.min(100, h))}%`;

    // motion
    el.motionBox.dataset.motion = String(!!r.motion);
    el.motionVal.textContent = r.motion ? "MOTION DETECTED" : "IDLE";
    const lastMotion = [...rs].reverse().find((x) => x.motion);
    el.motionNote.textContent = r.motion ? `at ${clock(new Date(r.timestamp))}`
      : lastMotion ? `last at ${clock(new Date(lastMotion.timestamp))}` : "none in the last 5 min";

    // heater, as reported by the device
    state.reported = !!r.heaterOn;
    if (state.pending && state.pending.phase === "waiting" && state.reported === state.pending.target) {
      const tgt = state.pending.target;
      state.pending = null;
      setHeaterStatus(`Device confirmed: heater ${tgt ? "on" : "off"} at ${clock(new Date(r.timestamp))}.`, "ok");
    }
    renderHeater();

    renderChart();
  }

  function renderHeater() {
    const shown = state.pending ? state.pending.target : !!state.reported;
    el.heaterSwitch.setAttribute("aria-checked", String(shown));
    el.heaterPanel.dataset.on = String(shown);
    el.heaterPanel.dataset.pending = String(!!state.pending);
    el.heaterSwitch.disabled = !!state.pending && state.pending.phase === "sending";
    el.heaterReported.textContent = state.reported === null ? "--" : state.reported ? "ON" : "OFF";
  }

  function setHeaterStatus(text, tone) {
    el.heaterStatus.textContent = text || "\u00a0";
    if (tone) el.heaterStatus.dataset.tone = tone; else delete el.heaterStatus.dataset.tone;
  }

  /* ---------- heater command ---------- */
  el.heaterSwitch.addEventListener("click", async () => {
    if (state.pending && state.pending.phase === "sending") return;
    const current = state.pending ? state.pending.target : !!state.reported;
    const target = !current;
    const command = target ? "heater_on" : "heater_off";
    state.pending = { target, phase: "sending", since: Date.now() };
    renderHeater();
    setHeaterStatus(`Sending ${command}…`);
    try {
      const res = await api("POST", `/devices/${encodeURIComponent(DEVICE_ID)}/commands`, { command });
      state.pending = { target, phase: "waiting", since: Date.now() };
      el.heaterLastCmd.textContent = `${res.command} ${clock(new Date(res.timestamp))}`;
      el.heaterLastCmd.title = `sent by ${res.sentBy}`;
      setHeaterStatus("Sent over MQTT. Waiting for the device to confirm…");
      if (state.reported === target) {           // already in that state
        state.pending = null;
        setHeaterStatus(`Heater is ${target ? "on" : "off"}.`, "ok");
      }
    } catch (err) {
      state.pending = null;
      if (err.status !== 401) {
        setHeaterStatus(`Command failed (${err.status || "network"}): ${err.message}`, "error");
      }
    }
    renderHeater();
  });

  function checkPendingTimeout() {
    if (state.pending && state.pending.phase === "waiting" && Date.now() - state.pending.since > CONFIRM_TIMEOUT_MS) {
      state.pending = null;
      setHeaterStatus("The device has not confirmed yet. Check that the device container is running.", "error");
      renderHeater();
    }
  }

  /* ---------- chart ---------- */
  const heaterBands = {
    id: "heaterBands",
    beforeDatasetsDraw(chart) {
      const { ctx, chartArea: a, scales: { x } } = chart;
      const rs = chart.$readings || [];
      if (!rs.length) return;
      const step = rs.length > 1 ? x.getPixelForValue(1) - x.getPixelForValue(0) : a.width;
      ctx.save();
      for (let i = 0; i < rs.length; i++) {
        if (!rs[i].heaterOn) continue;
        const cx = x.getPixelForValue(i);
        const left = Math.max(a.left, cx - step / 2), right = Math.min(a.right, cx + step / 2);
        ctx.fillStyle = "rgba(255,79,0,0.09)";
        ctx.fillRect(left, a.top, right - left, a.bottom - a.top);
        ctx.fillStyle = "#FF4F00";
        ctx.fillRect(left, a.bottom - 2, right - left, 2);
      }
      ctx.restore();
    },
  };

  const crosshair = {
    id: "crosshair",
    afterDatasetsDraw(chart) {
      const act = chart.tooltip && chart.tooltip.getActiveElements();
      if (!act || !act.length) return;
      const { ctx, chartArea: a } = chart;
      const x = act[0].element.x;
      ctx.save();
      ctx.strokeStyle = "#141413";
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(Math.round(x) + .5, a.top); ctx.lineTo(Math.round(x) + .5, a.bottom); ctx.stroke();
      ctx.restore();
    },
  };

  function initChart() {
    if (state.chart || !window.Chart) return;
    const mono = "'JetBrains Mono', monospace";
    Chart.defaults.font.family = mono;
    Chart.defaults.font.size = 11;
    Chart.defaults.color = "#6E6C65";
    state.chart = new Chart(el.chart, {
      type: "line",
      data: {
        labels: [],
        datasets: [
          { label: "Temperature", data: [], yAxisID: "t", borderColor: "#141413", borderWidth: 2,
            pointRadius: 0, pointHoverRadius: 4, pointHoverBackgroundColor: "#141413", pointHoverBorderColor: "#fff", pointHoverBorderWidth: 2,
            tension: 0.3, cubicInterpolationMode: "monotone" },
          { label: "Humidity", data: [], yAxisID: "h", borderColor: "#6E6C65", borderWidth: 1.25, borderDash: [4, 4],
            pointRadius: 0, pointHoverRadius: 3.5, pointHoverBackgroundColor: "#6E6C65", pointHoverBorderColor: "#fff", pointHoverBorderWidth: 2,
            tension: 0.3, cubicInterpolationMode: "monotone" },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 300 },
        interaction: { mode: "index", intersect: false },
        layout: { padding: { top: 6 } },
        scales: {
          x: { grid: { display: false }, border: { color: "#141413" },
               ticks: { maxTicksLimit: 7, maxRotation: 0, autoSkipPadding: 24 } },
          t: { position: "left", grid: { color: "#EFEDE7", drawTicks: false }, border: { display: false },
               ticks: { padding: 8, maxTicksLimit: 5, callback: (v) => `${Number(v).toFixed(1)}°` } },
          h: { position: "right", grid: { display: false }, border: { display: false },
               ticks: { padding: 8, maxTicksLimit: 5, callback: (v) => `${Math.round(v)}%` }, suggestedMin: 30, suggestedMax: 65 },
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: "#141413", titleColor: "#FAF9F6", bodyColor: "#E9E7E0", footerColor: "#FF8A4C",
            titleFont: { family: mono, weight: "500", size: 11 }, bodyFont: { family: mono, size: 11 }, footerFont: { family: mono, size: 11, weight: "400" },
            cornerRadius: 2, padding: 10, displayColors: false, caretSize: 0, caretPadding: 12,
            callbacks: {
              title: (items) => {
                const r = state.chart.$readings[items[0].dataIndex];
                return r ? new Date(r.timestamp).toLocaleTimeString([], { hour12: false }) : "";
              },
              label: (item) => item.datasetIndex === 0
                ? `TEMP  ${item.parsed.y.toFixed(1)} °C`
                : `HUM   ${item.parsed.y.toFixed(1)} %`,
              footer: (items) => {
                const r = state.chart.$readings[items[0].dataIndex];
                return r ? `HEAT  ${r.heaterOn ? "ON" : "off"}${r.motion ? "   MOTION" : ""}` : "";
              },
            },
          },
        },
      },
      plugins: [heaterBands, crosshair],
    });
  }

  function renderChart() {
    initChart();
    if (!state.chart) return;
    const rs = state.readings;
    state.chart.$readings = rs.slice();
    state.chart.data.labels = rs.map((r) => {
      const d = new Date(r.timestamp);
      return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    });
    state.chart.data.datasets[0].data = rs.map((r) => r.temperature);
    // keep at least a 2 °C window so the axis never shows repeated labels
    const temps = rs.map((r) => Number(r.temperature));
    const tScale = state.chart.options.scales.t;
    tScale.suggestedMin = Math.min(...temps) - 1;
    tScale.suggestedMax = Math.max(...temps) + 1;
    state.chart.data.datasets[1].data = rs.map((r) => r.humidity);
    state.chart.update("none");   // no animation: new points must not fly in from the axis
    if (rs.length > 1) {
      const span = Math.round((new Date(rs[rs.length - 1].timestamp) - new Date(rs[0].timestamp)) / 1000);
      el.chartRange.textContent = `last ${rs.length} readings, ${Math.floor(span / 60)}m ${pad(span % 60)}s`;
    }
  }

  /* ---------- inspector ---------- */
  function escapeHtml(s) { return s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c])); }

  function highlight(obj) {
    if (obj === null || obj === undefined) return '<span class="j-null">(empty body)</span>';
    if (typeof obj === "string") return escapeHtml(obj);
    const json = escapeHtml(JSON.stringify(obj, null, 2));
    return json.replace(/("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false)\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, (m, str, colon, bool) => {
      if (str) return colon ? `<span class="j-key">${str}</span>${colon}` : `<span class="j-str">${str}</span>`;
      if (bool) return `<span class="j-bool">${m}</span>`;
      if (m === "null") return `<span class="j-null">${m}</span>`;
      return `<span class="j-num">${m}</span>`;
    });
  }

  const statusLine = (e) => `${e.status || "ERR"} ${STATUS_TEXT[e.status] || ""}`.trim();

  function logRequest(e) {
    state.log.unshift(e);
    if (state.log.length > 40) state.log.pop();
    el.inspLast.textContent = `${e.method} ${e.path}   ${statusLine(e)}   ${e.ms} ms`;
    el.inspCount.textContent = `${e.id} req`;

    const row = document.createElement("button");
    row.type = "button";
    row.className = "req";
    row.setAttribute("role", "option");
    row.dataset.id = e.id;
    row.innerHTML =
      `<span class="req__time">${clock(e.at)}</span>` +
      `<span class="req__method" data-m="${e.method}">${e.method}</span>` +
      `<span class="req__path"></span>` +
      `<span class="status" data-c="${String(e.status)[0]}">${e.status || "ERR"}</span>` +
      `<span class="req__ms">${e.ms}ms</span>`;
    row.querySelector(".req__path").textContent = e.path;
    row.addEventListener("click", () => { state.follow = false; select(e.id); syncFollow(); });
    el.inspList.prepend(row);
    while (el.inspList.children.length > 40) el.inspList.lastChild.remove();

    if (state.follow) select(e.id);
  }

  function select(id) {
    const e = state.log.find((x) => x.id === id);
    if (!e) return;
    state.selected = id;
    for (const r of el.inspList.children) r.setAttribute("aria-selected", String(Number(r.dataset.id) === id));
    el.detailLine.textContent = `${e.method} ${e.path}   ${statusLine(e)}   ${e.ms} ms`;
    let html = "";
    if (e.reqBody !== undefined) {
      html += `<span class="j-head">// request body</span>\n${highlight(e.reqBody)}\n\n`;
    }
    html += `<span class="j-head">// response ${statusLine(e)}</span>\n${highlight(e.resBody)}`;
    el.detailBody.innerHTML = html;
  }

  function syncFollow() {
    el.followBtn.setAttribute("aria-pressed", String(state.follow));
    el.followBtn.textContent = state.follow ? "Following live" : "Follow live";
  }

  el.followBtn.addEventListener("click", () => {
    state.follow = true;
    syncFollow();
    if (state.log[0]) select(state.log[0].id);
  });

  el.inspToggle.addEventListener("click", () => {
    const open = el.insp.dataset.open !== "true";
    el.insp.dataset.open = String(open);
    el.inspToggle.setAttribute("aria-expanded", String(open));
  });

  /* ---------- refresh ---------- */
  el.refreshBtn.addEventListener("click", async () => {
    el.refreshBtn.classList.remove("spin"); void el.refreshBtn.offsetWidth; el.refreshBtn.classList.add("spin");
    if (!state.token) return;
    await loadHistory();
    render();
    poll();
  });

  /* ---------- start ---------- */
  async function start() {
    showApp(true);
    setLink("idle", "Loading");
    checkHealth();
    await loadHistory();
    if (!state.token) return;
    render();
    await poll();
    clearInterval(state.timer);
    state.timer = setInterval(poll, POLL_MS);
  }

  buildRuler();
  el.loginUser.value = sessionStorage.getItem("hs_user") || "";
  if (state.token) start();
  else { showApp(false); setLink("idle", "Signed out"); }
})();
