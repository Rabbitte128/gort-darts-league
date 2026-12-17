// Team sheet page: teamsheet.html?league=a&id=1
// Public view of each team's doubles & singles line-up for one match.
// Signed-in admins (same account as the Admin Portal) can enter/edit the sheets.
// Stored in Firestore collection "teamsheets", document id "<league>_<fixtureId>".
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, deleteDoc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const root = document.querySelector("#teamsheet");
const SLOTS = 6;
// Used when a team is short and that game isn't played.
const NA = "N/A";

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function emptySheet() {
  return { doubles: [["", ""], ["", ""], ["", ""]], singles: Array(SLOTS).fill("") };
}

function normaliseSheet(s) {
  const base = emptySheet();
  if (!s) return base;
  (s.doubles || []).slice(0, 3).forEach((pair, i) => {
    // Firestore can't store nested arrays, so pairs are saved as {p1, p2}.
    base.doubles[i] = Array.isArray(pair) ? [pair[0] || "", pair[1] || ""] : [pair?.p1 || "", pair?.p2 || ""];
  });
  (s.singles || []).slice(0, SLOTS).forEach((p, i) => { base.singles[i] = p || ""; });
  return base;
}

function isSheetEmpty(s) {
  return s.doubles.flat().every(p => !p) && s.singles.every(p => !p);
}

/* ---------- find the match ---------- */

const params = new URLSearchParams(location.search);
const leagueKey = params.get("league");
const fixtureId = Number(params.get("id"));
const league = LEAGUE_DATA[leagueKey];
const fixture = league?.fixtures.find(f => f.id === fixtureId);
const docId = `${leagueKey}_${fixtureId}`;

if (!fixture || fixture.home === "BYE" || fixture.away === "BYE") {
  root.innerHTML = `<div class="empty-state"><h2>Match not found</h2><p>Go back to the results and pick a match.</p></div>`;
  throw new Error("Match not found");
}

const folder = leagueKey === "b" ? "b-league" : "a-league";
document.querySelector("#ts-back").href = `../${folder}/results.html`;
document.querySelector("#ts-eyebrow").textContent = `${league.label} · Week ${fixture.week}`;
document.querySelector("#ts-title").textContent = `${fixture.home} v ${fixture.away}`;
document.title = `${fixture.home} v ${fixture.away} Team Sheets | Gort Darts League`;

/* ---------- Firebase ---------- */

let db = null, auth = null, isAdmin = false;
let sheets = { home: emptySheet(), away: emptySheet() };

if (typeof FIREBASE_CONFIG !== "undefined" && FIREBASE_CONFIG.projectId) {
  const app = initializeApp(FIREBASE_CONFIG);
  db = getFirestore(app);
  auth = getAuth(app);
}

async function loadSheets() {
  if (!db) return;
  try {
    const snap = await getDoc(doc(db, "teamsheets", docId));
    if (snap.exists()) {
      const data = snap.data();
      sheets = { home: normaliseSheet(data.home), away: normaliseSheet(data.away) };
    }
  } catch (err) {
    console.warn("Could not load team sheets.", err);
  }
}

/* ---------- view ---------- */

function sheetView(team, sheet) {
  if (isSheetEmpty(sheet)) {
    return `<div class="ts-card"><h2>${esc(team)}</h2><p class="portal-muted">Team sheet not submitted yet.</p></div>`;
  }
  const show = p => p === NA ? `<span class="portal-muted">N/A – not played</span>`
    : p ? esc(p) : `<span class="portal-muted">—</span>`;
  return `<div class="ts-card">
    <h2>${esc(team)}</h2>
    <h3>Doubles</h3>
    <ol class="ts-list">
      ${sheet.doubles.map(([a, b]) => a === NA || b === NA
        ? `<li>${show(NA)}</li>`
        : `<li>${show(a)} <span class="ts-amp">&amp;</span> ${show(b)}</li>`).join("")}
    </ol>
    <h3>Singles</h3>
    <ol class="ts-list">
      ${sheet.singles.map(p => `<li>${show(p)}</li>`).join("")}
    </ol>
  </div>`;
}

function render() {
  const score = typeof fixture.hs === "number" && typeof fixture.as === "number"
    ? `${fixture.hs} - ${fixture.as}` : "v";
  document.querySelector("#ts-subtitle").textContent = `${fixture.date} · ${fixture.home} ${score} ${fixture.away}`;

  root.innerHTML = `
    <div class="ts-grid">
      ${sheetView(fixture.home, sheets.home)}
      ${sheetView(fixture.away, sheets.away)}
    </div>
    ${isAdmin ? `<div class="ts-actions"><button class="button primary" type="button" id="ts-edit">Edit team sheets</button></div>` : ""}`;

  root.querySelector("#ts-edit")?.addEventListener("click", renderEditor);
}

/* ---------- editor (admins) ---------- */

