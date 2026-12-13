"use strict";

/**
 * Browser-only static demo adapter for GitHub Pages (when no Python /api server exists).
 * Loads bundled demo_snapshot.json and persists user changes in localStorage.
 */
(function (global) {
  const STORAGE_KEY = "hdb_tracker_demo_v1";
  let baseSnapshotPromise = null;

  function nowIso() {
    return new Date().toISOString();
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  async function loadBaseSnapshot() {
    if (!baseSnapshotPromise) {
      baseSnapshotPromise = fetch("demo_snapshot.json", { cache: "no-store" }).then((r) => {
        if (!r.ok) throw new Error(`Could not load demo_snapshot.json (${r.status})`);
        return r.json();
      });
    }
    return baseSnapshotPromise;
  }

  function getFloorBand(floorNum) {
    const n = Number(floorNum || 0);
    if (n >= 15) return "HIGH";
    if (n >= 9) return "MID";
    return "LOW";
  }

  function evaluateUnitTaken(unit, shortlistRank, rules) {
    const matched = [];
    const blk = String(unit.block || "").toUpperCase();
    const band = getFloorBand(unit.floor_num);
    for (const rule of rules || []) {
      if (!rule.enabled) continue;
      if (rule.rule_type === "shortlist_taken") {
        if (shortlistRank !== null && shortlistRank !== undefined) matched.push(rule);
      } else if (rule.rule_type === "any_taken") {
        matched.push(rule);
      } else if (rule.rule_type === "high_floor_taken") {
        if (band === "HIGH") matched.push(rule);
      } else if (rule.rule_type === "custom") {
        const bFilter = String(rule.block_filter || "ANY").toUpperCase();
        const fFilter = String(rule.floor_band || "ANY").toUpperCase();
        const blkOk = bFilter === "ANY" || bFilter === blk;
        const bandOk = fFilter === "ANY" || fFilter === band;
        if (blkOk && bandOk) matched.push(rule);
      }
    }
    return matched;
  }

  function buildNotificationPayload(projectName, flatType, unit, shortlistRank, nextBest, matchedRules, isSimulated) {
    const unitLabel = `Blk ${unit.block} ${unit.floor}-${unit.stack}`;
    const priceStr = "$" + Number(unit.price || 0).toLocaleString("en-SG");
    const prefix = isSimulated ? "[Test] " : "";

    if (shortlistRank !== null && shortlistRank !== undefined) {
      const title = `${prefix}Shortlisted #${shortlistRank} Taken: ${unitLabel}`;
      let body;
      if (nextBest) {
        const nb = nextBest.unit;
        const nbPrice = "$" + Number(nb.price || 0).toLocaleString("en-SG");
        body = `Your next best available pick is #${nextBest.rank}: Blk ${nb.block} ${nb.floor}-${nb.stack} (${nbPrice}).`;
      } else {
        body = `${unitLabel} (${priceStr}) was taken. You have no available backup units left on your shortlist.`;
      }
      return {
        title,
        body,
        tone: "error",
        unit_id: unit.unit_id,
        is_shortlist: true,
        is_simulated: Boolean(isSimulated),
        matched_rule_ids: matchedRules.map((r) => r.id)
      };
    }

    const ruleNames = matchedRules.slice(0, 2).map((r) => r.label).join(", ");
    return {
      title: `${prefix}${projectName} (${flatType}) Update: ${unitLabel} Taken`,
      body: `${unitLabel} (${priceStr}) is now taken. Matched: ${ruleNames}.`,
      tone: "warning",
      unit_id: unit.unit_id,
      is_shortlist: false,
      is_simulated: Boolean(isSimulated),
      matched_rule_ids: matchedRules.map((r) => r.id)
    };
  }

  function recomputeDerived(store) {
    const settings = store.settings;
    for (const [key, st] of Object.entries(store.states)) {
      st.settings = clone(settings);
      let takenCount = 0;
      let hasSim = false;
      for (const u of st.units) {
        if (u.is_simulated) {
          u.taken = true;
          hasSim = true;
        } else {
          u.taken = Boolean(u.real_taken);
        }
        if (u.taken) takenCount += 1;
      }
      st.snapshot.total_units = st.units.length;
      st.snapshot.taken_units = takenCount;
      st.snapshot.available_units = st.units.length - takenCount;
      st.has_simulated = hasSim;

      const [pid, ftId] = key.split("::");
      const proj = (store.projects_summary.projects || []).find((p) => p.id === pid);
      const ft = proj && (proj.flat_types || []).find((f) => f.id === ftId);
      if (ft) {
        ft.total_units = st.snapshot.total_units;
        ft.taken_units = st.snapshot.taken_units;
        ft.available_units = st.snapshot.available_units;
        ft.shortlist_count = (st.shortlist || []).length;
      }
    }
    store.projects_summary.settings = clone(settings);
  }

  async function getStore() {
    const base = await loadBaseSnapshot();
    try {
      const raw = global.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.generated_at === base.generated_at && parsed.states) {
          recomputeDerived(parsed);
          return parsed;
        }
      }
    } catch (_err) {
      // Fall back to fresh snapshot clone
    }
    const fresh = clone(base);
    fresh.settings = clone(fresh.projects_summary.settings);
    recomputeDerived(fresh);
    saveStore(fresh);
    return fresh;
  }

  function saveStore(store) {
    try {
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch (_err) {
      // Ignore storage quota errors in private browsing
    }
  }

  function stateKey(pid, ft) {
    return `${pid}::${ft}`;
  }

  function getStateOrThrow(store, pid, ft) {
    const key = stateKey(pid, ft);
    const st = store.states[key];
    if (!st) throw new Error(`Unknown project/flat type: ${key}`);
    return st;
  }

  function normalizeShortlistRanks(st) {
    st.shortlist.forEach((item, idx) => {
      item.rank_order = idx + 1;
    });
  }

  function formatRuleLabel(blockFilter, floorBand) {
    const blkText = blockFilter === "ANY" ? "Any block" : `Block ${blockFilter}`;
    const bandLabels = {
      ANY: "any floor",
      HIGH: "high floors (#15–#19)",
      MID: "mid floors (#09–#14)",
      LOW: "low floors (#02–#08)"
    };
    return `${blkText} on ${bandLabels[floorBand] || floorBand} is taken`;
  }

  async function handle(rawPath, options = {}) {
    const store = await getStore();
    const url = new URL(rawPath, "http://localhost");
    const path = url.pathname;
    const method = String(options.method || "GET").toUpperCase();
    const body = options.body ? JSON.parse(options.body) : {};

    const activePid = body.project_id || url.searchParams.get("project") || store.settings.active_project;
    const activeFt = body.flat_type || url.searchParams.get("flat_type") || store.settings.active_flat_type;

    if (method === "GET" && path === "/api/projects") {
      recomputeDerived(store);
      return clone(store.projects_summary);
    }

    if (method === "GET" && path === "/api/state") {
      recomputeDerived(store);
      return clone(getStateOrThrow(store, activePid, activeFt));
    }

    if (method === "POST" && path === "/api/settings") {
      Object.assign(store.settings, body);
      recomputeDerived(store);
      saveStore(store);
      return { settings: clone(store.settings) };
    }

    if (method === "POST" && path === "/api/sync") {
      const st = getStateOrThrow(store, activePid, activeFt);
      recomputeDerived(store);
      saveStore(store);
      return {
        sync_result: {
          ok: true,
          static_demo: true,
          newly_taken: [],
          triggered_alerts: []
        },
        state: clone(st)
      };
    }

    if (method === "POST" && path === "/api/shortlist/toggle") {
      const st = getStateOrThrow(store, activePid, activeFt);
      const unitId = body.unit_id;
      const idx = st.shortlist.findIndex((s) => s.unit_id === unitId);
      let added;
      if (idx >= 0) {
        st.shortlist.splice(idx, 1);
        added = false;
      } else {
        st.shortlist.push({
          unit_id: unitId,
          rank_order: st.shortlist.length + 1,
          note: "",
          added_at: nowIso()
        });
        added = true;
      }
      normalizeShortlistRanks(st);
      recomputeDerived(store);
      saveStore(store);
      return { added, shortlist: clone(st.shortlist) };
    }

    if (method === "POST" && path === "/api/shortlist/reorder") {
      const st = getStateOrThrow(store, activePid, activeFt);
      if (Array.isArray(body.unit_ids)) {
        const byId = new Map(st.shortlist.map((s) => [s.unit_id, s]));
        const reordered = [];
        for (const id of body.unit_ids) {
          if (byId.has(id)) {
            reordered.push(byId.get(id));
            byId.delete(id);
          }
        }
        for (const leftover of byId.values()) reordered.push(leftover);
        st.shortlist = reordered;
      } else if (body.unit_id && body.direction) {
        const idx = st.shortlist.findIndex((s) => s.unit_id === body.unit_id);
        const swapIdx = body.direction === "up" ? idx - 1 : idx + 1;
        if (idx >= 0 && swapIdx >= 0 && swapIdx < st.shortlist.length) {
          const tmp = st.shortlist[idx];
          st.shortlist[idx] = st.shortlist[swapIdx];
          st.shortlist[swapIdx] = tmp;
        }
      }
      normalizeShortlistRanks(st);
      recomputeDerived(store);
      saveStore(store);
      return { shortlist: clone(st.shortlist) };
    }

    if (method === "POST" && path === "/api/shortlist/note") {
      const st = getStateOrThrow(store, activePid, activeFt);
      const item = st.shortlist.find((s) => s.unit_id === body.unit_id);
      if (item) item.note = String(body.note || "");
      saveStore(store);
      return { shortlist: clone(st.shortlist) };
    }

    if (method === "POST" && path === "/api/rules") {
      const st = getStateOrThrow(store, activePid, activeFt);
      const blk = String(body.block_filter || "ANY").toUpperCase();
      const band = String(body.floor_band || "ANY").toUpperCase();
      const rule = {
        id: `${activePid}:${activeFt}:custom:${Date.now()}`,
        project_id: activePid,
        flat_type: activeFt,
        rule_type: "custom",
        label: formatRuleLabel(blk, band),
        block_filter: blk,
        floor_band: band,
        is_default: false,
        is_preset: false,
        enabled: true,
        created_at: nowIso()
      };
      st.rules.push(rule);
      saveStore(store);
      return { rule: clone(rule), rules: clone(st.rules) };
    }

    if (method === "POST" && path === "/api/rules/toggle") {
      const st = getStateOrThrow(store, activePid, activeFt);
      const rule = st.rules.find((r) => r.id === body.rule_id);
      if (!rule) throw new Error("Rule not found");
      rule.enabled = !rule.enabled;
      saveStore(store);
      return { rule: clone(rule), rules: clone(st.rules) };
    }

    if (method === "DELETE" && path.startsWith("/api/rules/")) {
      const ruleId = decodeURIComponent(path.slice("/api/rules/".length));
      for (const st of Object.values(store.states)) {
        const idx = st.rules.findIndex((r) => r.id === ruleId && !r.is_preset);
        if (idx >= 0) {
          st.rules.splice(idx, 1);
          saveStore(store);
          return { deleted: true };
        }
      }
      throw new Error("Rule not found or cannot delete preset rule");
    }

    if (method === "POST" && path === "/api/simulate/take-top") {
      const st = getStateOrThrow(store, activePid, activeFt);
      const unitMap = new Map(st.units.map((u) => [u.unit_id, u]));
      let targetEntry = null;
      let targetUnit = null;
      for (const entry of st.shortlist) {
        const u = unitMap.get(entry.unit_id);
        if (u && !u.taken) {
          targetEntry = entry;
          targetUnit = u;
          break;
        }
      }
      if (!targetUnit) {
        return {
          simulation: {
            ok: false,
            message: "No available units left on your shortlist to simulate."
          },
          state: clone(st)
        };
      }

      const ts = nowIso();
      targetUnit.is_simulated = true;
      targetUnit.simulated_at = ts;
      targetUnit.taken = true;

      let nextBest = null;
      for (const entry of st.shortlist) {
        const u = unitMap.get(entry.unit_id);
        if (u && !u.taken) {
          nextBest = { rank: entry.rank_order, unit: u };
          break;
        }
      }

      const matched = evaluateUnitTaken(targetUnit, targetEntry.rank_order, st.rules);
      const nextEventId = (st.events || []).reduce((m, e) => Math.max(m, Number(e.id || 0)), 0) + 1;
      st.events.unshift({
        id: nextEventId,
        project_id: activePid,
        flat_type: activeFt,
        unit_id: targetUnit.unit_id,
        event_type: "unit_taken",
        detected_at: ts,
        source: "Test Simulation",
        is_shortlist: true,
        matched_rules: matched.map((r) => r.id),
        is_simulated: true
      });

      recomputeDerived(store);
      saveStore(store);
      const alert = buildNotificationPayload(
        st.project.name,
        activeFt,
        targetUnit,
        targetEntry.rank_order,
        nextBest,
        matched,
        true
      );
      return {
        simulation: {
          ok: true,
          simulated_unit_id: targetUnit.unit_id,
          triggered_alerts: [alert]
        },
        state: clone(st)
      };
    }

    if (method === "POST" && path === "/api/simulate/reset") {
      const st = getStateOrThrow(store, activePid, activeFt);
      for (const u of st.units) {
        u.is_simulated = false;
        u.simulated_at = null;
        u.taken = Boolean(u.real_taken);
      }
      st.events = (st.events || []).filter((e) => !e.is_simulated);
      recomputeDerived(store);
      saveStore(store);
      return { state: clone(st) };
    }

    throw new Error(`Unknown demo API endpoint: ${method} ${path}`);
  }

  global.DemoAdapter = { handle };
})(window);
