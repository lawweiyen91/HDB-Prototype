# Tester's Collaborative UAT Plan — Woodgrove Acres BTO Tracker

Welcome to our hands-on walkthrough! The goal of this test session is not just to check that buttons work, but to test **how the product feels** for someone preparing for flat selection.

As you try each scenario below, note anything that feels confusing, crowded, or missing so we can refine it right away.

---

## Before You Start
1. Open a terminal in the project root folder and run:
   ```powershell
   python app.py
   ```
2. Open your browser to `http://localhost:8000`.

---

## Scenario 1: First-Time Onboarding & Simplicity
- **Steps:**
  1. On the welcome screen, inspect **Woodgrove Acres** and the **4-Room** / **5-Room** cards (plus the muted 2-Room Flexi / 3-Room placeholders).
  2. Select your desired flat type (e.g., **5-Room Flat**) and click **Open 5-Room Tracker →**.
- **Check:**
  - Does the screen feel calm and uncluttered?
  - Are the available/taken counts clear at a glance?
  - *Feel question:* Would a non-tech-savvy parent or relative immediately understand what to click first?

---

## Scenario 2: Brochure 3D Site Map → Pseudo-3D Block Layout → Shortlist
- **Steps:**
  1. Confirm the tracker opens on **🗺️ Site Map (By Block)**.
  2. Hover over **Blk 446A**, **Blk 446B**, **Blk 447A**, and **Blk 447B** on the 3D map (or the cards below it) and check the surrounding landmarks (**Future Bus Shelter**, **Woodgrove Ave**, **Future Park**, **SLE**).
  3. Click **📄 Official Brochure Plan** to verify the original HDB site plan image opens cleanly in a modal, then close it.
  4. Click into **Block 447A** — verify it opens on **🏢 3D Block Layout** showing:
     - **5-Room / 4-Room** units (matching your chosen flat type) in **Green (Available)** or **Red (Taken)**, clickable.
     - Other flat types (**2R**, **3R**, **Rental**, **4R/5R**) in **Grey** and **unselectable**.
     - Clearly labeled **🛗 LIFT**, **CHUTE**, and **STAIR** markers.
  5. Use the **Floor** rail on the right (`▲` / `▼` or floor pills) to move between `#19` and `#02`, click a green or red stack prism to confirm it immediately adds/removes that unit in **My Ranked Shortlist** (and updates the inspector card + proximity hints below).
  6. Visit **Block 447B** and select Floor `#17` (or `#18`) — verify the 15-storey East wing (`729`, `731`, `741`, `733`, `735`, `737`, `739`) drops down as **Roof** caps while the 18-storey West wing remains selectable!
  7. Toggle to **▦ Simplified Table** inside the block view to verify the table option works cleanly, then switch back.
- **Check:**
  - Can you easily tell where your desired stacks sit relative to the lift lobby, refuse chute, and staircases?
  - Are non-relevant grey stacks clearly unselectable while still giving spatial context?
  - Does switching between **3D Block Layout** and **Simplified Table** feel intuitive?

---

## Scenario 3: Ranked Shortlist, Reordering & All Blocks Grid Toggle
- **Steps:**
  1. In **My Ranked Shortlist** (right panel), use **↑ / ↓** to reorder your picks so your #1 ideal flat is at the top.
  2. Type a short personal note on one unit (e.g., *"unblocked view"*), then **refresh the browser page (F5)**.
  3. Toggle the top view switcher to **⊞ All Blocks Grid** and test the **Available only** and **Shortlist only** filters.
  4. Click **Switch Flat Type** in the header and open **4-Room**, add a unit there, and confirm **4-Room** and **5-Room** keep completely separate ranked lists.
- **Check:**
  - After refreshing (`F5`), did your ranked list, notes, and flat type choice persist in local SQLite?
  - Does switching between **Site Map** and **All Blocks Grid** feel effortless?

---

## Scenario 4: Simulating a Taken Unit & Real Browser Push Notifications
- **Steps:**
  1. Open the **Alert Rules** tab.
  2. Click **Enable** beside *Browser Push Alerts* (if prompted by Chrome/Edge, allow notifications).
  3. Click **Send Test Alert** to confirm both the browser notification and in-app toast appear.
  4. Return to **Overview & Shortlist** and click **Simulate Top Pick Taken** in the right sidebar.
- **Check:**
  - Did your `#1` unit immediately show as **Simulated Taken** (strikethrough + red badge, *not* deleted from your list)?
  - Did the **Your Top Available Pick** hero card at the top immediately update to your `#2` unit?
  - Did the browser notification name both the taken unit and your next best available pick?
  - Open **Pace & Availability** to confirm the simulated event shows up cleanly in the log, then click **Reset Simulation** to restore real sheet numbers.

---

## Scenario 5: Live Manual Sync & Custom Alert Rules
- **Steps:**
  1. Click **↻ Sync Now** in the top-right header and confirm the timestamp updates cleanly.
  2. In **Alert Rules**, confirm Auto-Sync is set to **Every 30 min** and the default rule (*"Any unit on my shortlist is taken"*) is **ON**.
  3. Create a custom rule (e.g., *Block 447A on High Floors (#15–#19)*), toggle it **OFF/ON**, and delete it.
- **Check:**
  - Do the sync timestamps clearly convey that the data is crowdsourced/unverified?

---

## Feedback Notes (To Discuss Together)
- Anything that felt too small to read or hard to click?
- Any label or wording that felt confusing?
- Any extra metric or filter you wish was right in front of you?
