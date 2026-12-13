"use strict";

// Brochure-accurate 3D SVG block geometries (matching woodgrove_siteplan.png)
const MAP_BLOCK_GEOMETRY = {
  "446A": {
    labelPos: { x: 242, y: 170 },
    polygons: [
      {
        top: "174,210 295,168 310,192 189,234",
        front: "189,234 310,192 310,224 189,266",
        side: "174,210 189,234 189,266 174,242"
      }
    ]
  },
  "446B": {
    labelPos: { x: 352, y: 300 },
    polygons: [
      {
        top: "272,272 390,232 405,256 287,296",
        front: "287,296 405,256 405,288 287,328",
        side: "272,272 287,296 287,328 272,304"
      }
    ]
  },
  "447A": {
    labelPos: { x: 545, y: 130 },
    polygons: [
      {
        top: "438,162 560,120 576,144 454,186",
        front: "454,186 576,144 576,184 454,226",
        side: "438,162 454,186 454,226 438,202"
      }
    ]
  },
  "447B": {
    labelPos: { x: 642, y: 274 },
    polygons: [
      {
        top: "496,246 616,204 630,226 510,268",
        front: "510,268 630,226 630,260 510,302",
        side: "496,246 510,268 510,302 496,280"
      },
      {
        top: "616,204 642,196 672,262 646,270",
        front: "646,270 672,262 672,290 646,298",
        side: "616,204 646,270 646,298 616,232"
      }
    ]
  }
};

const appState = {
  screen: "loading", // "picker" | "tracker"
  projectsData: null,
  tracker: null, // payload from /api/state
  selectedPickerProject: "woodgrove_acres",
  selectedPickerFlatType: "5-Room",
  activeTab: "overview", // "overview" | "pace" | "alerts"
  viewMode: "map", // "map" | "grid"
  blockViewMode: "3d", // "3d" | "table"
  selectedBlock: null,
  selectedFloorNum: null,
  selectedStack: null,
  blockFilter: "ALL",
  availOnly: false,
  shortlistOnly: false,
  showEip: false,
  syncing: false,
  newRuleBlock: "447A",
  newRuleFloor: "HIGH",
  lastSeenEventId: 0,
  noteTimers: {},
  useDemoAdapter: false
};

// =========================================================================
// API & NOTIFICATION HELPERS
// =========================================================================
async function api(path, options = {}) {
  if (appState.useDemoAdapter || window.location.protocol === "file:") {
    appState.useDemoAdapter = true;
    return window.DemoAdapter.handle(path, options);
  }
  const relPath = String(path || "").replace(/^\/+/, "");
  try {
    const res = await fetch(relPath, {
      headers: { "Content-Type": "application/json" },
      ...options
    });
    const contentType = res.headers.get("content-type") || "";
    if ((res.status === 404 || res.status === 405 || !contentType.includes("application/json")) && window.DemoAdapter) {
      appState.useDemoAdapter = true;
      return window.DemoAdapter.handle(path, options);
    }
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  } catch (err) {
    if (window.DemoAdapter && (err instanceof TypeError || err instanceof SyntaxError)) {
      appState.useDemoAdapter = true;
      return window.DemoAdapter.handle(path, options);
    }
    throw err;
  }
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatPrice(num) {
  return "$" + Number(num || 0).toLocaleString("en-SG");
}

function formatPriceShort(num) {
  return "$" + Math.round(Number(num || 0) / 1000) + "k";
}

function formatLocalTime(isoStr) {
  if (!isoStr) return "Not synced yet";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr;
  return d.toLocaleString("en-SG", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit"
  });
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme === "dark" ? "dark" : "light");
}

function showToast(title, body, tone = "primary") {
  const container = document.getElementById("toast-container");
  const toast = document.createElement("div");
  const iconBg = tone === "error"
    ? "background: var(--error); color: #fff;"
    : tone === "success"
      ? "background: var(--success); color: #fff;"
      : "background: var(--primary); color: var(--primary-fg);";

  toast.className = "toast";
  toast.innerHTML = `
    <div style="width:32px;height:32px;border-radius:8px;${iconBg};display:flex;align-items:center;justify-content:center;flex-shrink:0;font-weight:700;">🔔</div>
    <div style="min-width:0;flex:1;">
      <div class="row-between" style="gap:6px;">
        <span style="font-size:12px;font-weight:700;text-transform:uppercase;color:var(--muted);">Alert</span>
        <button type="button" class="btn-sm" style="border:none;background:transparent;color:var(--muted);" onclick="this.closest('.toast').remove()" aria-label="Dismiss">✕</button>
      </div>
      <p style="margin:2px 0 0;font-size:14px;font-weight:700;line-height:1.3;">${escapeHtml(title)}</p>
      <p style="margin:4px 0 0;font-size:12px;color:var(--muted);line-height:1.45;">${escapeHtml(body)}</p>
    </div>
  `;
  container.prepend(toast);
  setTimeout(() => {
    if (toast.parentNode) toast.remove();
  }, 7000);
}

function fireBrowserAlert(alertPayload) {
  showToast(alertPayload.title, alertPayload.body, alertPayload.tone || "warning");

  const pushEnabled = appState.tracker?.settings?.browser_push_enabled !== false;
  if (!pushEnabled) return;
  if ("Notification" in window && Notification.permission === "granted") {
    try {
      new Notification(alertPayload.title, {
        body: alertPayload.body,
        tag: alertPayload.unit_id || "hdb-tracker-alert"
      });
    } catch (_err) {
      // Fallback toast already displayed
    }
  }
}

async function requestBrowserNotifications() {
  if (!("Notification" in window)) {
    showToast("Not Supported", "This browser does not support Web Push Notifications; in-app alerts will still show.", "warning");
    return;
  }
  const perm = await Notification.requestPermission();
  render();
  if (perm === "granted") {
    await api("/api/settings", { method: "POST", body: JSON.stringify({ browser_push_enabled: true }) });
    await refreshTrackerState();
    fireBrowserAlert({
      title: "Browser Alerts Enabled",
      body: "You will receive desktop notifications whenever your alert rules trigger.",
      tone: "success"
    });
  }
}

function setHoverBlock(blk) {
  document.querySelectorAll("[data-map-block]").forEach(el => {
    el.classList.toggle("is-hovered", blk !== null && el.getAttribute("data-map-block") === blk);
  });
  document.querySelectorAll("[data-card-block]").forEach(el => {
    el.classList.toggle("is-hovered", blk !== null && el.getAttribute("data-card-block") === blk);
  });
}

// =========================================================================
// DATA LOADING & ACTIONS
// =========================================================================
async function initApp() {
  try {
    const projectsRes = await api("/api/projects");
    appState.projectsData = projectsRes;
    const settings = projectsRes.settings;
    applyTheme(settings.theme);

    appState.selectedPickerProject = settings.active_project || "woodgrove_acres";
    appState.selectedPickerFlatType = settings.active_flat_type || "5-Room";

    if (settings.onboarding_completed) {
      await loadTracker(settings.active_project, settings.active_flat_type);
      appState.screen = "tracker";
    } else {
      appState.screen = "picker";
    }
    render();
    startBackgroundPoll();
  } catch (err) {
    document.getElementById("app").innerHTML = `
      <div class="loading-box">
        <p class="loading-title">Could not connect to backend</p>
        <p class="loading-sub">${escapeHtml(err.message)}</p>
      </div>
    `;
  }
}

async function loadTracker(projectId, flatType) {
  const data = await api(`/api/state?project=${encodeURIComponent(projectId)}&flat_type=${encodeURIComponent(flatType)}`);
  appState.tracker = data;
  applyTheme(data.settings.theme);
  if (data.events && data.events.length > 0) {
    appState.lastSeenEventId = Math.max(appState.lastSeenEventId, ...data.events.map(e => e.id));
  }
}

async function refreshTrackerState() {
  if (!appState.tracker) return;
  const prevTopEventId = appState.lastSeenEventId;
  const pid = appState.tracker.project.id;
  const ft = appState.tracker.flat_type.id;
  await loadTracker(pid, ft);

  // If background AutoSyncWorker detected new matching events, surface browser alert
  const newEvents = (appState.tracker.events || []).filter(
    e => e.id > prevTopEventId && !e.is_simulated && (e.matched_rules || []).length > 0
  );
  if (prevTopEventId > 0 && newEvents.length > 0) {
    for (const ev of newEvents.slice(0, 3)) {
      fireBrowserAlert({
        title: `${ev.is_shortlist ? "Shortlisted Unit Taken" : "Unit Taken"}: ${ev.unit_id}`,
        body: `Detected at ${formatLocalTime(ev.detected_at)} from ${ev.source}.`,
        tone: ev.is_shortlist ? "error" : "warning",
        unit_id: ev.unit_id
      });
    }
  }
  render();
}

function startBackgroundPoll() {
  setInterval(async () => {
    if (appState.screen === "tracker" && appState.tracker && !appState.syncing) {
      try {
        await refreshTrackerState();
      } catch (_err) {
        // Ignore transient poll errors
      }
    }
  }, 60000);
}