function playerSelect(team, cls, selected) {
  const players = TEAM_DATA[team]?.players || [];
  const list = selected && selected !== NA && !players.includes(selected) ? [...players, selected] : players;
  return `<select class="${cls}" aria-label="Player">
    <option value="">Select player…</option>
    <option value="${NA}" ${selected === NA ? "selected" : ""}>N/A – game not played</option>
    ${list.map(p => `<option value="${esc(p)}" ${p === selected ? "selected" : ""}>${esc(p)}</option>`).join("")}
  </select>`;
}

function sheetEditor(side, team, sheet) {
  return `<div class="ts-card" data-side="${side}">
    <h2>${esc(team)}</h2>
    <h3>Doubles</h3>
    ${sheet.doubles.map(([a, b], i) => `
      <div class="ts-row"><span class="ts-num">${i + 1}.</span>
        ${playerSelect(team, "ts-double", a)} <span class="ts-amp">&amp;</span> ${playerSelect(team, "ts-double", b)}
      </div>`).join("")}
    <h3>Singles</h3>
    ${sheet.singles.map((p, i) => `
      <div class="ts-row"><span class="ts-num">${i + 1}.</span>${playerSelect(team, "ts-single", p)}</div>`).join("")}
  </div>`;
}

function readSheet(card) {
  const d = [...card.querySelectorAll(".ts-double")].map(s => s.value);
  return {
    // If either player in a pair is N/A, the whole doubles game isn't played.
    doubles: [[d[0], d[1]], [d[2], d[3]], [d[4], d[5]]]
      .map(pair => pair.includes(NA) ? [NA, NA] : pair),
    singles: [...card.querySelectorAll(".ts-single")].map(s => s.value)
  };
}

// Rules: a player may play only 1 doubles game and 1 singles game.
function validate(team, sheet) {
  const real = p => p && p !== NA;
  const doubles = sheet.doubles.flat().filter(real);
  const singles = sheet.singles.filter(real);
  const dupe = list => list.find((p, i) => list.indexOf(p) !== i);
  const d = dupe(doubles);
  if (d) return `${team}: ${d} is picked for more than one doubles game.`;
  const s = dupe(singles);
  if (s) return `${team}: ${s} is picked for more than one singles game.`;
  const half = sheet.doubles.find(([a, b]) => !!a !== !!b);
  if (half) return `${team}: each doubles pair needs two players.`;
  return null;
}

function renderEditor() {
  root.innerHTML = `
    <form id="ts-form">
      <div class="ts-grid">
        ${sheetEditor("home", fixture.home, sheets.home)}
        ${sheetEditor("away", fixture.away, sheets.away)}
      </div>
      <p class="portal-muted">Pick 6 players for doubles and 6 for singles. Each player can play only one doubles and one singles game. Choose N/A if a team is short and that game isn't played.</p>
      <div id="portal-message"></div>
      <div class="ts-actions">
        <button class="button" type="button" id="ts-cancel">Cancel</button>
        <button class="button primary" type="submit">Save team sheets</button>
      </div>
    </form>`;

  root.querySelector("#ts-cancel").addEventListener("click", render);
  root.querySelector("#ts-form").addEventListener("submit", async e => {
    e.preventDefault();
    const home = readSheet(root.querySelector('[data-side="home"]'));
    const away = readSheet(root.querySelector('[data-side="away"]'));
    const error = validate(fixture.home, home) || validate(fixture.away, away);
    const box = root.querySelector("#portal-message");
    if (error) {
      box.innerHTML = `<div class="portal-alert error">${esc(error)}</div>`;
      return;
    }
    const toDoc = s => ({ doubles: s.doubles.map(([p1, p2]) => ({ p1, p2 })), singles: s.singles });
    try {
      const ref = doc(db, "teamsheets", docId);
      if (isSheetEmpty(home) && isSheetEmpty(away)) {
        await deleteDoc(ref);
      } else {
        await setDoc(ref, {
          league: leagueKey, fixtureId,
          home: toDoc(home), away: toDoc(away),
          updatedBy: auth.currentUser.uid, updatedAt: serverTimestamp()
        });
      }
      sheets = { home, away };
      render();
    } catch (err) {
      console.error(err);
      box.innerHTML = `<div class="portal-alert error">Could not save: ${esc(err?.code === "permission-denied"
        ? "permission denied. Check the Firestore rules allow admins to write to 'teamsheets'."
        : err?.message || err)}</div>`;
    }
  });
}

/* ---------- start ---------- */

await window.RESULTS_READY;
root.innerHTML = `<p class="portal-muted">Loading…</p>`;
await loadSheets();
render();

if (auth) {
  onAuthStateChanged(auth, async user => {
    isAdmin = false;
    if (user) {
      try {
        const snap = await getDoc(doc(db, "users", user.uid));
        isAdmin = snap.exists() && snap.data().role === "admin";
      } catch { /* not admin */ }
    }
    render();
  });
}