async function openTrackerFromPicker() {
  const pid = appState.selectedPickerProject;
  const ft = appState.selectedPickerFlatType;
  await api("/api/settings", {
    method: "POST",
    body: JSON.stringify({
      active_project: pid,
      active_flat_type: ft,
      onboarding_completed: true
    })
  });
  await loadTracker(pid, ft);
  appState.screen = "tracker";
  appState.viewMode = "map";
  appState.blockViewMode = "3d";
  appState.selectedBlock = null;
  appState.selectedFloorNum = null;
  appState.selectedStack = null;
  appState.availOnly = false;
  appState.shortlistOnly = false;
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function openPickerScreen() {
  appState.projectsData = await api("/api/projects");
  const s = appState.projectsData.settings;
  appState.selectedPickerProject = s.active_project;
  appState.selectedPickerFlatType = s.active_flat_type;
  appState.screen = "picker";
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function toggleTheme() {
  const cur = appState.tracker?.settings?.theme || appState.projectsData?.settings?.theme || "light";
  const next = cur === "dark" ? "light" : "dark";
  applyTheme(next);
  await api("/api/settings", { method: "POST", body: JSON.stringify({ theme: next }) });
  if (appState.tracker) appState.tracker.settings.theme = next;
  if (appState.projectsData) appState.projectsData.settings.theme = next;
  render();
}

async function syncNow() {
  if (appState.syncing || !appState.tracker) return;
  appState.syncing = true;
  render();
  try {
    const pid = appState.tracker.project.id;
    const ft = appState.tracker.flat_type.id;
    const res = await api("/api/sync", {
      method: "POST",
      body: JSON.stringify({ project_id: pid, flat_type: ft })
    });
    appState.tracker = res.state;
    const sr = res.sync_result;
    if (!sr.ok) {
      showToast("Sync Failed", sr.error || "Could not reach Google Sheet.", "error");
    } else if (sr.static_demo) {
      showToast(
        "Static Demo Snapshot",
        "Showing bundled Woodgrove Acres snapshot. Run 'python app.py' locally for live Google Sheets sync.",
        "primary"
      );
    } else if (sr.triggered_alerts && sr.triggered_alerts.length > 0) {
      sr.triggered_alerts.forEach(a => fireBrowserAlert(a));
    } else if (sr.newly_taken && sr.newly_taken.length > 0) {
      showToast(
        `Synced ${ft}`,
        `${sr.newly_taken.length} unit(s) newly marked taken (no alert rules matched).`,
        "warning"
      );
    } else {
      showToast(`Synced ${ft}`, "Latest crowdsourced sheet checked — no new changes.", "success");
    }
  } catch (err) {
    showToast("Sync Error", err.message, "error");
  } finally {
    appState.syncing = false;
    render();
  }
}

async function toggleUnitShortlist(unitId) {
  const pid = appState.tracker.project.id;
  const ft = appState.tracker.flat_type.id;
  const res = await api("/api/shortlist/toggle", {
    method: "POST",
    body: JSON.stringify({ project_id: pid, flat_type: ft, unit_id: unitId })
  });
  appState.tracker.shortlist = res.shortlist;
  render();
}

async function moveShortlist(unitId, direction) {
  const pid = appState.tracker.project.id;
  const ft = appState.tracker.flat_type.id;
  const res = await api("/api/shortlist/reorder", {
    method: "POST",
    body: JSON.stringify({ project_id: pid, flat_type: ft, unit_id: unitId, direction })
  });
  appState.tracker.shortlist = res.shortlist;
  render();
}

function handleNoteInput(unitId, value) {
  const item = (appState.tracker.shortlist || []).find(s => s.unit_id === unitId);
  if (item) item.note = value;

  if (appState.noteTimers[unitId]) clearTimeout(appState.noteTimers[unitId]);
  appState.noteTimers[unitId] = setTimeout(async () => {
    const pid = appState.tracker.project.id;
    const ft = appState.tracker.flat_type.id;
    await api("/api/shortlist/note", {
      method: "POST",
      body: JSON.stringify({ project_id: pid, flat_type: ft, unit_id: unitId, note: value })
    });
  }, 300);
}

async function simulateTopPickTaken() {
  const pid = appState.tracker.project.id;
  const ft = appState.tracker.flat_type.id;
  const res = await api("/api/simulate/take-top", {
    method: "POST",
    body: JSON.stringify({ project_id: pid, flat_type: ft })
  });
  appState.tracker = res.state;
  render();
  if (!res.simulation.ok) {
    showToast("Simulation", res.simulation.message, "warning");
  } else {
    (res.simulation.triggered_alerts || []).forEach(a => fireBrowserAlert(a));
  }
}

async function resetSimulation() {
  const pid = appState.tracker.project.id;
  const ft = appState.tracker.flat_type.id;
  const res = await api("/api/simulate/reset", {
    method: "POST",
    body: JSON.stringify({ project_id: pid, flat_type: ft })
  });
  appState.tracker = res.state;
  render();
  showToast("Simulation Reset", "Restored real crowdsourced sheet availability.", "success");
}

async function updateAutoSync(minutesStr) {
  await api("/api/settings", {
    method: "POST",
    body: JSON.stringify({ auto_sync_minutes: minutesStr })
  });
  appState.tracker.settings.auto_sync_minutes = minutesStr;
  render();
}

async function toggleBrowserPushSetting() {
  const next = !appState.tracker.settings.browser_push_enabled;
  await api("/api/settings", {
    method: "POST",
    body: JSON.stringify({ browser_push_enabled: next })
  });
  appState.tracker.settings.browser_push_enabled = next;
  render();
}

async function toggleRule(ruleId) {
  const pid = appState.tracker.project.id;
  const ft = appState.tracker.flat_type.id;
  const res = await api("/api/rules/toggle", {
    method: "POST",
    body: JSON.stringify({ project_id: pid, flat_type: ft, rule_id: ruleId })
  });
  appState.tracker.rules = res.rules;
  render();
}

async function addCustomRule() {
  const pid = appState.tracker.project.id;
  const ft = appState.tracker.flat_type.id;
  const res = await api("/api/rules", {
    method: "POST",
    body: JSON.stringify({
      project_id: pid,
      flat_type: ft,
      block_filter: appState.newRuleBlock,
      floor_band: appState.newRuleFloor
    })
  });
  appState.tracker.rules = res.rules;
  render();
}

async function deleteCustomRule(ruleId) {
  await api(`/api/rules/${encodeURIComponent(ruleId)}`, { method: "DELETE" });
  await refreshTrackerState();
}

function sendTestAlert() {
  const best = getBestAvailablePick();
  const sample = best ? `Blk ${best.unit.block} ${best.unit.floor}-${best.unit.stack}` : "Blk 447A #17-709";
  fireBrowserAlert({
    title: `Test Alert · ${appState.tracker.project.name} (${appState.tracker.flat_type.id})`,
    body: `This is how your alert looks when ${sample} is marked taken.`,
    tone: "error",
    unit_id: "test-alert"
  });
}

let sitePlanZoom = 1.0;
let sitePlanCleanup = null;

function setSitePlanZoom(nextZoom, anchorXRatio = 0.5, anchorYRatio = 0.5) {
  const clamped = Math.min(4.0, Math.max(1.0, Math.round(nextZoom * 100) / 100));
  const vp = document.getElementById("siteplan-viewport");
  const img = document.getElementById("siteplan-img");
  const lbl = document.getElementById("siteplan-zoom-label");
  if (!vp || !img) {
    sitePlanZoom = clamped;
    return;
  }

  const prevScrollW = vp.scrollWidth || vp.clientWidth;
  const prevScrollH = vp.scrollHeight || vp.clientHeight;
  const focusX = (vp.scrollLeft + vp.clientWidth * anchorXRatio) / Math.max(1, prevScrollW);
  const focusY = (vp.scrollTop + vp.clientHeight * anchorYRatio) / Math.max(1, prevScrollH);

  sitePlanZoom = clamped;
  img.style.width = `${Math.round(sitePlanZoom * 100)}%`;
  vp.classList.toggle("is-zoomed", sitePlanZoom > 1.0);
  if (lbl) lbl.textContent = `${Math.round(sitePlanZoom * 100)}%`;

  const btnOut = document.getElementById("siteplan-zoom-out");
  const btnIn = document.getElementById("siteplan-zoom-in");
  if (btnOut) btnOut.disabled = sitePlanZoom <= 1.0;
  if (btnIn) btnIn.disabled = sitePlanZoom >= 4.0;

  if (sitePlanZoom <= 1.0) {
    vp.scrollLeft = 0;
    vp.scrollTop = 0;
  } else {
    vp.scrollLeft = Math.max(0, vp.scrollWidth * focusX - vp.clientWidth * anchorXRatio);
    vp.scrollTop = Math.max(0, vp.scrollHeight * focusY - vp.clientHeight * anchorYRatio);
  }
}

function openSitePlanModal() {
  closeModal();
  sitePlanZoom = 1.0;
  const rawAsset = appState.tracker?.project?.site_plan_asset || "assets/woodgrove_siteplan.png";
  const asset = rawAsset.replace(/^\/+/, "");
  const brochure = appState.tracker?.project?.brochure_url || "#";
  document.getElementById("modal-root").innerHTML = `
    <div class="modal-backdrop" onclick="if(event.target===this) closeModal()">
      <div class="modal-panel modal-panel-wide" role="dialog" aria-modal="true" aria-label="Official Brochure Site Plan">
        <div class="row-between" style="padding:12px 18px;border-bottom:1px solid var(--card-border);">
          <div>
            <h3 style="margin:0;font-size:16px;font-weight:700;">Official Woodgrove Acres Brochure Site Plan</h3>
            <p class="sub-text" style="margin:2px 0 0;">Scroll wheel or + / − to zoom · Drag or double-click to inspect stacks &amp; landmarks · Esc to close</p>
          </div>
          <div class="row-gap">
            <div class="row-gap" style="gap:4px;padding:2px 6px;border-radius:10px;border:1px solid var(--border);background:var(--surface);">
              <button type="button" id="siteplan-zoom-out" class="btn btn-icon" style="width:28px;height:28px;" disabled onclick="setSitePlanZoom(sitePlanZoom - 0.25)" title="Zoom out" aria-label="Zoom out">−</button>
              <span id="siteplan-zoom-label" style="min-width:46px;text-align:center;font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;">100%</span>
              <button type="button" id="siteplan-zoom-in" class="btn btn-icon" style="width:28px;height:28px;" onclick="setSitePlanZoom(sitePlanZoom + 0.25)" title="Zoom in" aria-label="Zoom in">+</button>
              <button type="button" class="btn btn-sm" onclick="setSitePlanZoom(1.0)">Reset (Fit)</button>
            </div>
            <a class="btn btn-sm" href="${escapeHtml(brochure)}" target="_blank" rel="noopener noreferrer">Open Full PDF ↗</a>
            <button type="button" class="btn btn-sm" onclick="closeModal()">Close ✕</button>
          </div>
        </div>
        <div id="siteplan-viewport" class="siteplan-viewport">
          <img id="siteplan-img" class="siteplan-img" src="${escapeHtml(asset)}" alt="Official Woodgrove Acres Site Plan" draggable="false" />
        </div>
      </div>
    </div>
  `;

  const vp = document.getElementById("siteplan-viewport");
  const img = document.getElementById("siteplan-img");
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let startScrollLeft = 0;
  let startScrollTop = 0;

  const onWheel = e => {
    e.preventDefault();
    const rect = vp.getBoundingClientRect();
    const rx = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const ry = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
    const delta = e.deltaY < 0 ? 0.25 : -0.25;
    setSitePlanZoom(sitePlanZoom + delta, rx, ry);
  };

  const onDblClick = e => {
    const rect = vp.getBoundingClientRect();
    const rx = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const ry = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
    setSitePlanZoom(sitePlanZoom > 1.0 ? 1.0 : 2.0, rx, ry);
  };

  const onMouseDown = e => {
    if (sitePlanZoom <= 1.0 || e.button !== 0) return;
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    startScrollLeft = vp.scrollLeft;
    startScrollTop = vp.scrollTop;
    vp.classList.add("is-dragging");
  };

  const onMouseMove = e => {
    if (!dragging) return;
    vp.scrollLeft = startScrollLeft - (e.clientX - startX);
    vp.scrollTop = startScrollTop - (e.clientY - startY);
  };

  const onMouseUp = () => {
    if (!dragging) return;
    dragging = false;
    vp.classList.remove("is-dragging");
  };

  const onKeyDown = e => {
    if (e.key === "Escape") closeModal();
    else if (e.key === "+" || e.key === "=") setSitePlanZoom(sitePlanZoom + 0.25);
    else if (e.key === "-") setSitePlanZoom(sitePlanZoom - 0.25);
  };

  vp.addEventListener("wheel", onWheel, { passive: false });
  img.addEventListener("dblclick", onDblClick);
  vp.addEventListener("mousedown", onMouseDown);
  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("mouseup", onMouseUp);
  window.addEventListener("keydown", onKeyDown);

  sitePlanCleanup = () => {
    vp.removeEventListener("wheel", onWheel);
    img.removeEventListener("dblclick", onDblClick);
    vp.removeEventListener("mousedown", onMouseDown);
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
    window.removeEventListener("keydown", onKeyDown);
  };
}

function closeModal() {
  if (sitePlanCleanup) {
    sitePlanCleanup();
    sitePlanCleanup = null;
  }
  document.getElementById("modal-root").innerHTML = "";
}

// =========================================================================
// DERIVED METRICS
// =========================================================================
function getUnitMap() {
  const map = {};
  for (const u of appState.tracker?.units || []) {
    map[u.unit_id] = u;
  }
  return map;
}

function getShortlistRankMap() {
  const map = {};
  (appState.tracker?.shortlist || []).forEach((item, idx) => {
    map[item.unit_id] = idx + 1;
  });
  return map;
}

function getBestAvailablePick() {
  const unitMap = getUnitMap();
  const list = appState.tracker?.shortlist || [];
  for (let i = 0; i < list.length; i++) {
    const u = unitMap[list[i].unit_id];
    if (u && !u.taken) {
      return { rank: i + 1, unit: u, note: list[i].note };
    }
  }
  return null;
}

function getBlockStats(blk) {
  const units = (appState.tracker?.units || []).filter(u => u.block === blk);
  const taken = units.filter(u => u.taken).length;
  const avail = units.length - taken;
  const unitMap = getUnitMap();
  const saved = (appState.tracker?.shortlist || []).filter(s => unitMap[s.unit_id]?.block === blk);
  return { total: units.length, avail, taken, shortlistCount: saved.length };
}

// =========================================================================
// RENDERERS
// =========================================================================
function renderPickerScreen() {
  const proj = (appState.projectsData?.projects || [])[0];
  if (!proj) return "";
  const theme = appState.projectsData?.settings?.theme || "light";

  return `
    <div class="picker-wrap stack-md">
      <div class="row-between">
        <span class="pill soft-primary">Woodgrove Acres · Local Tracker</span>
        <button type="button" class="btn btn-sm" onclick="toggleTheme()">
          ${theme === "dark" ? "☀️ Light Mode" : "🌙 Dark Mode"}
        </button>
      </div>

      <div class="card card-pad-lg stack-lg">
        <div>
          <p class="eyebrow">HDB BTO Flat Tracker</p>
          <h1 class="h1-lg">Which HDB BTO flat are you tracking?</h1>
          <p class="body-muted" style="margin-top:8px;">
            Pick your project and flat type to explore blocks on the precinct map, save your ranked shortlist, and get alerted if your preferred units are taken.
          </p>
        </div>

        <div class="stack-sm">
          <label style="font-size:14px;font-weight:700;">1. BTO Project</label>
          <div class="card soft-primary" style="padding:16px;">
            <div class="row-between">
              <div>
                <div class="row-gap">
                  <span style="font-size:17px;font-weight:800;">${escapeHtml(proj.name)}</span>
                  <span class="pill">${escapeHtml(proj.town)} · ${escapeHtml(proj.launch)}</span>
                </div>
                <p class="sub-text">${escapeHtml(proj.classification)} Flat · Blocks 446A, 446B, 447A, 447B · ${escapeHtml(proj.est_wait)}</p>
              </div>
              <span class="pill">More projects later</span>
            </div>
          </div>
        </div>

        <div class="stack-sm">
          <label style="font-size:14px;font-weight:700;">2. Select Your Flat Type</label>
          <div class="picker-grid">
            ${proj.flat_types.map(ft => {
              const selected = appState.selectedPickerFlatType === ft.id;
              if (!ft.enabled) {
                return `
                  <div class="flat-card disabled">
                    <div class="row-between">
                      <span style="font-size:16px;font-weight:700;">${escapeHtml(ft.label)}</span>
                      <span class="pill">Coming soon</span>
                    </div>
                    <p class="sub-text" style="margin-top:6px;">${ft.total_units} total units (brochure baseline)</p>
                    <p class="sub-text" style="margin-top:8px;">${escapeHtml(ft.note || "No crowdsourced sheet linked yet")}</p>
                  </div>
                `;
              }
              return `
                <button type="button" class="flat-card ${selected ? "selected" : ""}" onclick="appState.selectedPickerFlatType='${escapeHtml(ft.id)}';render();">
                  <div class="row-between">
                    <span style="font-size:16px;font-weight:800;">${escapeHtml(ft.label)}</span>
                    ${selected
                      ? `<span class="pill pill-primary">Selected</span>`
                      : `<span class="pill">${ft.shortlist_count} shortlisted</span>`}
                  </div>
                  <p style="margin:8px 0 0;font-size:14px;font-weight:600;">
                    ${ft.total_units ? `${ft.available_units} of ${ft.total_units} available · ${ft.taken_units} taken` : "Ready to sync live sheet"}
                  </p>
                  <p class="sub-text">${ft.sheet_updated_at ? `Updated ${escapeHtml(ft.sheet_updated_at)}` : "Click Open Tracker to fetch live sheet"}</p>
                </button>
              `;
            }).join("")}
          </div>
        </div>

        <div class="row-between divider-top">
          <p class="sub-text" style="max-width:440px;margin:0;line-height:1.5;">
            <strong style="color:var(--fg);">Note:</strong> Availability comes from community-maintained Google Sheets (crowdsourced, not officially verified by HDB). Always verify on the HDB Flat Portal before booking.
          </p>
          <button type="button" class="btn btn-primary btn-lg" onclick="openTrackerFromPicker()">
            Open ${escapeHtml(appState.selectedPickerFlatType)} Tracker →
          </button>
        </div>
      </div>
    </div>
  `;
}

function render3dBlockSvg({ blockId, polygons, labelPos, storeysLabel, clickable = true, subtitle = "" }) {
  const fillTop = clickable ? "color-mix(in srgb, var(--primary) 16%, var(--card))" : "color-mix(in srgb, var(--muted) 12%, var(--card))";
  const fillFront = clickable ? "color-mix(in srgb, var(--primary) 26%, var(--card))" : "color-mix(in srgb, var(--muted) 18%, var(--card))";
  const fillSide = clickable ? "color-mix(in srgb, var(--primary) 42%, var(--card))" : "color-mix(in srgb, var(--muted) 28%, var(--card))";

  const shapes = polygons.map(p => `
    <polygon points="${p.front}" fill="${fillFront}" stroke="var(--border)" stroke-width="1.2" stroke-linejoin="round" />
    <polygon points="${p.side}" fill="${fillSide}" stroke="var(--border)" stroke-width="1.2" stroke-linejoin="round" />
    <polygon class="blk-roof" points="${p.top}" fill="${fillTop}" stroke="${clickable ? "var(--fg)" : "var(--border)"}" stroke-width="${clickable ? "1.6" : "1.2"}" stroke-linejoin="round" />
  `).join("");

  if (!clickable) {
    return `
      <g opacity="0.88">
        ${shapes}
        <g transform="translate(${labelPos.x}, ${labelPos.y})">
          <rect x="-78" y="-18" width="156" height="36" rx="8" fill="var(--bg)" stroke="var(--border)" stroke-width="1" />
          <text x="0" y="-2" text-anchor="middle" font-size="12" font-weight="700" fill="var(--muted)">${escapeHtml(blockId)}</text>
          <text x="0" y="13" text-anchor="middle" font-size="12" fill="var(--muted)">${escapeHtml(subtitle)}</text>
        </g>
      </g>
    `;
  }

  const st = getBlockStats(blockId);
  const hasSaved = st.shortlistCount > 0;
  const pillW = hasSaved ? 168 : 136;
  const halfW = pillW / 2;

  return `
    <g
      class="map-block"
      data-map-block="${blockId}"
      role="button"
      tabindex="0"
      aria-label="Open Block ${blockId}: ${st.avail} of ${st.total} available"
      onclick="openBlockDrillDown('${blockId}')"
      onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openBlockDrillDown('${blockId}');}"
      onmouseenter="setHoverBlock('${blockId}')"
      onmouseleave="setHoverBlock(null)"
    >
      ${shapes}
      <g transform="translate(${labelPos.x}, ${labelPos.y})">
        <rect x="-${halfW}" y="-23" width="${pillW}" height="46" rx="10" fill="var(--card)" stroke="${hasSaved ? "var(--primary)" : "var(--border)"}" stroke-width="${hasSaved ? "2" : "1.4"}" />
        <text x="0" y="-5" text-anchor="middle" font-size="13" font-weight="700" fill="var(--fg)">
          Blk ${blockId} · ${escapeHtml(storeysLabel)}
        </text>
        <text x="0" y="14" text-anchor="middle" font-size="12" font-weight="600" fill="var(--success)">
          ${st.avail}/${st.total} avail${hasSaved ? ` · ★ ${st.shortlistCount}` : ""}
        </text>
      </g>
    </g>
  `;
}

function renderPrecinctMapView() {
  const blocksMeta = appState.tracker.project.blocks_meta || {};
  const blockOrder = (appState.tracker.snapshot.blocks || []).map(b => b.block);
  const order = blockOrder.length ? blockOrder : ["446A", "446B", "447A", "447B"];

  return `
    <div class="stack-md">
      <div class="row-between">
        <div>
          <h2 class="h2-title">Precinct Site Map — Choose a Block</h2>
          <p class="sub-text">Click any block on the 3D map (or a card below) to inspect its available units and facings.</p>
        </div>
        <button type="button" class="btn btn-sm" onclick="openSitePlanModal()">📄 Official Brochure Plan</button>
      </div>

      <div class="map-frame">
        <svg viewBox="0 0 920 560" class="map-svg" role="img" aria-label="Woodgrove Acres 3D brochure precinct site map">
          <polygon points="145,205 520,75 745,220 745,390 155,390" fill="color-mix(in srgb, var(--success) 7%, var(--card))" stroke="var(--card-border)" stroke-width="1.5" />

          <rect x="135" y="395" width="635" height="58" rx="10" fill="color-mix(in srgb, var(--success) 15%, var(--bg))" stroke="color-mix(in srgb, var(--success) 35%, transparent)" stroke-width="1.2" />
          <text x="452" y="429" text-anchor="middle" font-size="13" font-weight="700" fill="var(--fg)">🌳 Site Reserved for Park</text>

          <path d="M 35 480 Q 460 468 885 455" fill="none" stroke="color-mix(in srgb, var(--muted) 35%, transparent)" stroke-width="26" stroke-linecap="round" />
          <path d="M 35 480 Q 460 468 885 455" fill="none" stroke="var(--bg)" stroke-width="1.5" stroke-dasharray="10 10" />
          <text x="460" y="484" text-anchor="middle" font-size="12" font-weight="700" letter-spacing="2" fill="var(--fg)">SELETAR EXPRESSWAY (SLE)</text>

          <path d="M 95 210 L 535 52" fill="none" stroke="color-mix(in srgb, var(--muted) 26%, transparent)" stroke-width="24" stroke-linecap="round" />
          <path d="M 192 175 L 138 58" fill="none" stroke="color-mix(in srgb, var(--muted) 24%, transparent)" stroke-width="20" stroke-linecap="round" />
          <path d="M 105 212 Q 112 300 148 390" fill="none" stroke="color-mix(in srgb, var(--muted) 24%, transparent)" stroke-width="18" stroke-linecap="round" />

          <text x="275" y="132" transform="rotate(-20 275 132)" text-anchor="middle" font-size="12" font-weight="700" fill="var(--fg)">WOODGROVE AVENUE</text>
          <text x="158" y="112" transform="rotate(66 158 112)" text-anchor="middle" font-size="12" font-weight="600" fill="var(--muted)">WOODGROVE DR</text>
          <text x="108" y="315" transform="rotate(74 108 315)" text-anchor="middle" font-size="12" font-weight="600" fill="var(--muted)">WOODGROVE CLOSE</text>

          <g transform="translate(16, 16)">
            <rect x="0" y="0" width="218" height="44" rx="10" fill="var(--card)" stroke="var(--border)" />
            <text x="12" y="18" font-size="12" font-weight="700" fill="var(--fg)">↖ The Woodgrove (Mall)</text>
            <text x="12" y="34" font-size="12" fill="var(--muted)">Marsiling MRT (~10–12 min)</text>
          </g>

          <g transform="translate(262, 16)">
            <rect x="0" y="0" width="170" height="32" rx="8" fill="var(--card)" stroke="var(--border)" />
            <text x="85" y="20" text-anchor="middle" font-size="12" font-weight="600" fill="var(--muted)">Woodgrove Condominium</text>
          </g>

          <g transform="translate(565, 16)">
            <rect x="0" y="0" width="215" height="34" rx="8" fill="var(--card)" stroke="var(--border)" />
            <text x="108" y="21" text-anchor="middle" font-size="12" font-weight="700" fill="var(--fg)">↗ Woodlands MRT / Causeway Pt</text>
          </g>

          <g transform="translate(794, 16)">
            <rect x="0" y="0" width="110" height="58" rx="10" fill="var(--card)" stroke="var(--border)" />
            <text x="55" y="20" text-anchor="middle" font-size="12" font-weight="700" fill="var(--fg)">🧭 N ↑</text>
            <text x="55" y="37" text-anchor="middle" font-size="12" fill="var(--muted)">☀ AM: E · PM: W</text>
            <text x="55" y="51" text-anchor="middle" font-size="12" fill="var(--muted)">Click block ↓</text>
          </g>

          <g transform="translate(14, 240)">
            <rect x="0" y="0" width="94" height="48" rx="8" fill="var(--card)" stroke="var(--card-border)" />
            <text x="47" y="20" text-anchor="middle" font-size="12" font-weight="600" fill="var(--muted)">Health &amp;</text>
            <text x="47" y="36" text-anchor="middle" font-size="12" fill="var(--muted)">Medical Site</text>
          </g>

          <g transform="translate(14, 344)">
            <rect x="0" y="0" width="94" height="44" rx="8" fill="var(--card)" stroke="var(--card-border)" />
            <text x="47" y="19" text-anchor="middle" font-size="12" font-weight="600" fill="var(--muted)">Church Site</text>
            <text x="47" y="35" text-anchor="middle" font-size="12" fill="var(--muted)">(Reserved)</text>
          </g>

          <g transform="translate(768, 224)">
            <rect x="0" y="0" width="136" height="48" rx="8" fill="var(--card)" stroke="var(--card-border)" />
            <text x="68" y="20" text-anchor="middle" font-size="12" font-weight="600" fill="var(--muted)">Public Housing</text>
            <text x="68" y="36" text-anchor="middle" font-size="12" fill="var(--muted)">(Under Constr.)</text>
          </g>

          <g transform="translate(362, 102)">
            <rect x="-76" y="-15" width="152" height="28" rx="14" fill="var(--card)" stroke="var(--primary)" stroke-width="1.3" />
            <text x="0" y="3" text-anchor="middle" font-size="12" font-weight="700" fill="var(--primary)">🚌 Future Bus Shelter</text>
          </g>

          <g>
            <circle cx="428" cy="242" r="16" fill="var(--card)" stroke="var(--card-border)" />
            <text x="428" y="246" text-anchor="middle" font-size="12" font-weight="600" fill="var(--muted)">🏋️</text>
            <text x="428" y="272" text-anchor="middle" font-size="12" fill="var(--muted)">Fitness / Play</text>
            <text x="275" y="248" text-anchor="middle" font-size="12" fill="var(--muted)">Pavilion &amp; Drop-Off</text>
          </g>

          ${render3dBlockSvg({
            blockId: "Blk 448A (Rental)",
            subtitle: "Not for sale · 16F",
            clickable: false,
            labelPos: { x: 245, y: 355 },
            polygons: [{
              top: "178,318 282,318 282,340 178,340",
              front: "178,340 282,340 282,366 178,366",
              side: "282,318 294,312 294,358 282,366"
            }]
          })}

          ${render3dBlockSvg({
            blockId: "MSCP · Roof Garden",
            subtitle: "Preschool @ L1 · 6/7F",
            clickable: false,
            labelPos: { x: 560, y: 356 },
            polygons: [{
              top: "450,318 655,318 655,342 450,342",
              front: "450,342 655,342 655,356 450,356",
              side: "655,318 666,312 666,348 655,356"
            }]
          })}

          ${order.map(blk => {
            const geom = MAP_BLOCK_GEOMETRY[blk];
            if (!geom) return "";
            const meta = blocksMeta[blk] || {};
            return render3dBlockSvg({
              blockId: blk,
              storeysLabel: meta.short_label || "",
              clickable: true,
              labelPos: geom.labelPos,
              polygons: geom.polygons
            });
          }).join("")}
        </svg>
      </div>

      <div class="quick-cards-grid">
        ${order.map(blk => {
          const st = getBlockStats(blk);
          const meta = blocksMeta[blk] || {};
          return `
            <button
              type="button"
              class="quick-block-card"
              data-card-block="${blk}"
              onclick="openBlockDrillDown('${blk}')"
              onmouseenter="setHoverBlock('${blk}')"
              onmouseleave="setHoverBlock(null)"
            >
              <div style="min-width:0;">
                <div class="row-gap">
                  <span style="font-size:15px;font-weight:800;">Block ${blk}</span>
                  <span class="pill soft-muted">${escapeHtml(meta.storeys || "")}</span>
                  ${st.shortlistCount > 0 ? `<span class="pill soft-primary" style="color:var(--primary);">★ ${st.shortlistCount} saved</span>` : ""}
                </div>
                <p class="sub-text" style="margin-top:4px;">${escapeHtml(meta.anchor_short || "")}</p>
              </div>
              <div style="text-align:right;flex-shrink:0;">
                <div style="font-size:14px;font-weight:800;color:var(--success);font-variant-numeric:tabular-nums;">${st.avail} avail</div>
                <div class="sub-text" style="margin:0;">of ${st.total} · Open →</div>
              </div>
            </button>
          `;
        }).join("")}
      </div>
    </div>
  `;
}

function renderUnitGridTable(visibleBlocks) {
  const floors = appState.tracker.snapshot.floors || [];
  const unitMap = getUnitMap();
  const rankMap = getShortlistRankMap();

  if (!floors.length || !visibleBlocks.length) {
    return `
      <div class="card soft-muted card-pad" style="text-align:center;">
        <p style="margin:0;font-weight:700;">No unit data loaded yet</p>
        <p class="sub-text">Click <strong>Sync Now</strong> in the header to fetch the latest Google Sheet.</p>
      </div>
    `;
  }

  return `
    <div class="grid-scroll">
      <table class="unit-table">
        <thead>
          <tr>
            <th class="sticky-floor" style="color:var(--muted);">Floor</th>
            ${visibleBlocks.map(b => `
              <th colspan="${b.stacks.length}" style="font-size:12px;font-weight:800;padding:6px 8px;border-radius:8px;background:var(--surface);border:1px solid var(--card-border);">
                Block ${escapeHtml(b.block)}
              </th>
            `).join("")}
          </tr>
          <tr>
            <th class="sticky-floor" style="color:var(--muted);font-weight:600;">Stack</th>
            ${visibleBlocks.flatMap(b => b.stacks.map(stk => `
              <th style="font-size:12px;font-weight:700;color:var(--muted);padding:4px;">${escapeHtml(stk)}</th>
            `)).join("")}
          </tr>
        </thead>
        <tbody>
          ${floors.map(fl => `
            <tr>
              <td class="sticky-floor">${escapeHtml(fl)}</td>
              ${visibleBlocks.flatMap(b => b.stacks.map(stk => {
                const uid = `${b.block} ${fl}-${stk}`;
                const u = unitMap[uid];
                if (!u) {
                  return `<td style="color:var(--muted);opacity:0.4;font-size:12px;">—</td>`;
                }
                const rank = rankMap[uid];
                const dimmed = (appState.availOnly && u.taken) || (appState.shortlistOnly && !rank);
                const stateCls = u.taken ? "taken" : "avail";
                const ringCls = rank ? (u.taken ? "shortlist-taken" : "shortlist-avail") : "";
                const priceText = appState.selectedBlock ? formatPrice(u.price) : formatPriceShort(u.price);

                return `
                  <td style="padding:0;">
                    <button
                      type="button"
                      onclick="toggleUnitShortlist('${escapeHtml(uid)}')"
                      title="Blk ${u.block} ${u.floor}-${u.stack} · ${formatPrice(u.price)} · ${u.taken ? "Taken" : "Available"}${rank ? " · Shortlist #" + rank : ""}"
                      class="unit-btn ${stateCls} ${ringCls} ${dimmed ? "dimmed" : ""}"
                    >
                      ${rank ? `<span class="rank-corner ${stateCls}">#${rank}</span>` : ""}
                      <span class="unit-price">${priceText}</span>
                      <span class="unit-status-lbl">${u.taken ? (u.is_simulated ? "Sim Taken" : "Taken") : "Avail"}</span>
                    </button>
                  </td>
                `;
              })).join("")}
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function openBlockDrillDown(blk, preferredFloorNum = null, preferredStack = null) {
  appState.viewMode = "map";
  appState.selectedBlock = blk;
  appState.selectedFloorNum = preferredFloorNum;
  appState.selectedStack = preferredStack;
  ensureBlockSelectionDefaults(blk);
  render();
}

function ensureBlockSelectionDefaults(blk) {
  const layout = (appState.tracker?.project?.block_layouts || {})[blk];
  const activeFt = appState.tracker?.flat_type?.id;
  const blockUnits = (appState.tracker?.units || []).filter(u => u.block === blk);
  const maxFloor = layout?.max_floor || Math.max(19, ...blockUnits.map(u => u.floor_num), 2);

  if (!appState.selectedFloorNum || appState.selectedFloorNum < 2 || appState.selectedFloorNum > maxFloor) {
    const availFloors = blockUnits.filter(u => !u.taken).map(u => u.floor_num);
    appState.selectedFloorNum = availFloors.length ? Math.max(...availFloors) : maxFloor;
  }

  const relevantStacks = layout
    ? layout.stacks.filter(s => s.flat_type === activeFt).map(s => s.stack)
    : [...new Set(blockUnits.map(u => u.stack))];

  if (!appState.selectedStack || !relevantStacks.includes(appState.selectedStack)) {
    appState.selectedStack = relevantStacks[0] || null;
  }
}

function selectBlockUnit(floorNum, stack) {
  appState.selectedFloorNum = floorNum;
  if (stack) appState.selectedStack = stack;
  render();
}

async function clickBlock3dUnit(floorNum, stack, unitId) {
  appState.selectedFloorNum = floorNum;
  if (stack) appState.selectedStack = stack;
  await toggleUnitShortlist(unitId);
}

function isoProj(x, y, z) {
  return [x * 34 + y * 24, -x * 13 + y * 20 - z];
}

function shortFlatTag(ft) {
  if (ft === "2-Room Flexi") return "2R";
  if (ft === "3-Room") return "3R";
  if (ft === "4-Room") return "4R";
  if (ft === "5-Room") return "5R";
  return ft;
}

function getStackProximityHints(blk, stackNum) {
  const layout = (appState.tracker?.project?.block_layouts || {})[blk];
  if (!layout) return [];
  const s = layout.stacks.find(x => x.stack === stackNum);
  if (!s) return [];
  const sx = s.gx + s.w / 2;
  const sy = s.gy + s.d / 2;
  const hits = [];
  for (const util of layout.utilities || []) {
    const ux = util.gx + util.w / 2;
    const uy = util.gy + util.d / 2;
    const dist = Math.hypot(sx - ux, sy - uy);
    if (dist <= 2.35) {
      if (util.kind === "lift" && !hits.includes("Near 3× Lift Lobby")) hits.push("Near 3× Lift Lobby");
      if (util.kind === "chute" && !hits.includes("Near Refuse Chute")) hits.push("Near Refuse Chute");
      if (util.kind === "stair" && !hits.includes("Beside Staircase")) hits.push("Beside Staircase");
    }
  }
  return hits;
}

function renderPseudo3dBlockSvg(blk, layout, floorNum, selectedStack) {
  const activeFt = appState.tracker.flat_type.id;
  const unitMap = getUnitMap();
  const rankMap = getShortlistRankMap();
  const floorTag = `#${String(floorNum).padStart(2, "0")}`;
  const plinthH = Math.max(10, (floorNum - 1) * 2.1);

  const pts = [];
  function trackBox(x, y, w, d, z0, z1) {
    for (const px of [x, x + w]) {
      for (const py of [y, y + d]) {
        pts.push(isoProj(px, py, z0), isoProj(px, py, z1));
      }
    }
  }

  function makeBoxPolys(x, y, w, d, z0, z1) {
    const p000 = isoProj(x, y, z0);
    const p100 = isoProj(x + w, y, z0);
    const p110 = isoProj(x + w, y + d, z0);
    const p010 = isoProj(x, y + d, z0);
    const p001 = isoProj(x, y, z1);
    const p101 = isoProj(x + w, y, z1);
    const p111 = isoProj(x + w, y + d, z1);
    const p011 = isoProj(x, y + d, z1);
    const poly = arr => arr.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
    return {
      top: poly([p001, p101, p111, p011]),
      frontY: poly([p010, p110, p111, p011]),
      sideX: poly([p000, p010, p011, p001]),
      centerTop: isoProj(x + w / 2, y + d / 2, z1),
      cornerTopRight: isoProj(x + w * 0.85, y + d * 0.15, z1)
    };
  }

  const plinthItems = [];
  for (const c of layout.corridors || []) {
    trackBox(c.gx, c.gy, c.w, c.d, -plinthH, 0);
    plinthItems.push({ depth: (c.gy + c.d / 2) - (c.gx + c.w / 2), x: c.gx, y: c.gy, w: c.w, d: c.d });
  }
  for (const s of layout.stacks || []) {
    if (floorNum <= s.max_floor) {
      trackBox(s.gx, s.gy, s.w, s.d, -plinthH, 0);
      plinthItems.push({ depth: (s.gy + s.d / 2) - (s.gx + s.w / 2), x: s.gx, y: s.gy, w: s.w, d: s.d });
    }
  }
  plinthItems.sort((a, b) => a.depth - b.depth);

  const drawItems = [];
  for (const c of layout.corridors || []) {
    trackBox(c.gx, c.gy, c.w, c.d, 0, 4);
    drawItems.push({
      layer: 0,
      depth: (c.gy + c.d / 2) - (c.gx + c.w / 2),
      kind: "corridor",
      x: c.gx, y: c.gy, w: c.w, d: c.d, z0: 0, z1: 4
    });
  }

  for (const u of layout.utilities || []) {
    const z1 = u.kind === "lift" ? 38 : u.kind === "chute" ? 29 : 22;
    trackBox(u.gx, u.gy, u.w, u.d, 4, z1);
    drawItems.push({
      layer: 1,
      depth: (u.gy + u.d / 2) - (u.gx + u.w / 2),
      kind: "utility",
      util: u,
      x: u.gx, y: u.gy, w: u.w, d: u.d, z0: 4, z1
    });
  }

  for (const s of layout.stacks || []) {
    const isAboveRoof = floorNum > s.max_floor;
    const isRelevant = s.flat_type === activeFt;
    const uid = `${blk} ${floorTag}-${s.stack}`;
    const unit = isRelevant && !isAboveRoof ? unitMap[uid] : null;

    let z1 = 24;
    if (isAboveRoof) z1 = 6;
    else if (isRelevant && !unit) z1 = 10;
    else if (isRelevant) z1 = 30;

    trackBox(s.gx, s.gy, s.w, s.d, 4, z1);
    drawItems.push({
      layer: 1,
      depth: (s.gy + s.d / 2) - (s.gx + s.w / 2),
      kind: "stack",
      stackCfg: s,
      isAboveRoof,
      isRelevant,
      unit,
      uid,
      rank: unit ? rankMap[uid] : null,
      isSelected: isRelevant && !isAboveRoof && s.stack === selectedStack,
      x: s.gx, y: s.gy, w: s.w, d: s.d, z0: 4, z1
    });
  }

  drawItems.sort((a, b) => (a.layer !== b.layer ? a.layer - b.layer : a.depth - b.depth));

  const xs = pts.map(p => p[0]);
  const ys = pts.map(p => p[1]);
  const minX = Math.min(...xs) - 90;
  const maxX = Math.max(...xs) + 90;
  const minY = Math.min(...ys) - 64;
  const maxY = Math.max(...ys) + 52;
  const vbW = maxX - minX;
  const vbH = maxY - minY;

  const plinthSvg = plinthItems.map(p => {
    const b = makeBoxPolys(p.x, p.y, p.w, p.d, -plinthH, 0);
    return `
      <g opacity="0.55">
        <polygon points="${b.frontY}" fill="color-mix(in srgb, var(--muted) 22%, var(--card))" stroke="var(--card-border)" stroke-width="0.8" />
        <polygon points="${b.sideX}" fill="color-mix(in srgb, var(--muted) 34%, var(--card))" stroke="var(--card-border)" stroke-width="0.8" />
      </g>
    `;
  }).join("");

  const itemsSvg = drawItems.map(item => {
    const b = makeBoxPolys(item.x, item.y, item.w, item.d, item.z0, item.z1);

    if (item.kind === "corridor") {
      return `
        <g>
          <polygon points="${b.frontY}" fill="color-mix(in srgb, var(--muted) 20%, var(--card))" stroke="var(--border)" stroke-width="1" />
          <polygon points="${b.sideX}" fill="color-mix(in srgb, var(--muted) 28%, var(--card))" stroke="var(--border)" stroke-width="1" />
          <polygon points="${b.top}" fill="color-mix(in srgb, var(--bg) 75%, var(--card))" stroke="var(--border)" stroke-width="1.2" />
        </g>
      `;
    }

    if (item.kind === "utility") {
      const u = item.util;
      const [cx, cy] = b.centerTop;
      if (u.kind === "lift") {
        return `
          <g>
            <polygon points="${b.frontY}" fill="color-mix(in srgb, var(--primary) 32%, var(--card))" stroke="var(--primary)" stroke-width="1.1" />
            <polygon points="${b.sideX}" fill="color-mix(in srgb, var(--primary) 48%, var(--card))" stroke="var(--primary)" stroke-width="1.1" />
            <polygon points="${b.top}" fill="color-mix(in srgb, var(--primary) 20%, var(--card))" stroke="var(--primary)" stroke-width="1.5" />
            <g transform="translate(${cx.toFixed(1)}, ${(cy - 10).toFixed(1)})">
              <rect x="-32" y="-11" width="64" height="22" rx="6" fill="var(--card)" stroke="var(--primary)" stroke-width="1.2" />
              <text x="0" y="4" text-anchor="middle" font-size="12" font-weight="800" fill="var(--primary)">🛗 LIFT</text>
            </g>
          </g>
        `;
      }
      if (u.kind === "chute") {
        return `
          <g>
            <polygon points="${b.frontY}" fill="color-mix(in srgb, var(--warning) 30%, var(--card))" stroke="var(--warning)" stroke-width="1.1" />
            <polygon points="${b.sideX}" fill="color-mix(in srgb, var(--warning) 44%, var(--card))" stroke="var(--warning)" stroke-width="1.1" />
            <polygon points="${b.top}" fill="color-mix(in srgb, var(--warning) 18%, var(--card))" stroke="var(--warning)" stroke-width="1.5" />
            <g transform="translate(${cx.toFixed(1)}, ${(cy - 10).toFixed(1)})">
              <rect x="-34" y="-11" width="68" height="22" rx="6" fill="var(--card)" stroke="var(--warning)" stroke-width="1.2" />
              <text x="0" y="4" text-anchor="middle" font-size="12" font-weight="800" fill="var(--warning)">CHUTE</text>
            </g>
          </g>
        `;
      }
      return `
        <g opacity="0.92">
          <polygon points="${b.frontY}" fill="color-mix(in srgb, var(--muted) 26%, var(--card))" stroke="var(--border)" stroke-width="1" />
          <polygon points="${b.sideX}" fill="color-mix(in srgb, var(--muted) 38%, var(--card))" stroke="var(--border)" stroke-width="1" />
          <polygon points="${b.top}" fill="color-mix(in srgb, var(--muted) 16%, var(--card))" stroke="var(--border)" stroke-width="1.2" />
          <text x="${cx.toFixed(1)}" y="${(cy + 4).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="700" fill="var(--muted)">STAIR</text>
        </g>
      `;
    }

    const s = item.stackCfg;
    const [cx, cy] = b.centerTop;
    const [rx, ry] = b.cornerTopRight;

    if (item.isAboveRoof) {
      return `
        <g opacity="0.58">
          <polygon points="${b.frontY}" fill="color-mix(in srgb, var(--muted) 18%, var(--card))" stroke="var(--border)" stroke-width="1" />
          <polygon points="${b.sideX}" fill="color-mix(in srgb, var(--muted) 26%, var(--card))" stroke="var(--border)" stroke-width="1" />
          <polygon points="${b.top}" fill="color-mix(in srgb, var(--muted) 10%, var(--card))" stroke="var(--border)" stroke-width="1" stroke-dasharray="4 3" />
          <text x="${cx.toFixed(1)}" y="${(cy + 4).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="600" fill="var(--muted)">${s.stack} (${s.max_floor}F Roof)</text>
        </g>
      `;
    }

    if (!item.isRelevant) {
      return `
        <g opacity="0.68" aria-hidden="true">
          <polygon points="${b.frontY}" fill="color-mix(in srgb, var(--muted) 22%, var(--card))" stroke="var(--border)" stroke-width="1" />
          <polygon points="${b.sideX}" fill="color-mix(in srgb, var(--muted) 34%, var(--card))" stroke="var(--border)" stroke-width="1" />
          <polygon points="${b.top}" fill="color-mix(in srgb, var(--muted) 12%, var(--card))" stroke="var(--border)" stroke-width="1.2" />
          <text x="${cx.toFixed(1)}" y="${(cy - 2).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="700" fill="var(--muted)">${escapeHtml(s.stack)}</text>
          <text x="${cx.toFixed(1)}" y="${(cy + 12).toFixed(1)}" text-anchor="middle" font-size="12" fill="var(--muted)">${escapeHtml(shortFlatTag(s.flat_type))}</text>
        </g>
      `;
    }

    if (!item.unit) {
      return `
        <g opacity="0.65">
          <polygon points="${b.frontY}" fill="color-mix(in srgb, var(--muted) 18%, var(--card))" stroke="var(--border)" stroke-width="1" />
          <polygon points="${b.sideX}" fill="color-mix(in srgb, var(--muted) 28%, var(--card))" stroke="var(--border)" stroke-width="1" />
          <polygon points="${b.top}" fill="color-mix(in srgb, var(--muted) 8%, var(--card))" stroke="var(--border)" stroke-width="1" stroke-dasharray="4 3" />
          <text x="${cx.toFixed(1)}" y="${(cy + 4).toFixed(1)}" text-anchor="middle" font-size="12" fill="var(--muted)">${escapeHtml(s.stack)} · Void</text>
        </g>
      `;
    }

    const u = item.unit;
    const isTaken = u.taken;
    const baseColor = isTaken ? "var(--error)" : "var(--success)";
    const strokeCol = item.isSelected ? "var(--primary)" : baseColor;
    const strokeW = item.isSelected ? "2.8" : "1.6";
    const fillTop = `color-mix(in srgb, ${baseColor} 20%, var(--card))`;
    const fillFront = `color-mix(in srgb, ${baseColor} 32%, var(--card))`;
    const fillSide = `color-mix(in srgb, ${baseColor} 46%, var(--card))`;

    return `
      <g
        class="prism-selectable"
        role="button"
        tabindex="0"
        aria-label="Stack ${s.stack} floor ${floorTag}: ${formatPrice(u.price)}, ${isTaken ? "Taken" : "Available"}. Click to ${item.rank ? "remove from" : "add to"} shortlist."
        onclick="clickBlock3dUnit(${floorNum}, '${s.stack}', '${escapeHtml(item.uid)}')"
        onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();clickBlock3dUnit(${floorNum}, '${s.stack}', '${escapeHtml(item.uid)}');}"
      >
        <polygon points="${b.frontY}" fill="${fillFront}" stroke="${strokeCol}" stroke-width="1.2" stroke-linejoin="round" />
        <polygon points="${b.sideX}" fill="${fillSide}" stroke="${strokeCol}" stroke-width="1.2" stroke-linejoin="round" />
        <polygon points="${b.top}" fill="${fillTop}" stroke="${strokeCol}" stroke-width="${strokeW}" stroke-linejoin="round" />
        <text x="${cx.toFixed(1)}" y="${(cy - 2).toFixed(1)}" text-anchor="middle" font-size="13" font-weight="800" fill="var(--fg)" ${isTaken ? 'text-decoration="line-through"' : ""}>
          ${escapeHtml(s.stack)}
        </text>
        <text x="${cx.toFixed(1)}" y="${(cy + 13).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="700" fill="${isTaken ? "var(--error)" : "var(--success)"}">
          ${isTaken ? "Taken" : formatPriceShort(u.price)}
        </text>
        ${item.rank ? `
          <g transform="translate(${rx.toFixed(1)}, ${(ry - 8).toFixed(1)})">
            <rect x="-15" y="-10" width="30" height="20" rx="10" fill="${isTaken ? "var(--error)" : "var(--primary)"}" />
            <text x="0" y="4" text-anchor="middle" font-size="12" font-weight="800" fill="#ffffff">#${item.rank}</text>
          </g>
        ` : ""}
      </g>
    `;
  }).join("");

  const edges = layout.edge_labels || {};

  return `
    <svg viewBox="${minX.toFixed(0)} ${minY.toFixed(0)} ${vbW.toFixed(0)} ${vbH.toFixed(0)}" class="block3d-svg" role="img" aria-label="Pseudo-3D layout for Block ${blk} on floor ${floorTag}">
      <g transform="translate(${(minX + 12).toFixed(0)}, ${(minY + 14).toFixed(0)})">
        <rect x="0" y="0" width="228" height="26" rx="8" fill="var(--card)" stroke="var(--border)" />
        <text x="10" y="17" font-size="12" font-weight="700" fill="var(--fg)">${escapeHtml(edges.nw || "NW Side")}</text>
      </g>
      <g transform="translate(${(maxX - 96).toFixed(0)}, ${(minY + 14).toFixed(0)})">
        <rect x="0" y="0" width="84" height="26" rx="8" fill="var(--card)" stroke="var(--border)" />
        <text x="42" y="17" text-anchor="middle" font-size="12" font-weight="700" fill="var(--fg)">🧭 N ↑</text>
      </g>
      <g transform="translate(${(minX + 12).toFixed(0)}, ${(maxY - 36).toFixed(0)})">
        <rect x="0" y="0" width="248" height="26" rx="8" fill="var(--card)" stroke="var(--border)" />
        <text x="10" y="17" font-size="12" font-weight="700" fill="var(--muted)">${escapeHtml(edges.se || "SE Side")}</text>
      </g>
      ${edges.east ? `
        <g transform="translate(${(maxX - 188).toFixed(0)}, ${(maxY - 36).toFixed(0)})">
          <rect x="0" y="0" width="176" height="26" rx="8" fill="var(--card)" stroke="var(--border)" />
          <text x="88" y="17" text-anchor="middle" font-size="12" font-weight="700" fill="var(--muted)">${escapeHtml(edges.east)}</text>
        </g>
      ` : ""}

      ${plinthSvg}
      ${itemsSvg}
    </svg>
  `;
}

function renderBlock3dView(blk) {
  ensureBlockSelectionDefaults(blk);
  const layout = (appState.tracker.project.block_layouts || {})[blk];
  if (!layout) {
    return renderUnitGridTable(
      (appState.tracker.snapshot.blocks || []).filter(b => b.block === blk)
    );
  }

  const activeFt = appState.tracker.flat_type.id;
  const floorNum = appState.selectedFloorNum;
  const floorTag = `#${String(floorNum).padStart(2, "0")}`;
  const unitMap = getUnitMap();
  const rankMap = getShortlistRankMap();
  const shortlistIds = new Set((appState.tracker.shortlist || []).map(s => s.unit_id));
  const blockUnits = (appState.tracker.units || []).filter(u => u.block === blk);

  const floorsList = [];
  for (let fl = layout.max_floor; fl >= 2; fl--) {
    const flTag = `#${String(fl).padStart(2, "0")}`;
    const flUnits = blockUnits.filter(u => u.floor_num === fl);
    const availCount = flUnits.filter(u => !u.taken).length;
    const hasStar = flUnits.some(u => shortlistIds.has(u.unit_id));
    floorsList.push({ fl, flTag, total: flUnits.length, availCount, hasStar });
  }

  const selStack = appState.selectedStack;
  const focusedUid = selStack ? `${blk} ${floorTag}-${selStack}` : null;
  const focusedUnit = focusedUid ? unitMap[focusedUid] : null;
  const focusedRank = focusedUid ? rankMap[focusedUid] : null;
  const proximityHints = selStack ? getStackProximityHints(blk, selStack) : [];

  const stackUnits = blockUnits
    .filter(u => u.stack === selStack)
    .sort((a, b) => b.floor_num - a.floor_num);

  return `
    <div class="stack-md">
      <div class="row-between">
        <div class="row-gap" style="font-size:12px;">
          <span class="pill soft-success">${escapeHtml(activeFt)} Available</span>
          <span class="pill soft-error">${escapeHtml(activeFt)} Taken</span>
          <span class="pill soft-muted" style="color:var(--muted);">Other Flats (Grey · Unselectable)</span>
          <span class="pill" style="border-color:var(--primary);color:var(--primary);">🛗 Lift</span>
          <span class="pill" style="border-color:var(--warning);color:var(--warning);">🗑️ Chute</span>
          <span class="pill" style="color:var(--muted);">Stair</span>
        </div>
        <span class="sub-text" style="margin:0;">Floor <strong>${floorTag}</strong> of ${layout.max_floor}</span>
      </div>

      <div class="block3d-layout">
        <div class="block3d-stage">
          ${renderPseudo3dBlockSvg(blk, layout, floorNum, selStack)}
          <div class="row-between" style="padding:2px 6px;">
            <span class="sub-text" style="margin:0;">Click any green or red ${escapeHtml(activeFt)} prism to add or remove it from your shortlist. Grey stacks show surrounding flats for context.</span>
          </div>
        </div>

        <div class="floor-rail">
          <div class="row-between" style="flex-wrap:nowrap;">
            <span style="font-size:12px;font-weight:800;text-transform:uppercase;color:var(--muted);">Floor</span>
            <div class="row-gap" style="gap:4px;flex-wrap:nowrap;">
              <button type="button" class="btn btn-icon" style="width:26px;height:26px;" ${floorNum >= layout.max_floor ? "disabled" : ""} onclick="selectBlockUnit(${floorNum + 1}, null)" title="Higher floor" aria-label="Higher floor">▲</button>
              <button type="button" class="btn btn-icon" style="width:26px;height:26px;" ${floorNum <= 2 ? "disabled" : ""} onclick="selectBlockUnit(${floorNum - 1}, null)" title="Lower floor" aria-label="Lower floor">▼</button>
            </div>
          </div>

          <div class="floor-rail-list">
            ${floorsList.map(f => `
              <button
                type="button"
                class="floor-pill ${f.fl === floorNum ? "active" : ""}"
                onclick="selectBlockUnit(${f.fl}, null)"
                title="Floor ${f.flTag}: ${f.availCount}/${f.total} ${activeFt} available"
              >
                <span>${f.flTag}${f.hasStar ? " ★" : ""}</span>
                <span style="opacity:0.85;font-weight:600;">${f.availCount}/${f.total}</span>
              </button>
            `).join("")}
          </div>
        </div>
      </div>

      ${selStack ? `
        <div class="card card-pad stack-sm" style="background:var(--surface);">
          <div class="row-between">
            <div>
              <div class="row-gap">
                <span style="font-size:16px;font-weight:800;">
                  Blk ${escapeHtml(blk)} · ${floorTag}-${escapeHtml(selStack)}
                </span>
                ${focusedUnit ? `
                  <span style="font-size:15px;font-weight:700;font-variant-numeric:tabular-nums;">${formatPrice(focusedUnit.price)}</span>
                  <span class="pill ${focusedUnit.taken ? "pill-error" : "pill-success"}">
                    ${focusedUnit.taken ? (focusedUnit.is_simulated ? "Simulated Taken" : "Taken") : "Available"}
                  </span>
                ` : `<span class="pill soft-muted">No ${escapeHtml(activeFt)} unit on ${floorTag}</span>`}
              </div>
              <div class="row-gap" style="margin-top:6px;">
                ${proximityHints.length
                  ? proximityHints.map(h => `<span class="pill soft-muted">${escapeHtml(h)}</span>`).join("")
                  : `<span class="pill soft-muted">Away from lift lobby &amp; refuse chute</span>`}
              </div>
            </div>

            ${focusedUnit ? `
              <button
                type="button"
                class="btn ${focusedRank ? "" : "btn-primary"}"
                onclick="toggleUnitShortlist('${escapeHtml(focusedUid)}')"
              >
                ${focusedRank ? `✓ Shortlisted (#${focusedRank}) — Remove` : `+ Add ${floorTag}-${escapeHtml(selStack)} to Shortlist`}
              </button>
            ` : ""}
          </div>

          <div class="divider-top stack-sm">
            <span class="sub-text" style="margin:0;font-weight:700;">All floors in Stack ${escapeHtml(selStack)} (click any floor to jump &amp; inspect):</span>
            <div class="stack-floor-strip">
              ${stackUnits.map(su => {
                const r = rankMap[su.unit_id];
                const isCur = su.floor_num === floorNum;
                return `
                  <button
                    type="button"
                    class="stack-floor-chip ${su.taken ? "taken" : "avail"} ${isCur ? "active" : ""}"
                    onclick="selectBlockUnit(${su.floor_num}, '${escapeHtml(selStack)}')"
                    title="${escapeHtml(su.unit_id)} · ${formatPrice(su.price)} · ${su.taken ? "Taken" : "Available"}"
                  >
                    <span>${escapeHtml(su.floor)}</span>
                    ${r ? `<span class="pill pill-primary" style="padding:0 5px;font-size:12px;">#${r}</span>` : ""}
                  </button>
                `;
              }).join("")}
            </div>
          </div>
        </div>
      ` : ""}
    </div>
  `;
}

function renderBlockDrillDownView(blk) {
  const blocks = appState.tracker.snapshot.blocks || [];
  const bObj = blocks.find(b => b.block === blk);
  const st = getBlockStats(blk);
  const meta = (appState.tracker.project.blocks_meta || {})[blk] || {};
  const facings = (meta.facings || {})[appState.tracker.flat_type.id] || [];

  return `
    <div class="stack-md">
      <div class="row-between divider-bottom">
        <button type="button" class="btn" onclick="appState.selectedBlock=null;render();">← Back to Site Map</button>
        <div class="row-gap">
          ${blocks.map(b => {
            const active = b.block === blk;
            const bst = getBlockStats(b.block);
            return `
              <button type="button" class="btn btn-sm ${active ? "btn-primary" : ""}" onclick="openBlockDrillDown('${b.block}');">
                Blk ${b.block}${bst.shortlistCount > 0 ? ` · ★${bst.shortlistCount}` : ""}
              </button>
            `;
          }).join("")}
        </div>
      </div>

      <div class="card soft-primary card-pad stack-sm">
        <div class="row-between">
          <div class="row-gap">
            <h2 class="h2-title">Block ${escapeHtml(blk)} · ${escapeHtml(appState.tracker.flat_type.id)}</h2>
            <span class="pill">${escapeHtml(meta.storeys || "")}</span>
          </div>
          <span style="font-size:13px;font-weight:700;color:var(--success);">${st.avail} of ${st.total} available (${st.taken} taken)</span>
        </div>
        <p style="margin:0;font-size:13px;line-height:1.5;">${escapeHtml(meta.landmarks || "")}</p>
        <div class="row-gap">
          ${facings.map(f => `
            <div class="pill" style="border-radius:8px;padding:6px 10px;">
              <strong>Stack ${escapeHtml(f.stacks)}:</strong>
              <span style="color:var(--muted);font-weight:500;">${escapeHtml(f.detail)}</span>
            </div>
          `).join("")}
        </div>
      </div>

      <div class="row-between">
        <div class="segmented" role="group" aria-label="Block Unit View Mode">
          <button type="button" class="seg-btn ${appState.blockViewMode === "3d" ? "active" : ""}" onclick="appState.blockViewMode='3d';render();">
            🏢 3D Block Layout
          </button>
          <button type="button" class="seg-btn ${appState.blockViewMode === "table" ? "active" : ""}" onclick="appState.blockViewMode='table';render();">
            ▦ Simplified Table
          </button>
        </div>
        ${appState.blockViewMode === "table" ? `
          <div class="row-gap">
            <button type="button" class="btn btn-sm ${appState.availOnly ? "soft-success" : ""}" onclick="appState.availOnly=!appState.availOnly;render();">
              ${appState.availOnly ? "✓ Available only" : "Available only"}
            </button>
            <button type="button" class="btn btn-sm ${appState.shortlistOnly ? "soft-primary" : ""}" onclick="appState.shortlistOnly=!appState.shortlistOnly;render();">
              ${appState.shortlistOnly ? "✓ Shortlist only" : "Shortlist only"}
            </button>
          </div>
        ` : `<button type="button" class="btn btn-sm" onclick="openSitePlanModal()">📄 Official Brochure Plan</button>`}
      </div>

      ${appState.blockViewMode === "3d"
        ? renderBlock3dView(blk)
        : (bObj ? renderUnitGridTable([bObj]) : "")}
    </div>
  `;
}

function renderAllBlocksGridView() {
  const blocks = appState.tracker.snapshot.blocks || [];
  const visible = appState.blockFilter === "ALL" ? blocks : blocks.filter(b => b.block === appState.blockFilter);

  return `
    <div class="stack-md">
      <div class="row-between">
        <div>
          <h2 class="h2-title">All Blocks Unit Matrix</h2>
          <p class="sub-text">Compare every stack across Woodgrove Acres at once. Click any unit to shortlist.</p>
        </div>
        <div class="row-gap" style="font-size:12px;">
          <span class="pill soft-success">Available</span>
          <span class="pill soft-error">Taken</span>
          <span class="pill pill-primary">#1 Shortlisted</span>
        </div>
      </div>

      <div class="row-between divider-bottom">
        <div class="row-gap">
          ${["ALL", ...blocks.map(b => b.block)].map(blk => `
            <button type="button" class="btn btn-sm ${appState.blockFilter === blk ? "btn-primary" : ""}" onclick="appState.blockFilter='${blk}';render();">
              ${blk === "ALL" ? "All Blocks" : "Blk " + blk}
            </button>
          `).join("")}
        </div>
        <div class="row-gap">
          <button type="button" class="btn btn-sm ${appState.availOnly ? "soft-success" : ""}" onclick="appState.availOnly=!appState.availOnly;render();">
            ${appState.availOnly ? "✓ Available only" : "Available only"}
          </button>
          <button type="button" class="btn btn-sm ${appState.shortlistOnly ? "soft-primary" : ""}" onclick="appState.shortlistOnly=!appState.shortlistOnly;render();">
            ${appState.shortlistOnly ? "✓ Shortlist only" : "Shortlist only"}
          </button>
        </div>
      </div>

      ${renderUnitGridTable(visible)}
    </div>
  `;
}

function renderOverviewTab() {
  const shortlist = appState.tracker.shortlist || [];
  const unitMap = getUnitMap();
  const best = getBestAvailablePick();
  const hasSim = appState.tracker.has_simulated;

  const leftContent = appState.viewMode === "grid"
    ? renderAllBlocksGridView()
    : appState.selectedBlock
      ? renderBlockDrillDownView(appState.selectedBlock)
      : renderPrecinctMapView();

  const shortlistHtml = shortlist.length === 0
    ? `
      <div style="border:1.5px dashed var(--border);border-radius:12px;padding:22px;text-align:center;">
        <p style="margin:0;font-weight:700;">No units shortlisted yet</p>
        <p class="sub-text" style="margin-top:6px;">Click any block on the site map (or switch to All Blocks Grid) and click any unit to add it here.</p>
      </div>
    `
    : shortlist.map((item, idx) => {
        const u = unitMap[item.unit_id];
        if (!u) return "";
        const rank = idx + 1;
        const isBest = best && best.unit.unit_id === u.unit_id;
        const cls = isBest ? "best" : u.taken ? "taken" : "";
        const floorBand = u.floor_num >= 15 ? "High floor" : u.floor_num >= 9 ? "Mid floor" : "Low floor";

        return `
          <div class="shortlist-card ${cls}">
            <div class="row-between" style="align-items:flex-start;flex-wrap:nowrap;">
              <div style="display:flex;align-items:flex-start;gap:10px;min-width:0;">
                <span class="rank-box ${cls}">#${rank}</span>
                <div style="min-width:0;">
                  <div class="row-gap" style="gap:6px;">
                    <button type="button" onclick="openBlockDrillDown('${u.block}', ${u.floor_num}, '${u.stack}');"
                      style="border:none;background:transparent;padding:0;font-size:14px;font-weight:800;color:var(--fg);text-align:left;${u.taken ? "text-decoration:line-through;" : ""}">
                      Blk ${escapeHtml(u.block)} · ${escapeHtml(u.floor)}-${escapeHtml(u.stack)}
                    </button>
                    ${isBest ? `<span class="pill pill-success">★ Best Available</span>` : ""}
                    ${u.taken ? `<span class="pill pill-error">${u.is_simulated ? "Simulated Taken" : "Taken"}</span>` : ""}
                  </div>
                  <p class="sub-text" style="margin-top:2px;">${formatPrice(u.price)} · ${floorBand}</p>
                </div>
              </div>

              <div class="row-gap" style="gap:4px;flex-shrink:0;flex-wrap:nowrap;">
                <button type="button" class="btn btn-icon" ${idx === 0 ? "disabled" : ""} onclick="moveShortlist('${escapeHtml(u.unit_id)}','up')" title="Move up" aria-label="Move up">↑</button>
                <button type="button" class="btn btn-icon" ${idx === shortlist.length - 1 ? "disabled" : ""} onclick="moveShortlist('${escapeHtml(u.unit_id)}','down')" title="Move down" aria-label="Move down">↓</button>
                <button type="button" class="btn btn-icon" onclick="toggleUnitShortlist('${escapeHtml(u.unit_id)}')" title="Remove" aria-label="Remove">✕</button>
              </div>
            </div>

            <input
              type="text"
              class="note-input"
              value="${escapeHtml(item.note)}"
              oninput="handleNoteInput('${escapeHtml(u.unit_id)}', this.value)"
              placeholder="Add personal note (e.g. facing, near lift)..."
            />
          </div>
        `;
      }).join("");

  return `
    <div class="main-split">
      <div class="card card-pad stack-md" style="min-width:0;">
        <div class="row-between divider-bottom">
          <div class="segmented" role="group" aria-label="View Mode">
            <button type="button" class="seg-btn ${appState.viewMode === "map" ? "active" : ""}" onclick="appState.viewMode='map';appState.selectedBlock=null;render();">
              🗺️ Site Map (By Block)
            </button>
            <button type="button" class="seg-btn ${appState.viewMode === "grid" ? "active" : ""}" onclick="appState.viewMode='grid';render();">
              ⊞ All Blocks Grid
            </button>
          </div>
          <span class="sub-text" style="margin:0;">
            ${appState.viewMode === "map" ? (appState.selectedBlock ? `Viewing Block ${appState.selectedBlock}` : "Showing precinct overview") : "Showing all 4 blocks side-by-side"}
          </span>
        </div>

        ${leftContent}
      </div>

      <aside class="card card-pad stack-md">
        <div class="row-between">
          <div>
            <h2 class="h2-title">My Ranked Shortlist</h2>
            <p class="sub-text">${escapeHtml(appState.tracker.flat_type.id)} list · ${appState.useDemoAdapter ? "Saved locally in browser" : "Saved locally in SQLite"}</p>
          </div>
          <span class="pill soft-muted">${shortlist.length} units</span>
        </div>

        <div class="stack-sm">
          ${shortlistHtml}
        </div>

        <div class="divider-top stack-sm">
          <p class="sub-text" style="margin:0;font-weight:700;">Test Alerts &amp; Backup Flow:</p>
          <div class="row-gap">
            <button type="button" class="btn btn-primary" style="flex:1;" onclick="simulateTopPickTaken()">
              Simulate Top Pick Taken
            </button>
            ${hasSim ? `<button type="button" class="btn" onclick="resetSimulation()">Reset Simulation</button>` : ""}
          </div>
        </div>
      </aside>
    </div>
  `;
}

function renderPaceTab() {
  const units = appState.tracker.units || [];
  const blocks = appState.tracker.snapshot.blocks || [];
  const takenUnits = units.filter(u => u.taken);
  const vel = appState.tracker.velocity || {};
  const events = appState.tracker.events || [];

  const bands = [
    { label: "High Floors (#15–#19)", fn: u => u.floor_num >= 15 },
    { label: "Mid Floors (#09–#14)", fn: u => u.floor_num >= 9 && u.floor_num <= 14 },
    { label: "Low Floors (#02–#08)", fn: u => u.floor_num <= 8 }
  ].map(b => {
    const sub = units.filter(b.fn);
    const t = sub.filter(u => u.taken).length;
    return { label: b.label, total: sub.length, taken: t, pct: sub.length ? Math.round((t / sub.length) * 100) : 0 };
  });

  const highTaken = bands[0].taken;
  const highShare = takenUnits.length ? Math.round((highTaken / takenUnits.length) * 100) : 0;

  const blockRows = blocks.map(b => {
    const sub = units.filter(u => u.block === b.block);
    const t = sub.filter(u => u.taken).length;
    const avail = sub.length - t;
    const pctAvail = sub.length ? Math.round((avail / sub.length) * 100) : 0;
    return { block: b.block, total: sub.length, avail, taken: t, pctAvail, eip: b.eip || "" };
  });

  return `
    <div class="stack-md">
      <div class="card soft-primary card-pad">
        <p class="eyebrow">At-a-Glance Pace Summary</p>
        <p style="margin:6px 0 0;font-size:17px;font-weight:800;">
          ${highTaken} of ${takenUnits.length} taken ${escapeHtml(appState.tracker.flat_type.id)} units (${highShare}%) are on high floors (#15–#19).
        </p>
        <p class="sub-text" style="margin-top:6px;">
          Local snapshots recorded: <strong>${vel.snapshot_count || 0}</strong>
          ${vel.snapshot_count >= 2 ? ` · Units newly taken since first sync: <strong>${vel.net_taken_since_start}</strong>` : " · Additional snapshots every 30 min will track disappearance pace over time."}
        </p>
      </div>

      <div class="two-col-grid">
        <div class="card card-pad stack-md">
          <div>
            <h3 class="h2-title">Units Taken by Floor Level</h3>
            <p class="sub-text">Shows which floor tiers are clearing fastest</p>
          </div>
          <div class="stack-md">
            ${bands.map(b => `
              <div class="stack-sm" style="gap:5px;">
                <div class="row-between" style="font-size:13px;">
                  <span style="font-weight:600;">${b.label}</span>
                  <span class="sub-text" style="margin:0;font-weight:700;">${b.taken} / ${b.total} taken (${b.pct}%)</span>
                </div>
                <div class="bar-track">
                  <div class="bar-fill-error" style="width:${Math.max(b.pct, b.taken > 0 ? 4 : 0)}%;"></div>
                </div>
              </div>
            `).join("")}
          </div>
        </div>

        <div class="card card-pad stack-md">
          <div>
            <h3 class="h2-title">Remaining Availability by Block</h3>
            <p class="sub-text">Units still open across Woodgrove Acres</p>
          </div>
          <div class="stack-md">
            ${blockRows.map(b => `
              <div class="stack-sm" style="gap:5px;">
                <div class="row-between" style="font-size:13px;">
                  <span style="font-weight:700;">Block ${escapeHtml(b.block)}</span>
                  <span class="sub-text" style="margin:0;font-weight:700;">${b.avail} / ${b.total} available (${b.taken} taken)</span>
                </div>
                <div class="bar-track">
                  <div class="bar-fill-success" style="width:${b.pctAvail}%;"></div>
                </div>
              </div>
            `).join("")}
          </div>
        </div>
      </div>

      <div class="card card-pad">
        <button type="button" onclick="appState.showEip=!appState.showEip;render();"
          style="width:100%;border:none;background:transparent;padding:0;text-align:left;color:var(--fg);" class="row-between">
          <div>
            <h3 class="h2-title">Ethnic Quota (EIP) Reference by Block</h3>
            <p class="sub-text">Optional check from the crowdsourced sheet so it stays out of the way until needed</p>
          </div>
          <span class="btn btn-sm">${appState.showEip ? "Hide" : "Show Quotas"}</span>
        </button>
        ${appState.showEip ? `
          <div class="two-col-grid divider-top" style="margin-top:14px;">
            ${blockRows.map(b => `
              <div style="border:1px solid var(--card-border);background:var(--surface);border-radius:10px;padding:12px;">
                <div style="font-weight:700;">Block ${escapeHtml(b.block)}</div>
                <div class="sub-text">${escapeHtml(b.eip || "Not reported")}</div>
              </div>
            `).join("")}
          </div>
        ` : ""}
      </div>

      <div class="card card-pad stack-sm">
        <div>
          <h3 class="h2-title">Detected Changes &amp; Alert History</h3>
          <p class="sub-text">Units detected moving from Available to Taken across syncs (plus test simulations)</p>
        </div>
        ${events.length === 0 ? `
          <p class="sub-text" style="padding:12px 0;">No new unit changes detected since your baseline sync yet. Try <strong>Simulate Top Pick Taken</strong> in the Overview tab to test how events &amp; alerts appear here.</p>
        ` : `
          <div class="stack-sm">
            ${events.map(ev => `
              <div class="row-between" style="padding:10px 0;border-bottom:1px solid var(--card-border);">
                <div class="row-gap">
                  <span class="pill ${ev.is_shortlist ? "soft-error" : "soft-muted"}" style="${ev.is_shortlist ? "color:var(--error);" : ""}">
                    ${ev.is_simulated ? "Simulated" : ev.is_shortlist ? "Shortlist Taken" : "Unit Taken"}
                  </span>
                  <span style="font-weight:700;">${escapeHtml(ev.unit_id)}</span>
                </div>
                <span class="sub-text" style="margin:0;">${escapeHtml(formatLocalTime(ev.detected_at))} · ${escapeHtml(ev.source)}</span>
              </div>
            `).join("")}
          </div>
        `}
      </div>
    </div>
  `;
}

function renderAlertsTab() {
  const settings = appState.tracker.settings;
  const rules = appState.tracker.rules || [];
  const notifSupported = "Notification" in window;
  const perm = notifSupported ? Notification.permission : "unsupported";

  return `
    <div style="max-width:780px;" class="stack-md">
      <div class="card card-pad stack-md">
        <div class="row-between">
          <div>
            <h2 class="h2-title">Sync &amp; Browser Notifications</h2>
            <p class="sub-text">Checks the Google Sheet automatically and sends browser alerts on this device.</p>
          </div>
          <button type="button" class="btn btn-sm" onclick="sendTestAlert()">Send Test Alert</button>
        </div>

        <div class="two-col-grid">
          <div style="border:1px solid var(--card-border);background:var(--surface);border-radius:12px;padding:14px;" class="row-between">
            <div>
              <div style="font-weight:700;">Auto-Sync Frequency</div>
              <div class="sub-text" style="margin:2px 0 0;">Background check interval</div>
            </div>
            <select class="select-input" onchange="updateAutoSync(this.value)">
              <option value="15" ${settings.auto_sync_minutes === "15" ? "selected" : ""}>Every 15 min</option>
              <option value="30" ${settings.auto_sync_minutes === "30" ? "selected" : ""}>Every 30 min</option>
              <option value="60" ${settings.auto_sync_minutes === "60" ? "selected" : ""}>Every 60 min</option>
              <option value="manual" ${settings.auto_sync_minutes === "manual" ? "selected" : ""}>Manual only</option>
            </select>
          </div>

          <div style="border:1px solid var(--card-border);background:var(--surface);border-radius:12px;padding:14px;" class="row-between">
            <div>
              <div style="font-weight:700;">Browser Push Alerts</div>
              <div class="sub-text" style="margin:2px 0 0;">
                ${perm === "granted" ? "Browser permission granted" : perm === "denied" ? "Blocked in browser settings" : perm === "default" ? "Permission not requested yet" : "In-app alerts only"}
              </div>
            </div>
            <div class="row-gap">
              ${perm === "default" ? `<button type="button" class="btn btn-sm btn-primary" onclick="requestBrowserNotifications()">Enable</button>` : ""}
              <button type="button" class="btn btn-sm ${settings.browser_push_enabled ? "pill-success" : ""}" onclick="toggleBrowserPushSetting()">
                ${settings.browser_push_enabled ? "ON" : "Paused"}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div class="card card-pad stack-md">
        <div>
          <h2 class="h2-title">Your Alert Rules</h2>
          <p class="sub-text">Default rule notifies you whenever a unit on your shortlist is taken. Add custom rules below.</p>
        </div>

        <div class="stack-sm">
          ${rules.map(r => `
            <div class="row-between" style="border-radius:12px;border:1px solid ${r.enabled ? "var(--primary)" : "var(--card-border)"};padding:12px 14px;background:${r.enabled ? "color-mix(in srgb, var(--primary) 10%, transparent)" : "var(--surface)"};">
              <div class="row-gap">
                <span style="font-weight:600;">${escapeHtml(r.label)}</span>
                ${r.is_default ? `<span class="pill pill-primary">Default</span>` : ""}
              </div>
              <div class="row-gap">
                <button type="button" class="btn btn-sm ${r.enabled ? "btn-primary" : ""}" onclick="toggleRule('${escapeHtml(r.id)}')">
                  ${r.enabled ? "ON" : "OFF"}
                </button>
                ${!r.is_preset ? `<button type="button" class="btn btn-sm" onclick="deleteCustomRule('${escapeHtml(r.id)}')" aria-label="Delete rule">✕</button>` : ""}
              </div>
            </div>
          `).join("")}
        </div>

        <div class="divider-top stack-sm">
          <div style="font-weight:700;">+ Add Custom Rule</div>
          <div class="row-gap" style="border:1px solid var(--card-border);background:var(--surface);border-radius:12px;padding:12px;">
            <span style="color:var(--muted);">Alert me when a unit is taken in</span>
            <select class="select-input" onchange="appState.newRuleBlock=this.value">
              <option value="ANY" ${appState.newRuleBlock === "ANY" ? "selected" : ""}>Any Block</option>
              <option value="446A" ${appState.newRuleBlock === "446A" ? "selected" : ""}>Block 446A</option>
              <option value="446B" ${appState.newRuleBlock === "446B" ? "selected" : ""}>Block 446B</option>
              <option value="447A" ${appState.newRuleBlock === "447A" ? "selected" : ""}>Block 447A</option>
              <option value="447B" ${appState.newRuleBlock === "447B" ? "selected" : ""}>Block 447B</option>
            </select>
            <span style="color:var(--muted);">on</span>
            <select class="select-input" onchange="appState.newRuleFloor=this.value">
              <option value="ANY" ${appState.newRuleFloor === "ANY" ? "selected" : ""}>Any Floor</option>
              <option value="HIGH" ${appState.newRuleFloor === "HIGH" ? "selected" : ""}>High Floors (#15–#19)</option>
              <option value="MID" ${appState.newRuleFloor === "MID" ? "selected" : ""}>Mid Floors (#09–#14)</option>
              <option value="LOW" ${appState.newRuleFloor === "LOW" ? "selected" : ""}>Low Floors (#02–#08)</option>
            </select>
            <button type="button" class="btn btn-primary btn-sm" style="margin-left:auto;" onclick="addCustomRule()">Add Rule</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderTrackerScreen() {
  const t = appState.tracker;
  const snap = t.snapshot;
  const units = t.units || [];
  const total = units.length;
  const taken = units.filter(u => u.taken).length;
  const avail = total - taken;
  const pctAvail = total ? Math.round((avail / total) * 100) : 0;
  const unitMap = getUnitMap();
  const shortlistTaken = (t.shortlist || []).filter(s => unitMap[s.unit_id]?.taken).length;
  const best = getBestAvailablePick();
  const activeRules = (t.rules || []).filter(r => r.enabled).length;
  const syncLabel = t.settings.auto_sync_minutes === "manual" ? "Manual sync" : `Auto-sync every ${t.settings.auto_sync_minutes} min`;

  return `
    <div class="tracker-wrap">
      <header class="card header-bar">
        <div>
          <div class="row-gap">
            <h1 class="h1-md">${escapeHtml(t.project.name)} · ${escapeHtml(t.flat_type.id)}</h1>
            <button type="button" class="btn btn-sm" onclick="openPickerScreen()">Switch Flat Type</button>
          </div>
          <p class="sub-text">
            ${appState.useDemoAdapter ? "Static Demo Snapshot (localStorage) · " : ""}Crowdsourced Sheet (unverified) · Sheet updated ${escapeHtml(snap.sheet_updated_at || "unknown")} · ${syncLabel} · Last synced ${escapeHtml(formatLocalTime(snap.synced_at))}
          </p>
        </div>

        <div class="header-actions">
          <button type="button" class="btn btn-sm" onclick="toggleTheme()">
            ${t.settings.theme === "dark" ? "☀️ Light" : "🌙 Dark"}
          </button>
          <button type="button" class="btn btn-sm" onclick="openSitePlanModal()">📄 Site Plan</button>
          <a class="btn btn-sm" href="${escapeHtml(t.project.brochure_url)}" target="_blank" rel="noopener noreferrer">Brochure PDF ↗</a>
          <button type="button" class="btn btn-primary" onclick="syncNow()" ${appState.syncing ? "disabled" : ""}>
            ${appState.syncing ? "Syncing..." : "↻ Sync Now"}
          </button>
        </div>
      </header>

      ${snap.last_attempt_status === "error" ? `
        <div class="card soft-warning" style="padding:12px 16px;">
          <strong>Last sync check had an issue:</strong> ${escapeHtml(snap.last_error || "Network error")} — showing your last saved snapshot safely.
        </div>
      ` : ""}

      <section class="overview-grid">
        <div class="card stat-card">
          <span class="eyebrow" style="color:var(--muted);">Available Units</span>
          <div class="row-gap" style="margin-top:8px;align-items:baseline;">
            <span class="stat-big" style="color:var(--success);">${avail}</span>
            <span class="sub-text" style="margin:0;font-weight:600;">of ${total}</span>
          </div>
          <p class="sub-text">${pctAvail}% remaining in ${escapeHtml(t.flat_type.id)}</p>
        </div>

        <div class="card stat-card">
          <span class="eyebrow" style="color:var(--muted);">Units Taken</span>
          <div class="row-gap" style="margin-top:8px;align-items:baseline;">
            <span class="stat-big" style="color:var(--error);">${taken}</span>
            <span class="sub-text" style="margin:0;font-weight:600;">taken</span>
          </div>
          <p class="sub-text">${shortlistTaken} from your shortlist</p>
        </div>

        <div class="card hero-card ${best ? "soft-success" : "soft-warning"}">
          <div class="row-between">
            <span class="eyebrow" style="color:var(--fg);">Your Top Available Pick</span>
            ${best ? `<span class="pill pill-success">Available</span>` : `<span class="pill pill-warning">Action Needed</span>`}
          </div>
          ${best ? `
            <div class="row-gap" style="margin-top:8px;align-items:baseline;">
              <span style="font-size:21px;font-weight:800;">#${best.rank} · Blk ${escapeHtml(best.unit.block)} ${escapeHtml(best.unit.floor)}-${escapeHtml(best.unit.stack)}</span>
              <span style="font-size:17px;font-weight:700;font-variant-numeric:tabular-nums;">${formatPrice(best.unit.price)}</span>
            </div>
            <p class="sub-text" style="color:var(--fg);opacity:0.85;">
              ${best.note ? `Note: "${escapeHtml(best.note)}"` : `Highest-ranked available unit on your ${escapeHtml(t.flat_type.id)} shortlist.`}
            </p>
          ` : `
            <div style="font-size:17px;font-weight:800;margin-top:8px;">No available units left in your shortlist</div>
            <p class="sub-text">Click any block on the site map below to add backup options.</p>
          `}
        </div>
      </section>

      <nav class="tab-strip">
        <button type="button" class="tab-btn ${appState.activeTab === "overview" ? "active" : ""}" onclick="appState.activeTab='overview';render();">
          Overview &amp; Shortlist
        </button>
        <button type="button" class="tab-btn ${appState.activeTab === "pace" ? "active" : ""}" onclick="appState.activeTab='pace';render();">
          Pace &amp; Availability
        </button>
        <button type="button" class="tab-btn ${appState.activeTab === "alerts" ? "active" : ""}" onclick="appState.activeTab='alerts';render();">
          Alert Rules (${activeRules})
        </button>
      </nav>

      <main>
        ${appState.activeTab === "overview"
          ? renderOverviewTab()
          : appState.activeTab === "pace"
            ? renderPaceTab()
            : renderAlertsTab()}
      </main>
    </div>
  `;
}

function render() {
  const root = document.getElementById("app");
  if (appState.screen === "picker") {
    root.innerHTML = renderPickerScreen();
  } else if (appState.screen === "tracker" && appState.tracker) {
    root.innerHTML = renderTrackerScreen();
  }
}

initApp();
