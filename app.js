// =====================================================================
//  Appli InfoConcept : InfoPlanning + InfoStock (+ InfoPaie plus tard)
// =====================================================================
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.110.9/+esm";
import * as CFG from "./config.js";
const { SUPABASE_URL, SUPABASE_ANON_KEY, JOB_TYPES } = CFG;
const STOCK_MODE = CFG.STOCK_MODE || (CFG.STOCK_ENABLED === false ? "simple" : "complet");
const STOCK = STOCK_MODE === "complet";   // stock chiffré, pointage, matériel prévu
const STOCK_LITE = STOCK_MODE === "simple"; // liste des produits + signalements
const SIGN = CFG.SIGNATURE_ENABLED === true;  // signature du client (mise de côté pour l'instant)

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// ---------- État ----------
let me = null;              // profil connecté
let profiles = [];          // tous les profils (pour afficher les noms)
let current = "accueil";    // module affiché
let weekOffset = 0;         // 0 = semaine en cours
let techFilter = "all";
let selDay = "";            // jour affiché sur téléphone dans la semaine
let stockSearch = "";
let refreshTimer = null;

// ---------- Outils ----------
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const isAdmin = () => me?.role === "admin";
const nameOf = (id) => profiles.find((p) => p.id === id)?.full_name || "Non attribué";
const teamList = () => profiles.filter((p) => (p.role === "tech" || p.role === "admin") && !p.hidden);
const techs = teamList;
// Équipe d'une intervention : le technicien principal + ceux qui l'accompagnent
// Poste / caisse concernée (utile chez un client avec plusieurs caisses)
const typeLabel = (j) => j.type + (j.poste ? ` · ${j.poste}` : "");
// ---------- Durée des interventions ----------
const durMin = (j) => (j.started_at && j.done_at) ? Math.round((new Date(j.done_at) - new Date(j.started_at)) / 6e4) : null;
const okDur = (m) => m != null && m >= 5 && m <= 12 * 60;   // on écarte les oublis (démarrée la veille, terminée en 1 min…)
const fmtDur = (m) => m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? " " + String(m % 60).padStart(2, "0") : ""}`;
const median = (a) => { const b = [...a].sort((x, y) => x - y); const k = b.length >> 1; return b.length % 2 ? b[k] : Math.round((b[k - 1] + b[k]) / 2); };
const estCache = {};
// Durée habituelle d'un type d'intervention : médiane des 40 dernières terminées (au moins 3)
async function estimateFor(type) {
  if (estCache[type] !== undefined) return estCache[type];
  const { data } = await sb.from("jobs").select("started_at, done_at").eq("type", type).eq("status", "done").order("done_at", { ascending: false }).limit(40);
  const mins = (data || []).map(durMin).filter(okDur);
  return (estCache[type] = mins.length >= 3 ? { min: median(mins), n: mins.length } : null);
}

const crewOf = (j) => [j.tech_id, ...(j.mates || [])].filter((id, k, a) => id && a.indexOf(id) === k);
const onJob = (j, uid) => j.tech_id === uid || (j.mates || []).includes(uid);
const crewNames = (j) => crewOf(j).map(nameOf).join(" + ") || "Non attribué";
// Couleurs des techniciens (choisies par l'admin dans Équipe, sinon une couleur par défaut)
const TECH_COLORS = ["#2563eb", "#16a34a", "#ea580c", "#dc2626", "#9333ea", "#0891b2", "#db2777", "#ca8a04", "#4f46e5", "#0f766e", "#65a30d", "#78716c"];
function colorOf(id) {
  const p = profiles.find((x) => x.id === id);
  if (p?.color) return p.color;
  let h = 0; for (const c of String(id || "")) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return TECH_COLORS[h % TECH_COLORS.length];
}
const initialOf = (id) => (nameOf(id) || "?").trim().charAt(0).toUpperCase();
const photoOf = new Map();   // id -> adresse locale de la photo de profil
const avatar = (id, big = false) => `<span class="tav${big ? " big" : ""}${photoOf.has(id) ? " ph" : ""}" style="--tc:${colorOf(id)}" title="${esc(nameOf(id))}">${photoOf.has(id) ? `<img src="${photoOf.get(id)}" alt="">` : esc(initialOf(id))}</span>`;
function setPhoto(id, dataUrl) {
  if (photoOf.has(id)) { const old = photoOf.get(id); setTimeout(() => URL.revokeObjectURL(old), 5000); photoOf.delete(id); }
  if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(dataUrl || "")) return;
  const bin = atob(dataUrl.split(",")[1]), bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  photoOf.set(id, URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" })));
}
let avatarChannel = null;
async function loadAvatars() {
  const { data, error } = await sb.from("avatars").select("user_id, photo");
  if (error) return;   // 27-photos-profil.sql pas encore lancé : on garde les initiales
  data.forEach((a) => setPhoto(a.user_id, a.photo));
  drawMe();
  if (!avatarChannel) avatarChannel = sb.channel("infoconcept-avatars")
    .on("postgres_changes", { event: "*", schema: "public", table: "avatars" }, (p) => {
      const id = p.new?.user_id || p.old?.user_id; if (!id) return;
      setPhoto(id, p.new?.photo); drawMe();
      if (!$("#backdrop").classList.contains("open") && !dragging) go();
    }).subscribe();
}
function drawMe() {
  const b = $("#me-name"); if (!b || !me) return;
  b.innerHTML = `${avatar(me.id, true)}<span><b>${esc(me.full_name)}</b><small>${isAdmin() ? "Admin" : "Technicien"}</small></span>`;
}
// Photo carrée 192 px, centrée
async function squarePhoto(file) {
  let src;
  try { src = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch (e) { throw new Error("Cette image n'est pas lisible. Essaie avec une autre photo."); }
  const n = Math.min(src.width, src.height), c = document.createElement("canvas"); c.width = c.height = 192;
  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, 192, 192); x.imageSmoothingQuality = "high";
  x.drawImage(src, (src.width - n) / 2, (src.height - n) * 0.4, n, n, 0, 0, 192, 192);
  let q = 0.85, url = c.toDataURL("image/jpeg", q);
  while (url.length > 60000 && q > 0.4) url = c.toDataURL("image/jpeg", (q -= 0.12));
  return url;
}
function openMe() {
  openModal(`<div class="row"><h2>Ma photo de profil</h2><button type="button" class="icon-btn" id="me-x" aria-label="Fermer">${ICON.close}</button></div>
    <div class="me-photo">${avatar(me.id, true)}<p>Elle remplace ton initiale partout dans l'appli : planning, équipe et fil. Toute l'équipe la voit.</p></div>
    <p class="error" id="me-err"></p>
    <div class="foot">${photoOf.has(me.id) ? `<button class="btn ghost danger left" id="me-del">Retirer ma photo</button>` : ""}
      <label class="btn primary" id="me-pick"><input type="file" accept="image/*" hidden id="me-file"><span>${photoOf.has(me.id) ? "Changer de photo" : "Choisir une photo"}</span></label></div>`);
  $("#me-x").onclick = closeModal;
  const says = (e) => ($("#me-err").textContent = /avatars/.test(e.message) && /exist|find|schema/i.test(e.message) ? "Mise à jour à faire côté serveur (27-photos-profil.sql)." : e.message);
  $("#me-file").onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    $("#me-pick span").textContent = "Envoi…"; $("#me-err").textContent = "";
    try {
      const photo = await squarePhoto(f);
      const { error } = await sb.from("avatars").upsert({ user_id: me.id, photo, updated_at: new Date().toISOString() });
      if (error) throw error;
      setPhoto(me.id, photo); drawMe(); closeModal(); toast("Photo enregistrée"); go();
    } catch (err) { says(err); $("#me-pick span").textContent = "Choisir une photo"; }
  };
  const del = $("#me-del"); if (del) del.onclick = async () => {
    const { error } = await sb.from("avatars").delete().eq("user_id", me.id);
    if (error) return says(error);
    setPhoto(me.id, null); drawMe(); closeModal(); toast("Photo retirée"); go();
  };
}
const crewHTML = (j) => { const c = crewOf(j); return `<span class="crew">${c.map((id) => avatar(id)).join("")}<span class="crew-n">${esc(c.length > 1 ? c.map((id) => nameOf(id).split(" ")[0]).join(" + ") : crewNames(j))}</span></span>`; };
const STATUS = { todo: "À faire", doing: "En cours", done: "Terminé" };
const LEVEL = { ok: "OK", low: "Stock bas", out: "Rupture" };
const level = (i) => (i.qty <= 0 ? "out" : i.qty < i.min_qty ? "low" : "ok");
const DAYS = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"];

// Jours fériés en France (métropole), calculés pour n'importe quelle année
const holidayCache = {};
function holidaysOf(y) {
  if (holidayCache[y]) return holidayCache[y];
  // Dimanche de Pâques (algorithme de Meeus / Butcher)
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25),
    g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4,
    l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
    month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  const easter = new Date(y, month - 1, day);
  const plus = (n) => ymd(new Date(y, month - 1, day + n));
  return (holidayCache[y] = {
    [`${y}-01-01`]: "Jour de l'an", [plus(1)]: "Lundi de Pâques", [`${y}-05-01`]: "Fête du Travail",
    [`${y}-05-08`]: "Victoire 1945", [plus(39)]: "Ascension", [plus(50)]: "Lundi de Pentecôte",
    [`${y}-07-14`]: "Fête nationale", [`${y}-08-15`]: "Assomption", [`${y}-11-01`]: "Toussaint",
    [`${y}-11-11`]: "Armistice 1918", [`${y}-12-25`]: "Noël",
  });
}
const holidayOf = (ds) => holidaysOf(+ds.slice(0, 4))[ds] || "";

function ymd(d) { // date locale -> "2026-11-23" (sans décalage UTC)
  const z = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}
function parseYmd(s) { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); }
function mondayOf(offset = 0) {
  const d = new Date(); d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + offset * 7);
  return d;
}
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
const fmtShort = (d) => d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" });
const fmtLong = (d) => d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
const fmtDateTime = (s) => new Date(s).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const hhmm = (t) => (t || "").slice(0, 5);

function toast(text) {
  const el = $("#toast"); el.textContent = text; el.classList.add("show");
  clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove("show"), 2600);
}
function fail(error, fallback = "Une erreur est survenue") {
  console.error(error);
  toast(error?.message ? error.message : fallback);
}

// ---------- Icônes ----------
const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  today: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  more: svg('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  phone: svg('<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>'),
  pin: svg('<path d="M12 21s7-6 7-11a7 7 0 1 0-14 0c0 5 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  prev: svg('<path d="M15 5l-7 7 7 7"/>'),
  next: svg('<path d="M9 5l7 7-7 7"/>'),
  home: svg('<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>'),
  book: svg('<path d="M4 5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5"/><path d="M9 7h6M9 11h6"/>'),
  store: svg('<path d="M4 9l1.5-5h13L20 9"/><path d="M4 9a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0A2.7 2.7 0 0 0 20 9"/><path d="M5 11.5V20h14v-8.5"/><path d="M10 20v-5h4v5"/>'),
  calendar: svg('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>'),
  box: svg('<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>'),
  history: svg('<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/><path d="M12 8v4l3 2"/>'),
  team: svg('<circle cx="9" cy="8" r="3.5"/><path d="M2 20c0-3.5 3-6 7-6s7 2.5 7 6"/><circle cx="17.5" cy="9" r="2.5"/><path d="M16 14.2c3 .3 6 2.3 6 5.8"/>'),
  pulse: svg('<path d="M3 12h4l3-8 4 16 3-8h4"/>'),
  chart: svg('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  pay: svg('<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>')
};

// ---------- Logo et thème ----------
function logoHTML() {
  return `<div class="brand-logo"><img class="on-light" src="icons/logo-light.png" alt="InfoConcept"><img class="on-dark" src="icons/logo-dark.png" alt="InfoConcept"></div>`;
}
const THEMES = ["auto", "light", "dark"];
const THEME_LABEL = { auto: "Auto", light: "Clair", dark: "Sombre" };
const THEME_ICON = {
  auto: svg('<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor"/>'),
  light: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  dark: svg('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>')
};
function getTheme() { try { return localStorage.getItem("ic-theme") || "auto"; } catch (e) { return "auto"; } }
function applyTheme(t) {
  if (t === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  try { localStorage.setItem("ic-theme", t); } catch (e) {}
  const b = $("#theme");
  if (b) { b.innerHTML = `${THEME_ICON[t]}<span>Thème : ${THEME_LABEL[t].toLowerCase()}</span>`; b.title = "Changer le thème (auto, clair, sombre)"; }
  const dark = t === "dark" || (t === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#081627" : "#ffffff");
}
applyTheme(getTheme());
const nextTheme = () => applyTheme(THEMES[(THEMES.indexOf(getTheme()) + 1) % THEMES.length]);
$("#theme").onclick = nextTheme;

// ---------- Modules (ajouter InfoPaie ici plus tard) ----------
const MODULES = [
  { id: "accueil", label: "Aujourd'hui", icon: ICON.today, render: renderHome },
  { id: "planning", label: "Semaine", icon: ICON.calendar, render: renderPlanning },
  { id: "stock", label: "Stock", icon: ICON.box, render: STOCK ? renderStock : renderStockLite, soon: !STOCK && !STOCK_LITE },
  { id: "clients", label: "Clients", icon: ICON.store, render: renderClients },
  { id: "fiches", label: "Fiches pratiques", short: "Fiches", icon: ICON.book, render: renderGuides },
  { id: "activite", label: "Activité", icon: ICON.pulse, render: renderActivity, adminOnly: true },
  { id: "tableau", label: "Tableau de bord", short: "Bilan", icon: ICON.chart, render: renderDashboard, adminOnly: true },
  { id: "historique", label: "Historique", icon: ICON.history, render: renderHistory, hidden: !STOCK },
  { id: "equipe", label: "Équipe", icon: ICON.team, render: renderTeam, adminOnly: true },
  { id: "paie", label: "InfoPaie", icon: ICON.pay, soon: true }
];
const visibleModules = () => MODULES.filter((m) => !m.hidden && (!m.adminOnly || isAdmin()));

const TABS = ["accueil", "planning", "clients"];   // onglets du téléphone, le reste est dans « Plus »
function renderNav() {
  $("#nav").innerHTML = visibleModules().map((m) => m.soon
    ? `<a class="soon" aria-disabled="true" title="Bientôt disponible">${m.label}<span class="tag">Bientôt</span></a>`
    : `<a href="#${m.id}" ${m.id === current ? 'aria-current="page"' : ""}>${m.label}</a>`).join("");
  const tab = (id) => { const m = MODULES.find((x) => x.id === id); return `<a href="#${id}" ${id === current ? 'aria-current="page"' : ""}>${m.icon}<span>${m.label}</span></a>`; };
  $("#tabs").innerHTML = `${tab(TABS[0])}${tab(TABS[1])}
    <button type="button" class="tab-add" id="tab-add" aria-label="${isAdmin() ? "Ajouter" : "Noter une demande"}">${ICON.plus}</button>
    ${tab(TABS[2])}<button type="button" class="tab-more" id="tab-more" ${TABS.includes(current) ? "" : 'aria-current="page"'}>${ICON.more}<span>Plus</span></button>`;
  $("#tab-more").onclick = openMore;
  $("#tab-add").onclick = () => (isAdmin() ? openAdd() : openPlanForm());
  const tn = $("#top-new");
  tn.textContent = isAdmin() ? "Nouvelle intervention" : "Noter une demande";
  tn.onclick = () => (isAdmin() ? openJobForm() : openPlanForm());
  drawActBadge();
}
// Téléphone : le reste du menu
function openMore() {
  openModal(`<div class="row"><button type="button" class="me-line" id="mo-me">${avatar(me.id, true)}<span><b>${esc(me.full_name)}</b><small>${photoOf.has(me.id) ? "Changer ma photo" : "Ajouter ma photo"}</small></span></button><button type="button" class="icon-btn" id="mo-x" aria-label="Fermer">${ICON.close}</button></div>
    <nav class="more-list" aria-label="Autres pages">${visibleModules().filter((m) => !m.soon && !TABS.includes(m.id)).map((m) =>
      `<a href="#${m.id}" ${m.id === current ? 'aria-current="page"' : ""}>${m.icon}<span>${m.label}</span>${m.id === "activite" && actUnread && current !== "activite" ? `<span class="nbadge">${actUnread}</span>` : ""}</a>`).join("")}
      <button type="button" id="mo-theme">${THEME_ICON[getTheme()]}<span>Thème : ${THEME_LABEL[getTheme()].toLowerCase()}</span></button>
      <button type="button" id="mo-out">${$("#logout svg").outerHTML}<span>Déconnexion</span></button></nav>`);
  $("#mo-x").onclick = closeModal; $("#mo-me").onclick = openMe;
  $("#mo-theme").onclick = () => { nextTheme(); openMore(); $("#mo-theme").focus(); };
  $("#mo-out").onclick = () => { closeModal(); logout(); };
  $$(".more-list a").forEach((a) => a.addEventListener("click", closeModal));
}
function openAdd() {
  openModal(`<div class="row"><h2>Ajouter</h2><button type="button" class="icon-btn" id="ad-x" aria-label="Fermer">${ICON.close}</button></div>
    <div class="more-list"><button type="button" id="ad-job">${ICON.calendar}<span><b>Nouvelle intervention</b><small>Avec une date et un technicien</small></span></button>
      <button type="button" id="ad-plan">${ICON.phone}<span><b>Noter une demande</b><small>Le client appelle, on la place plus tard</small></span></button></div>`);
  $("#ad-x").onclick = closeModal; $("#ad-job").onclick = () => openJobForm(); $("#ad-plan").onclick = openPlanForm;
}
// Grand titre de la page (texte différent possible sur téléphone) et résumé en dessous
function setHead(title, sub = "", mobileTitle = "") {
  $("#page-title").innerHTML = mobileTitle ? `<span class="d-only">${esc(title)}</span><span class="m-only">${esc(mobileTitle)}</span>` : esc(title);
  $("#page-sub").textContent = sub;
}

// Formes grises pendant le chargement, à la place d'un texte
const bone = (w, h = 16, r = 8) => `<i class="bone" style="width:${w};height:${h}px;border-radius:${r}px"></i>`;
const boneRows = (n) => Array.from({ length: n }, (_, k) => `<div class="bone-row">${bone("34px", 34, 17)}<span>${bone(`${62 - (k * 13) % 28}%`)}${bone(`${40 - (k * 7) % 18}%`, 12)}</span></div>`).join("");
function skeleton(id) {
  const blocks = (n, h) => `<div class="bone-grid">${Array.from({ length: n }, () => bone("100%", h, 16)).join("")}</div>`;
  const body = id === "accueil" ? boneRows(6) : id === "planning" ? blocks(6, 150) : id === "tableau" || id === "fiches" ? blocks(6, 110) : `${bone("100%", 46, 12)}${boneRows(6)}`;
  return `<div class="skel" role="status" aria-label="Chargement">${body}</div>`;
}

async function go() {
  // Lien direct vers une intervention (#job=123), par exemple depuis une notification
  const jm = location.hash.match(/^#job=(\d+)/);
  if (jm) {
    history.replaceState(null, "", "#planning");
    await go();
    return openJob(+jm[1]);
  }
  const wanted = location.hash.slice(1) || "accueil";
  const mod = visibleModules().find((m) => m.id === wanted && !m.soon) || MODULES[0];
  current = mod.id;
  renderNav();
  const v = $("#view");
  // Même page (mise à jour en direct) : on remplace le contenu sans le vider, l'écran ne clignote pas
  if (v.dataset.mod !== mod.id) {
    v.dataset.mod = mod.id;
    setHead(mod.label);
    v.innerHTML = skeleton(mod.id);
    v.classList.remove("enter"); void v.offsetWidth; v.classList.add("enter");
    document.body.scrollTop = 0; window.scrollTo(0, 0);
  }
  try { await mod.render(v); } catch (e) { fail(e, "Impossible de charger la page"); }
}

// =====================================================================
//  Pause déjeuner
// =====================================================================
let myBreak = null;   // pause en cours (1 h) de la personne connectée
let breakTimer = null; // déclenche la notification à la fin
let breakDoneToday = false; // une seule pause déj par jour
const hm = (s) => new Date(s).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const activeBreak = (b) => b && new Date(b.ended_at) > new Date();

async function loadMyBreak() {
  const { data, error } = await sb.from("breaks").select("*").eq("user_id", me.id)
    .gt("ended_at", new Date().toISOString()).order("ended_at", { ascending: false }).limit(1).maybeSingle();
  myBreak = error ? null : data;
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const { data: today } = await sb.from("breaks").select("id").eq("user_id", me.id).gte("started_at", midnight.toISOString()).limit(1);
  breakDoneToday = !!today?.length;
  drawBreakButton();
  scheduleBreakEnd();
}

function drawBreakButton() {
  const b = $("#break-btn");
  if (!b) return;
  b.hidden = false;
  const on = activeBreak(myBreak);
  b.classList.toggle("on", on);
  b.classList.toggle("taken", !on && breakDoneToday);
  b.innerHTML = !on && breakDoneToday ? `<span class="lbl">Pause prise</span>` : on
    ? `<span class="dot"></span><span class="lbl">En pause</span><span class="since">jusqu'à ${hm(myBreak.ended_at)}</span>`
    : `<span class="lbl">Pause déj</span>`;
  b.title = !on && breakDoneToday ? "Pause déjeuner déjà prise aujourd'hui" : on ? `En pause jusqu'à ${hm(myBreak.ended_at)} : touche pour reprendre plus tôt` : "Lancer ma pause déjeuner (1 h)";
}

// Notification à la fin de la pause (tant que l'appli est ouverte ou en arrière-plan)
function scheduleBreakEnd() {
  clearTimeout(breakTimer);
  if (!activeBreak(myBreak)) return;
  breakTimer = setTimeout(breakOver, new Date(myBreak.ended_at) - Date.now() + 1000);
}
async function breakOver() {
  const title = "Fin de ta pause déjeuner";
  const body = "Ça fait 1 h : c'est l'heure de reprendre. Bon courage pour l'après-midi !";
  try {
    if (!pushActive && "Notification" in window && Notification.permission === "granted") {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg) await reg.showNotification(title, { body, icon: "icons/icon-192.png", badge: "icons/icon-192.png", tag: "pause", requireInteraction: true });
      else new Notification(title, { body, icon: "icons/icon-192.png" });
    }
  } catch (e) { /* notification refusée : on garde l'alerte dans l'appli */ }
  try { navigator.vibrate?.([300, 150, 300]); } catch (e) {}
  myBreak = null; breakDoneToday = true; drawBreakButton();
  openModal(`<h2>${title}</h2><p style="margin:0">${body}</p>
    <div class="foot"><button class="btn primary" id="bo-ok">C'est noté</button></div>`);
  $("#bo-ok").onclick = closeModal;
  if (current === "accueil") go();
}

// Fin de pause avant l'heure : « J'ai fini, je reprends »
async function endBreak() {
  const { data, error } = await sb.rpc("end_break");
  if (error) throw error;
  myBreak = null; breakDoneToday = true; clearTimeout(breakTimer); drawBreakButton();
  return data;
}
function openBreakEnd() {
  const mins = Math.max(1, Math.round((Date.now() - new Date(myBreak.started_at)) / 6e4));
  openModal(`
    <h2>Tu as fini ta pause ?</h2>
    <p style="margin:0">Tu es en pause depuis <b>${mins} min</b> (prévue jusqu'à ${hm(myBreak.ended_at)}). Si tu as fini plus tôt, préviens l'équipe que tu reprends.</p>
    <p class="error" id="be-err"></p>
    <div class="foot"><button class="btn ghost" id="be-cancel">Je reste en pause</button><button class="btn primary" id="be-ok">J'ai fini, je reprends</button></div>`);
  $("#be-cancel").onclick = closeModal;
  $("#be-ok").onclick = async () => {
    const btn = $("#be-ok"); btn.disabled = true;
    try { const m = await endBreak(); closeModal(); toast(`Bon retour ! Pause de ${m} min.`); if (current === "accueil") go(); }
    catch (e) { btn.disabled = false; $("#be-err").textContent = /end_break/.test(e.message) ? "Mise à jour à faire côté serveur (18-fin-pause.sql)." : e.message; }
  };
}

function openBreakStart() {
  if (activeBreak(myBreak)) return openBreakEnd();
  if (breakDoneToday) return toast("Tu as déjà pris ta pause déjeuner aujourd'hui. À demain !");
  const end = new Date(Date.now() + 3600e3);
  const canNotify = "Notification" in window && Notification.permission !== "denied";
  openModal(`
    <h2>Lancer ta pause déjeuner ?</h2>
    <p style="margin:0">Elle dure <b>1 h</b>, jusqu'à <b>${hm(end)}</b>. L'équipe verra que tu es en pause, et tu recevras une notification à la fin. <b>Une seule pause par jour.</b></p>
    ${canNotify && Notification.permission === "default" ? `<p class="muted" style="margin:0;font-size:13px">Ton téléphone va te demander l'autorisation d'afficher les notifications : accepte-la pour être prévenu.</p>` : ""}
    ${!canNotify ? `<p class="muted" style="margin:0;font-size:13px">Les notifications sont bloquées sur cet appareil : l'alerte s'affichera seulement dans l'appli.</p>` : ""}
    <p class="error" id="bs-err"></p>
    <div class="foot"><button class="btn ghost" id="bs-cancel">Annuler</button><button class="btn primary" id="bs-ok">Lancer ma pause</button></div>`);
  $("#bs-cancel").onclick = closeModal;
  $("#bs-ok").onclick = async () => {
    const btn = $("#bs-ok"); btn.disabled = true;
    await askNotifications();
    const { data, error } = await sb.rpc("start_break");
    if (error) { btn.disabled = false; $("#bs-err").textContent = error.message; return; }
    closeModal();
    await loadMyBreak();
    toast(`Pause lancée jusqu'à ${hm(data)}. Bon appétit !`);
    if (current === "accueil") go();
  };
}

// =====================================================================
//  Photos des interventions
// =====================================================================
const MAX_PHOTOS = 10;

// Réduit la photo (1600 px max, JPEG) pour économiser l'espace de stockage
// Compression automatique de chaque photo avant l'envoi : 1600 px max, JPEG,
// qualité baissée petit à petit jusqu'à passer sous ~300 Ko (une photo de téléphone fait 3 à 5 Mo).
const PHOTO_TARGET = 300 * 1024;
async function compressImage(file, max = 1600, quality = 0.78) {
  let src;
  try { src = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch (e) {
    src = await new Promise((res, rej) => {
      const url = URL.createObjectURL(file), im = new Image();
      im.onload = () => { URL.revokeObjectURL(url); res(im); };
      im.onerror = () => { URL.revokeObjectURL(url); rej(new Error("Image illisible")); };
      im.src = url;
    });
  }
  const w0 = src.width || src.naturalWidth, h0 = src.height || src.naturalHeight;
  const encode = (size, q) => {
    const r = Math.min(1, size / Math.max(w0, h0));
    const c = document.createElement("canvas");
    c.width = Math.round(w0 * r); c.height = Math.round(h0 * r);
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);   // fond blanc (PNG transparents)
    ctx.drawImage(src, 0, 0, c.width, c.height);
    return new Promise((res) => c.toBlob(res, "image/jpeg", q));
  };
  let blob = await encode(max, quality);
  for (const q of [0.68, 0.6, 0.52]) { if (blob.size <= PHOTO_TARGET) break; blob = await encode(max, q); }
  if (blob.size > PHOTO_TARGET * 1.6) blob = await encode(1280, 0.6);   // photo très détaillée : on réduit encore
  try { src.close?.(); } catch (e) {}
  return blob;
}

async function uploadPhotos(jobId, blobs, onProgress = () => {}) {
  let ok = 0;
  for (let k = 0; k < blobs.length; k++) {
    onProgress(k + 1, blobs.length);
    const path = `${jobId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
    const up = await sb.storage.from("photos").upload(path, blobs[k], { contentType: "image/jpeg", upsert: false });
    if (up.error) continue;
    const { error } = await sb.from("job_photos").insert({ job_id: jobId, path });
    if (!error) ok++;
  }
  return { ok, failed: blobs.length - ok };
}

async function loadPhotos(jobId) {
  const { data, error } = await sb.from("job_photos").select("*").eq("job_id", jobId).order("created_at");
  if (error || !data?.length) return [];
  const { data: signed } = await sb.storage.from("photos").createSignedUrls(data.map((p) => p.path), 3600);
  return data.map((p, k) => ({ ...p, url: signed?.[k]?.signedUrl || "" }));
}

// Sélecteur de photos (avant envoi) : list = [{ blob, url }]
function makePhotoPicker(root, list) {
  const draw = () => {
    root.innerHTML = `
      <div class="thumbs">${list.map((p, k) => `<div class="thumb"><img src="${p.url}" alt="Photo ${k + 1}"><button type="button" data-rm="${k}" aria-label="Retirer la photo ${k + 1}">×</button></div>`).join("")}
        ${list.length < MAX_PHOTOS ? `<label class="thumb add"><input type="file" accept="image/*" multiple hidden><span>+ Photo</span></label>` : ""}</div>
      <p class="muted pk-status" style="margin:0;font-size:13px"></p>`;
    root.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = () => { URL.revokeObjectURL(list[+b.dataset.rm].url); list.splice(+b.dataset.rm, 1); draw(); }));
    const input = root.querySelector("input[type=file]");
    if (input) input.onchange = async () => {
      const files = [...input.files].slice(0, MAX_PHOTOS - list.length);
      root.querySelector(".pk-status").textContent = "Préparation des photos…";
      for (const f of files) {
        try { const blob = await compressImage(f); list.push({ blob, url: URL.createObjectURL(blob) }); } catch (e) { toast("Une photo n'a pas pu être lue"); }
      }
      draw();
    };
  };
  draw();
}

function openPhoto(job, photo, all) {
  const k = all.findIndex((p) => p.id === photo.id);
  const canDelete = isAdmin() || photo.uploaded_by === me.id;
  openModal(`
    <h2>Photo ${k + 1} / ${all.length} · ${esc(job.client)}</h2>
    <img class="photo-full" src="${photo.url}" alt="Photo de l'intervention">
    <p class="muted" style="margin:0;font-size:13px">Ajoutée par ${esc(nameOf(photo.uploaded_by))} le ${fmtDateTime(photo.created_at)}</p>
    <div class="foot">
      ${canDelete ? `<button class="btn danger ghost left" id="ph-del">Supprimer</button>` : ""}
      ${k > 0 ? `<button class="btn ghost" id="ph-prev">‹ Précédente</button>` : ""}
      ${k < all.length - 1 ? `<button class="btn ghost" id="ph-next">Suivante ›</button>` : ""}
      <button class="btn primary" id="ph-back">Retour à la fiche</button>
    </div>`);
  $("#ph-back").onclick = () => openJob(job.id);
  const pv = $("#ph-prev"); if (pv) pv.onclick = () => openPhoto(job, all[k - 1], all);
  const nx = $("#ph-next"); if (nx) nx.onclick = () => openPhoto(job, all[k + 1], all);
  const del = $("#ph-del");
  if (del) del.onclick = async () => {
    if (del.dataset.confirm !== "1") { del.dataset.confirm = "1"; del.textContent = "Confirmer la suppression"; return; }
    await sb.storage.from("photos").remove([photo.path]);
    const { error } = await sb.from("job_photos").delete().eq("id", photo.id);
    if (error) return fail(error);
    toast("Photo supprimée"); openJob(job.id);
  };
}

// Section photos + réactions reçues dans la fiche d'intervention
// Infos d'accès : la note interne de la fiche client (code, interlocuteur, horaires…)
async function fillJobAccess(j) {
  const list = await loadClients().catch(() => null);
  if (!list || !$("#job-access")) return;
  const c = list.find((x) => x.id === j.client_id) || list.find((x) => norm(x.name) === norm(j.client));
  if (!c?.note) return;
  $("#job-access").innerHTML = `<section class="access-card"><b>Infos d'accès · ${esc(c.name)}</b><p>${esc(c.note)}</p></section>`;
}

// « Derniers passages » : les 3 dernières interventions terminées chez ce client, en un coup d'œil
async function fillJobHistory(j) {
  const box = $("#job-history");
  if (!box || !j.client) return;
  const sel = "*";
  const name = j.client.replace(/[%_\\]/g, (m) => "\\" + m);
  const queries = [sb.from("jobs").select(sel).eq("status", "done").ilike("client", name).neq("id", j.id).order("date", { ascending: false }).limit(3)];
  if (j.client_id) queries.push(sb.from("jobs").select(sel).eq("status", "done").eq("client_id", j.client_id).neq("id", j.id).order("date", { ascending: false }).limit(3));
  const res = await Promise.all(queries);
  if (!$("#job-history")) return;
  const past = [...new Map(res.flatMap((r) => r.data || []).map((x) => [x.id, x])).values()]
    .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time)).slice(0, 3);
  if (!past.length) { box.innerHTML = `<section class="hist-card"><h3>Derniers passages</h3><p class="muted" style="margin:0;font-size:14px">Premier passage chez ce client.</p></section>`; return; }
  box.innerHTML = `<section class="hist-card"><h3>Derniers passages chez ${esc(j.client)}</h3>
    <ol class="hist">${past.map((p) => `<li><button type="button" class="hist-item" data-hist="${p.id}">
      <span class="hist-top"><b>${fmtLong(parseYmd(p.date))}</b><span class="pill ${OUTCOME_CLASS[p.outcome] || "done"}">${OUTCOME[p.outcome] || "Terminée"}</span></span>
      <span class="hist-meta">${esc(typeLabel(p))} · ${esc(crewNames(p))}</span>
      ${p.report ? `<span class="hist-rep">${esc(((r) => r.length > 140 ? r.slice(0, 140).trim() + "…" : r)(reportLines(p.report).join(". ")))}</span>` : ""}
      ${p.extra_material ? `<span class="hist-mat">Matériel : ${esc(p.extra_material)}</span>` : ""}
    </button></li>`).join("")}</ol></section>`;
  box.querySelectorAll("[data-hist]").forEach((b) => (b.onclick = () => openJob(+b.dataset.hist)));
}

async function fillJobExtras(j, canAct) {
  const box = $("#job-photos");
  if (!box) return;
  let photos = [];
  try { photos = await loadPhotos(j.id); } catch (e) {}
  if (!$("#job-photos")) return; // la fenêtre a été fermée entre-temps
  box.innerHTML = `
    <section class="photos-card">
      <div class="row"><h3>Photos${photos.length ? ` (${photos.length})` : ""}</h3>
        ${canAct && photos.length < MAX_PHOTOS ? `<label class="btn small"><input type="file" accept="image/*" multiple hidden id="jp-add">+ Ajouter</label>` : ""}</div>
      ${photos.length ? `<div class="thumbs">${photos.map((p) => `<button type="button" class="thumb" data-ph="${p.id}"><img src="${p.url}" alt="Photo de l'intervention" loading="lazy"></button>`).join("")}</div>`
        : `<p class="muted" style="margin:0;font-size:14px">Aucune photo pour l'instant.${canAct ? " Ajoute une photo avant et après pour garder une trace." : ""}</p>`}
      <p class="muted" id="jp-status" style="margin:0;font-size:13px"></p>
    </section>`;
  box.querySelectorAll("[data-ph]").forEach((b) => (b.onclick = () => openPhoto(j, photos.find((p) => p.id === +b.dataset.ph), photos)));
  const add = $("#jp-add");
  if (add) add.onchange = async () => {
    const files = [...add.files].slice(0, MAX_PHOTOS - photos.length);
    const st = $("#jp-status"); st.textContent = "Préparation des photos…";
    const blobs = [];
    for (const f of files) { try { blobs.push(await compressImage(f)); } catch (e) {} }
    const r = await uploadPhotos(j.id, blobs, (i, n) => (st.textContent = `Envoi de la photo ${i} sur ${n}…`));
    toast(r.failed ? `${r.ok} photo(s) ajoutée(s), ${r.failed} en échec` : `${r.ok} photo${r.ok > 1 ? "s" : ""} ajoutée${r.ok > 1 ? "s" : ""}`);
    openJob(j.id);
  };

  // Réactions reçues (visible seulement par le technicien de l'intervention)
  if (j.tech_id === me.id && j.status === "done") {
    const { data: re } = await sb.from("reactions").select("*").eq("target_type", "job").eq("target_id", j.id);
    const rb = $("#job-reacts");
    if (rb && re?.length) rb.innerHTML = `<p class="reacts-received">${re.map((r) => `<span title="${esc(nameOf(r.user_id))}">${r.emoji} ${esc(nameOf(r.user_id).split(" ")[0])}</span>`).join("")}</p>`;
  }
}

// =====================================================================
//  Fil de l'équipe et réactions
// =====================================================================
const EMOJIS = { job: ["🔥", "👏", "💪", "👍", "😂"], break: ["🍔", "🍕", "😴", "☕", "😎"] };
let feedItems = [], feedReacts = [];

async function loadFeed() {
  const since = new Date(Date.now() - 3 * 864e5).toISOString();
  const [f, r] = await Promise.all([sb.rpc("team_feed"), sb.from("reactions").select("*").gte("created_at", since)]);
  if (f.error) throw f.error;
  feedItems = f.data || []; feedReacts = r.data || [];
}

function drawFeed() {
  const ul = $("#feed");
  if (!ul) return;
  const when = (s) => {
    const d = new Date(s), today = new Date().toDateString() === d.toDateString();
    return today ? hm(s) : d.toLocaleDateString("fr-FR", { weekday: "short" }) + " " + hm(s);
  };
  ul.innerHTML = feedItems.map((it) => {
    const mine = it.user_id === me.id;
    const rs = feedReacts.filter((r) => r.target_type === it.kind && r.target_id === it.id);
    const first = esc((it.who || "").split(" ")[0]);
    const text = it.kind === "job"
      ? `<b>${mine ? "Tu as" : first + " a"}</b> terminé <b>${esc(it.title)}</b><span class="sub"> · ${esc(it.detail || "")}</span>`
      : `<b>${mine ? "Tu es" : first + " est"}</b> parti en pause déj`;
    let side;
    if (mine) {
      const counts = {};
      rs.forEach((r) => { (counts[r.emoji] = counts[r.emoji] || []).push(nameOf(r.user_id).split(" ")[0]); });
      side = Object.keys(counts).length
        ? `<span class="got">${Object.entries(counts).map(([e, who]) => `<span title="${esc(who.join(", "))}">${e}${who.length > 1 ? `<small>${who.length}</small>` : ""}</span>`).join("")}</span>`
        : `<span class="sub">pas encore de réaction</span>`;
    } else {
      side = `<span class="react-bar" role="group" aria-label="Réagir">${EMOJIS[it.kind].map((e) => {
        const on = rs.some((r) => r.user_id === me.id && r.emoji === e);
        return `<button type="button" class="react ${on ? "on" : ""}" aria-pressed="${on}" data-rk="${it.kind}" data-ri="${it.id}" data-re="${e}" title="Réagir ${e}">${e}</button>`;
      }).join("")}</span>`;
    }
    return `<li class="feed-item k-${it.kind}"><span class="feed-text"><span class="when">${when(it.at)}</span>${text}</span>${side}</li>`;
  }).join("") || `<li class="empty">Rien de neuf pour l'instant : les interventions terminées et les pauses déj apparaîtront ici.</li>`;

  ul.querySelectorAll("[data-re]").forEach((b) => (b.onclick = async () => {
    const target_type = b.dataset.rk, target_id = +b.dataset.ri, emoji = b.dataset.re;
    const existing = feedReacts.find((r) => r.user_id === me.id && r.target_type === target_type && r.target_id === target_id && r.emoji === emoji);
    b.disabled = true;
    if (existing) {
      const { error } = await sb.from("reactions").delete().eq("id", existing.id);
      if (!error) feedReacts = feedReacts.filter((r) => r !== existing);
    } else {
      const { data, error } = await sb.from("reactions").insert({ target_type, target_id, emoji }).select().single();
      if (!error) { feedReacts.push(data); b.classList.add("pop"); }
    }
    drawFeed();
  }));
}

// Quelqu'un vient de réagir à une de MES interventions ou pauses
function onReaction(payload) {
  const r = payload.new;
  if (!r || !r.user_id || r.user_id === me?.id) return;
  toast(`${nameOf(r.user_id).split(" ")[0]} a réagi ${r.emoji} à ${r.target_type === "job" ? "ton intervention" : "ta pause déj"}`);
  if (current === "accueil" && $("#feed")) { feedReacts.push(r); drawFeed(); }
}

// =====================================================================
//  Accueil
// =====================================================================
// Fil du jour : les interventions dans l'ordre, avec l'heure actuelle au milieu
let filScope = "all"; try { filScope = localStorage.getItem("ic-fil") || "all"; } catch (e) {}
const mapsDir = (addr) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(addr)}`;
const telOf = (p) => `tel:${String(p).replace(/[^\d+]/g, "")}`;
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const minOf = (t) => { const [h, m] = String(t || "0:0").split(":").map(Number); return h * 60 + (m || 0); };
const minOfDate = (s) => { const d = new Date(s); return ymd(d) === ymd(new Date()) ? d.getHours() * 60 + d.getMinutes() : null; };
const chronoText = (iso) => { const t = Math.max(0, Math.floor((Date.now() - new Date(iso)) / 1000)), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, x = t % 60; return `${h ? h + ":" + String(m).padStart(2, "0") : m}:${String(x).padStart(2, "0")}`; };
// Chrono d'une intervention en cours ; au-delà de 12 h c'est un oubli, on n'affiche pas de temps
const liveSince = (j) => j.status === "doing" && j.started_at && Date.now() - new Date(j.started_at) < 12 * 36e5;
const chronoPct = (iso, est) => Math.min(100, ((Date.now() - new Date(iso)) / 6e4 / est) * 100);
function chronoHTML(j, est) {
  if (!liveSince(j)) return "";
  const over = est && (Date.now() - new Date(j.started_at)) / 6e4 > est;
  return `<span class="chrono"><span class="chrono-t" data-since="${esc(j.started_at)}">${chronoText(j.started_at)}</span>
    ${est ? `<small>${over ? `plus long que d'habitude (${fmtDur(est)})` : `sur ${fmtDur(est)} d'habitude`}</small><i class="chrono-bar"><i data-bar="${esc(j.started_at)}" data-est="${est}" style="width:${chronoPct(j.started_at, est).toFixed(1)}%" class="${over ? "over" : ""}"></i></i>` : ""}</span>`;
}
setInterval(() => {
  if (document.hidden) return;
  $$("[data-since]").forEach((e) => (e.textContent = chronoText(e.dataset.since)));
  $$("[data-bar]").forEach((e) => { const v = chronoPct(e.dataset.bar, +e.dataset.est); e.style.width = v.toFixed(1) + "%"; e.classList.toggle("over", v >= 100); });
}, 1000);
const clock = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
function stateText(j) {
  if (j.status === "done") { const m = durMin(j); return `${OUTCOME[j.outcome] || "Terminé"}${okDur(m) ? ` en ${fmtDur(m)}` : ""}`; }
  if (j.status === "doing" && j.started_at) { const m = Math.round((Date.now() - new Date(j.started_at)) / 6e4); return okDur(m) ? `En cours depuis ${fmtDur(m)}` : "En cours"; }
  return STATUS[j.status];
}
function filHTML(list, est = {}) {
  if (!list.length) return `<p class="fil-empty">Rien de prévu aujourd'hui.</p>`;
  const mine = list.filter((j) => onJob(j, me.id));
  const next = mine.find((j) => j.status === "doing") || mine.find((j) => j.status === "todo");
  const line = `<li class="fil-now"><span>${clock(nowMin())}</span><i></i></li>`;
  let drawn = false;
  const rows = list.map((j) => {
    const isNext = next && next.id === j.id, addr = [j.address, j.city].filter(Boolean).join(", ");
    const before = !drawn && minOf(j.time) > nowMin() ? ((drawn = true), line) : "";
    const cls = j.status === "done" ? `done ${j.outcome === "a_revoir" ? "redo" : ""}` : j.status === "doing" || isNext ? "live" : "todo";
    return `${before}<li class="fil-row"><span class="fil-t">${hhmm(j.time)}</span><div class="fil-card ${cls}">
      <button type="button" class="fil-main" data-job="${j.id}"><b>${esc(j.client)}</b>
        <span>${esc(typeLabel(j))}${j.city ? `, ${esc(j.city)}` : ""}</span>
        ${j.status !== "todo" && !liveSince(j) ? `<span>${esc(stateText(j))}</span>` : ""}
        ${chronoHTML(j, est[j.type]?.min)}
        ${crewOf(j).length > 1 || !onJob(j, me.id) ? crewHTML(j) : ""}</button>
      ${isNext ? `<div class="fil-acts">
        ${addr ? `<a class="btn" href="${mapsDir(addr)}" target="_blank" rel="noopener">${ICON.pin}Y aller</a>` : ""}
        ${j.phone ? `<a class="btn" href="${esc(telOf(j.phone))}">${ICON.phone}Appeler</a>` : ""}
        ${j.status === "todo" ? `<button class="btn cta" data-md-start="${j.id}">Démarrer</button>` : `<button class="btn cta" data-md-finish="${j.id}">Terminer</button>`}
      </div>` : ""}</div></li>`;
  }).join("");
  return `<ol class="fil">${rows}${drawn ? "" : line}</ol>`;
}

// Ordinateur : une ligne par technicien, les interventions placées heure par heure
let laneRange = [480, 1080];
let dragging = false;   // pendant un glisser, la page ne se rafraîchit pas
const laneAt = (x, y) => $$("[data-lane]").find((t) => { const r = t.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; });
const laneTime = (track, x) => {
  const r = track.getBoundingClientRect(), [s0, e0] = laneRange;
  return Math.max(0, Math.min(1425, Math.round((s0 + ((x - r.left) / r.width) * (e0 - s0)) / 15) * 15));
};
// el : ce qu'on attrape ; dx : écart entre le doigt et le début du bloc ; drop(piste, minutes)
function makeDrag(el, { ghost, drop }) {
  el.addEventListener("pointerdown", (e) => {
    if (e.button || e.pointerType === "touch" || e.target.closest(".btn")) return;
    const x0 = e.clientX, y0 = e.clientY, box = el.getBoundingClientRect(), off = ghost ? 14 : x0 - box.left;
    let g = null, tag = null, over = null;
    const move = (ev) => {
      if (!g) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
        dragging = true; document.body.classList.add("dragging");
        g = document.createElement("div"); g.className = "drag-ghost"; g.innerHTML = ghost || el.innerHTML;
        if (!ghost) { g.style.width = box.width + "px"; g.style.height = box.height + "px"; el.classList.add("lifted"); }
        tag = document.createElement("b"); tag.className = "drag-time"; document.body.append(g, tag);
      }
      ev.preventDefault();
      const left = ev.clientX - off, top = ghost ? ev.clientY + 10 : ev.clientY - (y0 - box.top);
      g.style.transform = `translate(${left}px,${top}px)`;
      const t = laneAt(ev.clientX, ev.clientY), ok = t && t.dataset.lane;
      if (over !== t) { over?.classList.remove("drop"); if (ok) t.classList.add("drop"); over = ok ? t : null; }
      tag.hidden = !ok;
      if (ok) { tag.textContent = `${clock(laneTime(t, ghost ? ev.clientX : left))} ${firstName(t.dataset.lane)}`; tag.style.transform = `translate(${left}px,${top - 32}px)`; }
    };
    const end = (ev) => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", end); window.removeEventListener("keydown", esc_, true);
      if (!g) return;
      const t = over, m = t ? laneTime(t, ghost ? ev.clientX : ev.clientX - off) : 0;
      g.remove(); tag.remove(); over?.classList.remove("drop"); el.classList.remove("lifted"); document.body.classList.remove("dragging");
      // le clic qui suit un glisser ne doit rien ouvrir
      const stop = (c) => { c.stopPropagation(); c.preventDefault(); };
      window.addEventListener("click", stop, { capture: true, once: true });
      setTimeout(() => { window.removeEventListener("click", stop, true); dragging = false; }, 60);
      if (t && ev.type === "pointerup") drop(t.dataset.lane, m);
    };
    const esc_ = (k) => { if (k.key === "Escape") { k.stopPropagation(); over?.classList.remove("drop"); over = null; end({ type: "cancel" }); } };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", end); window.addEventListener("pointercancel", end); window.addEventListener("keydown", esc_, true);
  });
  el.addEventListener("dragstart", (e) => e.preventDefault());
}
// Intervention posée ailleurs : on confirme avant, parce que les techniciens reçoivent une notification
function askMove(j, from, to, m) {
  const time = clock(m), crew = crewOf(j), change = {};
  if (time !== hhmm(j.time)) change.time = time;
  if (to !== from && !crew.includes(to)) {
    if (!j.tech_id || j.tech_id === from) change.tech_id = to;
    else change.mates = (j.mates || []).map((id) => (id === from ? to : id));
  }
  if (!Object.keys(change).length) return;
  const who = change.tech_id || change.mates;
  openModal(`<h2>Déplacer ${esc(j.client)} ?</h2>
    <dl class="kv move-kv">${change.time ? `<dt>Heure</dt><dd><b>${time}</b> <span class="muted">au lieu de ${hhmm(j.time)}</span></dd>` : ""}
      ${who ? `<dt>Technicien</dt><dd><b>${esc(firstName(to))}</b>${from ? ` <span class="muted">au lieu de ${esc(firstName(from))}</span>` : ""}</dd>` : ""}</dl>
    <p class="muted" style="margin:0">Les personnes concernées seront prévenues.</p><p class="error" id="mv-err"></p>
    <div class="foot"><button class="btn ghost" id="mv-no">Annuler</button><button class="btn primary" id="mv-ok">Déplacer</button></div>`);
  $("#mv-no").onclick = closeModal; $("#mv-ok").focus();
  $("#mv-ok").onclick = async () => {
    $("#mv-ok").disabled = true; localJobEdit = Date.now();
    // seulement si elle n'a pas démarré entre-temps
    const { data, error } = await sb.from("jobs").update(change).eq("id", j.id).eq("status", "todo").select("id");
    if (error || !data?.length) { $("#mv-ok").disabled = false; return ($("#mv-err").textContent = error ? error.message : "Cette intervention vient de démarrer, elle ne peut plus être déplacée."); }
    closeModal(); toast("Intervention déplacée"); go();
  };
}
function lanesHTML(jobs, breaks, est) {
  const now = nowMin();
  const blocks = jobs.map((j) => {
    const e = est[j.type]?.min || 60;
    const from = (j.started_at && minOfDate(j.started_at)) ?? minOf(j.time);
    let to = from + e;
    if (j.status === "done") to = (j.done_at && minOfDate(j.done_at)) ?? to;
    if (j.status === "doing") to = Math.max(to, now);
    return { j, from, to: Math.max(to, from + 15) };
  });
  const pauses = breaks.map((b) => ({ b, from: minOfDate(b.started_at), to: minOfDate(b.ended_at) ?? 1439 })).filter((x) => x.from != null);
  const all = [...blocks, ...pauses];
  const start = Math.max(0, Math.min(480, ...all.map((x) => Math.floor(x.from / 60) * 60)));
  const end = Math.min(1440, Math.max(1080, ...all.map((x) => Math.ceil(x.to / 60) * 60)));
  laneRange = [start, end];
  const pos = (m) => ((m - start) / (end - start)) * 100;
  const hours = []; for (let h = start; h < end; h += 60) hours.push(h);
  const team = teamList().map((p) => ({ id: p.id, name: p.full_name.split(" ")[0] }));
  if (blocks.some((x) => !crewOf(x.j).length)) team.push({ id: null, name: "Non attribué" });
  const lane = (t) => {
    const items = [...blocks.filter((x) => (t.id ? onJob(x.j, t.id) : !crewOf(x.j).length)), ...pauses.filter((x) => x.b.user_id === t.id)].sort((a, b) => a.from - b.from);
    const rows = [];   // deux interventions qui se chevauchent se placent l'une sous l'autre
    items.forEach((x) => { let r = rows.findIndex((e) => e <= x.from); if (r < 0) r = rows.length; rows[r] = x.to; x.row = r; });
    const n = Math.max(1, rows.length);
    const brk = pauses.find((x) => x.b.user_id === t.id && new Date(x.b.ended_at) > new Date());
    const doing = items.find((x) => x.j?.status === "doing"), left = items.filter((x) => x.j?.status === "todo").length;
    const state = brk ? `Pause jusqu'à ${hm(brk.b.ended_at)}` : doing ? "En intervention" : left ? `Libre, ${left} à faire` : "Libre";
    return `<div class="lane"><div class="lane-who">${t.id ? avatar(t.id, true) : ""}<span><b>${esc(t.name)}</b><small>${state}</small></span></div>
      <div class="lane-track" style="--rows:${n}" ${isAdmin() ? `data-lane="${t.id || ""}" title="Clique sur un créneau libre pour y placer une intervention"` : ""}>
      ${items.map((x) => {
        // Bloc court : on l'élargit pour lire le nom, sans jamais toucher le suivant
        const nextFrom = Math.min(end, ...items.filter((y) => y !== x && y.row === x.row && y.from >= x.to).map((y) => y.from));
        const w = (pos(x.to) - pos(x.from)).toFixed(2), room = (pos(nextFrom) - pos(x.from)).toFixed(2);
        const st = `left:${pos(x.from).toFixed(2)}%;width:${x.b ? `calc(${w}% - 4px)` : `max(calc(${w}% - 4px),min(184px,calc(${room}% - 4px)))`};--row:${x.row}`;
        if (x.b) return `<span class="lb pause" style="${st}"><b>Pause</b></span>`;
        const j = x.j, mates = crewOf(j).filter((id) => id !== t.id).map((id) => nameOf(id).split(" ")[0]);
        const sub = j.status === "todo" ? [`${hhmm(j.time)} ${typeLabel(j)}`, mates.length ? `avec ${mates.join(", ")}` : ""].filter(Boolean).reverse().join(", ") : stateText(j);
        return `<button type="button" class="lb ${j.status === "todo" && mates.length ? "team" : j.status} ${j.outcome === "a_revoir" ? "redo" : ""}" data-job="${j.id}" style="${st}" title="${esc(`${j.client}, ${typeLabel(j)}${j.city ? ", " + j.city : ""}`)}"><b>${esc(j.client)}</b><small>${liveSince(j) ? `En cours <span data-since="${esc(j.started_at)}">${chronoText(j.started_at)}</span>` : esc(sub)}</small></button>`;
      }).join("")}</div></div>`;
  };
  return `<div class="lanes-wrap"><div class="lanes">
    <div class="lane-hours"><span></span><div style="grid-template-columns:repeat(${hours.length},minmax(0,1fr))">${hours.map((h) => `<span>${h / 60} h</span>`).join("")}</div></div>
    ${team.map(lane).join("")}
    <div class="lane-now" aria-hidden="true"><i></i><b></b></div></div></div>`;
}
function drawNowLine() {
  const n = $(".lane-now"); if (!n) return;
  const m = nowMin(), [s0, e0] = laneRange;
  n.hidden = m < s0 || m > e0;
  n.style.setProperty("--x", ((m - s0) / (e0 - s0)) * 100 + "%");
  n.querySelector("b").textContent = clock(m);
  // l'heure masquée par l'étiquette orange s'efface
  $$(".lane-hours div span").forEach((e, k) => { const h = s0 + k * 60; e.style.visibility = m > h - 18 && m < h + 40 ? "hidden" : ""; });
}
// L'heure avance toute seule tant que la page est ouverte
setInterval(() => { drawNowLine(); const f = $(".fil-now span"); if (f) f.textContent = clock(nowMin()); }, 30000);
function wireMyDay(view, mine) {
  view.querySelectorAll("[data-md-start]").forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    if (activeBreak(myBreak)) { try { await endBreak(); } catch (e) {} }
    const { error } = await sb.rpc("start_job", { p_job: +b.dataset.mdStart });
    if (error) { b.disabled = false; return fail(error); }
    toast("Intervention démarrée"); go();
  }));
  view.querySelectorAll("[data-md-finish]").forEach((b) => (b.onclick = () => openFinish(mine.find((j) => j.id === +b.dataset.mdFinish))));
}

async function renderHome(view) {
  const today = ymd(new Date());
  const [{ data: jobs, error: e1 }, { data: items, error: e2 }] = await Promise.all([
    sb.from("jobs").select("*").eq("date", today).order("time"),
    STOCK ? sb.from("items").select("*").order("name") : Promise.resolve({ data: [] })
  ]);
  if (e1 || e2) return fail(e1 || e2);

  try { await loadProfiles(); } catch (e) {}
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const { data: dayBreaks } = await sb.from("breaks").select("user_id, started_at, ended_at").gte("started_at", midnight.toISOString());
  const breaks = dayBreaks || [];
  const breakOf = (id) => breaks.find((x) => x.user_id === id && new Date(x.ended_at) > new Date());
  const team = teamList();
  // Un technicien ne voit que ses propres interventions : on ne dit pas « libre » pour un collègue sans le savoir
  const teamState = (p) => {
    const br = breakOf(p.id);
    if (br) return `<span class="pill doing">En pause jusqu'à ${hm(br.ended_at)}</span>`;
    const doing = jobs.find((x) => onJob(x, p.id) && x.status === "doing");
    if (doing) return `<span class="pill todo">${esc(doing.client)}</span>`;
    return isAdmin() || p.id === me.id ? `<span class="pill ok">Libre</span>` : "";
  };
  const waiting = isAdmin() ? profiles.filter((p) => p.role === "pending").length : 0;
  const mine = jobs.filter((j) => onJob(j, me.id));
  const shown = isAdmin() ? jobs : mine;
  const alerts = items.filter((i) => level(i) !== "ok");
  const est = {};
  await Promise.all([...new Set((isAdmin() ? jobs : mine.filter((j) => j.status === "doing")).map((j) => j.type))].map(async (t) => { est[t] = await estimateFor(t).catch(() => null); }));

  const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);
  const nDone = shown.filter((j) => j.status === "done").length, nDoing = shown.filter((j) => j.status === "doing").length;
  setHead(cap(fmtLong(new Date())), shown.length
    ? [`${shown.length} intervention${shown.length > 1 ? "s" : ""}`, nDone ? `${nDone} terminée${nDone > 1 ? "s" : ""}` : "", nDoing ? `${nDoing} en cours` : ""].filter(Boolean).join(", ")
    : "Aucune intervention aujourd'hui", `Salut ${me.full_name.split(" ")[0]}`);
  const scoped = isAdmin() && filScope === "me" ? mine : shown;

  view.innerHTML = `
    ${waiting ? `<div class="banner"><span>${waiting} compte${waiting > 1 ? "s" : ""} en attente de validation.</span><a class="btn primary" href="#equipe">Voir l'équipe</a></div>` : ""}
    ${"Notification" in window && Notification.permission === "default" ? `<div class="banner calm"><span>Active les notifications pour être prévenu de tes nouvelles interventions et de la fin de ta pause.</span><button class="btn primary" id="notif-on">Activer</button></div>` : ""}
    ${activeBreak(myBreak) ? `<div class="banner break-banner"><span>Tu es en pause déjeuner jusqu'à ${hm(myBreak.ended_at)}. Tu seras prévenu à la fin.</span><button class="btn" id="break-end">J'ai fini, je reprends</button></div>` : ""}
    ${isAdmin() ? `<div class="only-wide">${lanesHTML(jobs, breaks, est)}</div>` : ""}
    <section class="${isAdmin() ? "only-narrow" : ""} fil-sec">
      ${isAdmin() ? `<div class="seg fil-seg" role="group" aria-label="Interventions affichées"><button type="button" data-fil="all" aria-pressed="${filScope !== "me"}">Toute l'équipe</button><button type="button" data-fil="me" aria-pressed="${filScope === "me"}">Moi</button></div>` : ""}
      ${filHTML(scoped, est)}
    </section>
    <div id="toplan"></div>
    ${STOCK ? `<div class="panel"><h3>Stock à surveiller</h3>
        <ul class="list">${alerts.length ? alerts.map((i) => `
          <li><span>${esc(i.name)}<br><span class="sub">${i.qty} en stock · seuil ${i.min_qty}</span></span><span class="pill ${level(i)}">${LEVEL[level(i)]}</span></li>`).join("")
          : `<li class="empty">Tout est au-dessus du seuil.</li>`}</ul></div>` : ""}
    <div class="panel ${isAdmin() ? "only-narrow" : ""}"><h3>L'équipe</h3>
      <ul class="list">${team.map((p) => `<li><span class="who">${avatar(p.id, true)}${esc(p.full_name)}${p.id === me.id ? ` <span class="sub">(toi)</span>` : ""}</span>${teamState(p)}</li>`).join("")
        || `<li class="empty">Personne pour l'instant.</li>`}</ul></div>
    <div class="two">
      <div class="panel" id="feed-panel"><h3>Le fil de l'équipe</h3><ul class="list feed" id="feed"><li class="skel">${boneRows(3)}</li></ul></div>
      <div class="panel" id="badges-panel"><h3>Mes badges du mois</h3><div id="my-badges"><div class="skel"><div class="bone-grid">${bone("100%", 120, 14)}${bone("100%", 120, 14)}${bone("100%", 120, 14)}</div></div></div></div>
    </div>`;
  drawNowLine();
  drawToPlan().catch(() => {});
  if (isAdmin()) view.querySelectorAll(".lanes .lb.todo, .lanes .lb.team").forEach((b) => {
    const j = jobs.find((x) => x.id === +b.dataset.job), from = b.closest("[data-lane]").dataset.lane;
    if (j?.status === "todo") makeDrag(b, { drop: (to, m) => askMove(j, from, to, m) });
  });
  view.querySelectorAll("[data-fil]").forEach((b) => (b.onclick = () => { filScope = b.dataset.fil; try { localStorage.setItem("ic-fil", filScope); } catch (e) {} go(); }));
  // Clic sur un créneau libre : nouvelle intervention déjà remplie avec le technicien et l'heure
  view.querySelectorAll("[data-lane]").forEach((t) => (t.onclick = (e) => {
    if (e.target !== t) return;
    const r = t.getBoundingClientRect(), [s0, e0] = laneRange;
    const m = Math.min(1425, Math.max(0, Math.floor((s0 + ((e.clientX - r.left) / r.width) * (e0 - s0)) / 30) * 30));
    openJobForm(null, { date: today, time: clock(m), tech_id: t.dataset.lane });
  }));
  view.querySelectorAll("[data-job]").forEach((b) => (b.onclick = () => openJob(+b.dataset.job)));
  wireMyDay(view, mine);
  const be = $("#break-end"); if (be) be.onclick = openBreakEnd;
  const non = $("#notif-on"); if (non) non.onclick = async () => { await askNotifications(); go(); };
  loadFeed().then(drawFeed).catch(() => { const p = $("#feed-panel"); if (p) p.hidden = true; });
  loadMonthData(0).then((M) => { const b = $("#my-badges"); if (b) b.innerHTML = badgesHTML(badgeStats(me.id, M), true); })
    .catch(() => { const p = $("#badges-panel"); if (p) p.hidden = true; });
}

// =====================================================================
//  Fiches pratiques (procédures, drivers, manuels)
// =====================================================================
const GUIDE_CATS = ["Réseau", "Windows", "Akead / Woper", "Douchette", "Balance", "Afficheur", "Imprimante", "TPE", "Autre"];
// Fiches proposées sur une intervention selon son type
const TYPE_CATS = {
  "Installation monocaisse": ["Akead / Woper", "Douchette", "Afficheur", "TPE"], "Installation multicaisse": ["Akead / Woper", "Réseau", "Douchette", "Afficheur", "TPE"],
  "Panne caisse / PC": ["Windows", "Akead / Woper"], "PC : lenteur, RAM, disque dur": ["Windows"], "Panne imprimante": ["Imprimante"],
  "Panne balance": ["Balance"], "Panne afficheur": ["Afficheur"], "Panne tiroir-caisse": ["Imprimante"], "Panne TPE / douchette": ["TPE", "Douchette"],
  "Réseau / Wi-Fi Unifi": ["Réseau"], "Onduleur / serveur": ["Réseau", "Windows"], "Dépannage logiciel": ["Akead / Woper", "Windows"],
};
let guidesCache = null, guideCat = "", guideQ = "";
async function loadGuides(force = false) {
  if (guidesCache && !force) return guidesCache;
  const { data, error } = await sb.from("guides").select("*").order("category").order("title");
  if (error) throw error;
  data.forEach((g) => (g._k = norm([g.title, g.category, g.body].join(" ")).replace(/[^a-z0-9 ]/g, "")));
  return (guidesCache = data);
}
// Texte de fiche : paragraphes, listes, **gras**, `code` et blocs ``` ```
function guideHTML(t) {
  const out = []; let code = null, list = null;
  const inline = (x) => esc(x).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
  const flush = () => { if (list) { out.push(`<${list.t}${list.start > 1 ? ` start="${list.start}"` : ""}>${list.items.map((i) => `<li>${inline(i)}</li>`).join("")}</${list.t}>`); list = null; } };
  for (const line of String(t || "").split("\n")) {
    if (line.trim().startsWith("```")) {
      if (code) { out.push(`<div class="g-code"><pre>${esc(code.join("\n"))}</pre><button type="button" class="btn small ghost g-copy">Copier</button></div>`); code = null; }
      else { flush(); code = []; }
      continue;
    }
    if (code) { code.push(line); continue; }
    const ul = line.match(/^\s*-\s+(.*)/), ol = line.match(/^\s*\d+\.\s+(.*)/);
    if (ul || ol) { const tg = ul ? "ul" : "ol"; if (!list || list.t !== tg) { flush(); list = { t: tg, items: [], start: ol ? parseInt(line, 10) : 1 }; } list.items.push((ul || ol)[1]); continue; }
    flush();
    if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  flush();
  if (code) out.push(`<pre>${esc(code.join("\n"))}</pre>`);
  return out.join("");
}
async function renderGuides(view) {
  let list;
  try { list = await loadGuides(true); }
  catch (e) { return (view.innerHTML = `<div class="panel"><p class="empty">Les fiches ne sont pas encore installées : lance <b>25-fiches-pratiques.sql</b> dans Supabase.</p></div>`); }
  const cats = GUIDE_CATS.filter((c) => list.some((g) => g.category === c));
  view.innerHTML = `
    <div class="panel cli-tools">
      <div class="cli-search"><input id="gq" type="search" aria-label="Rechercher une fiche" placeholder="Ex. ]C1, PL2303, partage, Orange, balance exa…" value="${esc(guideQ)}"><button class="btn primary" id="g-new">+ Fiche</button></div>
      <div class="cli-chains"><span class="lbl">Thèmes</span>${cats.map((c) => `<button class="chip ${c === guideCat ? "on" : ""}" data-gc="${esc(c)}">${esc(c)} <b>${list.filter((g) => g.category === c).length}</b></button>`).join("")}</div>
    </div>
    <div id="g-list" class="g-grid"></div>`;
  const draw = () => {
    const w = norm(guideQ).replace(/[^a-z0-9 ]/g, "").split(/\s+/).filter(Boolean);
    const res = list.filter((g) => (!guideCat || g.category === guideCat) && w.every((x) => g._k.includes(x)));
    $("#g-list").innerHTML = res.map((g) => `<button class="g-card" data-g="${g.id}"><span class="pill chain">${esc(g.category)}</span><b>${esc(g.title)}</b>
      <span class="sub">${esc(g.body.replace(/```[\s\S]*?```/g, " ").replace(/[*`#>]/g, "").replace(/^\s*-\s+/gm, "").replace(/\s+/g, " ").trim().slice(0, 110))}…</span></button>`).join("")
      || `<p class="empty panel">Aucune fiche trouvée. Tu peux en créer une avec « + Fiche ».</p>`;
    $$("#g-list [data-g]").forEach((b) => (b.onclick = () => openGuide(+b.dataset.g)));
    $$("[data-gc]").forEach((b) => b.classList.toggle("on", b.dataset.gc === guideCat));
  };
  let t; $("#gq").oninput = (e) => { clearTimeout(t); t = setTimeout(() => { guideQ = e.target.value; draw(); }, 120); };
  $$("[data-gc]").forEach((b) => (b.onclick = () => { guideCat = guideCat === b.dataset.gc ? "" : b.dataset.gc; draw(); }));
  $("#g-new").onclick = () => openGuideForm();
  draw();
}
async function openGuide(id) {
  const g = (await loadGuides().catch(() => [])).find((x) => x.id === id);
  if (!g) return toast("Fiche introuvable");
  const canEdit = isAdmin() || g.created_by === me.id;
  openModal(`
    <div class="row"><h2>${esc(g.title)}</h2><span class="pill chain">${esc(g.category)}</span></div>
    <div class="g-body">${guideHTML(g.body)}</div>
    ${(g.links || []).length ? `<div class="g-links">${g.links.map((l) => /^https:\/\//.test(l.url) ? `<a class="btn" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label || l.url)}</a>` : "").join("")}</div>` : ""}
    ${g.source ? `<p class="muted" style="font-size:12.5px;margin:12px 0 0">Source : ${esc(g.source)}</p>` : ""}
    <div class="foot">${canEdit ? `<button class="btn ghost left" id="g-edit">Modifier</button>` : ""}<button class="btn primary" id="g-close">Fermer</button></div>`);
  $("#g-close").onclick = closeModal;
  const ed = $("#g-edit"); if (ed) ed.onclick = () => openGuideForm(g);
  $$(".g-copy").forEach((b) => (b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.previousElementSibling.textContent); b.textContent = "Copié ✓"; setTimeout(() => (b.textContent = "Copier"), 1500); } catch (e) { toast("Copie impossible"); }
  }));
}
function openGuideForm(g = null) {
  const d = g || { title: "", category: guideCat || "Autre", body: "", links: [], source: "" };
  openModal(`
    <h2>${g ? "Modifier la fiche" : "Nouvelle fiche"}</h2>
    <div class="field"><label for="gf-title">Titre</label><input id="gf-title" value="${esc(d.title)}" placeholder="Ex. Douchette : enlever le ]C1"></div>
    <div class="field"><label for="gf-cat">Thème</label><select id="gf-cat">${GUIDE_CATS.map((c) => `<option ${c === d.category ? "selected" : ""}>${c}</option>`).join("")}</select></div>
    <div class="field"><label for="gf-body">Contenu</label><textarea id="gf-body" rows="10" placeholder="Étapes, une par ligne (1. 2. 3. ou -). Pour une commande à copier, mets-la entre deux lignes \`\`\`">${esc(d.body)}</textarea></div>
    <div class="field"><label for="gf-links">Liens (un par ligne : Nom | https://…)</label><textarea id="gf-links" rows="2">${esc((d.links || []).map((l) => `${l.label} | ${l.url}`).join("\n"))}</textarea></div>
    <p class="error" id="gf-err"></p>
    <div class="foot">${g ? `<button class="btn danger ghost left" id="gf-del">Supprimer</button>` : ""}<button class="btn ghost" id="gf-cancel">Annuler</button><button class="btn primary" id="gf-ok">Enregistrer</button></div>`);
  $("#gf-cancel").onclick = () => (g ? openGuide(g.id) : closeModal());
  $("#gf-ok").onclick = async () => {
    const links = $("#gf-links").value.split("\n").map((l) => l.split("|").map((x) => x.trim())).filter((x) => x[0])
      .map(([a, b]) => (b ? { label: a, url: b } : { label: a, url: a })).filter((l) => /^https:\/\//.test(l.url));
    const row = { title: $("#gf-title").value.trim(), category: $("#gf-cat").value, body: $("#gf-body").value, links, updated_at: new Date().toISOString() };
    if (!row.title) return ($("#gf-err").textContent = "Donne un titre à la fiche.");
    const { data, error } = g ? await sb.from("guides").update(row).eq("id", g.id).select().single()
      : await sb.from("guides").insert({ ...row, source: me.full_name }).select().single();
    if (error) return ($("#gf-err").textContent = /duplicate|unique/.test(error.message) ? "Une fiche porte déjà ce titre." : error.message);
    await loadGuides(true); toast(g ? "Fiche modifiée" : "Fiche ajoutée");
    if (current === "fiches") go();
    openGuide(data.id);
  };
  const del = $("#gf-del");
  if (del) del.onclick = async () => {
    if (del.dataset.confirm !== "1") { del.dataset.confirm = "1"; del.textContent = "Confirmer la suppression"; return; }
    const { error } = await sb.from("guides").delete().eq("id", g.id);
    if (error) return fail(error);
    await loadGuides(true); closeModal(); toast("Fiche supprimée"); go();
  };
}
// Sur une intervention : les fiches du thème correspondant au type
async function fillJobGuides(j) {
  const cats = TYPE_CATS[j.type]; const box = $("#job-guides");
  if (!cats || !box) return;
  const list = await loadGuides().catch(() => null);
  if (!list || !$("#job-guides")) return;
  const hits = list.filter((g) => cats.includes(g.category)).slice(0, 6);
  if (!hits.length) return;
  box.innerHTML = `<section class="hist-card"><h3>Fiches utiles</h3><div class="chips">${hits.map((g) => `<button class="chip" data-jg="${g.id}">${esc(g.title)}</button>`).join("")}</div></section>`;
  box.querySelectorAll("[data-jg]").forEach((b) => (b.onclick = () => openGuide(+b.dataset.jg)));
}

// ---------- Demandes « À planifier » (sans date ni technicien) ----------
async function drawToPlan() {
  const box = $("#toplan"); if (!box) return;
  const { data, error } = await sb.from("to_plan").select("*").order("urgent", { ascending: false }).order("created_at");
  if (error || !$("#toplan")) { if (error && !/to_plan/.test(error.message)) console.warn(error); return; }
  if (!data.length) { box.innerHTML = ""; return; }
  const canDrag = isAdmin() && !!$(".lanes");
  box.innerHTML = `<section class="toplan ${canDrag ? "can-drag" : ""}"><h3>À planifier</h3>${canDrag ? `<p class="drag-hint">Attrape une demande et pose-la sur un technicien, à l'heure voulue.</p>` : ""}
    <ul>${data.map((d) => `<li class="${d.urgent ? "urgent" : ""}" data-tp="${d.id}">
      <span class="tp-main"><span><b>${esc(d.client)}</b>${d.urgent ? ` <span class="pill out">Urgent</span>` : ""}</span>
        <span class="sub">${esc([d.type + (d.poste ? " · " + d.poste : ""), d.city].filter(Boolean).join(" · "))}</span>
        ${d.note ? `<span class="tp-note">${esc(d.note)}</span>` : ""}
        <span class="sub">noté ${ago(d.created_at)}${d.created_by ? " par " + esc(nameOf(d.created_by)) : ""}</span></span>
      ${isAdmin() || d.created_by === me.id ? `<span class="tp-acts">${isAdmin() ? `<button class="btn primary" data-tp-plan="${d.id}">Planifier</button>` : ""}<button class="btn ghost" data-tp-del="${d.id}" aria-label="Supprimer la demande">Supprimer</button></span>` : ""}
    </li>`).join("")}</ul></section>`;
  const plan = (id, extra = {}) => {
    const d = data.find((x) => x.id === id);
    openJobForm(null, { ...extra, client: d.client, client_id: d.client_id, phone: d.phone, city: d.city, address: d.address, type: d.type || JOB_TYPES[0], poste: d.poste, note: d.note, _fromPlan: d.id });
  };
  box.querySelectorAll("[data-tp-plan]").forEach((b) => (b.onclick = () => plan(+b.dataset.tpPlan)));
  if (canDrag) box.querySelectorAll("[data-tp]").forEach((li) => {
    const d = data.find((x) => x.id === +li.dataset.tp);
    makeDrag(li, { ghost: `<b>${esc(d.client)}</b><small>${esc(d.type || "")}</small>`, drop: (to, m) => plan(d.id, { date: ymd(new Date()), time: clock(m), tech_id: to }) });
  });
  box.querySelectorAll("[data-tp-del]").forEach((b) => (b.onclick = async () => {
    if (b.dataset.confirm !== "1") { b.dataset.confirm = "1"; b.textContent = "Confirmer"; return; }
    const { error } = await sb.from("to_plan").delete().eq("id", +b.dataset.tpDel);
    if (error) return fail(error); toast("Demande supprimée"); drawToPlan();
  }));
}
function openPlanForm() {
  openModal(`
    <h2>${isAdmin() ? "À planifier" : "Demande d'un client"}</h2>
    <p class="muted" style="margin:0">Note la demande tout de suite, sans date ni technicien. ${isAdmin() ? "Tu la placeras dans le planning plus tard." : "L'admin la placera dans le planning."}</p>
    <div class="field ac-wrap"><label for="tp-client">Client</label><input id="tp-client" placeholder="Tape le nom : le fichier clients se propose"></div>
    <div class="grid2">
      <div class="field"><label for="tp-type">Type</label><select id="tp-type">${JOB_TYPES.map((t) => `<option>${esc(t)}</option>`).join("")}</select></div>
      <div class="field"><label for="tp-poste">Caisse / poste <span class="muted">(facultatif)</span></label><input id="tp-poste" list="nj-postes-tp" placeholder="Ex. Caisse 2">
        <datalist id="nj-postes-tp">${["Caisse 1", "Caisse 2", "Caisse 3", "Toutes les caisses", "Bureau / poste admin"].map((x) => `<option value="${x}">`).join("")}</datalist></div>
      <div class="field"><label for="tp-phone">Téléphone</label><input id="tp-phone" type="tel"></div>
      <div class="field"><label for="tp-city">Ville</label><input id="tp-city"></div>
    </div>
    <div class="field"><label for="tp-note">Ce que le client a dit</label><textarea id="tp-note" rows="2" placeholder="Ex. l'imprimante de la caisse 2 n'imprime plus depuis ce matin"></textarea></div>
    <label class="check"><input type="checkbox" id="tp-urgent"> Urgent</label>
    <p class="error" id="tp-err"></p>
    <div class="foot"><button class="btn ghost" id="tp-cancel">Annuler</button><button class="btn primary" id="tp-ok">Enregistrer</button></div>`);
  let clientId = null, address = "";
  attachClientSuggest($("#tp-client"), (c) => {
    clientId = c.id; address = c.address || "";
    $("#tp-client").value = c.name; $("#tp-city").value = [c.postal_code, c.city].filter(Boolean).join(" ");
    if (c.phone) $("#tp-phone").value = firstPhone(c.phone);
  });
  $("#tp-client").addEventListener("input", () => { clientId = null; address = ""; });
  $("#tp-cancel").onclick = closeModal;
  $("#tp-ok").onclick = async () => {
    const row = { client: $("#tp-client").value.trim(), client_id: clientId, address, type: $("#tp-type").value, poste: $("#tp-poste").value.trim(),
      phone: $("#tp-phone").value.trim(), city: $("#tp-city").value.trim(), note: $("#tp-note").value.trim(), urgent: $("#tp-urgent").checked };
    if (!row.client) return ($("#tp-err").textContent = "Indique le nom du client.");
    $("#tp-ok").disabled = true;
    const { error } = await sb.from("to_plan").insert(row);
    if (error) { $("#tp-ok").disabled = false; return ($("#tp-err").textContent = /to_plan/.test(error.message) ? "Mise à jour à faire côté serveur (24-a-planifier.sql)." : error.message); }
    closeModal(); toast(isAdmin() ? "Ajouté à « À planifier »" : "Demande envoyée à l'admin"); go();
  };
}

// =====================================================================
//  Planning
// =====================================================================
async function renderPlanning(view) {
  const mon = mondayOf(weekOffset);
  const sat = addDays(mon, 5);
  let q = sb.from("jobs").select("*, job_items(qty)").gte("date", ymd(mon)).lte("date", ymd(sat)).order("time");
  const { data: all, error } = await q;
  const jobs = (all || []).filter((j) => !isAdmin() || techFilter === "all" || onJob(j, techFilter));
  if (error) return fail(error);
  const todayStr = ymd(new Date());

  const month = (d) => d.toLocaleDateString("fr-FR", { month: "long" });
  const nLeft = jobs.filter((j) => j.status !== "done").length;
  setHead(`Semaine du ${mon.getDate()}${month(mon) !== month(sat) ? " " + month(mon) : ""} au ${sat.getDate()} ${month(sat)}`,
    jobs.length ? `${jobs.length} intervention${jobs.length > 1 ? "s" : ""}, ${nLeft ? `${nLeft} encore à faire` : "tout est terminé"}` : "Rien de prévu pour l'instant");
  const dates = DAYS.map((_, i) => ymd(addDays(mon, i)));
  if (!dates.includes(selDay)) selDay = dates.includes(todayStr) ? todayStr : dates[0];

  view.innerHTML = `
    <div class="toolbar">
      <div class="group">
        <button class="icon-btn" id="prev" aria-label="Semaine précédente">${ICON.prev}</button>
        <button class="icon-btn" id="next" aria-label="Semaine suivante">${ICON.next}</button>
        ${weekOffset !== 0 ? `<button class="btn" id="thisweek">Cette semaine</button>` : ""}
      </div>
      ${isAdmin() ? `<div class="group"><select id="techf" aria-label="Filtrer par technicien"><option value="all">Tous les techniciens</option>
          ${techs().map((t) => `<option value="${t.id}" ${techFilter === t.id ? "selected" : ""}>${esc(t.full_name)}</option>`).join("")}</select>
        <button class="btn only-wide-i" id="newplan">Noter une demande</button></div>` : ""}
    </div>
    <div class="strip" role="group" aria-label="Jour affiché">${dates.map((ds, i) => { const n = jobs.filter((j) => j.date === ds).length; return `<button type="button" data-strip="${ds}" aria-pressed="${ds === selDay}" class="${ds === todayStr ? "today" : ""}"><span>${DAYS[i].slice(0, 3)}</span><b>${parseYmd(ds).getDate()}</b><small>${n || ""}</small></button>`; }).join("")}</div>
    <div class="week">${DAYS.map((name, i) => {
      const ds = dates[i], list = jobs.filter((j) => j.date === ds), hol = holidayOf(ds);
      return `<section class="day ${ds === todayStr ? "today" : ""} ${hol ? "holiday" : ""} ${ds === selDay ? "sel" : ""}" data-day="${ds}"><h3>${name} <b>${parseYmd(ds).getDate()}</b></h3>
        ${hol ? `<div class="hol-tag">Férié, ${hol}</div>` : ""}
        ${list.map((j) => `
          <button class="job ${j.status} ${j.outcome === "a_revoir" ? "redo" : ""}" data-job="${j.id}">
            <span class="t">${hhmm(j.time)}${j.status !== "todo" ? `<em>${j.status === "done" ? OUTCOME[j.outcome] || "Terminé" : "En cours"}</em>` : ""}</span>
            <span class="c">${esc(j.client)}</span>
            <span class="m">${esc(typeLabel(j))}${j.city ? ", " + esc(j.city) : ""}</span>
            ${STOCK && j.status !== "done" && j.job_items?.length ? `<span class="m kit">${j.job_items.reduce((s, x) => s + x.qty, 0)} article${j.job_items.reduce((s, x) => s + x.qty, 0) > 1 ? "s" : ""} à prévoir</span>` : ""}
            ${isAdmin() || (j.mates || []).length ? crewHTML(j) : ""}
          </button>`).join("") || (hol ? "" : `<p class="day-empty">Rien de prévu</p>`)}
      </section>`;
    }).join("")}</div>
    <div id="toplan"></div>`;

  const np = $("#newplan"); if (np) np.onclick = () => openPlanForm();
  view.querySelectorAll("[data-strip]").forEach((b) => (b.onclick = () => {
    selDay = b.dataset.strip;
    view.querySelectorAll("[data-strip]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    view.querySelectorAll("[data-day]").forEach((d) => d.classList.toggle("sel", d.dataset.day === selDay));
  }));
  drawToPlan().catch(() => {});
  $("#prev").onclick = () => { weekOffset--; go(); };
  $("#next").onclick = () => { weekOffset++; go(); };
  const tw = $("#thisweek"); if (tw) tw.onclick = () => { weekOffset = 0; go(); };
  const tf = $("#techf"); if (tf) tf.onchange = (e) => { techFilter = e.target.value; go(); };
  view.querySelectorAll("[data-job]").forEach((b) => (b.onclick = () => openJob(+b.dataset.job)));
}

const OUTCOME = { resolu: "Résolu", partiel: "Résolu en partie", a_revoir: "À revoir" };
const OUTCOME_CLASS = { resolu: "done", partiel: "doing", a_revoir: "out" };
const REPORT_CHIPS = ["Installation terminée et testée", "Formation du client faite", "Mise à jour logiciel", "Matériel remplacé", "Paramétrage réseau", "Panne non reproduite", "Pièce à commander"];

// ---------- Sélecteur de matériel (recherche + quantités), utilisé à la création et en fin d'intervention ----------
// cart : Map(item id -> quantité). opts.strict : interdit de dépasser le stock. opts.reserved : Map(item id -> qté déjà prévue ailleurs)
function makePicker(root, items, cart, opts = {}) {
  const reserved = opts.reserved || new Map();
  const free = (i) => i.qty - (reserved.get(i.id) || 0);
  const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  root.innerHTML = `
    <input type="search" class="pk-search" placeholder="Chercher un article (nom, réf., catégorie)" aria-label="Chercher un article" autocomplete="off">
    <ul class="picker"></ul>
    <ul class="cart"></ul>`;
  const search = root.querySelector(".pk-search"), results = root.querySelector(".picker"), cartEl = root.querySelector(".cart");
  const label = (i) => {
    const left = (opts.strict ? i.qty : free(i)) - (cart.get(i.id) || 0);
    if (left <= 0) return `<span class="dispo none">${opts.strict ? "Plus en stock" : "Plus de stock libre"}</span>`;
    return `<span class="dispo">${left} ${opts.strict ? "dispo" : "libre"}</span>`;
  };
  const drawResults = () => {
    const q = norm(search.value.trim());
    if (!q) { results.innerHTML = ""; return; }
    const found = items.filter((i) => norm(`${i.name} ${i.ref} ${i.category}`).includes(q)).slice(0, 8);
    results.innerHTML = found.map((i) => `<li><button type="button" data-add="${i.id}" ${opts.strict && i.qty - (cart.get(i.id) || 0) <= 0 ? "disabled" : ""}>
        <span>${esc(i.name)}<small>${[i.ref, i.category].filter(Boolean).map(esc).join(" · ")}</small></span>${label(i)}</button></li>`).join("")
      || `<li class="empty">Aucun article trouvé.${opts.emptyHint ? " " + opts.emptyHint : ""}</li>`;
    results.querySelectorAll("[data-add]").forEach((b) => (b.onclick = () => {
      const id = +b.dataset.add;
      cart.set(id, (cart.get(id) || 0) + 1);
      search.value = ""; drawResults(); drawCart(); search.focus();
    }));
  };
  const drawCart = () => {
    cartEl.innerHTML = [...cart.entries()].map(([id, q]) => {
      const i = items.find((x) => x.id === id);
      if (!i) return "";
      const short = !opts.strict && q > free(i);
      const info = opts.strict ? `${i.qty} en stock`
        : `${i.qty} en stock${reserved.get(id) ? ` · ${reserved.get(id)} déjà prévu${reserved.get(id) > 1 ? "s" : ""} ailleurs` : ""}`;
      return `<li class="${short ? "short" : ""}"><span>${esc(i.name)}<small>${info}${short ? " · stock insuffisant, pense à commander" : ""}</small></span>
        <span class="stepper"><button type="button" data-dec="${id}" aria-label="Retirer un">−</button><b>${q}</b><button type="button" data-inc="${id}" aria-label="Ajouter un" ${opts.strict && q >= i.qty ? "disabled" : ""}>+</button></span></li>`;
    }).join("");
    cartEl.querySelectorAll("[data-inc]").forEach((b) => (b.onclick = () => { const id = +b.dataset.inc; cart.set(id, cart.get(id) + 1); drawCart(); }));
    cartEl.querySelectorAll("[data-dec]").forEach((b) => (b.onclick = () => {
      const id = +b.dataset.dec, q = cart.get(id) - 1;
      if (q <= 0) cart.delete(id); else cart.set(id, q);
      drawCart();
    }));
  };
  search.oninput = drawResults;
  drawCart();
}

// Quantités prévues sur les interventions pas encore terminées (hors une intervention donnée)
async function loadReserved(exceptJob = null) {
  const { data, error } = await sb.from("job_items").select("job_id, item_id, qty, jobs(status)");
  if (error) throw error;
  const m = new Map();
  data.filter((r) => r.jobs?.status !== "done" && r.job_id !== exceptJob).forEach((r) => m.set(r.item_id, (m.get(r.item_id) || 0) + r.qty));
  return { map: m, rows: data };
}

// ---------- Rapport d'intervention : le message envoyé dans le groupe et la fiche de l'appli ----------
const OUTCOME_LINE = {
  resolu: ["✅", "Terminé, tout fonctionne correctement"],
  partiel: ["🟠", "Résolu en partie, il reste quelque chose à faire"],
  a_revoir: ["🔴", "À revoir, il faut repasser"]
};
const upFirst = (t) => t.charAt(0).toLocaleUpperCase("fr-FR") + t.slice(1);
// Une ligne par chose faite : on coupe aux retours à la ligne et aux fins de phrase (« M. Martin » reste entier)
const reportLines = (t) => String(t || "").replace(/([\p{L}\d)]{3})\.\s+(?=\p{Lu})/gu, "$1\n").split(/\n+/)
  .map((l) => l.replace(/^\s*[-•*]\s+/, "").trim()).filter(Boolean).map(upFirst);
const reportGear = (j, used) => [...(used || []).map((u) => `${-u.qty} × ${u.items?.name || "Article"}${u.items?.ref ? ` (${u.items.ref})` : ""}`), ...reportLines(j.extra_material)];
const crewPhrase = (j) => crewOf(j).map(nameOf).join(", ").replace(/, ([^,]*)$/, " et $1") || "Non attribué";
const hourOf = (iso) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const reportWhen = (j) => !j.done_at ? "" : okDur(durMin(j)) ? `, ${hourOf(j.started_at)} à ${hourOf(j.done_at)} (${fmtDur(durMin(j)).replace(/ /g, "\u00a0")})` : `, terminée à ${hourOf(j.done_at)}`;

function reportText(j, used, nPhotos = 0) {
  const addr = [j.address, j.city].filter(Boolean).join(", "), done = reportLines(j.report), gear = reportGear(j, used), [ico, state] = OUTCOME_LINE[j.outcome] || ["", STATUS[j.status]];
  const list = (a) => (a.length > 1 ? a.map((x) => `- ${x}`) : a);
  return [
    `*Intervention — ${j.client.replace(/[*_~`]/g, "").trim()}*`,
    ...(addr ? [`📍 ${addr}`] : []),
    `📅 ${upFirst(fmtLong(j.done_at ? new Date(j.done_at) : parseYmd(j.date)))}${reportWhen(j)}`,
    `👤 ${crewPhrase(j)}`,
    `🔧 ${j.type}${j.poste ? `, ${j.poste}` : ""}`,
    ``, `*Travail effectué*`, ...list(done.length ? done : ["Rien de noté"]),
    ...(gear.length > 2 ? [``, `*Matériel*`, ...list(gear)] : gear.length ? [``, `*Matériel :* ${gear.join(", ")}`] : []),
    ...(SIGN || j.signature ? [``, j.signature ? `Signé par ${j.signed_by || "le client"}` : "Non signé par le client"] : []),
    ``, `*État :* ${ico} ${state}`,
    ...(nPhotos ? [`📷 ${nPhotos} photo${nPhotos > 1 ? "s" : ""}`] : [])
  ].join("\n");
}
// Aperçu fidèle du message : gras et listes comme dans WhatsApp
const waHTML = (text) => esc(text).split("\n").map((l) => l ? `<p class="${/^- /.test(l) ? "li" : ""}">${l.replace(/^- /, "").replace(/^\*(.+?)\*/, "<b>$1</b>")}</p>` : `<p class="gap"></p>`).join("");
// Fiche affichée dans l'appli, même ordre que le message
function reportCard(j, used) {
  const done = reportLines(j.report), gear = reportGear(j, used);
  const ul = (a) => (a.length > 1 ? `<ul>${a.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p>${esc(a[0])}</p>`);
  return `<section class="rapport">
    <div class="rp-state ${esc(j.outcome || "resolu")}"><svg viewBox="0 0 24 24" aria-hidden="true">${j.outcome === "a_revoir" ? `<path d="M12 6.5v7M12 17.4v.1"/>` : j.outcome === "partiel" ? `<path d="M7 12h10"/>` : `<path d="M6.5 12.5l3.8 3.8 7.4-8"/>`}</svg>
      <span><b>${(OUTCOME_LINE[j.outcome] || ["", "Terminée"])[1]}</b>${j.done_at ? `<small>${upFirst(fmtLong(new Date(j.done_at)))}${esc(reportWhen(j))}</small>` : ""}</span></div>
    <h3>Travail effectué</h3>${ul(done.length ? done : ["Rien de noté"])}
    ${gear.length ? `<h3>Matériel</h3>${ul(gear)}` : ""}
    ${!SIGN && !j.signature ? "" : `<h3>Signature</h3>${j.signature ? `<img class="sig-img" src="${esc(j.signature)}" alt="Signature du client"><p class="muted">Signé par ${esc(j.signed_by || "le client")}</p>` : `<p>Non signée</p>`}`}
  </section>`;
}

// Écran de fin : coche qui se dessine, durée, badge débloqué et prochaine intervention
const TICK = (ok) => `<svg class="tick ${ok ? "" : "soft"}" viewBox="0 0 96 96" aria-hidden="true"><circle class="tk-c" cx="48" cy="48" r="38"/><path class="tk-v" d="M31 49.5l12 12 23-25" pathLength="100"/>
  <g class="tk-s">${[0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<path d="M48 4v-7" transform="rotate(${a} 48 48)"/>`).join("")}</g></svg>`;
async function winHTML(j, nPhotos) {
  const ok = j.outcome === "resolu", m = durMin(j);
  let fresh = [], left = [], total = 0;
  try {
    const M = await loadMonthData(0), mine = M.jobs.filter((x) => onJob(x, me.id));
    if (onJob(j, me.id)) {   // badges gagnés grâce à cette intervention : on compare avec et sans elle
      let drop = nPhotos;
      const before = badgeStats(me.id, { ...M, jobs: M.jobs.filter((x) => x.id !== j.id), photos: M.photos.filter((p) => !(p.uploaded_by === me.id && drop-- > 0)) }), after = badgeStats(me.id, M);
      fresh = BADGES.filter((b) => b.val(after) >= b.goal && b.val(before) < b.goal);
    }
    const day = mine.filter((x) => x.date === ymd(new Date())).sort((a, b) => a.time.localeCompare(b.time));
    total = day.length; left = day.filter((x) => x.status !== "done");
  } catch (e) {}
  const first = me.full_name.split(" ")[0];
  return `<div class="win">${TICK(ok)}
    <h2>${ok ? `Bien joué ${esc(first)}` : "C'est noté"}</h2>
    <p>${esc(j.client)}, ${OUTCOME[j.outcome].toLowerCase()}${okDur(m) ? ` en <b>${fmtDur(m)}</b>` : ""}</p>
    ${fresh.map((b) => `<div class="win-badge">${medal(b, 1, "pop")}<span><small>Badge débloqué</small><b>${esc(b.name)}</b></span></div>`).join("")}
    ${total ? `<p class="win-next">${left.length ? `Prochaine : <b>${hhmm(left[0].time)} ${esc(left[0].client)}</b>${left[0].city ? `, ${esc(left[0].city)}` : ""}` : "C'était la dernière de ta journée."}</p>` : ""}
  </div>`;
}

async function openShare(jobId, justFinished = false, warning = "", nPhotos = 0) {
  const [{ data: j, error }, { data: used }] = await Promise.all([
    sb.from("jobs").select("*").eq("id", jobId).single(),
    sb.from("movements").select("qty, items(name, ref)").eq("job_id", jobId)
  ]);
  if (error) return fail(error);
  let photos = [];
  try { photos = await loadPhotos(jobId); } catch (e) {}
  const text = reportText(j, used, photos.length);
  const canShareFiles = photos.length && navigator.canShare && navigator.canShare({ files: [new File([new Blob()], "test.jpg", { type: "image/jpeg" })] });
  const win = justFinished ? await winHTML(j, nPhotos) : "";
  openModal(`
    ${win || `<h2>Envoyer le rapport</h2>`}
    ${warning ? `<p class="banner" style="margin:0">${esc(warning)}</p>` : ""}
    <p class="muted" style="margin:0">Envoie le rapport dans votre groupe WhatsApp : il est déjà rédigé, tu n'as plus qu'à choisir le groupe.${canShareFiles ? " Avec les photos, le texte est aussi copié : colle-le si WhatsApp ne l'affiche pas." : ""}</p>
    <div class="wa-preview" aria-label="Aperçu du message">${waHTML(text)}</div>
    <div class="foot">
      <button class="btn ghost left" id="sh-copy">Copier le texte</button>
      <button class="btn ghost" id="sh-close">Fermer</button>
      ${canShareFiles ? `<button class="btn wa" id="sh-files">Partager avec les ${photos.length} photo${photos.length > 1 ? "s" : ""}</button>` : ""}
      <a class="btn ${canShareFiles ? "ghost" : "wa"}" id="sh-wa" href="https://api.whatsapp.com/send?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">${canShareFiles ? "Texte seul sur WhatsApp" : "Envoyer sur WhatsApp"}</a>
    </div>`);
  const sf = $("#sh-files");
  if (sf) sf.onclick = async () => {
    sf.disabled = true; sf.textContent = "Préparation…";
    try {
      const files = await Promise.all(photos.map(async (p, k) => new File([await (await fetch(p.url)).blob()], `photo-${k + 1}.jpg`, { type: "image/jpeg" })));
      await navigator.clipboard?.writeText(text).catch(() => {});
      await navigator.share({ files, text });
      closeModal();
    } catch (e) {
      if (e.name !== "AbortError") toast("Partage impossible : utilise « Texte seul » puis ajoute les photos à la main");
    }
    sf.disabled = false; sf.textContent = `Partager avec les ${photos.length} photo${photos.length > 1 ? "s" : ""}`;
  };
  $("#sh-close").onclick = closeModal;
  $("#sh-wa").addEventListener("click", () => setTimeout(closeModal, 300));
  $("#sh-copy").onclick = async () => {
    try { await navigator.clipboard.writeText(text); toast("Rapport copié : colle-le dans WhatsApp"); }
    catch (e) { toast("Copie impossible : sélectionne le texte et copie-le à la main"); }
  };
}

// =====================================================================
//  Packs de matériel (monocaisse, multicaisse…)
// =====================================================================
async function loadKits() {
  const { data, error } = await sb.from("kits").select("*, kit_lines(*)").order("position");
  if (error) throw error;
  return (data || []).map((k) => ({ ...k, kit_lines: (k.kit_lines || []).slice().sort((a, b) => a.position - b.position) }));
}

// Barre de packs + panneau de configuration, dans « Matériel à prévoir »
function makeKitBar(root, kits, items, cart, onAdded) {
  const itemOf = (id) => items.find((i) => i.id === id);
  const drawBar = () => {
    root.innerHTML = kits.length ? `<div class="kit-bar">${kits.map((k) => `<button type="button" class="kit-btn" data-kit="${k.id}"><span>📦</span>${esc(k.name)}</button>`).join("")}</div><div id="kit-panel"></div>` : "";
    root.querySelectorAll("[data-kit]").forEach((b) => (b.onclick = () => openKit(kits.find((k) => k.id === +b.dataset.kit))));
  };
  const openKit = (k) => {
    let posts = Math.max(k.min_posts, k.multi ? 2 : 1);
    const panel = $("#kit-panel");
    const lines = k.kit_lines.map((l) => ({ ...l, pick: l.choices.find((c) => itemOf(c)) ?? null }));
    const draw = () => {
      panel.innerHTML = `
        <div class="kit-panel">
          <div class="row"><b>${esc(k.name)}</b><button type="button" class="btn small ghost" id="kit-x">Fermer</button></div>
          ${k.multi ? `<div class="kit-posts"><span>Nombre de postes</span>
            <span class="stepper"><button type="button" id="kp-dec" aria-label="Un poste de moins" ${posts <= k.min_posts ? "disabled" : ""}>−</button><b>${posts}</b><button type="button" id="kp-inc" aria-label="Un poste de plus">+</button></span></div>` : ""}
          <ul class="kit-lines">${lines.map((l, n) => {
            const q = l.qty * posts, it = itemOf(l.pick);
            const opts = l.choices.map((c) => itemOf(c)).filter(Boolean);
            return `<li><span class="kl-q">${q} ×</span>
              ${opts.length > 1 ? `<select data-line="${n}" aria-label="${esc(l.label)}">${opts.map((o) => `<option value="${o.id}" ${o.id === l.pick ? "selected" : ""}>${esc(o.name)}</option>`).join("")}</select>`
                : `<span class="kl-name">${it ? esc(it.name) : `<span class="error">${esc(l.label)} : aucun article lié</span>`}</span>`}
              ${it ? `<small class="${it.qty < q ? "kl-short" : "muted"}">${it.qty} en stock</small>` : ""}</li>`;
          }).join("")}</ul>
          <div class="foot"><button type="button" class="btn primary" id="kit-add">Ajouter au matériel prévu</button></div>
        </div>`;
      $("#kit-x").onclick = () => (panel.innerHTML = "");
      const dec = $("#kp-dec"); if (dec) dec.onclick = () => { posts = Math.max(k.min_posts, posts - 1); draw(); };
      const inc = $("#kp-inc"); if (inc) inc.onclick = () => { posts = Math.min(50, posts + 1); draw(); };
      panel.querySelectorAll("[data-line]").forEach((s) => (s.onchange = () => { lines[+s.dataset.line].pick = +s.value; draw(); }));
      $("#kit-add").onclick = () => {
        lines.forEach((l) => { if (l.pick) cart.set(l.pick, (cart.get(l.pick) || 0) + l.qty * posts); });
        panel.innerHTML = "";
        onAdded(k, posts);
      };
    };
    draw();
  };
  drawBar();
}

// ---------- Onglet « Packs » d'InfoStock (admins) ----------
function subKits(sub, D) {
  sub.innerHTML = `<p class="loading">Chargement…</p>`;
  loadKits().then((kits) => {
    const name = (id) => D.items.find((i) => i.id === id)?.name || "Article supprimé";
    sub.innerHTML = `
      <div class="toolbar"><p class="muted" style="margin:0">Les packs s'ajoutent d'un clic au matériel à prévoir d'une intervention. Les quantités sont données <b>par poste</b> : pour un pack multicaisse, elles sont multipliées par le nombre de postes.</p>
        <button class="btn primary" id="newkit">+ Pack</button></div>
      <div class="kit-cards">${kits.map((k) => `<div class="panel"><h3>${esc(k.name)} ${k.multi ? `<span class="pill todo">multicaisse · ${k.min_posts} postes min.</span>` : ""}</h3>
        <ul class="list">${k.kit_lines.map((l) => `<li><span><b>${l.qty} ×</b> ${esc(l.label)}<br><span class="sub">${l.choices.map(name).map(esc).join(" ou ") || "aucun article lié"}</span></span></li>`).join("") || `<li class="empty">Pack vide.</li>`}</ul>
        <div class="foot" style="padding:10px 14px"><button class="btn small ghost" data-kedit="${k.id}">Modifier</button></div></div>`).join("")
        || `<p class="empty">Aucun pack. Crée le premier avec « + Pack ».</p>`}</div>`;
    $("#newkit").onclick = () => openKitForm(D, null);
    sub.querySelectorAll("[data-kedit]").forEach((b) => (b.onclick = () => openKitForm(D, kits.find((k) => k.id === +b.dataset.kedit))));
  }).catch((e) => { sub.innerHTML = `<p class="error">Les packs ne sont pas encore installés : lance 12-packs.sql dans Supabase. (${esc(e.message)})</p>`; });
}

function openKitForm(D, k) {
  const lines = k ? k.kit_lines.map((l) => ({ label: l.label, qty: l.qty, choices: [...l.choices] })) : [{ label: "", qty: 1, choices: [] }];
  const itemOpts = (sel) => `<option value="">—</option>` + D.items.map((i) => `<option value="${i.id}" ${i.id === sel ? "selected" : ""}>${esc(i.name)}</option>`).join("");
  const read = () => lines.forEach((l, n) => {
    l.label = $(`#kl-label-${n}`).value.trim();
    l.qty = Math.max(1, parseInt($(`#kl-qty-${n}`).value) || 1);
    l.choices = [0, 1, 2].map((c) => +$(`#kl-c${c}-${n}`).value).filter(Boolean);
  });
  const draw = () => {
    openModal(`
      <h2>${k ? "Modifier le pack" : "Nouveau pack"}</h2>
      <div class="field"><label for="k-name">Nom du pack</label><input id="k-name" value="${esc(k?.name || "")}" placeholder="Ex. Installation multicaisse"></div>
      <div class="grid2">
        <label class="check"><input type="checkbox" id="k-multi" ${k?.multi ? "checked" : ""}> Plusieurs postes (multicaisse)</label>
        <div class="field"><label for="k-min">Nombre minimum de postes</label><input id="k-min" type="number" min="1" value="${k?.min_posts || 1}"></div>
      </div>
      <p class="muted" style="margin:0;font-size:13px">Pour chaque ligne : la quantité par poste et jusqu'à 3 articles au choix (ex. grand <i>ou</i> petit tiroir). Le premier est proposé par défaut.</p>
      <div class="kit-edit">${lines.map((l, n) => `
        <fieldset class="step"><legend>Ligne ${n + 1}</legend>
          <div class="grid2">
            <div class="field"><label for="kl-label-${n}">Nom</label><input id="kl-label-${n}" value="${esc(l.label)}" placeholder="Ex. Tiroir-caisse"></div>
            <div class="field"><label for="kl-qty-${n}">Quantité par poste</label><input id="kl-qty-${n}" type="number" min="1" value="${l.qty}"></div>
          </div>
          ${[0, 1, 2].map((c) => `<div class="field"><label for="kl-c${c}-${n}">${c === 0 ? "Article proposé" : "ou"}</label><select id="kl-c${c}-${n}">${itemOpts(l.choices[c])}</select></div>`).join("")}
          <button type="button" class="btn small ghost danger" data-krm="${n}">Retirer cette ligne</button>
        </fieldset>`).join("")}</div>
      <button type="button" class="btn small" id="k-addline">+ Ajouter une ligne</button>
      <p class="error" id="k-err"></p>
      <div class="foot">
        ${k ? `<button class="btn danger ghost left" id="k-del">Supprimer le pack</button>` : ""}
        <button class="btn ghost" id="k-cancel">Annuler</button><button class="btn primary" id="k-ok">Enregistrer</button>
      </div>`);
    $("#k-addline").onclick = () => { read(); lines.push({ label: "", qty: 1, choices: [] }); draw(); };
    document.querySelectorAll("[data-krm]").forEach((b) => (b.onclick = () => { read(); lines.splice(+b.dataset.krm, 1); draw(); }));
    $("#k-cancel").onclick = closeModal;
    $("#k-ok").onclick = async () => {
      read();
      const name = $("#k-name").value.trim();
      const multi = $("#k-multi").checked;
      const min_posts = multi ? Math.max(2, parseInt($("#k-min").value) || 2) : 1;
      const clean = lines.filter((l) => l.label && l.choices.length);
      if (!name) return ($("#k-err").textContent = "Donne un nom au pack.");
      if (!clean.length) return ($("#k-err").textContent = "Ajoute au moins une ligne avec un nom et un article.");
      const btn = $("#k-ok"); btn.disabled = true;
      const res = k ? await sb.from("kits").update({ name, multi, min_posts }).eq("id", k.id).select().single()
        : await sb.from("kits").insert({ name, multi, min_posts, position: 99 }).select().single();
      if (res.error) { btn.disabled = false; $("#k-err").textContent = res.error.code === "23505" ? "Un pack porte déjà ce nom." : res.error.message; return; }
      const kitId = res.data.id;
      await sb.from("kit_lines").delete().eq("kit_id", kitId);
      const { error } = await sb.from("kit_lines").insert(clean.map((l, n) => ({ kit_id: kitId, label: l.label, qty: l.qty, choices: l.choices, position: n + 1 })));
      if (error) { btn.disabled = false; $("#k-err").textContent = error.message; return; }
      closeModal(); toast("Pack enregistré"); go();
    };
    const del = $("#k-del");
    if (del) del.onclick = async () => {
      if (del.dataset.confirm !== "1") { del.dataset.confirm = "1"; del.textContent = "Confirmer la suppression"; return; }
      const { error } = await sb.from("kits").delete().eq("id", k.id);
      if (error) return fail(error);
      closeModal(); toast("Pack supprimé"); go();
    };
  };
  draw();
}

async function openJob(id) {
  const [{ data: j, error }, { data: used }] = await Promise.all([
    sb.from("jobs").select("*").eq("id", id).single(),
    sb.from("movements").select("qty, items(name, ref)").eq("job_id", id),
  ]);
  const { data: planned } = await sb.from("job_items").select("qty, items(name, ref, location)").eq("job_id", id);
  if (error) return fail(error, "Intervention introuvable");
  const canAct = isAdmin() || onJob(j, me.id);
  const addr = [j.address, j.city].filter(Boolean).join(", ");
  const done = j.status === "done";

  openModal(`
    <header class="job-hero">
      <button type="button" class="icon-btn" id="m-x" aria-label="Fermer">${ICON.prev}</button>
      <h2>${esc(j.client)}</h2>
      <p>${j.status === "todo" ? `Prévue ${j.date === ymd(new Date()) ? "aujourd'hui" : fmtLong(parseYmd(j.date))} à ${hhmm(j.time)}` : liveSince(j) ? "En cours" : esc(stateText(j))}${addr ? `<br>${esc(addr)}` : ""}</p>
      <div id="job-chrono">${chronoHTML(j)}</div>
    </header>
    ${addr || j.phone || j.client_id ? `<div class="job-quick">
      ${j.phone ? `<a href="${esc(telOf(j.phone))}">${ICON.phone}Appeler</a>` : ""}
      ${addr ? `<a href="${mapsDir(addr)}" target="_blank" rel="noopener">${ICON.pin}Y aller</a>` : ""}
      ${j.client_id ? `<button type="button" id="job-cli">${ICON.store}Client</button>` : ""}</div>` : ""}
    ${done ? reportCard(j, used) : ""}
    <div class="job-what"><h3>${esc(j.type)}${j.poste ? `, ${esc(j.poste)}` : ""}</h3>${j.note ? `<p class="pre">${esc(j.note)}</p>` : ""}</div>
    <dl class="kv">
      <dt>Quand</dt><dd>${fmtLong(parseYmd(j.date))} à ${hhmm(j.time)}</dd>
      <dt>Durée</dt><dd id="job-dur">${okDur(durMin(j)) ? `<b>${fmtDur(durMin(j))}</b> <span class="muted">(réelle)</span>` : j.status === "doing" && j.started_at ? `en cours depuis ${hhmm(new Date(j.started_at).toTimeString())}` : `<span class="muted">…</span>`}</dd>
      ${j.phone ? `<dt>Téléphone</dt><dd>${esc(j.phone)}</dd>` : ""}
      <dt>${crewOf(j).length > 1 ? "Techniciens" : "Technicien"}</dt><dd>${crewHTML(j)}</dd>
    </dl>
    ${!done && planned?.length ? `<section class="planned-card"><h3>Matériel à prévoir</h3><ul class="used">${planned.map((p) =>
      `<li><b>${p.qty} ×</b> ${esc(p.items?.name || "Article supprimé")}${p.items?.location ? ` <span class="loc">${esc(p.items.location)}</span>` : ""}</li>`).join("")}</ul></section>` : ""}
    <div id="job-access"></div>
    <div id="job-guides"></div>
    <div id="job-history"></div>
    <div id="job-reacts"></div>
    <div id="job-photos"></div>
    <div class="foot">
      ${isAdmin() && !done ? `<button class="btn ghost left" id="m-edit">Modifier</button>` : ""}
      ${isAdmin() && done ? `<button class="btn ghost left" id="m-again">Planifier un retour</button>` : ""}
      ${done || !canAct ? `<button class="btn ghost" id="m-close">Fermer</button>` : ""}
      ${done ? `<button class="btn wa" id="m-share">Envoyer sur WhatsApp</button>` : ""}
      ${canAct && !done ? `<button class="btn ${j.status === "doing" ? "cta big" : "ghost"}" id="m-finish">Terminer</button>` : ""}
      ${canAct && j.status === "todo" ? `<button class="btn cta big" id="m-start">Démarrer</button>` : ""}
    </div>`);

  $("#m-x").onclick = closeModal;
  const mc = $("#m-close"); if (mc) mc.onclick = closeModal;
  const ed = $("#m-edit"); if (ed) ed.onclick = () => openJobForm(j);
  const jc = $("#job-cli"); if (jc) jc.onclick = () => openClient(j.client_id);
  const ag = $("#m-again"); if (ag) ag.onclick = () => openJobForm(null, {
    client: j.client, client_id: j.client_id, address: j.address, city: j.city, phone: j.phone, type: j.type, poste: j.poste || "", tech_id: j.tech_id, mates: j.mates || [],
    date: ymd(addDays(new Date(), 1)), note: `Retour suite à l'intervention du ${parseYmd(j.date).toLocaleDateString("fr-FR")}${j.report ? " : " + reportLines(j.report).join(". ") : ""}`
  });
  const st = $("#m-start"); if (st) st.onclick = async () => {
    st.disabled = true;
    if (activeBreak(myBreak)) { try { await endBreak(); } catch (e) { /* pas bloquant */ } }
    const { error } = await sb.rpc("start_job", { p_job: j.id });
    if (error) { st.disabled = false; return fail(error); }
    closeModal(); toast("Intervention démarrée"); go();
  };
  const fi = $("#m-finish"); if (fi) fi.onclick = () => openFinish(j);
  const sh = $("#m-share"); if (sh) sh.onclick = () => openShare(j.id);
  if (liveSince(j)) estimateFor(j.type).then((e) => { const c = $("#job-chrono"); if (c && e) c.innerHTML = chronoHTML(j, e.min); }).catch(() => {});
  fillJobExtras(j, canAct);
  fillJobHistory(j).catch(() => {});
  fillJobAccess(j).catch(() => {});
  fillJobGuides(j).catch(() => {});
  if (!okDur(durMin(j))) estimateFor(j.type).then((e) => {
    const d = $("#job-dur"); if (!d || j.status === "doing") return;
    d.innerHTML = e ? `environ <b>${fmtDur(e.min)}</b> <span class="muted">(habituel pour ce type, sur ${e.n} interventions)</span>` : `<span class="muted">pas encore assez d'historique pour estimer</span>`;
  }).catch(() => {});
}

async function openFinish(j) {
  const { data: items, error } = STOCK ? await sb.from("items").select("*").order("name") : { data: [] };
  if (error) return fail(error);
  const cart = new Map(); // item id -> quantité
  let outcome = "";

  openModal(`
    <h2>Terminer : ${esc(j.client)}</h2>

    <fieldset class="step"><legend>1. Résultat</legend>
      <div class="outcomes" role="radiogroup" aria-label="Résultat de l'intervention">
        ${Object.entries(OUTCOME).map(([k, l]) => `<button type="button" class="outcome ${k}" role="radio" aria-checked="false" data-oc="${k}">${l}</button>`).join("")}
      </div>
    </fieldset>

    <fieldset class="step"><legend>2. Travail effectué</legend>
      <p class="muted" style="margin:0;font-size:13px">Une ligne par chose faite : le rapport se met en forme tout seul.</p>
      <div class="chips">${REPORT_CHIPS.map((c) => `<button type="button" class="chip" data-chip="${esc(c)}">${esc(c)}</button>`).join("")}</div>
      <textarea id="f-report" rows="4" aria-label="Travail effectué" placeholder="Ex.&#10;Port COM changé dans le logiciel&#10;Produit et touche ajoutés"></textarea>
    </fieldset>

    ${!STOCK ? `<fieldset class="step"><legend>3. Matériel utilisé <span class="muted">(facultatif)</span></legend>
      <textarea id="f-extra" rows="2" aria-label="Matériel utilisé" placeholder="Ex. 1 imprimante ticket, 1 tiroir-caisse, 2 câbles RJ45"></textarea>
    </fieldset>` : `<fieldset class="step"><legend>3. Matériel utilisé</legend>
      <p class="muted" id="f-prefill" style="margin:0;font-size:13px" hidden>Prérempli avec le matériel prévu par l'admin : ajuste les quantités, ou retire ce que tu n'as pas utilisé.</p>
      <div id="f-picker"></div>
      <details class="extra"><summary>Matériel hors stock (acheté sur place, prêté par le client…)</summary>
        <textarea id="f-extra" rows="2" aria-label="Matériel hors stock" placeholder="Ex. 1 câble USB acheté chez le client"></textarea>
      </details>
    </fieldset>`}

    ${!SIGN ? "" : `<fieldset class="step"><legend>4. Signature du client <span class="muted">(facultatif)</span></legend>
      <div class="sig-wrap"><canvas id="f-sig" aria-label="Zone de signature"></canvas><span class="sig-hint" id="f-sig-hint">Signer ici avec le doigt</span></div>
      <div class="sig-row">
        <input id="f-signer" placeholder="Nom du signataire" aria-label="Nom du signataire">
        <button type="button" class="btn small ghost" id="f-sig-clear">Effacer</button>
      </div>
    </fieldset>`}

    <fieldset class="step"><legend>${SIGN ? 5 : 4}. Photos <span class="muted">(facultatif)</span></legend>
      <p class="muted" style="margin:0;font-size:13px">Avant / après, installation terminée, étiquette du matériel… Elles sont réduites automatiquement.</p>
      <div id="f-photos"></div>
    </fieldset>

    <p class="error" id="f-err"></p>
    <div class="foot"><button class="btn ghost" id="f-cancel">Annuler</button><button class="btn primary" id="f-ok">Valider l'intervention</button></div>`);
  const photos = [];
  makePhotoPicker($("#f-photos"), photos);

  // --- Résultat
  document.querySelectorAll("[data-oc]").forEach((b) => (b.onclick = () => {
    outcome = b.dataset.oc;
    document.querySelectorAll("[data-oc]").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
  }));

  // --- Phrases rapides
  document.querySelectorAll("[data-chip]").forEach((b) => (b.onclick = () => {
    const t = $("#f-report");
    t.value = (t.value.trim() ? t.value.trim() + "\n" : "") + b.dataset.chip;
    t.focus();
  }));

  // --- Matériel : prérempli avec le matériel prévu
  if (STOCK) {
  const { data: planned } = await sb.from("job_items").select("item_id, qty").eq("job_id", j.id);
  (planned || []).forEach((p) => { const it = items.find((i) => i.id === p.item_id); if (it && it.qty > 0) cart.set(p.item_id, Math.min(p.qty, it.qty)); });
  if (cart.size) $("#f-prefill").hidden = false;
  }
  if (STOCK) makePicker($("#f-picker"), items, cart, { strict: true, emptyHint: "Si tu as utilisé autre chose, note-le dans « Matériel hors stock »." });

  // --- Signature (seulement si activée dans config.js)
  const canvas = $("#f-sig") || document.createElement("canvas"), ctx = canvas.getContext("2d");
  let signed = false, drawing = false;
  if (SIGN) {
  const fit = () => {
    const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    canvas.width = r.width * dpr; canvas.height = r.height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = 2.2; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#0b2540";
  };
  requestAnimationFrame(fit);
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  canvas.onpointerdown = (e) => { drawing = true; canvas.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.moveTo(...pos(e)); };
  canvas.onpointermove = (e) => {
    if (!drawing) return;
    ctx.lineTo(...pos(e)); ctx.stroke();
    if (!signed) { signed = true; $("#f-sig-hint").hidden = true; }
  };
  canvas.onpointerup = canvas.onpointercancel = () => { drawing = false; };
  $("#f-sig-clear").onclick = () => { ctx.clearRect(0, 0, canvas.width, canvas.height); signed = false; $("#f-sig-hint").hidden = false; };
  }

  // --- Validation
  $("#f-cancel").onclick = closeModal;
  $("#f-ok").onclick = async () => {
    const err = $("#f-err");
    if (!outcome) { err.textContent = "Choisis le résultat de l'intervention (étape 1)."; return; }
    if (!$("#f-report").value.trim()) { err.textContent = "Écris en quelques mots ce que tu as fait (étape 2)."; return; }
    if (signed && !$("#f-signer").value.trim()) { err.textContent = "Indique le nom de la personne qui a signé."; return; }
    // Signature : fond blanc pour qu'elle reste lisible en mode sombre
    let signature = "";
    if (signed) {
      const out = document.createElement("canvas");
      out.width = canvas.width; out.height = canvas.height;
      const o = out.getContext("2d"); o.fillStyle = "#fff"; o.fillRect(0, 0, out.width, out.height); o.drawImage(canvas, 0, 0);
      signature = out.toDataURL("image/jpeg", 0.7);
    }
    const used = [...cart.entries()].map(([item, qty]) => ({ item, qty }));
    const btn = $("#f-ok"); btn.disabled = true; err.textContent = "";
    const { error } = await sb.rpc("finish_job", {
      p_job: j.id, p_items: used, p_report: $("#f-report").value.trim(), p_outcome: outcome,
      p_extra: $("#f-extra").value.trim(), p_signature: signature, p_signed_by: signed ? $("#f-signer").value.trim() : ""
    });
    if (error) { btn.disabled = false; err.textContent = error.message; return; }
    const low = items.filter((i) => cart.has(i.id) && i.qty - cart.get(i.id) < i.min_qty).map((i) => i.name);
    const warnings = []; let sent = 0;
    if (low.length) warnings.push(`Stock bas après cette intervention : ${low.join(", ")}`);
    if (photos.length) {
      const r = await uploadPhotos(j.id, photos.map((p) => p.blob), (i, n) => (btn.textContent = `Envoi des photos ${i}/${n}…`));
      sent = r.ok;
      if (r.failed) warnings.push(`${r.failed} photo(s) n'ont pas pu être envoyées : ajoute-les depuis la fiche de l'intervention.`);
    }
    go();
    openShare(j.id, true, warnings.join(" "), sent);
  };
}

async function openJobForm(j = null, preset = {}) {
  const def = j || { date: ymd(addDays(mondayOf(weekOffset), weekOffset === 0 ? Math.min((new Date().getDay() + 6) % 7, 5) : 0)), time: "09:00", client: "", city: "", address: "", phone: "", type: JOB_TYPES[0], tech_id: techFilter !== "all" ? techFilter : "", note: "" , ...preset };
  openModal(`
    <h2>${j ? "Modifier l'intervention" : "Nouvelle intervention"}</h2>
    <div class="field ac-wrap"><label for="nj-client">Client</label><input id="nj-client" value="${esc(def.client)}" placeholder="Tape le nom : le fichier clients se propose"></div>
    <div class="grid2">
      <div class="field"><label for="nj-address">Adresse</label><input id="nj-address" value="${esc(def.address)}"></div>
      <div class="field"><label for="nj-city">Ville</label><input id="nj-city" value="${esc(def.city)}"></div>
      <div class="field"><label for="nj-phone">Téléphone</label><input id="nj-phone" type="tel" value="${esc(def.phone)}"></div>
      <div class="field"><label for="nj-type">Type</label><select id="nj-type">${(JOB_TYPES.includes(def.type) ? JOB_TYPES : [def.type, ...JOB_TYPES]).map((t) => `<option ${t === def.type ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></div>
      <p class="hint" id="nj-est" style="grid-column:1/-1;margin:-4px 0 0"></p>
      <div class="field"><label for="nj-poste">Caisse / poste concerné <span class="muted">(facultatif)</span></label>
        <input id="nj-poste" list="nj-postes" value="${esc(def.poste || "")}" placeholder="Ex. Caisse 2, Bureau, Toutes les caisses">
        <datalist id="nj-postes">${["Caisse 1", "Caisse 2", "Caisse 3", "Caisse 4", "Toutes les caisses", "Bureau / poste admin", "Serveur"].map((x) => `<option value="${x}">`).join("")}</datalist></div>
      <div class="field"><label for="nj-date">Date</label><input id="nj-date" type="date" value="${def.date}"></div>
      <div class="field"><label for="nj-time">Heure</label><input id="nj-time" type="time" value="${hhmm(def.time)}"></div>
    </div>
    <div class="field"><label for="nj-tech">Technicien</label><select id="nj-tech"><option value="">Choisir…</option>
      ${techs().map((t) => `<option value="${t.id}" ${t.id === def.tech_id ? "selected" : ""}>${esc(t.full_name)}</option>`).join("")}</select></div>
    <div class="field"><span class="lbl-like" id="nj-crew-l">Il y va</span>
      <div class="seg crew-seg" role="radiogroup" aria-labelledby="nj-crew-l">
        <button type="button" role="radio" data-crew="solo" aria-checked="${!(def.mates || []).length}">Seul</button>
        <button type="button" role="radio" data-crew="team" aria-checked="${!!(def.mates || []).length}">Avec un collègue</button></div>
      <div class="mates" id="nj-mates" ${(def.mates || []).length ? "" : "hidden"}></div></div>
    <div class="field"><label for="nj-note">Note</label><textarea id="nj-note" rows="2" placeholder="Ce que le client a signalé">${esc(def.note)}</textarea></div>
    <fieldset class="step" ${STOCK ? "" : "hidden"}><legend>Matériel à prévoir <span class="muted">(facultatif)</span></legend>
      <p class="muted" style="margin:0;font-size:13px">Le technicien verra cette liste avant de partir, et elle sera préremplie quand il terminera l'intervention. Ce matériel est compté comme réservé dans InfoStock.</p>
      <div id="nj-kits"></div>
      <div id="nj-picker"></div>
    </fieldset>
    <p class="error" id="nj-err"></p>
    <div class="foot">
      ${j ? `<button class="btn danger ghost left" id="nj-del">Supprimer</button>` : ""}
      <button class="btn ghost" id="nj-cancel">Annuler</button>
      <button class="btn primary" id="nj-ok">${j ? "Enregistrer" : "Ajouter au planning"}</button>
    </div>`);

  // Durée habituelle du type choisi
  const showEst = () => estimateFor($("#nj-type").value).then((e) => { const h = $("#nj-est"); if (h) h.textContent = e ? `Durée habituelle pour ce type : environ ${fmtDur(e.min)}.` : ""; }).catch(() => {});
  $("#nj-type").addEventListener("change", showEst); showEst();

  // Collègues qui accompagnent le technicien principal
  const mates = new Set(def.mates || []);
  const drawMates = () => {
    const lead = $("#nj-tech").value;
    mates.delete(lead);
    $("#nj-mates").innerHTML = techs().filter((t) => t.id !== lead).map((t) => `<button type="button" class="mate ${mates.has(t.id) ? "on" : ""}" data-mate="${t.id}" aria-pressed="${mates.has(t.id)}" style="--tc:${colorOf(t.id)}">${avatar(t.id)}${esc(t.full_name)}</button>`).join("")
      || `<p class="muted" style="margin:0">Aucun autre technicien.</p>`;
    $$("#nj-mates [data-mate]").forEach((b) => (b.onclick = () => { mates.has(b.dataset.mate) ? mates.delete(b.dataset.mate) : mates.add(b.dataset.mate); drawMates(); }));
  };
  drawMates();
  $("#nj-tech").addEventListener("change", drawMates);
  $$("[data-crew]").forEach((b) => (b.onclick = () => {
    $$("[data-crew]").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
    $("#nj-mates").hidden = b.dataset.crew === "solo";
  }));

  let clientId = def.client_id ?? null;
  const hasClients = attachClientSuggest($("#nj-client"), (c) => {
    clientId = c.id;
    $("#nj-client").value = c.name;
    $("#nj-address").value = c.address || "";
    $("#nj-city").value = [c.postal_code, c.city].filter(Boolean).join(" ");
    if (c.phone) $("#nj-phone").value = firstPhone(c.phone);
  });
  $("#nj-client").addEventListener("input", () => { clientId = null; });

  const planCart = new Map();
  if (STOCK) try {
    const [{ data: allItems, error: ie }, res] = await Promise.all([sb.from("items").select("*").order("name"), loadReserved(j?.id ?? null)]);
    if (ie) throw ie;
    if (j) res.rows.filter((r) => r.job_id === j.id).forEach((r) => planCart.set(r.item_id, r.qty));
    makePicker($("#nj-picker"), allItems, planCart, { reserved: res.map });
    loadKits().then((kits) => makeKitBar($("#nj-kits"), kits, allItems, planCart, (k, posts) => {
      makePicker($("#nj-picker"), allItems, planCart, { reserved: res.map });
      const typeSel = $("#nj-type");
      const want = k.multi ? "Installation multicaisse" : "Installation monocaisse";
      if (typeSel && [...typeSel.options].some((o) => o.value === want)) typeSel.value = want;
      const note = $("#nj-note");
      if (note && !note.value.trim()) note.value = k.multi ? `${k.name} · ${posts} postes` : k.name;
      toast(`${k.name} ajouté${k.multi ? ` (${posts} postes)` : ""}`);
    })).catch(() => {});
  } catch (e) { $("#nj-picker").innerHTML = `<p class="error">Impossible de charger le stock : ${esc(e.message)}</p>`; }

  $("#nj-cancel").onclick = closeModal;
  $("#nj-ok").onclick = async () => {
    const row = {
      client: $("#nj-client").value.trim(), address: $("#nj-address").value.trim(), city: $("#nj-city").value.trim(),
      phone: $("#nj-phone").value.trim(), type: $("#nj-type").value, date: $("#nj-date").value,
      time: $("#nj-time").value || "09:00", tech_id: $("#nj-tech").value || null, note: $("#nj-note").value.trim()
    };
    if (hasClients()) row.client_id = clientId;   // seulement si le fichier clients est installé
    const poste = $("#nj-poste").value.trim();
    if (poste || (j && "poste" in j)) row.poste = poste;   // colonne ajoutée par 22-poste-caisse.sql
    const team = $("#nj-mates").hidden ? [] : [...mates].filter((id) => id !== row.tech_id);
    if (team.length || (j && "mates" in j)) row.mates = team;   // colonne ajoutée par 17-equipe-couleurs.sql
    if (!$("#nj-mates").hidden && !team.length) return ($("#nj-err").textContent = "Choisis le ou les collègues qui l'accompagnent, ou coche « Seul ».");
    if (!row.client) return ($("#nj-err").textContent = "Indique le nom du client.");
    if (!row.date) return ($("#nj-err").textContent = "Choisis une date.");
    if (!row.tech_id) return ($("#nj-err").textContent = "Choisis un technicien.");
    const btn = $("#nj-ok"); btn.disabled = true; localJobEdit = Date.now();
    const { data: saved, error } = j
      ? await sb.from("jobs").update(row).eq("id", j.id).select("id").single()
      : await sb.from("jobs").insert(row).select("id").single();
    if (error) { btn.disabled = false; $("#nj-err").textContent = error.message; return; }
    const { error: e2 } = !STOCK ? {} : await sb.rpc("set_job_items", { p_job: saved.id, p_items: [...planCart.entries()].map(([item, qty]) => ({ item, qty })) });
    if (e2) { btn.disabled = false; $("#nj-err").textContent = "Intervention enregistrée, mais pas le matériel prévu : " + e2.message; return; }
    if (!j && def._fromPlan) await sb.from("to_plan").delete().eq("id", def._fromPlan);
    closeModal(); toast(j ? "Intervention modifiée" : "Intervention ajoutée"); go();
  };
  const del = $("#nj-del");
  if (del) del.onclick = async () => {
    if (del.dataset.confirm !== "1") { del.dataset.confirm = "1"; del.textContent = "Confirmer la suppression"; return; }
    localJobEdit = Date.now();
    const { error } = await sb.from("jobs").delete().eq("id", j.id);
    if (error) return fail(error);
    closeModal(); toast("Intervention supprimée"); go();
  };
}

// =====================================================================
//  InfoStock : stock, à racheter, demandes d'achat, fournisseurs, pointage
// =====================================================================
let stockTab = "stock";
let reqFilter = "todo";
let reqSearch = "";
let reqUrg = "all";
let priceMode = (() => { try { return localStorage.getItem("ic-price") || "ttc"; } catch (e) { return "ttc"; } })();
const eur = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
const toTTC = (ht, vat) => (num(ht) === null ? null : num(ht) * (1 + (num(vat) ?? 20) / 100));
const inMode = (ht, vat) => (priceMode === "ttc" ? toTTC(ht, vat) : num(ht));
function money(ht, vat, qty = 1) {
  const v = inMode(ht, vat);
  return v === null ? "—" : `${eur.format(v * qty)} <small class="muted">${priceMode.toUpperCase()}</small>`;
}
const URG = { basse: "Basse", normale: "Normale", haute: "Haute" };
const URG_CLASS = { basse: "ok", normale: "todo", haute: "out" };
const REQ = { todo: "À commander", ordered: "Commandé", received: "Reçu", cancelled: "Annulé" };
const REQ_CLASS = { todo: "doing", ordered: "todo", received: "done", cancelled: "muted" };

function downloadCSV(rows, filename) {
  const cell = (v) => { const s = String(v ?? ""); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = "﻿" + rows.map((r) => r.map(cell).join(";")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const csvNum = (v) => (v === null || v === undefined ? "" : String(Math.round(v * 100) / 100).replace(".", ","));

async function loadStockData() {
  const [i, s, r, st] = await Promise.all([
    sb.from("items").select("*").order("name"),
    sb.from("suppliers").select("*").order("name"),
    sb.from("requests").select("*").order("created_at", { ascending: false }).limit(500),
    sb.from("settings").select("*")
  ]);
  const err = i.error || s.error || r.error || st.error;
  if (err) throw err;
  let reserved = new Map();
  try { reserved = (await loadReserved()).map; } catch (e) { /* table pas encore créée : on ignore */ }
  return { items: i.data, suppliers: s.data, requests: r.data, settings: Object.fromEntries(st.data.map((x) => [x.key, x.value])), reserved };
}

async function renderStock(view) {
  const D = await loadStockData();
  D.supName = (id) => D.suppliers.find((s) => s.id === id)?.name || "—";
  D.supLink = (id) => {
    const s = D.suppliers.find((x) => x.id === id);
    if (!s) return "—";
    return s.website ? `<a href="${esc(s.website)}" target="_blank" rel="noopener">${esc(s.name)}</a>` : esc(s.name);
  };
  const toBuy = D.items.filter((i) => level(i) !== "ok").length;
  const todo = D.requests.filter((r) => r.status === "todo").length;
  const tabs = [["stock", "Stock"], ["racheter", `À racheter (${toBuy})`], ["demandes", `Demandes (${todo})`], ["fournisseurs", "Fournisseurs"]];
  if (isAdmin()) tabs.push(["pointage", "Pointage"], ["packs", "Packs"]);
  if (!tabs.some((t) => t[0] === stockTab)) stockTab = "stock";

  const last = D.settings.last_count ? new Date(D.settings.last_count) : null;
  const countLate = D.items.length && (!last || (Date.now() - last) / 864e5 > 30);

  view.innerHTML = `
    ${countLate && stockTab !== "pointage" ? `<div class="banner">
      <span>${last ? `Le dernier pointage du stock date du ${last.toLocaleDateString("fr-FR")}. Il faut en refaire un chaque mois.` : "Aucun pointage du stock n'a encore été fait. Il permet de vérifier que les quantités sont justes."}</span>
      ${isAdmin() ? `<button class="btn primary" id="go-count">Faire le pointage</button>` : ""}</div>` : ""}
    <div class="toolbar">
      <div class="subtabs" role="tablist">${tabs.map(([id, l]) => `<button role="tab" aria-selected="${id === stockTab}" data-st="${id}">${l}</button>`).join("")}</div>
      <div class="seg" role="group" aria-label="Affichage des montants"><span>Montants</span>
        <button data-pm="ht" aria-pressed="${priceMode === "ht"}">HT</button><button data-pm="ttc" aria-pressed="${priceMode === "ttc"}">TTC</button></div>
    </div>
    <div id="stock-sub" style="display:grid;gap:14px"></div>`;
  view.querySelectorAll("[data-st]").forEach((b) => (b.onclick = () => { stockTab = b.dataset.st; go(); }));
  view.querySelectorAll("[data-pm]").forEach((b) => (b.onclick = () => { priceMode = b.dataset.pm; try { localStorage.setItem("ic-price", priceMode); } catch (e) {} go(); }));
  const gc = $("#go-count"); if (gc) gc.onclick = () => { stockTab = "pointage"; go(); };
  const SUB = { stock: subStock, racheter: subToBuy, demandes: subRequests, fournisseurs: subSuppliers, pointage: subCount, packs: subKits };
  SUB[stockTab]($("#stock-sub"), D);
}

// ---------- InfoStock simplifié : liste des produits + signalements ----------
let liteTab = "produits";
let liteSearch = "";
let liteCat = "";
let liteOnlySignaled = false;
const SIG = { low: "Il en reste peu", out: "Plus du tout" };
const sigOf = (r) => r.urgency === "haute" ? "out" : "low";
const ago = (d) => {
  const m = Math.round((Date.now() - new Date(d)) / 6e4);
  if (m < 1) return "à l'instant";
  if (m < 60) return `il y a ${m} min`;
  if (m < 1440) return `il y a ${Math.round(m / 60)} h`;
  const j = Math.round(m / 1440); return `il y a ${j} jour${j > 1 ? "s" : ""}`;
};

async function renderStockLite(view) {
  const D = await loadStockData();
  D.supName = (id) => D.suppliers.find((s) => s.id === id)?.name || "—";
  D.supLink = (id) => {
    const s = D.suppliers.find((x) => x.id === id);
    if (!s) return "—";
    return s.website ? `<a href="${esc(s.website)}" target="_blank" rel="noopener">${esc(s.name)}</a>` : esc(s.name);
  };
  const open = D.requests.filter((r) => r.status === "todo" || r.status === "ordered");
  const tabs = [["produits", "Produits"], ["demandes", `À commander (${open.filter((r) => r.status === "todo").length})`]];
  if (isAdmin()) tabs.push(["fournisseurs", "Fournisseurs"]);
  if (!tabs.some((t) => t[0] === liteTab)) liteTab = "produits";
  view.innerHTML = `
    <div class="toolbar">
      <div class="subtabs" role="tablist">${tabs.map(([id, l]) => `<button role="tab" aria-selected="${id === liteTab}" data-lt="${id}">${l}</button>`).join("")}</div>
      ${liteTab === "demandes" ? `<div class="seg" role="group" aria-label="Affichage des montants"><span>Montants</span>
        <button data-pm="ht" aria-pressed="${priceMode === "ht"}">HT</button><button data-pm="ttc" aria-pressed="${priceMode === "ttc"}">TTC</button></div>` : ""}
    </div>
    <div id="stock-sub" style="display:grid;gap:14px"></div>`;
  view.querySelectorAll("[data-lt]").forEach((b) => (b.onclick = () => { liteTab = b.dataset.lt; go(); }));
  view.querySelectorAll("[data-pm]").forEach((b) => (b.onclick = () => { priceMode = b.dataset.pm; try { localStorage.setItem("ic-price", priceMode); } catch (e) {} go(); }));
  if (liteTab === "demandes") return subRequests($("#stock-sub"), D);
  if (liteTab === "fournisseurs") return subSuppliers($("#stock-sub"), D);
  subProducts($("#stock-sub"), D, open);
}

function subProducts(sub, D, open) {
  const openOf = (id) => open.find((r) => r.item_id === id);
  const cats = [...new Set(D.items.map((i) => i.category).filter(Boolean))].sort();
  const free = open.filter((r) => !r.item_id);
  const nSig = open.filter((r) => r.item_id).length + free.length;
  sub.innerHTML = `
    <p class="muted" style="margin:0">Quand un produit commence à manquer au dépôt, appuie sur <b>« Il en reste peu »</b>. S'il n'y en a plus du tout, appuie sur <b>« Plus du tout »</b>. ${isAdmin() ? "Tu le vois aussitôt dans « À commander »." : "L'admin est prévenu tout de suite."}</p>
    <div class="toolbar">
      <div class="group">
        <input type="search" id="lq" placeholder="Rechercher un produit" value="${esc(liteSearch)}" aria-label="Rechercher un produit">
        <select id="lc" aria-label="Catégorie"><option value="">Toutes les catégories</option>${cats.map((c) => `<option ${c === liteCat ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
        <button class="chip ${liteOnlySignaled ? "on" : ""}" id="lsig">Signalés <b>${nSig}</b></button>
      </div>
      <div class="group">
        <button class="btn" id="lfree">Produit pas dans la liste</button>
        ${isAdmin() ? `<button class="btn primary" id="newitem">+ Produit</button>` : ""}
      </div>
    </div>
    <div id="lfree-list"></div>
    <div class="prod-list" id="lp"></div>`;

  const sigBadge = (r) => !r ? "" : `<span class="pill ${r.status === "ordered" ? "todo" : sigOf(r) === "out" ? "out" : "low"}">${r.status === "ordered" ? "Commandé" : SIG[sigOf(r)]}</span>
    <span class="sub">${r.status === "ordered" ? `commandé ${ago(r.ordered_at || r.created_at)}` : `signalé ${ago(r.created_at)}${r.requested_by ? " par " + esc(nameOf(r.requested_by)) : ""}`}</span>`;
  const adminActs = (r, item = null) => !isAdmin() || (!r && !item) ? "" : `<div class="adm">
    ${!r ? "" : `${r.status === "todo" ? `<button class="btn small" data-ord="${r.id}">Commandé</button>` : ""}
    <button class="btn small primary" data-rec="${r.id}">Reçu</button>
    <button class="btn small ghost" data-can="${r.id}" title="Annuler le signalement">Annuler</button>`}
    ${item ? `<button class="btn small ghost edit" data-edit="${item.id}" aria-label="Modifier ${esc(item.name)}">Modifier</button>` : ""}</div>`;
  const actions = (id, label, r) => `<div class="sig-btns">
      <button class="btn small sig-low" data-sig="low" ${id ? `data-item="${id}"` : `data-label="${esc(label)}"`} ${r && sigOf(r) === "low" || r && sigOf(r) === "out" ? "disabled" : ""}>Il en reste peu</button>
      <button class="btn small sig-out" data-sig="out" ${id ? `data-item="${id}"` : `data-label="${esc(label)}"`} ${r && sigOf(r) === "out" ? "disabled" : ""}>Plus du tout</button></div>`;

  const draw = () => {
    const q = norm(liteSearch);
    let list = D.items.filter((i) => (!liteCat || i.category === liteCat) && (!q || norm(`${i.name} ${i.ref} ${i.category} ${i.location}`).includes(q)));
    if (liteOnlySignaled) list = list.filter((i) => openOf(i.id));
    const rank = (i) => { const r = openOf(i.id); return !r ? 3 : r.status === "ordered" ? 2 : sigOf(r) === "out" ? 0 : 1; };
    list.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    $("#lfree-list").innerHTML = free.length && (liteOnlySignaled || !q) ? `<div class="panel"><h3>Signalés hors liste</h3><ul class="list">${free.map((r) => `
      <li class="prod"><div class="prod-main"><b>${esc(r.label)}</b><div>${sigBadge(r)}</div></div>${actions(null, r.label, r)}${adminActs(r)}</li>`).join("")}</ul></div>` : "";
    $("#lp").innerHTML = list.map((i) => { const r = openOf(i.id); return `
      <div class="prod ${r ? (r.status === "ordered" ? "is-ord" : "is-" + sigOf(r)) : ""}">
        <div class="prod-main">
          <b>${esc(i.name)}</b>
          <div class="sub">${[i.category, i.ref && "Réf. " + i.ref, i.location && "Emplacement " + i.location].filter(Boolean).map(esc).join(" · ")}</div>
          ${r ? `<div>${sigBadge(r)}</div>` : ""}
        </div>
        ${actions(i.id, null, r)}
        ${adminActs(r, i)}
      </div>`; }).join("") || `<p class="empty panel">${liteOnlySignaled ? "Aucun produit signalé en ce moment." : "Aucun produit trouvé."}</p>`;
    wire();
  };
  const wire = () => {
    sub.querySelectorAll("[data-sig]").forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      const { data, error } = await sb.rpc("signal_item", { p_item: b.dataset.item ? +b.dataset.item : null, p_level: b.dataset.sig, p_label: b.dataset.label || null });
      if (error) { b.disabled = false; return fail(error); }
      toast(data === "exists" ? "Déjà signalé, merci !" : data === "escalated" ? "Passé en « plus du tout » : l'admin est prévenu" : "Signalé à l'admin, merci !");
      go();
    }));
    sub.querySelectorAll("[data-ord]").forEach((b) => (b.onclick = async () => {
      const { error } = await sb.from("requests").update({ status: "ordered", ordered_at: new Date().toISOString() }).eq("id", +b.dataset.ord);
      if (error) return fail(error); toast("Marqué comme commandé"); go();
    }));
    sub.querySelectorAll("[data-rec]").forEach((b) => (b.onclick = async () => {
      const { error } = await sb.rpc("receive_request", { p_id: +b.dataset.rec });
      if (error) return fail(error); toast("Reçu : le produit n'est plus signalé"); go();
    }));
    sub.querySelectorAll("[data-can]").forEach((b) => (b.onclick = async () => {
      const { error } = await sb.from("requests").update({ status: "cancelled" }).eq("id", +b.dataset.can);
      if (error) return fail(error); toast("Signalement annulé"); go();
    }));
    sub.querySelectorAll("[data-edit]").forEach((b) => (b.onclick = () => openItemForm(D, D.items.find((i) => i.id === +b.dataset.edit))));
  };
  let t;
  $("#lq").oninput = (e) => { clearTimeout(t); t = setTimeout(() => { liteSearch = e.target.value; draw(); }, 120); };
  $("#lc").onchange = (e) => { liteCat = e.target.value; draw(); };
  $("#lsig").onclick = () => { liteOnlySignaled = !liteOnlySignaled; $("#lsig").classList.toggle("on", liteOnlySignaled); draw(); };
  const ni = $("#newitem"); if (ni) ni.onclick = () => openItemForm(D);
  $("#lfree").onclick = () => {
    openModal(`<h2>Produit pas dans la liste</h2>
      <div class="field"><label for="fr-label">Quel produit ?</label><input id="fr-label" placeholder="Ex. Câble USB-B 3 m"></div>
      <div class="outcomes" role="radiogroup" aria-label="Il en reste combien ?">
        <button type="button" class="outcome partiel" role="radio" aria-checked="true" data-fl="low">Il en reste peu</button>
        <button type="button" class="outcome a_revoir" role="radio" aria-checked="false" data-fl="out">Plus du tout</button></div>
      <p class="error" id="fr-err"></p>
      <div class="foot"><button class="btn ghost" id="fr-cancel">Annuler</button><button class="btn primary" id="fr-ok">Signaler</button></div>`);
    let lvl = "low";
    document.querySelectorAll("[data-fl]").forEach((b) => (b.onclick = () => { lvl = b.dataset.fl; document.querySelectorAll("[data-fl]").forEach((x) => x.setAttribute("aria-checked", String(x === b))); }));
    $("#fr-cancel").onclick = closeModal;
    $("#fr-ok").onclick = async () => {
      const label = $("#fr-label").value.trim();
      if (!label) return ($("#fr-err").textContent = "Écris le nom du produit.");
      const { error } = await sb.rpc("signal_item", { p_item: null, p_level: lvl, p_label: label });
      if (error) return ($("#fr-err").textContent = error.message);
      closeModal(); toast("Signalé à l'admin, merci !"); go();
    };
  };
  draw();
}

// ---------- Onglet Stock ----------
function subStock(sub, D) {
  const rank = { out: 0, low: 1, ok: 2 };
  sub.innerHTML = `
    <div class="toolbar">
      <div class="group"><input type="search" id="q" placeholder="Rechercher (nom, réf., fournisseur)" value="${esc(stockSearch)}" aria-label="Rechercher un article"></div>
      <div class="group"><button class="btn" id="csv">Export CSV</button>${isAdmin() ? `<button class="btn primary" id="newitem">+ Article</button>` : ""}</div>
    </div>
    <div class="panel"><div class="tablewrap"><table>
      <thead><tr><th>Article</th><th>Fournisseur</th><th>Empl.</th><th>Quantité</th><th class="r">Seuil</th><th class="r">Prix unitaire</th><th>État</th>${isAdmin() ? "<th></th>" : ""}</tr></thead>
      <tbody id="stock-body"></tbody></table></div></div>`;
  const list = () => {
    const s = stockSearch.toLowerCase();
    return D.items.filter((i) => `${i.name} ${i.ref} ${i.category} ${i.location} ${D.supName(i.supplier_id)}`.toLowerCase().includes(s))
      .sort((a, b) => rank[level(a)] - rank[level(b)] || a.name.localeCompare(b.name));
  };
  const draw = () => {
    const body = $("#stock-body");
    body.innerHTML = list().map((i) => {
      const l = level(i);
      return `<tr class="${l}">
        <td>${(i.url ? `<a href="${esc(i.url)}" target="_blank" rel="noopener">${esc(i.name)}</a>` : esc(i.name))}<div class="sub">${[i.ref ? "Réf. " + esc(i.ref) : "", esc(i.category)].filter(Boolean).join(" · ")}</div></td>
        <td>${D.supLink(i.supplier_id)}</td>
        <td class="loc">${esc(i.location || "—")}</td>
        <td><div class="qty">
          <button class="btn small" data-move="${i.id}" data-dir="-1" aria-label="Sortie : ${esc(i.name)}">−</button><b>${i.qty}</b>
          <button class="btn small" data-move="${i.id}" data-dir="1" aria-label="Entrée : ${esc(i.name)}">+</button></div>
          ${D.reserved.get(i.id) ? `<small class="resv ${D.reserved.get(i.id) > i.qty ? "over" : ""}">${D.reserved.get(i.id)} réservé${D.reserved.get(i.id) > 1 ? "s" : ""}</small>` : ""}</td>
        <td class="num r">${i.min_qty}</td>
        <td class="num r">${money(i.price_ht, i.vat)}</td>
        <td><span class="pill ${l}">${LEVEL[l]}</span></td>
        ${isAdmin() ? `<td><button class="btn small ghost" data-edit="${i.id}">Modifier</button></td>` : ""}</tr>`;
    }).join("") || `<tr><td colspan="8" class="empty">${D.items.length ? "Aucun article trouvé." : "Le stock est vide. Ajoute ton premier article."}</td></tr>`;
    body.querySelectorAll("[data-move]").forEach((b) => (b.onclick = () => openMove(D.items.find((i) => i.id === +b.dataset.move), +b.dataset.dir)));
    body.querySelectorAll("[data-edit]").forEach((b) => (b.onclick = () => openItemForm(D, D.items.find((i) => i.id === +b.dataset.edit))));
  };
  draw();
  $("#q").oninput = (e) => { stockSearch = e.target.value; draw(); };
  $("#csv").onclick = () => downloadCSV(
    [["Article", "Réf.", "Catégorie", "Fournisseur", "Emplacement", "Quantité", "Réservé", "Seuil", "Prix HT", "TVA %", "Prix TTC", "État"],
     ...list().map((i) => [i.name, i.ref, i.category, D.supName(i.supplier_id), i.location, i.qty, D.reserved.get(i.id) || 0, i.min_qty, csvNum(num(i.price_ht)), csvNum(num(i.vat)), csvNum(toTTC(i.price_ht, i.vat)), LEVEL[level(i)]])],
    `stock-${ymd(new Date())}.csv`);
  const ni = $("#newitem"); if (ni) ni.onclick = () => openItemForm(D);
}

function openMove(i, dir) {
  openModal(`
    <h2>${dir > 0 ? "Entrée" : "Sortie"} de stock</h2>
    <p class="muted" style="margin:0">${esc(i.name)} · ${i.qty} en stock</p>
    <div class="grid2">
      <div class="field"><label for="mv-q">Quantité</label><input id="mv-q" type="number" min="1" value="1"></div>
      <div class="field"><label for="mv-r">Motif</label><input id="mv-r" value="${dir > 0 ? "Livraison fournisseur" : "Prise au dépôt"}"></div>
    </div>
    <p class="error" id="mv-err"></p>
    <div class="foot"><button class="btn ghost" id="mv-cancel">Annuler</button><button class="btn primary" id="mv-ok">Valider</button></div>`);
  $("#mv-cancel").onclick = closeModal;
  $("#mv-ok").onclick = async () => {
    const qn = parseInt($("#mv-q").value) || 0;
    if (qn <= 0) return ($("#mv-err").textContent = "Mets une quantité d'au moins 1.");
    if (dir < 0 && qn > i.qty) return ($("#mv-err").textContent = `Il n'en reste que ${i.qty}.`);
    const btn = $("#mv-ok"); btn.disabled = true;
    const { error } = await sb.rpc("move_stock", { p_item: i.id, p_delta: dir * qn, p_reason: $("#mv-r").value.trim() });
    if (error) { btn.disabled = false; $("#mv-err").textContent = error.message; return; }
    closeModal(); toast("Stock mis à jour"); go();
  };
}

const supplierOptions = (D, sel) => `<option value="">Aucun</option>` + D.suppliers.map((s) => `<option value="${s.id}" ${s.id === sel ? "selected" : ""}>${esc(s.name)}</option>`).join("");

function openItemForm(D, i = null) {
  const d = i || { name: "", ref: "", url: "", category: "Divers", location: "", qty: 0, min_qty: 2, supplier_id: null, price_ht: null, vat: 20 };
  openModal(`
    <h2>${i ? (STOCK ? "Modifier l'article" : "Modifier le produit") : (STOCK ? "Nouvel article" : "Nouveau produit")}</h2>
    <div class="field"><label for="it-name">Nom</label><input id="it-name" value="${esc(d.name)}" placeholder="Ex. Switch 8 ports PoE"></div>
    <div class="field"><label for="it-url">Lien du produit (page fournisseur)</label><input id="it-url" type="url" value="${esc(d.url || "")}" placeholder="https://…"></div>
    <div class="grid2">
      <div class="field"><label for="it-ref">Référence</label><input id="it-ref" value="${esc(d.ref)}" placeholder="Ex. DAHSW044499"></div>
      <div class="field"><label for="it-cat">Catégorie</label><input id="it-cat" value="${esc(d.category)}"></div>
      <div class="field"><label for="it-sup">Fournisseur</label><select id="it-sup">${supplierOptions(D, d.supplier_id)}</select></div>
      <div class="field"><label for="it-loc">Emplacement</label><input id="it-loc" value="${esc(d.location)}" placeholder="Ex. A2"></div>
      <div class="field"><label for="it-price">Prix unitaire HT (€)</label><input id="it-price" type="number" min="0" step="0.0001" value="${d.price_ht === null || d.price_ht === undefined ? "" : Math.round(d.price_ht * 100) / 100}"></div>
      <div class="field"><label for="it-vat">TVA (%)</label><input id="it-vat" type="number" min="0" step="0.1" value="${d.vat ?? 20}"></div>
      ${i || !STOCK ? "" : `<div class="field"><label for="it-qty">Quantité de départ</label><input id="it-qty" type="number" min="0" value="${d.qty}"></div>`}
      ${STOCK ? `<div class="field"><label for="it-min">Seuil d'alerte</label><input id="it-min" type="number" min="0" value="${d.min_qty}"></div>` : ""}
    </div>
    ${i && STOCK ? `<p class="muted" style="margin:0;font-size:13px">Pour changer la quantité, utilise les boutons + et − ou le pointage : chaque mouvement reste dans l'historique.</p>` : ""}
    <p class="error" id="it-err"></p>
    <div class="foot">
      ${i ? `<button class="btn danger ghost left" id="it-del">Supprimer</button>` : ""}
      <button class="btn ghost" id="it-cancel">Annuler</button><button class="btn primary" id="it-ok">${i ? "Enregistrer" : "Ajouter"}</button>
    </div>`);
  $("#it-cancel").onclick = closeModal;
  $("#it-ok").onclick = async () => {
    const row = {
      name: $("#it-name").value.trim(), ref: $("#it-ref").value.trim(), url: $("#it-url").value.trim(), category: $("#it-cat").value.trim() || "Divers",
      location: $("#it-loc").value.trim(), ...(STOCK ? { min_qty: Math.max(0, parseInt($("#it-min").value) || 0) } : {}),
      supplier_id: +$("#it-sup").value || null, price_ht: num($("#it-price").value), vat: num($("#it-vat").value) ?? 20
    };
    if (!row.name) return ($("#it-err").textContent = "Indique le nom de l'article.");
    if (!i && STOCK) row.qty = Math.max(0, parseInt($("#it-qty").value) || 0);
    const btn = $("#it-ok"); btn.disabled = true;
    const { error } = i ? await sb.from("items").update(row).eq("id", i.id) : await sb.from("items").insert(row);
    if (error) { btn.disabled = false; $("#it-err").textContent = error.message; return; }
    closeModal(); toast(i ? "Article modifié" : "Article ajouté"); go();
  };
  const del = $("#it-del");
  if (del) del.onclick = async () => {
    if (del.dataset.confirm !== "1") { del.dataset.confirm = "1"; del.textContent = "Confirmer la suppression"; return; }
    const { error } = await sb.from("items").delete().eq("id", i.id);
    if (error) return fail(error);
    closeModal(); toast("Article supprimé"); go();
  };
}

// ---------- Onglet À racheter ----------
function subToBuy(sub, D) {
  const list = D.items.filter((i) => level(i) !== "ok").sort((a, b) => a.qty - b.qty || a.name.localeCompare(b.name));
  const pending = (id) => D.requests.find((r) => r.item_id === id && (r.status === "todo" || r.status === "ordered"));
  const suggest = (i) => Math.max(i.min_qty * 2 - i.qty, 1);
  const total = list.filter((i) => !pending(i.id)).reduce((s, i) => s + (inMode(i.price_ht, i.vat) ?? 0) * suggest(i), 0);
  sub.innerHTML = `
    <p class="muted" style="margin:0">Articles sous le seuil d'alerte. La quantité conseillée remonte le stock à deux fois le seuil.
      ${list.length ? `Coût estimé de ce qui n'est pas encore demandé : <b>${eur.format(total)} ${priceMode.toUpperCase()}</b>.` : ""}</p>
    <div class="panel"><div class="tablewrap"><table>
      <thead><tr><th>Article</th><th>Fournisseur</th><th class="r">En stock</th><th class="r">Seuil</th><th class="r">Qté conseillée</th><th class="r">Coût estimé</th><th></th></tr></thead>
      <tbody>${list.map((i) => {
        const p = pending(i.id);
        return `<tr class="${level(i)}">
          <td>${esc(i.name)}<div class="sub">${i.ref ? "Réf. " + esc(i.ref) : esc(i.category)}</div></td>
          <td>${D.supLink(i.supplier_id)}</td>
          <td class="num r">${i.qty}</td><td class="num r">${i.min_qty}</td><td class="num r"><b>${suggest(i)}</b></td>
          <td class="num r">${money(i.price_ht, i.vat, suggest(i))}</td>
          <td class="r">${p ? `<span class="pill ${REQ_CLASS[p.status]}">${REQ[p.status]}</span>` : `<button class="btn small primary" data-req="${i.id}">Demander</button>`}</td></tr>`;
      }).join("") || `<tr><td colspan="7" class="empty">Rien à racheter : tout est au-dessus du seuil.</td></tr>`}</tbody>
    </table></div></div>`;
  sub.querySelectorAll("[data-req]").forEach((b) => (b.onclick = () => {
    const i = D.items.find((x) => x.id === +b.dataset.req);
    openRequestForm(D, null, { item_id: i.id, qty: suggest(i), urgency: i.qty <= 0 ? "haute" : "normale" });
  }));
}

// ---------- Onglet Demandes d'achat ----------
function subRequests(sub, D) {
  const today = ymd(new Date());
  const month = today.slice(0, 7);
  const R = D.requests;
  const lineTotal = (r) => (inMode(r.price_ht, r.vat) ?? 0) * r.qty;
  const todo = R.filter((r) => r.status === "todo");
  const ordered = R.filter((r) => r.status === "ordered");
  const late = ordered.filter((r) => r.expected_at && r.expected_at < today);
  const spentTTC = R.filter((r) => (r.status === "ordered" || r.status === "received") && (r.ordered_at || r.received_at || "").slice(0, 7) === month)
    .reduce((s, r) => s + (toTTC(r.price_ht, r.vat) ?? 0) * r.qty, 0);
  const budget = num(D.settings.budget_month);
  const pct = budget ? Math.min(100, Math.round((spentTTC / budget) * 100)) : 0;
  const counts = { all: R.length, todo: todo.length, ordered: ordered.length, received: R.filter((r) => r.status === "received").length, cancelled: R.filter((r) => r.status === "cancelled").length };
  const urgRank = { haute: 0, normale: 1, basse: 2 };

  sub.innerHTML = `
    <section class="summary">
      <div class="tile"><b>${todo.length}</b><span>à commander</span></div>
      <div class="tile ${todo.some((r) => r.urgency === "haute") ? "alert" : ""}"><b>${todo.filter((r) => r.urgency === "haute").length}</b><span>urgents à commander</span></div>
      <div class="tile"><b>${ordered.length}</b><span>commandés en cours</span></div>
      <div class="tile ${late.length ? "alert" : ""}"><b>${late.length}</b><span>livraison${late.length > 1 ? "s" : ""} en retard</span></div>
      <div class="tile"><b>${eur.format(todo.reduce((s, r) => s + lineTotal(r), 0))}</b><span>montant à commander (${priceMode.toUpperCase()})</span></div>
      <button class="tile tile-btn" id="budget" ${isAdmin() ? "" : "disabled"}>
        <b>${budget ? eur.format(spentTTC) : "Non défini"}</b>
        <span>${budget ? `dépensés sur ${eur.format(budget)} TTC ce mois-ci` : isAdmin() ? "budget du mois : clique pour le définir" : "budget du mois"}</span>
        ${budget ? `<div class="bar"><i style="width:${pct}%" class="${spentTTC > budget ? "over" : ""}"></i></div>` : ""}
      </button>
    </section>
    <div class="toolbar">
      <div class="subtabs small" role="tablist">${[["todo", "À commander"], ["ordered", "Commandé"], ["received", "Reçu"], ["cancelled", "Annulé"], ["all", "Tous"]]
        .map(([k, l]) => `<button role="tab" aria-selected="${reqFilter === k}" data-rf="${k}">${l} (${counts[k]})</button>`).join("")}</div>
      <div class="group">
        <input type="search" id="rq" placeholder="Rechercher (article, fournisseur)" value="${esc(reqSearch)}" aria-label="Rechercher une demande">
        <select id="ru" aria-label="Filtrer par urgence"><option value="all">Toutes urgences</option>${Object.entries(URG).map(([k, l]) => `<option value="${k}" ${reqUrg === k ? "selected" : ""}>${l}</option>`).join("")}</select>
        <button class="btn" id="rcsv">Export CSV</button>
        <button class="btn primary" id="newreq">+ Nouvelle demande</button>
      </div>
    </div>
    <div class="panel"><div class="tablewrap"><table>
      <thead><tr><th>Matériel</th><th>Fournisseur</th><th class="r">Qté</th><th class="r">Prix unitaire</th><th class="r">Total</th><th>Urgence</th><th>Statut</th><th>Livraison</th><th></th></tr></thead>
      <tbody id="req-body"></tbody></table></div></div>`;

  const list = () => {
    const s = reqSearch.toLowerCase();
    return R.filter((r) => (reqFilter === "all" || r.status === reqFilter) && (reqUrg === "all" || r.urgency === reqUrg)
      && `${r.label} ${D.supName(r.supplier_id)} ${r.note}`.toLowerCase().includes(s))
      .sort((a, b) => urgRank[a.urgency] - urgRank[b.urgency] || b.created_at.localeCompare(a.created_at));
  };
  const delivery = (r) => {
    if (r.status === "received") return `Reçu le ${new Date(r.received_at).toLocaleDateString("fr-FR")}`;
    if (r.status === "ordered") return r.expected_at
      ? `<span class="${r.expected_at < today ? "late" : ""}">Prévu le ${parseYmd(r.expected_at).toLocaleDateString("fr-FR")}</span>`
      : `Commandé le ${new Date(r.ordered_at).toLocaleDateString("fr-FR")}`;
    return `<span class="sub">Demandé par ${esc(nameOf(r.requested_by))}</span>`;
  };
  const actions = (r) => {
    if (!isAdmin()) return "";
    const a = [];
    if (r.status === "todo") a.push(`<button class="btn small primary" data-order="${r.id}">Commander</button>`);
    if (r.status === "ordered") a.push(`<button class="btn small primary" data-recv="${r.id}">Réceptionner</button>`);
    if (r.status === "todo" || r.status === "ordered") a.push(`<button class="btn small ghost" data-redit="${r.id}">Modifier</button>`);
    return `<div class="acts">${a.join("")}</div>`;
  };
  const draw = () => {
    const body = $("#req-body");
    body.innerHTML = list().map((r) => {
      const item = D.items.find((i) => i.id === r.item_id);
      return `<tr>
        <td>${item?.url ? `<a href="${esc(item.url)}" target="_blank" rel="noopener">${esc(r.label)}</a>` : esc(r.label)}<div class="sub">${[item?.ref ? "Réf. " + esc(item.ref) : item ? "" : "Hors stock", r.note ? esc(r.note) : ""].filter(Boolean).join(" · ")}</div></td>
        <td>${D.supLink(r.supplier_id)}</td>
        <td class="num r">${r.qty}</td>
        <td class="num r">${money(r.price_ht, r.vat)}</td>
        <td class="num r">${money(r.price_ht, r.vat, r.qty)}</td>
        <td><span class="pill ${URG_CLASS[r.urgency]}">${URG[r.urgency]}</span></td>
        <td><span class="pill ${REQ_CLASS[r.status]}">${REQ[r.status]}</span></td>
        <td>${delivery(r)}</td>
        <td class="r">${actions(r)}</td></tr>`;
    }).join("") || `<tr><td colspan="9" class="empty">Aucune demande ici.</td></tr>`;
    const find = (id) => R.find((r) => r.id === +id);
    body.querySelectorAll("[data-order]").forEach((b) => (b.onclick = () => openOrder(D, find(b.dataset.order))));
    body.querySelectorAll("[data-recv]").forEach((b) => (b.onclick = () => openReceive(find(b.dataset.recv))));
    body.querySelectorAll("[data-redit]").forEach((b) => (b.onclick = () => openRequestForm(D, find(b.dataset.redit))));
  };
  draw();
  sub.querySelectorAll("[data-rf]").forEach((b) => (b.onclick = () => { reqFilter = b.dataset.rf; go(); }));
  $("#rq").oninput = (e) => { reqSearch = e.target.value; draw(); };
  $("#ru").onchange = (e) => { reqUrg = e.target.value; draw(); };
  $("#newreq").onclick = () => openRequestForm(D);
  $("#rcsv").onclick = () => downloadCSV(
    [["Matériel", "Fournisseur", "Quantité", "Prix unitaire HT", "TVA %", "Total HT", "Total TTC", "Urgence", "Statut", "Demandé par", "Demandé le", "Commandé le", "Livraison prévue", "Reçu le", "Note"],
     ...list().map((r) => [r.label, D.supName(r.supplier_id), r.qty, csvNum(num(r.price_ht)), csvNum(num(r.vat)),
       csvNum(num(r.price_ht) === null ? null : num(r.price_ht) * r.qty), csvNum(toTTC(r.price_ht, r.vat) === null ? null : toTTC(r.price_ht, r.vat) * r.qty),
       URG[r.urgency], REQ[r.status], nameOf(r.requested_by), r.created_at.slice(0, 10), (r.ordered_at || "").slice(0, 10), r.expected_at || "", (r.received_at || "").slice(0, 10), r.note])],
    `demandes-achat-${today}.csv`);
  const bb = $("#budget"); if (bb && isAdmin()) bb.onclick = () => openBudget(budget);
}

function openRequestForm(D, r = null, preset = {}) {
  const d = r || { item_id: null, label: "", qty: 1, urgency: "normale", supplier_id: null, price_ht: null, vat: 20, note: "", expected_at: null, ...preset };
  const presetItem = D.items.find((i) => i.id === d.item_id);
  if (!r && presetItem) { d.supplier_id = d.supplier_id ?? presetItem.supplier_id; d.price_ht = d.price_ht ?? presetItem.price_ht; d.vat = presetItem.vat ?? 20; }
  openModal(`
    <h2>${r ? "Modifier la demande" : "Nouvelle demande d'achat"}</h2>
    <div class="field"><label for="rq-item">Article</label>
      <select id="rq-item"><option value="">Autre (article hors stock, à saisir)</option>
        ${D.items.map((i) => `<option value="${i.id}" ${i.id === d.item_id ? "selected" : ""}>${esc(i.name)} (${i.qty} en stock)</option>`).join("")}</select></div>
    <div class="field" id="rq-label-f" ${d.item_id ? "hidden" : ""}><label for="rq-label">Désignation</label><input id="rq-label" value="${esc(d.item_id ? "" : d.label)}" placeholder="Ex. Souris sans fil Logitech M240"></div>
    <div class="grid2">
      <div class="field"><label for="rq-qty">Quantité</label><input id="rq-qty" type="number" min="1" value="${d.qty}"></div>
      <div class="field"><label for="rq-urg">Urgence</label><select id="rq-urg">${Object.entries(URG).map(([k, l]) => `<option value="${k}" ${k === d.urgency ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div class="field"><label for="rq-sup">Où l'acheter</label><select id="rq-sup">${supplierOptions(D, d.supplier_id)}</select></div>
      <div class="field"><label for="rq-price">Prix unitaire HT (€)</label><input id="rq-price" type="number" min="0" step="0.01" value="${d.price_ht ?? ""}"></div>
      <div class="field"><label for="rq-vat">TVA (%)</label><input id="rq-vat" type="number" min="0" step="0.1" value="${d.vat ?? 20}"></div>
      ${r && r.status === "ordered" ? `<div class="field"><label for="rq-exp">Livraison prévue</label><input id="rq-exp" type="date" value="${d.expected_at || ""}"></div>` : ""}
    </div>
    <div class="field"><label for="rq-note">Note</label><input id="rq-note" value="${esc(d.note)}" placeholder="Ex. pour le client Fromagerie Martin"></div>
    <p class="error" id="rq-err"></p>
    <div class="foot">
      ${r ? `<button class="btn danger ghost left" id="rq-cancelreq">Annuler la demande</button>` : ""}
      <button class="btn ghost" id="rq-close">Fermer</button>
      <button class="btn primary" id="rq-ok">${r ? "Enregistrer" : "Envoyer la demande"}</button>
    </div>`);
  $("#rq-item").onchange = (e) => {
    const it = D.items.find((i) => i.id === +e.target.value);
    $("#rq-label-f").hidden = !!it;
    if (it) {
      if (it.supplier_id) $("#rq-sup").value = it.supplier_id;
      if (it.price_ht !== null) $("#rq-price").value = it.price_ht;
      $("#rq-vat").value = it.vat ?? 20;
    }
  };
  $("#rq-close").onclick = closeModal;
  $("#rq-ok").onclick = async () => {
    const it = D.items.find((i) => i.id === +$("#rq-item").value);
    const row = {
      item_id: it ? it.id : null, label: it ? it.name : $("#rq-label").value.trim(),
      qty: parseInt($("#rq-qty").value) || 0, urgency: $("#rq-urg").value, supplier_id: +$("#rq-sup").value || null,
      price_ht: num($("#rq-price").value), vat: num($("#rq-vat").value) ?? 20, note: $("#rq-note").value.trim()
    };
    const exp = $("#rq-exp"); if (exp) row.expected_at = exp.value || null;
    if (!row.label) return ($("#rq-err").textContent = "Choisis un article ou écris sa désignation.");
    if (row.qty <= 0) return ($("#rq-err").textContent = "Mets une quantité d'au moins 1.");
    const btn = $("#rq-ok"); btn.disabled = true;
    const { error } = r ? await sb.from("requests").update(row).eq("id", r.id) : await sb.from("requests").insert(row);
    if (error) { btn.disabled = false; $("#rq-err").textContent = error.message; return; }
    closeModal(); toast(r ? "Demande modifiée" : "Demande envoyée"); stockTab = "demandes"; if (!r) reqFilter = "todo"; go();
  };
  const cr = $("#rq-cancelreq");
  if (cr) cr.onclick = async () => {
    if (cr.dataset.confirm !== "1") { cr.dataset.confirm = "1"; cr.textContent = "Confirmer l'annulation"; return; }
    const { error } = await sb.from("requests").update({ status: "cancelled" }).eq("id", r.id);
    if (error) return fail(error);
    closeModal(); toast("Demande annulée"); go();
  };
}

function openOrder(D, r) {
  openModal(`
    <h2>Commander : ${esc(r.label)}</h2>
    <p class="muted" style="margin:0">${r.qty} × chez ${esc(D.supName(r.supplier_id))}</p>
    <div class="grid2">
      <div class="field"><label for="or-price">Prix unitaire HT (€)</label><input id="or-price" type="number" min="0" step="0.01" value="${r.price_ht ?? ""}"></div>
      <div class="field"><label for="or-exp">Livraison prévue</label><input id="or-exp" type="date" value="${ymd(addDays(new Date(), 3))}"></div>
    </div>
    <p class="error" id="or-err"></p>
    <div class="foot"><button class="btn ghost" id="or-cancel">Annuler</button><button class="btn primary" id="or-ok">Marquer comme commandé</button></div>`);
  $("#or-cancel").onclick = closeModal;
  $("#or-ok").onclick = async () => {
    const btn = $("#or-ok"); btn.disabled = true;
    const { error } = await sb.from("requests").update({
      status: "ordered", ordered_at: new Date().toISOString(), expected_at: $("#or-exp").value || null, price_ht: num($("#or-price").value)
    }).eq("id", r.id);
    if (error) { btn.disabled = false; $("#or-err").textContent = error.message; return; }
    closeModal(); toast("Commande enregistrée"); go();
  };
}

function openReceive(r) {
  openModal(`
    <h2>Réceptionner la commande</h2>
    <p style="margin:0">${r.item_id ? `<b>${r.qty} × ${esc(r.label)}</b> vont être ajoutés au stock.` : `<b>${esc(r.label)}</b> n'est pas un article du stock : la demande sera seulement marquée comme reçue.`}</p>
    <p class="error" id="rc-err"></p>
    <div class="foot"><button class="btn ghost" id="rc-cancel">Annuler</button><button class="btn primary" id="rc-ok">Confirmer la réception</button></div>`);
  $("#rc-cancel").onclick = closeModal;
  $("#rc-ok").onclick = async () => {
    const btn = $("#rc-ok"); btn.disabled = true;
    const { error } = await sb.rpc("receive_request", { p_id: r.id });
    if (error) { btn.disabled = false; $("#rc-err").textContent = error.message; return; }
    closeModal(); toast(r.item_id ? "Reçu : stock mis à jour" : "Commande marquée comme reçue"); go();
  };
}

function openBudget(current) {
  openModal(`
    <h2>Budget d'achat du mois</h2>
    <div class="field"><label for="bd-v">Montant TTC (€)</label><input id="bd-v" type="number" min="0" step="10" value="${current ?? ""}" placeholder="Ex. 1500"></div>
    <p class="muted" style="margin:0;font-size:13px">Comptent dans le budget : les commandes passées ou reçues pendant le mois en cours. Laisse vide pour ne plus suivre de budget.</p>
    <p class="error" id="bd-err"></p>
    <div class="foot"><button class="btn ghost" id="bd-cancel">Annuler</button><button class="btn primary" id="bd-ok">Enregistrer</button></div>`);
  $("#bd-cancel").onclick = closeModal;
  $("#bd-ok").onclick = async () => {
    const v = $("#bd-v").value.trim();
    const { error } = v
      ? await sb.from("settings").upsert({ key: "budget_month", value: String(Number(v)) })
      : await sb.from("settings").delete().eq("key", "budget_month");
    if (error) return ($("#bd-err").textContent = error.message);
    closeModal(); toast("Budget enregistré"); go();
  };
}

// ---------- Onglet Fournisseurs ----------
function subSuppliers(sub, D) {
  const count = (id) => D.items.filter((i) => i.supplier_id === id).length;
  sub.innerHTML = `
    ${isAdmin() ? `<div class="toolbar"><span></span><button class="btn primary" id="newsup">+ Fournisseur</button></div>` : ""}
    <div class="panel"><div class="tablewrap"><table>
      <thead><tr><th>Fournisseur</th><th>Site</th><th>Contact</th><th class="r">Articles</th>${isAdmin() ? "<th></th>" : ""}</tr></thead>
      <tbody>${D.suppliers.map((s) => `<tr>
        <td><b>${esc(s.name)}</b></td>
        <td>${s.website ? `<a href="${esc(s.website)}" target="_blank" rel="noopener">${esc(s.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""))}</a>` : "—"}</td>
        <td>${esc(s.contact || "—")}</td>
        <td class="num r">${count(s.id)}</td>
        ${isAdmin() ? `<td class="r"><button class="btn small ghost" data-sup="${s.id}">Modifier</button></td>` : ""}</tr>`).join("")
        || `<tr><td colspan="5" class="empty">Aucun fournisseur. ${isAdmin() ? "Ajoute ceux chez qui vous achetez (Europ Computer, LDLC, Leroy Merlin…)." : ""}</td></tr>`}</tbody>
    </table></div></div>`;
  const ns = $("#newsup"); if (ns) ns.onclick = () => openSupplierForm();
  sub.querySelectorAll("[data-sup]").forEach((b) => (b.onclick = () => openSupplierForm(D.suppliers.find((s) => s.id === +b.dataset.sup))));
}

function openSupplierForm(s = null) {
  const d = s || { name: "", website: "", contact: "" };
  openModal(`
    <h2>${s ? "Modifier le fournisseur" : "Nouveau fournisseur"}</h2>
    <div class="field"><label for="sp-name">Nom</label><input id="sp-name" value="${esc(d.name)}" placeholder="Ex. Europ Computer Performance"></div>
    <div class="field"><label for="sp-web">Site web</label><input id="sp-web" type="url" value="${esc(d.website)}" placeholder="https://…"></div>
    <div class="field"><label for="sp-contact">Contact (nom, téléphone, e-mail)</label><input id="sp-contact" value="${esc(d.contact)}"></div>
    <p class="error" id="sp-err"></p>
    <div class="foot">
      ${s ? `<button class="btn danger ghost left" id="sp-del">Supprimer</button>` : ""}
      <button class="btn ghost" id="sp-cancel">Annuler</button><button class="btn primary" id="sp-ok">${s ? "Enregistrer" : "Ajouter"}</button>
    </div>`);
  $("#sp-cancel").onclick = closeModal;
  $("#sp-ok").onclick = async () => {
    let web = $("#sp-web").value.trim();
    if (web && !/^https?:\/\//i.test(web)) web = "https://" + web;
    const row = { name: $("#sp-name").value.trim(), website: web, contact: $("#sp-contact").value.trim() };
    if (!row.name) return ($("#sp-err").textContent = "Indique le nom du fournisseur.");
    const { error } = s ? await sb.from("suppliers").update(row).eq("id", s.id) : await sb.from("suppliers").insert(row);
    if (error) return ($("#sp-err").textContent = error.code === "23505" ? "Ce fournisseur existe déjà." : error.message);
    closeModal(); toast(s ? "Fournisseur modifié" : "Fournisseur ajouté"); go();
  };
  const del = $("#sp-del");
  if (del) del.onclick = async () => {
    if (del.dataset.confirm !== "1") { del.dataset.confirm = "1"; del.textContent = "Confirmer la suppression"; return; }
    const { error } = await sb.from("suppliers").delete().eq("id", s.id);
    if (error) return fail(error);
    closeModal(); toast("Fournisseur supprimé"); go();
  };
}

// ---------- Onglet Pointage (inventaire, admin) ----------
function subCount(sub, D) {
  const items = D.items.slice().sort((a, b) => (a.location || "zzz").localeCompare(b.location || "zzz") || a.name.localeCompare(b.name));
  const last = D.settings.last_count ? new Date(D.settings.last_count).toLocaleDateString("fr-FR") : null;
  sub.innerHTML = `
    <p class="muted" style="margin:0">Compte ce qu'il y a réellement au dépôt, emplacement par emplacement, et corrige les quantités qui ne correspondent pas.
      Les écarts sont enregistrés dans l'historique. ${last ? `Dernier pointage : ${last}.` : "Premier pointage."}</p>
    <div class="panel"><div class="tablewrap"><table>
      <thead><tr><th>Empl.</th><th>Article</th><th class="r">Théorique</th><th class="r">Compté</th><th class="r">Écart</th></tr></thead>
      <tbody>${items.map((i) => `<tr>
        <td class="loc">${esc(i.location || "—")}</td>
        <td>${esc(i.name)}<div class="sub">${i.ref ? "Réf. " + esc(i.ref) : esc(i.category)}</div></td>
        <td class="num r">${i.qty}</td>
        <td class="r"><input class="count-in" id="ct-${i.id}" data-id="${i.id}" data-cur="${i.qty}" type="number" min="0" value="${i.qty}" aria-label="Quantité comptée : ${esc(i.name)}"></td>
        <td class="num r" id="gap-${i.id}">0</td></tr>`).join("") || `<tr><td colspan="5" class="empty">Aucun article à pointer.</td></tr>`}</tbody>
    </table></div></div>
    <div class="toolbar"><span class="muted" id="ct-sum">Aucun écart pour l'instant.</span><button class="btn primary" id="ct-ok" ${items.length ? "" : "disabled"}>Valider le pointage</button></div>`;
  const inputs = [...sub.querySelectorAll(".count-in")];
  const refresh = () => {
    let n = 0;
    inputs.forEach((el) => {
      const gap = (parseInt(el.value) || 0) - +el.dataset.cur;
      const cell = $(`#gap-${el.dataset.id}`);
      cell.textContent = gap > 0 ? `+${gap}` : String(gap);
      cell.className = `num r ${gap > 0 ? "q-in" : gap < 0 ? "q-out" : ""}`;
      if (gap) n++;
    });
    $("#ct-sum").textContent = n ? `${n} article${n > 1 ? "s" : ""} avec un écart.` : "Aucun écart pour l'instant.";
  };
  inputs.forEach((el) => (el.oninput = refresh));
  $("#ct-ok").onclick = async () => {
    const btn = $("#ct-ok"); btn.disabled = true;
    const counts = inputs.map((el) => ({ item: +el.dataset.id, qty: Math.max(0, parseInt(el.value) || 0) }));
    const { data, error } = await sb.rpc("apply_count", { p_counts: counts });
    if (error) { btn.disabled = false; return fail(error); }
    toast(data ? `Pointage validé : ${data} quantité${data > 1 ? "s" : ""} corrigée${data > 1 ? "s" : ""}` : "Pointage validé : tout était juste");
    stockTab = "stock"; go();
  };
}

// =====================================================================
//  Historique
// =====================================================================
async function renderHistory(view) {
  const { data, error } = await sb.from("movements")
    .select("id, qty, reason, created_at, user_id, items(name), jobs(client)")
    .order("created_at", { ascending: false }).limit(200);
  if (error) return fail(error);
  view.innerHTML = `<div class="panel"><div class="tablewrap"><table>
    <thead><tr><th>Date</th><th>Article</th><th>Quantité</th><th>Motif</th><th>Par</th></tr></thead>
    <tbody>${data.map((m) => `<tr>
      <td class="loc">${fmtDateTime(m.created_at)}</td>
      <td>${esc(m.items?.name || "Article supprimé")}</td>
      <td class="${m.qty > 0 ? "q-in" : "q-out"}">${m.qty > 0 ? "+" : ""}${m.qty}</td>
      <td>${esc(m.jobs?.client ? "Intervention : " + m.jobs.client : m.reason || "—")}</td>
      <td>${esc(nameOf(m.user_id))}</td></tr>`).join("") || `<tr><td colspan="5" class="empty">Aucun mouvement pour l'instant.</td></tr>`}</tbody>
  </table></div></div>
  <p class="muted" style="margin:0;font-size:13px">Les 200 derniers mouvements.</p>`;
}

// =====================================================================
//  Clients (fichier importé d'Akead)
// =====================================================================
let clientsCache = null;
const cliState = { q: "", chain: "", dep: "", city: "", cat: "", shown: 60 };
const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const depOf = (cp) => /^\d{5}$/.test(cp || "") ? (cp.startsWith("97") ? cp.slice(0, 3) : cp.slice(0, 2)) : "";
const DEPS = { "01": "Ain", "02": "Aisne", "03": "Allier", "06": "Alpes-Maritimes", "08": "Ardennes", "10": "Aube", "13": "Bouches-du-Rhône", "14": "Calvados", "16": "Charente", "17": "Charente-Maritime", "18": "Cher", "21": "Côte-d'Or", "22": "Côtes-d'Armor", "25": "Doubs", "26": "Drôme", "27": "Eure", "28": "Eure-et-Loir", "29": "Finistère", "30": "Gard", "31": "Haute-Garonne", "33": "Gironde", "34": "Hérault", "35": "Ille-et-Vilaine", "37": "Indre-et-Loire", "38": "Isère", "39": "Jura", "41": "Loir-et-Cher", "42": "Loire", "44": "Loire-Atlantique", "45": "Loiret", "49": "Maine-et-Loire", "50": "Manche", "51": "Marne", "52": "Haute-Marne", "54": "Meurthe-et-Moselle", "55": "Meuse", "56": "Morbihan", "57": "Moselle", "58": "Nièvre", "59": "Nord", "60": "Oise", "61": "Orne", "62": "Pas-de-Calais", "63": "Puy-de-Dôme", "64": "Pyrénées-Atlantiques", "67": "Bas-Rhin", "68": "Haut-Rhin", "69": "Rhône", "70": "Haute-Saône", "71": "Saône-et-Loire", "72": "Sarthe", "73": "Savoie", "74": "Haute-Savoie", "75": "Paris", "76": "Seine-Maritime", "77": "Seine-et-Marne", "78": "Yvelines", "79": "Deux-Sèvres", "80": "Somme", "83": "Var", "84": "Vaucluse", "85": "Vendée", "86": "Vienne", "87": "Haute-Vienne", "88": "Vosges", "89": "Yonne", "90": "Territoire de Belfort", "91": "Essonne", "92": "Hauts-de-Seine", "93": "Seine-Saint-Denis", "94": "Val-de-Marne", "95": "Val-d'Oise" };
const depLabel = (d) => d ? `${d} · ${DEPS[d] || "Département " + d}` : "Hors France / inconnu";
const countBy = (arr, f) => arr.reduce((m, x) => { const k = f(x); if (k) m.set(k, (m.get(k) || 0) + 1); return m; }, new Map());
const firstPhone = (p) => String(p || "").split("/")[0].trim();
const clientAddr = (c) => [c.address, [c.postal_code, c.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");

async function loadClients(force = false) {
  if (clientsCache && !force) return clientsCache;
  const all = [];
  for (let from = 0; ; from += 1000) {   // Supabase renvoie 1000 lignes max par requête
    const { data, error } = await sb.from("clients").select("*").order("name").range(from, from + 999);
    if (error) throw error;
    all.push(...data);
    if (data.length < 1000) break;
  }
  all.forEach((c) => { c._k = norm([c.name, c.city, c.postal_code, c.address, c.akead_code, c.chain, c.phone].join(" ")); c._dep = depOf(c.postal_code); });
  return (clientsCache = all);
}

function filterClients(list) {
  const words = norm(cliState.q).split(/\s+/).filter(Boolean);
  const city = norm(cliState.city);
  return list.filter((c) =>
    (!cliState.chain || c.chain === cliState.chain) &&
    (!cliState.cat || c.category === cliState.cat) &&
    (!cliState.dep || (cliState.dep === "?" ? !c._dep : c._dep === cliState.dep)) &&
    (!city || norm(c.city).startsWith(city) || (c.postal_code || "").startsWith(city)) &&
    words.every((w) => c._k.includes(w)));
}

async function renderClients(view) {
  let list;
  try { list = await loadClients(); }
  catch (e) {
    if (/clients/.test(e.message || "") && /exist|find|schema/i.test(e.message || ""))
      return (view.innerHTML = `<div class="panel"><p class="empty">Le fichier clients n'est pas encore installé : lance <b>13-clients.sql</b> puis <b>14-import-clients.sql</b> dans Supabase.</p></div>`);
    return fail(e);
  }
  const chains = [...countBy(list, (c) => c.chain)].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const deps = [...countBy(list, (c) => c._dep || "?")].sort((a, b) => b[1] - a[1]);
  const cats = [...countBy(list, (c) => c.category)].sort((a, b) => b[1] - a[1]);
  const cities = [...new Set(list.map((c) => c.city).filter(Boolean))].sort();

  view.innerHTML = `
    <div class="panel cli-tools">
      <div class="cli-search">
        <input id="cl-q" type="search" aria-label="Rechercher un client" placeholder="Nom, adresse, code Akead, téléphone…" value="${esc(cliState.q)}">
        ${isAdmin() ? `<button class="btn primary" id="cl-new">+ Client</button>` : ""}
      </div>
      <div class="cli-filters">
        <select id="cl-dep" aria-label="Département"><option value="">Tous les départements</option>
          ${deps.map(([d, n]) => `<option value="${d}" ${d === cliState.dep ? "selected" : ""}>${esc(d === "?" ? "Hors France / inconnu" : depLabel(d))} (${n})</option>`).join("")}</select>
        <input id="cl-city" list="cl-cities" aria-label="Ville ou code postal" placeholder="Ville ou code postal" value="${esc(cliState.city)}">
        <datalist id="cl-cities">${cities.map((c) => `<option value="${esc(c)}">`).join("")}</datalist>
        <select id="cl-cat" aria-label="Catégorie"><option value="">Toutes les catégories</option>
          ${cats.map(([c, n]) => `<option ${c === cliState.cat ? "selected" : ""} value="${esc(c)}">${esc(c)} (${n})</option>`).join("")}</select>
      </div>
      ${chains.length ? `<div class="cli-chains"><span class="lbl">Enseignes</span>
        ${chains.map(([c, n]) => `<button class="chip ${c === cliState.chain ? "on" : ""}" data-chain="${esc(c)}">${esc(c)} <b>${n}</b></button>`).join("")}</div>` : ""}
    </div>
    <div id="cl-group"></div>
    <div class="row cli-count"><span id="cl-count" class="muted"></span>
      <button class="btn ghost small" id="cl-reset" hidden>Effacer les filtres</button></div>
    <div id="cl-list" class="cli-list"></div>`;

  const draw = () => {
    const res = filterClients(list);
    const active = cliState.q || cliState.chain || cliState.dep || cliState.city || cliState.cat;
    $("#cl-reset").hidden = !active;
    $("#cl-count").textContent = `${res.length} client${res.length > 1 ? "s" : ""}${active ? ` sur ${list.length}` : ""}`;
    // Encart « enseigne » : le raccourci vers tous les magasins d'un même groupe
    if (cliState.chain) {
      const mine = list.filter((c) => c.chain === cliState.chain);
      const byDep = [...countBy(mine, (c) => c._dep || "?")].sort((a, b) => b[1] - a[1]);
      const nCities = new Set(mine.map((c) => c.city).filter(Boolean)).size;
      $("#cl-group").innerHTML = `<section class="cli-group">
        <div><span class="lbl">Enseigne</span><h3>${esc(cliState.chain)}</h3>
        <p class="muted">${mine.length} magasins · ${nCities} ville${nCities > 1 ? "s" : ""} · ${byDep.length} département${byDep.length > 1 ? "s" : ""}</p></div>
        <div class="chips">${byDep.map(([d, n]) => `<button class="chip ${cliState.dep === d ? "on" : ""}" data-gdep="${d}">${d === "?" ? "Autre" : d} <b>${n}</b></button>`).join("")}</div>
      </section>`;
      $$("#cl-group [data-gdep]").forEach((b) => b.onclick = () => { cliState.dep = cliState.dep === b.dataset.gdep ? "" : b.dataset.gdep; $("#cl-dep").value = cliState.dep; cliState.shown = 60; draw(); });
    } else $("#cl-group").innerHTML = "";
    const shown = res.slice(0, cliState.shown);
    $("#cl-list").innerHTML = shown.map((c) => `
      <button class="cli-row" data-id="${c.id}">
        <span class="cli-name"><b>${esc(c.name)}</b>${c.chain ? `<span class="pill chain">${esc(c.chain)}</span>` : ""}</span>
        <span class="cli-meta">${esc([c.postal_code, c.city].filter(Boolean).join(" ") || "Sans adresse")}${c.category && c.category !== "Autre" ? ` · ${esc(c.category)}` : ""}</span>
        <span class="cli-addr">${esc(c.address || "")}</span>
      </button>`).join("") +
      (res.length > shown.length ? `<button class="btn ghost" id="cl-more">Afficher plus (${res.length - shown.length} restants)</button>` : "") +
      (!res.length ? `<p class="empty panel">Aucun client ne correspond. Essaie un autre mot ou efface les filtres.</p>` : "");
    $$("#cl-list .cli-row").forEach((b) => b.onclick = () => openClient(+b.dataset.id));
    const more = $("#cl-more"); if (more) more.onclick = () => { cliState.shown += 120; draw(); };
    $$(".cli-chains .chip").forEach((b) => b.classList.toggle("on", b.dataset.chain === cliState.chain));
  };
  let t;
  $("#cl-q").oninput = (e) => { clearTimeout(t); t = setTimeout(() => { cliState.q = e.target.value; cliState.shown = 60; draw(); }, 120); };
  $("#cl-city").oninput = (e) => { cliState.city = e.target.value; cliState.shown = 60; draw(); };
  $("#cl-dep").onchange = (e) => { cliState.dep = e.target.value; cliState.shown = 60; draw(); };
  $("#cl-cat").onchange = (e) => { cliState.cat = e.target.value; cliState.shown = 60; draw(); };
  $$(".cli-chains .chip").forEach((b) => b.onclick = () => { cliState.chain = cliState.chain === b.dataset.chain ? "" : b.dataset.chain; cliState.dep = ""; $("#cl-dep").value = ""; cliState.shown = 60; draw(); });
  $("#cl-reset").onclick = () => { Object.assign(cliState, { q: "", chain: "", dep: "", city: "", cat: "", shown: 60 }); go(); };
  const nb = $("#cl-new"); if (nb) nb.onclick = () => openClientForm();
  draw();
}

async function openClient(id) {
  const list = await loadClients().catch(() => []);
  const c = list.find((x) => x.id === id);
  if (!c) return toast("Client introuvable");
  const addr = clientAddr(c);
  const phones = String(c.phone || "").split("/").map((p) => p.trim()).filter(Boolean);
  const siblings = c.chain ? list.filter((x) => x.chain === c.chain && x.id !== c.id) : [];
  openModal(`
    <div class="row"><h2>${esc(c.name)}</h2>${c.chain ? `<span class="pill chain">${esc(c.chain)}</span>` : ""}</div>
    <dl class="kv">
      <dt>Adresse</dt><dd>${addr ? `${esc(addr)}<div class="cli-links">
        <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addr)}" target="_blank" rel="noopener">Google Maps</a>
        <a href="https://waze.com/ul?q=${encodeURIComponent(addr)}&navigate=yes" target="_blank" rel="noopener">Waze</a></div>` : "—"}</dd>
      <dt>Téléphone</dt><dd>${phones.length ? phones.map((p) => `<a href="tel:${esc(p.replace(/[^\d+]/g, ""))}">${esc(p)}</a>`).join("<br>") : "—"}</dd>
      ${c.email ? `<dt>E-mail</dt><dd><a href="mailto:${esc(c.email)}">${esc(c.email)}</a></dd>` : ""}
      <dt>Catégorie</dt><dd>${esc(c.category || "—")}</dd>
      <dt>Code Akead</dt><dd>${esc(c.akead_code || "—")}</dd>
      ${c.note ? `<dt>Note</dt><dd>${esc(c.note)}</dd>` : ""}
    </dl>
    <section class="cli-jobs"><h3>Interventions</h3><div id="cl-jobs"><div class="skel">${bone("100%", 46, 12)}${bone("100%", 46, 12)}</div></div></section>
    ${siblings.length ? `<section class="cli-sibs"><h3>Autres magasins ${esc(c.chain)} (${siblings.length})</h3>
      <div class="chips">${siblings.slice(0, 40).map((s) => `<button class="chip" data-sib="${s.id}">${esc(s.city || s.name)}</button>`).join("")}</div></section>` : ""}
    <div class="foot">
      ${isAdmin() ? `<button class="btn ghost left" id="cl-edit">Modifier</button>` : ""}
      <button class="btn ghost" id="cl-close">Fermer</button>
      ${isAdmin() ? `<button class="btn primary" id="cl-plan">Planifier une intervention</button>` : ""}
    </div>`);
  $("#cl-close").onclick = closeModal;
  $$("[data-sib]").forEach((b) => b.onclick = () => openClient(+b.dataset.sib));
  if (isAdmin()) {
    $("#cl-edit").onclick = () => openClientForm(c);
    $("#cl-plan").onclick = () => { closeModal(); openJobForm(null, { client: c.name, address: c.address, city: [c.postal_code, c.city].filter(Boolean).join(" "), phone: firstPhone(c.phone), client_id: c.id }); };
  }
  // Historique : interventions liées à la fiche, ou saisies avec exactement ce nom
  const sel = "*";
  const [a, b] = await Promise.all([
    sb.from("jobs").select(sel).eq("client_id", c.id),
    sb.from("jobs").select(sel).ilike("client", c.name.replace(/[%_\\]/g, (m) => "\\" + m))
  ]);
  const box = $("#cl-jobs"); if (!box) return;
  const jobs = [...new Map([...(a.data || []), ...(b.data || [])].map((j) => [j.id, j])).values()]
    .sort((x, y) => (y.date + y.time).localeCompare(x.date + x.time));
  box.innerHTML = jobs.length ? `<ul class="cli-jobl">${jobs.map((j) => `<li><button data-job="${j.id}">
      <span>${fmtLong(parseYmd(j.date))} · ${esc(typeLabel(j))}</span>
      <span class="muted">${esc(crewNames(j))}</span>
      <span class="pill ${j.status === "done" && j.outcome ? OUTCOME_CLASS[j.outcome] : j.status}">${j.status === "done" && j.outcome ? OUTCOME[j.outcome] : STATUS[j.status]}</span></button></li>`).join("")}</ul>`
    : `<p class="muted" style="margin:0">Aucune intervention pour ce client.</p>`;
  $$("[data-job]", box).forEach((btn) => btn.onclick = () => openJob(+btn.dataset.job));
}

function openClientForm(c = null) {
  const d = c || { name: "", chain: cliState.chain || "", category: "", address: "", postal_code: "", city: "", phone: "", email: "", note: "" };
  const list = clientsCache || [];
  const chains = [...new Set(list.map((x) => x.chain).filter(Boolean))].sort();
  const cats = [...new Set(list.map((x) => x.category).filter(Boolean))].sort();
  openModal(`
    <h2>${c ? "Modifier le client" : "Nouveau client"}</h2>
    <div class="field"><label for="cf-name">Nom</label><input id="cf-name" value="${esc(d.name)}" placeholder="Nom du magasin"></div>
    <div class="grid2">
      <div class="field"><label for="cf-chain">Enseigne / groupe</label><input id="cf-chain" list="cf-chains" value="${esc(d.chain)}" placeholder="Ex. DPS (facultatif)">
        <datalist id="cf-chains">${chains.map((x) => `<option value="${esc(x)}">`).join("")}</datalist></div>
      <div class="field"><label for="cf-cat">Catégorie</label><input id="cf-cat" list="cf-cats" value="${esc(d.category)}">
        <datalist id="cf-cats">${cats.map((x) => `<option value="${esc(x)}">`).join("")}</datalist></div>
    </div>
    <div class="field"><label for="cf-addr">Adresse</label><input id="cf-addr" value="${esc(d.address)}"></div>
    <div class="grid2">
      <div class="field"><label for="cf-cp">Code postal</label><input id="cf-cp" inputmode="numeric" value="${esc(d.postal_code)}"></div>
      <div class="field"><label for="cf-city">Ville</label><input id="cf-city" value="${esc(d.city)}"></div>
      <div class="field"><label for="cf-phone">Téléphone</label><input id="cf-phone" type="tel" value="${esc(d.phone)}"></div>
      <div class="field"><label for="cf-email">E-mail</label><input id="cf-email" type="email" value="${esc(d.email)}"></div>
    </div>
    <div class="field"><label for="cf-note">Note interne</label><textarea id="cf-note" rows="2" placeholder="Ex. code d'accès, horaires, interlocuteur">${esc(d.note)}</textarea></div>
    <p class="error" id="cf-err"></p>
    <div class="foot">
      ${c ? `<button class="btn danger ghost left" id="cf-del">Supprimer</button>` : ""}
      <button class="btn ghost" id="cf-cancel">Annuler</button>
      <button class="btn primary" id="cf-ok">Enregistrer</button>
    </div>`);
  $("#cf-cancel").onclick = () => (c ? openClient(c.id) : closeModal());
  $("#cf-ok").onclick = async () => {
    const row = { name: $("#cf-name").value.trim(), chain: $("#cf-chain").value.trim(), category: $("#cf-cat").value.trim(),
      address: $("#cf-addr").value.trim(), postal_code: $("#cf-cp").value.trim(), city: $("#cf-city").value.trim().toUpperCase(),
      phone: $("#cf-phone").value.trim(), email: $("#cf-email").value.trim().toLowerCase(), note: $("#cf-note").value.trim() };
    if (!row.name) return ($("#cf-err").textContent = "Indique le nom du client.");
    $("#cf-ok").disabled = true;
    const { data, error } = c
      ? await sb.from("clients").update(row).eq("id", c.id).select().single()
      : await sb.from("clients").insert(row).select().single();
    if (error) { $("#cf-ok").disabled = false; return ($("#cf-err").textContent = error.message); }
    await loadClients(true);
    toast(c ? "Client modifié" : "Client ajouté");
    if (current === "clients") go();
    openClient(data.id);
  };
  const del = $("#cf-del");
  if (del) del.onclick = async () => {
    if (del.dataset.confirm !== "1") { del.dataset.confirm = "1"; del.textContent = "Confirmer la suppression"; return; }
    const { error } = await sb.from("clients").delete().eq("id", c.id);
    if (error) return fail(error);
    await loadClients(true); closeModal(); toast("Client supprimé"); go();
  };
}

// Saisie du client dans une intervention : suggestions depuis le fichier clients
function attachClientSuggest(input, onPick) {
  const box = document.createElement("div");
  box.className = "ac-list"; box.hidden = true; box.setAttribute("role", "listbox");
  input.after(box);
  input.setAttribute("autocomplete", "off");
  let list = null;
  loadClients().then((l) => (list = l)).catch(() => {});
  const close = () => { box.hidden = true; box.innerHTML = ""; };
  input.addEventListener("input", () => {
    const words = norm(input.value).split(/\s+/).filter(Boolean);
    if (!list || !words.length || input.value.trim().length < 2) return close();
    const hits = list.filter((c) => words.every((w) => c._k.includes(w))).slice(0, 7);
    if (!hits.length) return close();
    box.innerHTML = hits.map((c) => `<button type="button" role="option" data-id="${c.id}"><b>${esc(c.name)}</b>${c.chain ? ` <span class="pill chain">${esc(c.chain)}</span>` : ""}<span class="muted">${esc(clientAddr(c) || "Sans adresse")}</span></button>`).join("");
    box.hidden = false;
    $$("button", box).forEach((b) => b.onmousedown = (e) => { e.preventDefault(); onPick(list.find((c) => c.id === +b.dataset.id)); close(); });
  });
  input.addEventListener("blur", () => setTimeout(close, 150));
  input.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  return () => list;
}

// =====================================================================
//  Équipe (admin)
// =====================================================================
async function renderTeam(view) {
  await loadProfiles();
  const { data: invites, error } = await sb.from("invites").select("*").order("created_at", { ascending: false });
  if (error) return fail(error);
  const ROLE = { admin: "Admin", tech: "Technicien", pending: "En attente" };
  // Une adresse est « utilisée » si un profil porte le même nom ou si le compte existe : on le sait côté admin via la vue des profils
  view.innerHTML = `
    <div class="panel">
      <h3>Adresses autorisées</h3>
      <p class="muted" style="margin:0;padding:12px 14px 0;font-size:14px">Seules ces adresses peuvent créer un compte avec « Créer un compte ». Elles ont accès tout de suite, avec le rôle choisi. Toute autre adresse est refusée. Le nom indiqué ici ne sert qu'à la création du compte : pour renommer quelqu'un, utilise « Comptes créés » plus bas.</p>
      <form id="inv-form" class="inv-form">
        <div class="field"><label for="inv-email">E-mail du collègue</label><input id="inv-email" type="email" required placeholder="prenom.nom@gmail.com"></div>
        <div class="field"><label for="inv-name">Prénom et nom</label><input id="inv-name" placeholder="Facultatif"></div>
        <div class="field"><label for="inv-role">Rôle</label><select id="inv-role"><option value="tech">Technicien</option><option value="admin">Admin</option></select></div>
        <button class="btn primary" type="submit" id="inv-btn">Autoriser</button>
      </form>
      <p class="error" id="inv-err" style="padding:0 14px"></p>
      <div class="tablewrap"><table>
        <thead><tr><th>E-mail</th><th>Nom</th><th>Rôle</th><th></th></tr></thead>
        <tbody>${invites.map((i) => `<tr>
          <td>${esc(i.email)}</td><td>${esc(i.full_name || "—")}</td><td><span class="pill ${i.role === "admin" ? "admin" : "todo"}">${ROLE[i.role]}</span></td>
          <td class="r">${i.email === (me.email || "") ? "" : `<button class="btn small ghost danger" data-uninvite="${esc(i.email)}">Retirer</button>`}</td></tr>`).join("")
          || `<tr><td colspan="4" class="empty">Aucune adresse autorisée pour l'instant.</td></tr>`}</tbody>
      </table></div>
    </div>

    <div class="panel">
      <h3>Comptes créés</h3>
      <div class="tablewrap"><table>
        <thead><tr><th>Nom</th><th>Couleur</th><th>Rôle</th><th>Masqué</th><th></th></tr></thead>
        <tbody>${profiles.slice().sort((x, y) => (y.role === "pending") - (x.role === "pending")).map((p) => `<tr class="${p.role === "pending" ? "pending-row" : ""}">
          <td><input id="pn-${p.id}" value="${esc(p.full_name)}" aria-label="Nom" class="team-in"></td>
          <td><div class="swatches" data-sw="${p.id}">${avatar(p.id, true)}
            ${TECH_COLORS.map((c) => `<button type="button" class="sw-c ${colorOf(p.id) === c ? "on" : ""}" style="--c:${c}" data-c="${c}" aria-label="Couleur ${c}"></button>`).join("")}
            <label class="sw-more" title="Autre couleur"><input type="color" value="${colorOf(p.id)}" aria-label="Autre couleur">+</label></div></td>
          <td><select id="pr-${p.id}" aria-label="Rôle" ${p.id === me.id ? "disabled" : ""} class="team-in">
            <option value="pending" ${p.role === "pending" ? "selected" : ""}>Bloqué (aucun accès)</option>
            <option value="tech" ${p.role === "tech" ? "selected" : ""}>Technicien</option>
            <option value="admin" ${p.role === "admin" ? "selected" : ""}>Admin</option></select></td>
          <td class="c"><label class="chk" title="Ne pas afficher dans l'équipe ni le planning"><input type="checkbox" id="ph-${p.id}" ${p.hidden ? "checked" : ""} aria-label="Masquer ce compte"><span></span></label></td>
          <td class="r"><button class="btn small" data-save="${p.id}">Enregistrer</button></td></tr>`).join("")}</tbody>
      </table></div>
    </div>
    <p class="muted" style="margin:0;font-size:13px">Retirer une adresse empêche seulement de créer un compte avec. Pour couper l'accès à quelqu'un qui a déjà un compte, passe son rôle à « Bloqué ». Pour supprimer un compte définitivement : Supabase › Authentication › Users.<br><b>Masqué</b> : le compte garde tous ses droits mais n'apparaît plus dans l'équipe ni dans le planning (pratique pour un compte admin de test).</p>`;

  $("#inv-form").onsubmit = async (e) => {
    e.preventDefault();
    const row = { email: $("#inv-email").value.trim().toLowerCase(), full_name: $("#inv-name").value.trim(), role: $("#inv-role").value };
    $("#inv-err").textContent = "";
    const { error } = await sb.from("invites").upsert(row);
    if (error) return ($("#inv-err").textContent = error.message);
    toast(`${row.email} peut maintenant créer son compte`); go();
  };
  view.querySelectorAll("[data-uninvite]").forEach((b) => (b.onclick = async () => {
    if (b.dataset.confirm !== "1") { b.dataset.confirm = "1"; b.textContent = "Confirmer"; return; }
    const { error } = await sb.from("invites").delete().eq("email", b.dataset.uninvite);
    if (error) return fail(error);
    toast("Adresse retirée"); go();
  }));
  // Choix de la couleur : aperçu immédiat, enregistré avec « Enregistrer »
  view.querySelectorAll("[data-sw]").forEach((sw) => {
    const pick = (c) => {
      sw.dataset.picked = c;
      sw.querySelector(".tav").style.setProperty("--tc", c);
      sw.querySelectorAll(".sw-c").forEach((x) => x.classList.toggle("on", x.dataset.c === c));
      sw.querySelector("input[type=color]").value = c;
    };
    sw.querySelectorAll(".sw-c").forEach((b) => (b.onclick = () => pick(b.dataset.c)));
    sw.querySelector("input[type=color]").oninput = (e) => pick(e.target.value);
  });
  view.querySelectorAll("[data-save]").forEach((b) => (b.onclick = async () => {
    const id = b.dataset.save;
    const row = { full_name: $(`#pn-${CSS.escape(id)}`).value.trim(), role: $(`#pr-${CSS.escape(id)}`).value };
    const sw = view.querySelector(`[data-sw="${CSS.escape(id)}"]`);
    if (sw?.dataset.picked) row.color = sw.dataset.picked;
    const hx = $(`#ph-${CSS.escape(id)}`); if (hx) row.hidden = hx.checked;
    if (!row.full_name) return toast("Le nom ne peut pas être vide");
    const { data: saved, error } = await sb.from("profiles").update(row).eq("id", id).select();
    if (error) return fail(error);
    if (!saved?.length) return toast("Modification refusée : seul un admin peut changer les noms et les rôles.");
    await loadProfiles();
    // Mettre à jour le nom affiché en haut si c'est mon propre profil
    if (id === me.id) {
      const email = me.email;
      me = profiles.find((p) => p.id === me.id) || me;
      me.email = email;
      drawMe();
    }
    toast(`Profil enregistré : ${row.full_name}`);
    go();
  }));
}

// =====================================================================
//  Pilotage (admins) : activité en direct, notifications, tableau de bord
// =====================================================================
const ACT = {
  job_start: { icon: "▶", cls: "start", title: (n) => `${n} a commencé une intervention`, text: (a) => `${a.label} · ${a.detail}` },
  job_done: { icon: "✓", cls: "done", title: (n, a) => `${n} a terminé : ${OUTCOME[a.detail] || "terminée"}`, text: (a) => a.label },
  break: { icon: "🍔", cls: "break", title: (n) => `${n} est parti en pause déj`, text: (a) => (a.detail ? `jusqu'à ${a.detail}` : "") },
  break_end: { icon: "↩", cls: "start", title: (n) => `${n} a fini sa pause, il reprend`, text: (a) => (a.detail ? `pause de ${a.detail}` : "") },
  request: { icon: "🛒", cls: "request", title: (n) => STOCK ? `${n} demande du matériel` : `${n} signale un produit`, text: (a) => { const [u, q] = a.detail.split(" · "); return STOCK ? `${q || ""} × ${a.label}${u === "haute" ? " · urgent" : ""}` : `${a.label} · ${u === "haute" ? "plus du tout" : "il en reste peu"}`; } },
  stock_out: { icon: "!", cls: "stockout", title: (n) => STOCK ? "Rupture de stock" : `${n} : plus du tout`, text: (a) => a.label }
};
const firstName = (id) => (nameOf(id) || "Quelqu'un").split(" ")[0];
let actUnread = 0;
const actSeenKey = "ic-act-seen";
const getSeen = () => { try { return localStorage.getItem(actSeenKey) || new Date(Date.now() - 864e5).toISOString(); } catch (e) { return new Date().toISOString(); } };
const markSeen = () => { try { localStorage.setItem(actSeenKey, new Date().toISOString()); } catch (e) {} actUnread = 0; drawActBadge(); };

async function loadUnread() {
  if (!isAdmin()) return;
  const { data } = await sb.from("activity").select("id, user_id").gt("created_at", getSeen());
  actUnread = (data || []).filter((a) => a.user_id !== me.id).length;
  drawActBadge();
}
function drawActBadge() {
  [document.querySelector('#nav a[href="#activite"]'), $("#tab-more")].forEach((a) => {
    if (!a) return;
    let b = a.querySelector(".nbadge");
    if (!isAdmin() || !actUnread || current === "activite") { b?.remove(); return; }
    if (!b) { b = document.createElement("span"); b.className = "nbadge"; a.appendChild(b); }
    b.textContent = actUnread > 99 ? "99+" : actUnread;
  });
}

// Notification d'activité : carte bien visible dans l'appli + notification du téléphone / de l'ordinateur
async function onActivity(payload) {
  const a = payload.new;
  if (!a || !isAdmin() || a.user_id === me.id) return;
  const k = ACT[a.kind]; if (!k) return;
  const title = k.title(firstName(a.user_id), a), text = k.text(a);
  showNotifCard(k, title, text, a);
  try {
    if (!pushActive && "Notification" in window && Notification.permission === "granted" && document.visibilityState !== "visible") {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg) reg.showNotification(title, { body: text, icon: "icons/icon-192.png", tag: "act-" + a.id });
      else new Notification(title, { body: text, icon: "icons/icon-192.png" });
    }
  } catch (e) {}
  if (current === "activite") go(); else { actUnread++; drawActBadge(); }
}

// Son InfoConcept : petit « ding-dong » montant joué quand une notification arrive, appli ouverte
let audioCtx = null;
function playChime() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const t0 = audioCtx.currentTime;
    [[784, 0], [1047, 0.13], [1319, 0.26]].forEach(([f, d]) => {   // sol, do, mi
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0, t0 + d);
      g.gain.linearRampToValueAtTime(0.18, t0 + d + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + d + 0.45);
      o.connect(g).connect(audioCtx.destination);
      o.start(t0 + d); o.stop(t0 + d + 0.5);
    });
  } catch (e) {}
}
// Le son ne peut démarrer qu'après un premier toucher dans l'appli (règle des navigateurs)
["pointerdown", "keydown"].forEach((ev) => window.addEventListener(ev, () => {
  try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch (e) {}
}, { once: true, passive: true }));

function showNotifCard(k, title, text, a) {
  playChime();
  let stack = $("#notif-stack");
  if (!stack) { stack = document.createElement("div"); stack.id = "notif-stack"; stack.setAttribute("aria-live", "polite"); document.body.appendChild(stack); }
  const card = document.createElement("button");
  card.type = "button";
  card.className = `notif ${k.cls}`;
  card.innerHTML = `<span class="ni">${k.icon}</span><span class="nt"><b>${esc(title)}</b><span>${esc(text)}</span></span><span class="nw">${hm(a.created_at)}</span>`;
  card.onclick = () => { card.remove(); if (a.job_id) openJob(a.job_id); else location.hash = "#activite"; };
  stack.prepend(card);
  while (stack.children.length > 3) stack.lastElementChild.remove();
  setTimeout(() => { card.classList.add("gone"); setTimeout(() => card.remove(), 400); }, 8000);
}

// ---------- Page Activité ----------
let actFilterUser = "all", actFilterKind = "all", actDays = 1;
async function renderActivity(view) {
  const since = new Date(); since.setHours(0, 0, 0, 0); since.setDate(since.getDate() - (actDays - 1));
  const today = ymd(new Date());
  await loadProfiles();
  const [{ data: acts, error }, { data: jobs }, { data: brks }] = await Promise.all([
    sb.from("activity").select("*").gte("created_at", since.toISOString()).order("created_at", { ascending: false }).limit(300),
    sb.from("jobs").select("*").eq("date", today),
    sb.from("breaks").select("user_id, ended_at").gt("ended_at", new Date().toISOString())
  ]);
  if (error) return fail(error);
  markSeen();
  const team = teamList();
  const card = (p) => {
    const br = (brks || []).find((b) => b.user_id === p.id);
    const doing = (jobs || []).find((j) => onJob(j, p.id) && j.status === "doing");
    const done = (jobs || []).filter((j) => onJob(j, p.id) && j.status === "done").length;
    const planned = (jobs || []).filter((j) => onJob(j, p.id)).length;
    const state = br ? `<span class="pill doing">En pause déj jusqu'à ${hm(br.ended_at)}</span>`
      : doing ? `<span class="pill todo">En intervention</span>` : `<span class="pill ok">Disponible</span>`;
    return `<div class="who-card ${br ? "is-break" : doing ? "is-busy" : ""}">
      <div class="row"><b>${esc(p.full_name)}</b>${state}</div>
      <div class="sub">${doing ? `${esc(doing.client)} · depuis ${doing.started_at ? hm(doing.started_at) : "—"}` : planned ? `${done}/${planned} intervention${planned > 1 ? "s" : ""} terminée${done > 1 ? "s" : ""} aujourd'hui` : "Rien de prévu aujourd'hui"}</div>
    </div>`;
  };
  const list = (acts || []).filter((a) => (actFilterUser === "all" || a.user_id === actFilterUser) && (actFilterKind === "all" || a.kind === actFilterKind));
  const byDay = {};
  list.forEach((a) => { const d = ymd(new Date(a.created_at)); (byDay[d] = byDay[d] || []).push(a); });
  const perm = "Notification" in window ? Notification.permission : "unsupported";

  view.innerHTML = `
    <div class="toolbar">
      <p class="muted" style="margin:0">Ce qui se passe dans l'équipe, en direct. Tu reçois une alerte à chaque début ou fin d'intervention, pause déj, demande d'achat et rupture de stock.</p>
      ${perm === "default" ? `<button class="btn primary" id="act-notif">Activer les notifications sur cet appareil</button>`
        : perm === "granted" ? `<span class="pill ok">Notifications activées</span>`
        : perm === "denied" ? `<span class="pill muted" title="Autorise les notifications pour ce site dans les réglages du navigateur">Notifications bloquées sur cet appareil</span>` : ""}
    </div>
    <section class="who-grid">${team.map(card).join("")}</section>
    <div class="toolbar">
      <div class="subtabs small" role="tablist">${[[1, "Aujourd'hui"], [2, "Depuis hier"], [7, "7 jours"]].map(([d, l]) => `<button role="tab" aria-selected="${actDays === d}" data-days="${d}">${l}</button>`).join("")}</div>
      <div class="group">
        <select id="act-user" aria-label="Filtrer par personne"><option value="all">Toute l'équipe</option>${team.map((p) => `<option value="${p.id}" ${actFilterUser === p.id ? "selected" : ""}>${esc(p.full_name)}</option>`).join("")}</select>
        <select id="act-kind" aria-label="Filtrer par type"><option value="all">Tout</option>
          ${[["job_start", "Débuts d'intervention"], ["job_done", "Fins d'intervention"], ["break", "Pauses déj"], ["break_end", "Retours de pause"], ...(STOCK ? [["request", "Demandes d'achat"], ["stock_out", "Ruptures de stock"]] : STOCK_LITE ? [["request", "Produits signalés"], ["stock_out", "Plus du tout"]] : [])].map(([k, l]) => `<option value="${k}" ${actFilterKind === k ? "selected" : ""}>${l}</option>`).join("")}</select>
      </div>
    </div>
    <div class="panel"><h3>Journal d'activité</h3>
      ${Object.keys(byDay).length ? Object.entries(byDay).map(([d, items]) => `
        <div class="day-sep">${d === today ? "Aujourd'hui" : fmtLong(parseYmd(d))}</div>
        <ul class="timeline">${items.map((a) => {
          const k = ACT[a.kind];
          return `<li class="tl ${k.cls}" ${a.job_id ? `data-job="${a.job_id}" tabindex="0" role="button"` : ""}>
            <span class="tl-time">${hm(a.created_at)}</span><span class="ni">${k.icon}</span>
            <span class="nt"><b>${esc(k.title(firstName(a.user_id), a))}</b><span>${esc(k.text(a))}</span></span></li>`;
        }).join("")}</ul>`).join("")
        : `<p class="empty">Aucune activité sur cette période.</p>`}
    </div>`;
  view.querySelectorAll("[data-days]").forEach((b) => (b.onclick = () => { actDays = +b.dataset.days; go(); }));
  $("#act-user").onchange = (e) => { actFilterUser = e.target.value; go(); };
  $("#act-kind").onchange = (e) => { actFilterKind = e.target.value; go(); };
  view.querySelectorAll(".tl[data-job]").forEach((li) => {
    li.onclick = () => openJob(+li.dataset.job);
    li.onkeydown = (e) => { if (e.key === "Enter") openJob(+li.dataset.job); };
  });
  const nb = $("#act-notif");
  if (nb) nb.onclick = async () => { await askNotifications(); go(); };
}

// =====================================================================
//  Badges (calculés sur le mois en cours)
// =====================================================================
const BADGES = [
  { id: "first", color: "#024581", glyph: '<path d="M12 3c3.5 2 5 5.5 4.5 10l-2 2h-5l-2-2C7 8.5 8.5 5 12 3z"/><circle cx="12" cy="9.5" r="1.7"/><path d="M7.6 12.5L5 15v3l3.5-1.5M16.4 12.5L19 15v3l-3.5-1.5M12 17.5V21"/>', name: "Décollage", desc: "Première intervention du mois", goal: 1, val: (s) => s.done },
  { id: "ten", color: "#5a7600", glyph: '<path d="M5 8l3-2v12"/><rect x="12" y="6" width="7.5" height="12" rx="3.7"/>', name: "Dix sur dix", desc: "10 interventions terminées", goal: 10, val: (s) => s.done },
  { id: "clean", color: "#a83a3a", glyph: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r=".8"/>', name: "Sans faute", desc: "5 interventions, aucune « À revoir »", goal: 5, val: (s) => (s.arevoir ? 0 : s.done) },
  { id: "pos", color: "#0b6a8a", glyph: '<path d="M7 10V4h7v6"/><path d="M4.5 10h15l1 6h-17z"/><path d="M3.5 16h17v4h-17zM8 13h.01M12 13h.01M16 13h.01M10.5 18h3"/>', name: "Maître des caisses", desc: "3 installations de caisse", goal: 3, val: (s) => (s.types["Installation monocaisse"] || 0) + (s.types["Installation multicaisse"] || 0) + (s.types["Installation caisse"] || 0) },
  { id: "net", color: "#2b6cb0", glyph: '<path d="M3 9.5a13 13 0 0 1 18 0M6 13a8.7 8.7 0 0 1 12 0M9 16.4a4.3 4.3 0 0 1 6 0"/><circle cx="12" cy="19.3" r=".8"/>', name: "Sorcier du Wi-Fi", desc: "3 interventions réseau", goal: 3, val: (s) => s.types["Réseau / Wi-Fi Unifi"] || 0 },
  { id: "photo", color: "#6b46a8", glyph: '<path d="M4 8h3.5l1.7-2.5h5.6L16.5 8H20v11H4z"/><circle cx="12" cy="13.2" r="3.3"/>', name: "Paparazzi", desc: "10 photos ajoutées", goal: 10, val: (s) => s.photos },
  { id: "early", color: "#b45f00", glyph: '<path d="M3 18h18M6.5 18a5.5 5.5 0 0 1 11 0M12 5v3.5M4.8 9.3l2 2M19.2 9.3l-2 2M8 21h8"/>', name: "Lève-tôt", desc: "Une intervention démarrée avant 8 h 30", goal: 1, val: (s) => s.early },
  { id: "lunch", color: "#8a5a12", glyph: '<path d="M7 3v18M4.5 3v5a2.5 2.5 0 0 0 5 0V3M17 21v-7M17 14c-2.5 0-3-3-3-5.5S15 3 17 3z"/>', name: "Fin gourmet", desc: "10 pauses déj prises", goal: 10, val: (s) => s.lunch },
  { id: "star", color: "#c04a12", glyph: '<path d="M12 3c1 3.5 5.5 5.5 5.5 11a5.5 5.5 0 0 1-11 0c0-2 1-3.5 2-4.5.3 1.5 1 2.3 2 2.5C10 9 10.5 5.5 12 3z"/>', name: "Star du fil", desc: "10 réactions reçues", goal: 10, val: (s) => s.reactions, personal: true }
];

// Médaille dessinée : colorée quand elle est gagnée, grise avec un anneau de progression sinon
function medal(b, pct = 1, cls = "") {
  const on = pct >= 1;
  return `<svg class="medal ${on ? "on" : ""} ${cls}" viewBox="0 0 64 64" aria-hidden="true">
    <circle class="m-track" cx="32" cy="32" r="29.5"/><circle class="m-ring" cx="32" cy="32" r="29.5" pathLength="100" stroke-dasharray="${on ? 100 : Math.round(pct * 100)} 100" transform="rotate(-90 32 32)"${on ? ` style="stroke:${b.color}"` : ""}/>
    <circle class="m-coin" cx="32" cy="32" r="24.5"${on ? ` style="fill:${b.color}"` : ""}/><g class="m-glyph" transform="translate(17 17) scale(1.25)">${b.glyph}</g></svg>`;
}
function badgeStats(uid, d) {
  const jobs = d.jobs.filter((j) => onJob(j, uid) && j.status === "done");
  const types = {};
  jobs.forEach((j) => (types[j.type] = (types[j.type] || 0) + 1));
  return {
    done: jobs.length,
    arevoir: jobs.filter((j) => j.outcome === "a_revoir").length,
    types,
    signed: jobs.filter((j) => j.signature).length,
    early: jobs.filter((j) => { if (!j.started_at) return false; const t = new Date(j.started_at); return t.getHours() * 60 + t.getMinutes() < 510; }).length,
    photos: d.photos.filter((p) => p.uploaded_by === uid).length,
    lunch: d.breaks.filter((b) => b.user_id === uid).length,
    reactions: d.reactions.filter((r) => r.user_id !== uid).length
  };
}
const monthRange = (offset = 0) => {
  const s = new Date(); s.setDate(1); s.setHours(0, 0, 0, 0); s.setMonth(s.getMonth() + offset);
  const e = new Date(s); e.setMonth(e.getMonth() + 1);
  return { start: s, end: e, label: s.toLocaleDateString("fr-FR", { month: "long", year: "numeric" }) };
};
async function loadMonthData(offset = 0) {
  const { start, end } = monthRange(offset);
  const lastDay = new Date(end - 864e5);
  const [j, p, b, r] = await Promise.all([
    sb.from("jobs").select("*").gte("date", ymd(start)).lte("date", ymd(lastDay)),
    sb.from("job_photos").select("uploaded_by, created_at").gte("created_at", start.toISOString()).lt("created_at", end.toISOString()),
    sb.from("breaks").select("user_id, started_at").gte("started_at", start.toISOString()).lt("started_at", end.toISOString()),
    sb.from("reactions").select("user_id, target_type, target_id, created_at").gte("created_at", start.toISOString()).lt("created_at", end.toISOString())
  ]);
  return { jobs: j.data || [], photos: p.data || [], breaks: b.data || [], reactions: r.data || [] };
}
function badgesHTML(stats, personal) {
  const list = BADGES.filter((b) => personal || !b.personal);
  const got = list.filter((b) => b.val(stats) >= b.goal);
  return `<div class="badges">${list.map((b) => {
    const v = Math.min(b.val(stats), b.goal), on = v >= b.goal;
    return `<div class="badge ${on ? "on" : ""}">
      ${medal(b, v / b.goal)}<b>${esc(b.name)}</b><small>${esc(b.desc)}${on ? "" : ` <em>${v} sur ${b.goal}</em>`}</small></div>`;
  }).join("")}</div><p class="muted" style="margin:0;font-size:13px">${got.length} badge${got.length > 1 ? "s" : ""} sur ${list.length} ce mois-ci. Les compteurs repartent à zéro le 1er du mois.</p>`;
}

// ---------- Tableau de bord du mois ----------
let dashOffset = 0;
async function renderDashboard(view) {
  const { start, end, label } = monthRange(dashOffset);
  await loadProfiles();
  const lastDay = new Date(end - 864e5);
  const [M, mv, rq, st] = await Promise.all([
    loadMonthData(dashOffset),
    sb.from("movements").select("qty, job_id, created_at, items(name, price_ht, vat)").gte("created_at", start.toISOString()).lt("created_at", end.toISOString()),
    sb.from("requests").select("*").gte("created_at", new Date(start - 31 * 864e5).toISOString()),
    sb.from("settings").select("*")
  ]);
  const jobs = M.jobs, done = jobs.filter((j) => j.status === "done");
  const team = teamList();
  const cnt = (arr, key) => arr.reduce((m, x) => ((m[key(x)] = (m[key(x)] || 0) + 1), m), {});
  const pct = (n) => (done.length ? Math.round((n / done.length) * 100) : 0);
  const out = { resolu: done.filter((j) => j.outcome === "resolu").length, partiel: done.filter((j) => j.outcome === "partiel").length, a_revoir: done.filter((j) => j.outcome === "a_revoir").length };
  out.autre = done.length - out.resolu - out.partiel - out.a_revoir;
  const used = (mv.data || []).filter((m) => m.job_id && m.qty < 0);
  const usedValue = used.reduce((s, m) => s + (-m.qty) * (Number(m.items?.price_ht) || 0), 0);
  const usedBy = {};
  used.forEach((m) => { const n = m.items?.name || "Article supprimé"; usedBy[n] = usedBy[n] || { q: 0, v: 0 }; usedBy[n].q += -m.qty; usedBy[n].v += -m.qty * (Number(m.items?.price_ht) || 0); });
  const inMonth = (s) => s && s >= start.toISOString() && s < end.toISOString();
  const spent = (rq.data || []).filter((r) => (r.status === "ordered" || r.status === "received") && inMonth(r.ordered_at || r.received_at))
    .reduce((s, r) => s + (toTTC(r.price_ht, r.vat) ?? 0) * r.qty, 0);
  const budget = num(Object.fromEntries((st.data || []).map((x) => [x.key, x.value])).budget_month);
  const byTech = team.map((p) => ({ p, n: done.filter((j) => onJob(j, p.id)).length })).sort((a, b) => b.n - a.n);
  const byType = Object.entries(cnt(done, (j) => j.type)).sort((a, b) => b[1] - a[1]);
  const byClient = Object.entries(cnt(done, (j) => j.client)).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const days = []; for (let d = new Date(start); d < end; d.setDate(d.getDate() + 1)) days.push(ymd(d));
  const perDay = days.map((d) => done.filter((j) => j.date === d).length);
  const maxDay = Math.max(1, ...perDay);
  const isFuture = (d) => d > ymd(new Date());

  const hbar = (rows, fmt = (v) => v) => {
    const max = Math.max(1, ...rows.map((r) => r[1]));
    return `<div class="hbars">${rows.map(([l, v]) => `<div class="hb" title="${esc(l)} : ${fmt(v)}"><span class="hl">${esc(l)}</span>
      <span class="ht"><i style="width:${(v / max) * 100}%"></i></span><span class="hv">${fmt(v)}</span></div>`).join("") || `<p class="empty">Aucune donnée ce mois-ci.</p>`}</div>`;
  };

  view.innerHTML = `
    <div class="toolbar">
      <div class="group">
        <button class="btn" id="dm-prev" aria-label="Mois précédent">←</button>
        <span class="weeklabel" style="text-transform:capitalize">${label}</span>
        <button class="btn" id="dm-next" aria-label="Mois suivant" ${dashOffset >= 0 ? "disabled" : ""}>→</button>
      </div>
    </div>
    <section class="summary">
      <div class="tile"><b>${done.length}</b><span>interventions terminées${jobs.length > done.length ? ` · ${jobs.length - done.length} prévues` : ""}</span></div>
      <div class="tile"><b>${pct(out.resolu)} %</b><span>résolues du premier coup</span></div>
      <div class="tile ${out.a_revoir ? "alert" : ""}"><b>${out.a_revoir}</b><span>à revoir (retour client)</span></div>
      ${STOCK ? `<div class="tile"><b>${eur.format(usedValue)}</b><span>de matériel posé chez les clients (HT)</span></div>
      <div class="tile ${budget && spent > budget ? "alert" : ""}"><b>${eur.format(spent)}</b><span>d'achats${budget ? ` sur ${eur.format(budget)} de budget` : " (TTC)"}</span>
        ${budget ? `<div class="bar"><i style="width:${Math.min(100, Math.round((spent / budget) * 100))}%" class="${spent > budget ? "over" : ""}"></i></div>` : ""}</div>` : ""}
    </section>

    <div class="dash-grid">
      <div class="panel"><h3>Interventions terminées par technicien</h3>${hbar(byTech.map((x) => [x.p.full_name, x.n]))}</div>

      <div class="panel"><h3>Résultat des interventions</h3>
        ${done.length ? `<div class="stack" role="img" aria-label="Résolu ${out.resolu}, en partie ${out.partiel}, à revoir ${out.a_revoir}">
          ${[["resolu", out.resolu], ["partiel", out.partiel], ["a_revoir", out.a_revoir], ["autre", out.autre]].filter(([, v]) => v).map(([k, v]) => `<i class="s-${k}" style="flex:${v}" title="${OUTCOME[k] || "Sans résultat"} : ${v}"></i>`).join("")}</div>
        <ul class="stack-legend">
          <li><span class="sw s-resolu"></span>Résolu <b>${out.resolu}</b> <small>${pct(out.resolu)} %</small></li>
          <li><span class="sw s-partiel"></span>Résolu en partie <b>${out.partiel}</b> <small>${pct(out.partiel)} %</small></li>
          <li><span class="sw s-a_revoir"></span>À revoir <b>${out.a_revoir}</b> <small>${pct(out.a_revoir)} %</small></li>
        </ul>` : `<p class="empty">Aucune intervention terminée ce mois-ci.</p>`}
      </div>

      <div class="panel wide"><h3>Interventions terminées par jour</h3>
        <div class="cols" role="img" aria-label="Interventions terminées par jour">
          ${days.map((d, k) => `<div class="col ${isFuture(d) ? "future" : ""} ${[0, 6].includes(parseYmd(d).getDay()) ? "we" : ""}" title="${parseYmd(d).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })} : ${perDay[k]}">
            <i style="height:${(perDay[k] / maxDay) * 100}%"></i><small>${(k + 1) % 5 === 0 || k === 0 ? k + 1 : ""}</small></div>`).join("")}
        </div>
        <p class="muted" style="margin:8px 0 0;font-size:13px">Jour le plus chargé : ${Math.max(...perDay) ? `${Math.max(...perDay)} intervention(s)` : "—"}. Survole une colonne pour le détail.</p>
      </div>

      <div class="panel"><h3>Types d'intervention</h3>${hbar(byType)}</div>
      <div class="panel"><h3>Clients les plus suivis</h3>${hbar(byClient)}</div>
      <div class="panel wide"><h3>Durée habituelle par type</h3>${(() => {
        const g = {}; done.forEach((j) => { const m = durMin(j); if (okDur(m)) (g[j.type] = g[j.type] || []).push(m); });
        const rows = Object.entries(g).map(([t, a]) => [t, median(a), a.length]).sort((a, b) => b[1] - a[1]);
        return rows.length ? `<div class="hbars">${(() => { const max = Math.max(...rows.map((r) => r[1])); return rows.map(([t, m, n]) => `<div class="hb" title="${esc(t)} : ${fmtDur(m)} (sur ${n})"><span class="hl">${esc(t)}</span><span class="ht"><i style="width:${(m / max) * 100}%"></i></span><span class="hv">${fmtDur(m)}</span></div>`).join(""); })()}</div>
          <p class="muted" style="margin:8px 0 0;font-size:13px">Temps entre « Démarrer » et « Terminer », valeur du milieu sur le mois.</p>`
          : `<p class="empty">Pas encore d'interventions démarrées et terminées dans l'appli ce mois-ci.</p>`;
      })()}</div>

      ${!STOCK ? "" : `<div class="panel wide"><h3>Matériel le plus posé chez les clients</h3>
        <div class="tablewrap"><table><thead><tr><th>Article</th><th class="r">Quantité</th><th class="r">Valeur HT</th></tr></thead>
        <tbody>${Object.entries(usedBy).sort((a, b) => b[1].q - a[1].q).slice(0, 6).map(([n, x]) => `<tr><td>${esc(n)}</td><td class="num r">${x.q}</td><td class="num r">${eur.format(x.v)}</td></tr>`).join("")
          || `<tr><td colspan="3" class="empty">Aucun matériel sorti en intervention ce mois-ci.</td></tr>`}</tbody></table></div>
      </div>`}

      <div class="panel wide"><h3>Badges du mois</h3>
        <div class="team-badges">${team.map((p) => {
          const s = badgeStats(p.id, M);
          const got = BADGES.filter((b) => !b.personal && b.val(s) >= b.goal);
          return `<div class="tb"><b>${esc(p.full_name)}</b><span class="tb-icons">${got.map((b) => `<span title="${esc(b.name)} : ${esc(b.desc)}">${medal(b)}</span>`).join("") || `<small class="muted">pas encore de badge</small>`}</span></div>`;
        }).join("")}</div>
      </div>
    </div>`;
  $("#dm-prev").onclick = () => { dashOffset--; go(); };
  $("#dm-next").onclick = () => { if (dashOffset < 0) { dashOffset++; go(); } };
}

// =====================================================================
//  Modale
// =====================================================================
function openModal(html) {
  clearTimeout(closeTimer); $("#backdrop").classList.remove("closing");
  $("#modal").style.cssText = ""; $("#backdrop").style.cssText = ""; modalDirty = false;
  $("#modal").innerHTML = html;
  $("#modal").scrollTop = 0;
  $("#backdrop").classList.add("open"); document.documentElement.classList.add("modal-open");
  const f = $("#modal").querySelector("input, select, textarea, button"); if (f) f.focus({ preventScroll: true });
}
let closeTimer = null;
function closeModal() {
  const bd = $("#backdrop");
  if (!bd.classList.contains("open")) return;
  document.documentElement.classList.remove("modal-open");
  bd.classList.remove("open"); bd.classList.add("closing");   // la fenêtre redescend, puis on la vide
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => { bd.classList.remove("closing"); bd.style.cssText = ""; $("#modal").style.cssText = ""; $("#modal").innerHTML = ""; }, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 240);
}
$("#backdrop").addEventListener("click", (e) => { if (e.target.id === "backdrop") closeModal(); });

// Téléphone : glisser le panneau vers le bas pour le fermer
let modalDirty = false;   // formulaire commencé : on ne le ferme pas d'un glissement, pour ne rien perdre
$("#modal").addEventListener("input", (e) => { if (e.target.id !== "qs") modalDirty = true; });
$("#modal").addEventListener("click", (e) => { if (e.target.closest("[data-oc],[data-chip],[data-mate],[data-crew]")) modalDirty = true; });
(() => {
  const box = $("#modal"); let st = null;
  box.addEventListener("touchstart", (e) => {
    st = null;
    if (e.touches.length > 1 || innerWidth > 600 || e.target.closest("canvas, select, input, textarea")) return;
    for (let n = e.target; n && n !== box; n = n.parentElement) if (n.scrollTop > 0) return;
    if (box.scrollTop > 0) return;
    st = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: e.timeStamp, d: 0, v: 0, on: false };
  }, { passive: true });
  box.addEventListener("touchmove", (e) => {
    if (!st) return;
    const x = e.touches[0].clientX - st.x, y = e.touches[0].clientY - st.y;
    if (!st.on) {
      if (Math.abs(x) > 10 && Math.abs(x) > y || y < -4) { st = null; return; }
      if (y < 8) return;
      st.on = true; box.style.transition = "none";
    }
    if (e.cancelable) e.preventDefault();
    const d = Math.max(0, modalDirty ? y * 0.25 : y), dt = Math.max(1, e.timeStamp - st.t);
    st.v = (d - st.d) / dt; st.d = d; st.t = e.timeStamp;
    box.style.transform = `translateY(${d}px)`;
    $("#backdrop").style.backgroundColor = `rgba(3,20,38,${(0.5 * Math.max(0, 1 - d / box.offsetHeight)).toFixed(3)})`;
  }, { passive: false });
  const end = () => {
    if (!st?.on) { st = null; return; }
    const { d, v } = st; st = null;
    if (!modalDirty && (d > Math.min(120, box.offsetHeight * 0.3) || (v > 0.5 && d > 30))) return closeModal();   // il redescend depuis là où il est
    if (modalDirty && d > 24) toast("Formulaire en cours : utilise Annuler pour le fermer");
    box.style.transition = "transform .3s cubic-bezier(.32,.72,0,1)"; box.style.transform = "none"; $("#backdrop").style.backgroundColor = "";
  };
  box.addEventListener("touchend", end); box.addEventListener("touchcancel", end);
})();
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });

// ---------- Recherche rapide : clients, interventions, téléphones ----------
let jobsIdx = null, jobsIdxAt = 0;
async function jobsIndex() {
  if (jobsIdx && Date.now() - jobsIdxAt < 60000) return jobsIdx;
  const { data } = await sb.from("jobs").select("*").order("date", { ascending: false }).limit(600);
  const flat = (x) => norm(x).replace(/[^a-z0-9]/g, "");
  jobsIdx = (data || []).map((j) => ({ ...j, _k: flat([j.client, j.type, j.poste, j.report, j.note, j.city, j.address, j.extra_material, crewNames(j)].join(" ")) }));
  jobsIdxAt = Date.now();
  return jobsIdx;
}
function openSearch() {
  if (!me || me.role === "pending") return;
  openModal(`
    <div class="qs-box"><input id="qs" type="search" autocomplete="off" aria-label="Rechercher" placeholder="Client, ville, téléphone, panne, caisse…"></div>
    <div id="qs-res" class="qs-res"><p class="muted qs-hint">Tape au moins 2 lettres. Exemples : « dps », « imprimante », « 06 12 », « caisse 2 ».</p></div>`);
  const input = $("#qs"); setTimeout(() => input.focus({ preventScroll: true }), 30);
  let t, seq = 0;
  input.oninput = () => { clearTimeout(t); t = setTimeout(() => runSearch(input.value, ++seq), 180); };
  input.onkeydown = (e) => { if (e.key === "Enter") { const first = $("#qs-res [data-qs]"); if (first) first.click(); } };
  async function runSearch(q, mySeq) {
    const box = $("#qs-res"); if (!box) return;
    const words = norm(q).split(/\s+/).filter(Boolean);
    if (q.trim().length < 2) { box.innerHTML = `<p class="muted qs-hint">Tape au moins 2 lettres.</p>`; return; }
    const digits = q.replace(/\D/g, "");
    // Clients (fichier en mémoire) : recherche par mots, accents ignorés
    const clients = await loadClients().catch(() => []);
    const cHits = clients.filter((c) => words.every((w) => c._k.includes(w)) || (digits.length >= 4 && (c.phone || "").replace(/\D/g, "").includes(digits))).slice(0, 6);
    // Interventions : les 600 dernières, filtrées ici (accents, tirets et espaces ignorés : « wifi » trouve « Wi-Fi »)
    const jobs = await jobsIndex();
    if (mySeq !== seq || !$("#qs-res")) return;
    const flat = (x) => norm(x).replace(/[^a-z0-9]/g, "");
    const fw = words.map(flat).filter(Boolean);
    const matches = (j) => fw.every((w) => j._k.includes(w)) || (digits.length >= 4 && (j.phone || "").replace(/\D/g, "").includes(digits));
    const jHits = jobs.filter((j) => (isAdmin() || onJob(j, me.id)) && matches(j)).slice(0, 12);
    const guides = await loadGuides().catch(() => []);
    const gHits = guides.filter((g) => fw.every((w) => g._k.replace(/ /g, "").includes(w))).slice(0, 5);
    box.innerHTML = (!cHits.length && !jHits.length && !gHits.length) ? `<p class="muted qs-hint">Rien trouvé pour « ${esc(q)} ».</p>` : `
      ${cHits.length ? `<h3>Clients</h3><ul class="qs-list">${cHits.map((c) => `<li><button data-qs="c" data-id="${c.id}">
        <b>${esc(c.name)}</b>${c.chain ? ` <span class="pill chain">${esc(c.chain)}</span>` : ""}<span class="sub">${esc(clientAddr(c) || "Sans adresse")}${c.phone ? " · " + esc(firstPhone(c.phone)) : ""}</span></button></li>`).join("")}</ul>` : ""}
      ${gHits.length ? `<h3>Fiches pratiques</h3><ul class="qs-list">${gHits.map((g) => `<li><button data-qs="g" data-id="${g.id}"><b>${esc(g.title)}</b><span class="sub">${esc(g.category)}</span></button></li>`).join("")}</ul>` : ""}
      ${jHits.length ? `<h3>Interventions</h3><ul class="qs-list">${jHits.map((j) => `<li><button data-qs="j" data-id="${j.id}">
        <b>${esc(j.client)}</b> <span class="pill ${j.status === "done" && j.outcome ? OUTCOME_CLASS[j.outcome] : j.status}">${j.status === "done" && j.outcome ? OUTCOME[j.outcome] : STATUS[j.status]}</span>
        <span class="sub">${fmtLong(parseYmd(j.date))} · ${esc(typeLabel(j))} · ${esc(crewNames(j))}</span>
        ${j.report && norm(j.report).includes(words[0]) ? `<span class="qs-snip">${esc(reportLines(j.report).join(". ").slice(0, 110))}${j.report.length > 110 ? "…" : ""}</span>` : ""}</button></li>`).join("")}</ul>` : ""}`;
    box.querySelectorAll("[data-qs]").forEach((b) => (b.onclick = () => (b.dataset.qs === "c" ? openClient(+b.dataset.id) : b.dataset.qs === "g" ? openGuide(+b.dataset.id) : openJob(+b.dataset.id))));
  }
}
$("#search-btn")?.addEventListener("click", openSearch);
document.addEventListener("keydown", (e) => {
  const typing = /input|textarea|select/i.test(document.activeElement?.tagName || "");
  if ((e.key === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !typing)) { e.preventDefault(); openSearch(); }
});

// =====================================================================
//  Animation d'ouverture : « InfoConcept » → logo → « Bienvenue, Prénom »
// =====================================================================
function playIntro(firstName) {
  let seen = false;
  try { seen = sessionStorage.getItem("ic-intro") === "1"; sessionStorage.setItem("ic-intro", "1"); } catch (e) {}
  if (seen) return Promise.resolve();
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const letters = (word, cls, start) => [...word].map((ch, k) =>
    `<span class="il ${cls}" style="animation-delay:${start + k * 55}ms">${ch}</span>`).join("");
  const el = document.createElement("div");
  el.className = "intro" + (reduce ? " reduce" : "");
  el.setAttribute("role", "status");
  el.setAttribute("aria-label", `Bienvenue ${firstName}`);
  el.innerHTML = `
    <div class="intro-glow"></div>
    <div class="intro-word" aria-hidden="true">${letters("Info", "w", 150)}${letters("Concept", "g", 150 + 4 * 55)}</div>
    <img class="intro-logo" src="icons/logo-dark.png" alt="" aria-hidden="true">
    <div class="intro-hello" aria-hidden="true"><span class="intro-line"></span><span>Bienvenue, <b>${esc(firstName)}</b></span></div>
    <span class="intro-skip">Toucher pour passer</span>`;
  document.body.appendChild(el);
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return; done = true;
      el.classList.add("out");
      setTimeout(() => { el.remove(); resolve(); }, reduce ? 150 : 650);
    };
    el.addEventListener("click", finish);
    setTimeout(finish, reduce ? 900 : 3000);
  });
}

// =====================================================================
//  Connexion et démarrage
// =====================================================================
async function loadProfiles() {
  const { data, error } = await sb.from("profiles").select("*").order("full_name");
  if (error) throw error;
  // Prénoms toujours avec une majuscule (« huseyin » -> « Huseyin »), même si le compte a été créé en minuscules
  profiles = data.map((p) => ({ ...p, full_name: capName(p.full_name) }));
}
function capName(n) {
  return String(n || "").trim().split(/(\s+|-)/).map((w) => w ? w.charAt(0).toLocaleUpperCase("fr-FR") + w.slice(1) : w).join("");
}

// ---------- Écrans de connexion ----------
function showAuth(mode = "login") {
  $("#app").hidden = true; $("#login").hidden = false;
  document.querySelectorAll(".auth").forEach((f) => (f.hidden = f.dataset.mode !== mode));
  document.querySelectorAll(".auth .error, .auth .info").forEach((p) => (p.textContent = ""));
  document.querySelectorAll(".auth button[type=submit]").forEach((b) => (b.disabled = false));
  const first = document.querySelector(`.auth[data-mode="${mode}"] input`); if (first) first.focus();
}
function showLogin() { me = null; showAuth("login"); }
document.querySelectorAll("[data-goto]").forEach((b) => (b.onclick = () => showAuth(b.dataset.goto)));

const AUTH_ERR = {
  "Invalid login credentials": "E-mail ou mot de passe incorrect.",
  "Email not confirmed": "Ton e-mail n'est pas encore confirmé : clique sur le lien reçu par e-mail.",
  "User already registered": "Un compte existe déjà avec cet e-mail. Connecte-toi, ou utilise « Mot de passe oublié ».",
  "Database error saving new user": "Cette adresse n'est pas autorisée. Demande à un admin de l'ajouter dans Équipe, puis réessaie avec exactement la même adresse.",
  "Signups not allowed for this instance": "Les inscriptions sont fermées pour le moment. Demande à un admin de te créer un compte."
};
const authMsg = (e) => AUTH_ERR[e.message] || (/rate limit/i.test(e.message) ? "Trop de tentatives d'envoi d'e-mail. Réessaie dans une heure ou demande à un admin." : e.message);

async function startApp(user) {
  try {
    await loadProfiles();
  } catch (e) { fail(e, "Impossible de charger les profils"); return showLogin(); }
  me = profiles.find((p) => p.id === user.id);
  if (me) me.email = (user.email || "").toLowerCase();
  if (!me) { await sb.auth.signOut(); showLogin(); $("#login-error").textContent = "Ton compte n'a pas de profil. Demande à l'admin."; return; }
  if (me.role === "pending") {
    showAuth("pending");
    $("#pending-text").textContent = `Bonjour ${me.full_name.split(" ")[0]}, ton compte a bien été créé. Un admin d'InfoConcept doit maintenant le valider. Tu pourras ensuite accéder à l'appli.`;
    return;
  }
  drawMe();
  playIntro(me.full_name.split(" ")[0]);
  $("#login").hidden = true; $("#app").hidden = false;
  subscribeRealtime();
  try { await loadMyBreak(); } catch (e) {}
  loadUnread().catch(() => {});
  await loadAvatars().catch(() => {});
  primeMyJobs().catch(() => {});
  setupPush();
  go().then(checkPendingOpen);
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#login-error").textContent = "";
  $("#login-btn").disabled = true;
  const { error } = await sb.auth.signInWithPassword({ email: $("#email").value.trim(), password: $("#password").value });
  if (error) { $("#login-btn").disabled = false; $("#login-error").textContent = authMsg(error); }
});

$("#signup-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("#su-name").value.trim(), email = $("#su-email").value.trim(), pass = $("#su-pass").value;
  $("#su-error").textContent = ""; $("#su-info").textContent = "";
  if (pass.length < 8) return ($("#su-error").textContent = "Le mot de passe doit faire au moins 8 caractères.");
  if (pass !== $("#su-pass2").value) return ($("#su-error").textContent = "Les deux mots de passe ne sont pas identiques.");
  $("#su-btn").disabled = true;
  const { data, error } = await sb.auth.signUp({
    email: email.toLowerCase(), password: pass,
    options: { data: { full_name: name }, emailRedirectTo: location.origin + location.pathname }
  });
  if (error) { $("#su-btn").disabled = false; $("#su-error").textContent = authMsg(error); return; }
  if (!data.session) {
    // Confirmation par e-mail activée dans Supabase
    $("#su-info").textContent = "Compte créé. Ouvre l'e-mail que tu viens de recevoir et clique sur le lien pour le confirmer.";
  }
  // Sinon, onAuthStateChange prend le relais et affiche l'écran « en attente »
});

$("#reset-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#rs-error").textContent = ""; $("#rs-btn").disabled = true;
  const { error } = await sb.auth.resetPasswordForEmail($("#rs-email").value.trim(), { redirectTo: location.origin + location.pathname });
  $("#rs-btn").disabled = false;
  if (error) return ($("#rs-error").textContent = authMsg(error));
  $("#rs-info").textContent = "Si un compte existe avec cet e-mail, un lien vient d'être envoyé. Pense à regarder dans les spams.";
});

$("#newpass-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const pass = $("#np-pass").value;
  if (pass.length < 8) return ($("#np-error").textContent = "Le mot de passe doit faire au moins 8 caractères.");
  $("#np-btn").disabled = true;
  const { data, error } = await sb.auth.updateUser({ password: pass });
  if (error) { $("#np-btn").disabled = false; $("#np-error").textContent = authMsg(error); return; }
  recovering = false;
  history.replaceState(null, "", location.pathname);
  toast("Mot de passe modifié");
  startApp(data.user);
});

$("#pending-refresh").onclick = async () => {
  const { data } = await sb.auth.getUser();
  if (data?.user) startApp(data.user); else showLogin();
};
$("#pending-logout").onclick = () => sb.auth.signOut();
$("#logout").onclick = logout;
$("#me-name").onclick = openMe;
$("#break-btn").onclick = openBreakStart;
window.addEventListener("hashchange", () => { if (me && me.role !== "pending") { if (!/^#job=/.test(location.hash)) closeModal(); go(); } });
// Notification touchée alors que l'appli était déjà ouverte : le service worker nous dit où aller
async function checkPendingOpen() {
  if (!me || me.role === "pending" || !("caches" in window)) return;
  try {
    const c = await caches.open("ic-open");
    const key = new URL("pending-open", location.href.split("#")[0]).href;
    const r = await c.match(key);
    if (!r) return;
    await c.delete(key);
    const { hash, t } = await r.json();
    if (!hash || Date.now() - t > 10 * 60 * 1000) return;
    if (location.hash === hash) go(); else location.hash = hash;
  } catch (e) {}
}
navigator.serviceWorker?.addEventListener("message", (e) => { if (e.data?.type === "open") checkPendingOpen(); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkPendingOpen(); });
window.addEventListener("focus", checkPendingOpen);
window.addEventListener("pageshow", checkPendingOpen);

// Lien « mot de passe oublié » reçu par e-mail : on demande le nouveau mot de passe avant d'ouvrir l'appli
let recovering = /type=recovery/.test(location.hash);
let started = false;
sb.auth.onAuthStateChange((event, session) => {
  if (event === "PASSWORD_RECOVERY") recovering = true;
  if (session?.user && recovering) { started = true; showAuth("newpass"); return; }
  if (session?.user && !started) { started = true; startApp(session.user); }
  if (!session) { started = false; showLogin(); }
});

// Temps réel : quand quelqu'un modifie le planning ou le stock, la page se rafraîchit
let channel = null;
// ---------- Notifications push (appli fermée) ----------
let pushActive = false;   // ce téléphone reçoit les notifications de Supabase : pas de doublon depuis l'appli
const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window && !!CFG.VAPID_PUBLIC_KEY;
function keyBytes(b64) {
  const s = atob(b64.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
async function setupPush() {
  if (!pushSupported() || Notification.permission !== "granted" || !me) return false;
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(CFG.VAPID_PUBLIC_KEY) });
    const j = sub.toJSON();
    const { error } = await sb.rpc("save_push_subscription", { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth });
    pushActive = !error;
  } catch (e) { pushActive = false; }
  return pushActive;
}
async function askNotifications() {
  try { if ("Notification" in window && Notification.permission === "default") await Notification.requestPermission(); } catch (e) {}
  await setupPush();
}
async function logout() {
  try {
    const reg = pushSupported() ? await navigator.serviceWorker.getRegistration() : null;   // pas « ready » : il attend sans fin si rien n'est installé
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) { await sb.rpc("remove_push_subscription", { p_endpoint: sub.endpoint }); await sub.unsubscribe(); }
  } catch (e) {}
  pushActive = false;
  sb.auth.signOut();
}

// ---------- Notifications pour chaque technicien : ses interventions ----------
const myJobs = new Map();      // id -> "date|heure" des interventions où je suis prévu (à partir d'aujourd'hui)
let localJobEdit = 0;          // modification faite depuis cet appareil : pas de notification à soi-même
async function primeMyJobs() {
  const { data } = await sb.from("jobs").select("*").gte("date", ymd(new Date()));
  myJobs.clear();
  (data || []).filter((j) => onJob(j, me.id)).forEach((j) => myJobs.set(j.id, `${j.date}|${j.time}`));
}
async function notifyMe(icon, cls, title, text, jobId = null, tag = "") {
  showNotifCard({ icon, cls }, title, text, { created_at: new Date().toISOString(), job_id: jobId });
  try {
    if (!pushActive && "Notification" in window && Notification.permission === "granted" && document.visibilityState !== "visible") {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg) reg.showNotification(title, { body: text, icon: "icons/icon-192.png", badge: "icons/icon-192.png", tag: tag || "ic-" + Date.now() });
      else new Notification(title, { body: text, icon: "icons/icon-192.png" });
    }
  } catch (e) {}
}
function onJobChange(payload) {
  if (!me) return;
  const quiet = Date.now() - localJobEdit < 4000;
  const n = payload.new, o = payload.old;
  if (payload.eventType === "DELETE") {
    if (o?.id && myJobs.has(o.id)) { myJobs.delete(o.id); if (!quiet) notifyMe("✕", "stockout", "Intervention annulée", "Une de tes interventions a été supprimée du planning.", null, "job-" + o.id); }
    return;
  }
  if (!n?.id) return;
  const when = `${fmtLong(parseYmd(n.date))} à ${hhmm(n.time)}`;
  if (!onJob(n, me.id)) {
    if (myJobs.has(n.id)) { myJobs.delete(n.id); if (!quiet) notifyMe("✕", "stockout", "Intervention retirée", `${n.client} · ${when} a été confiée à quelqu'un d'autre.`, null, "job-" + n.id); }
    return;
  }
  if (n.date < ymd(new Date())) return;
  const sig = `${n.date}|${n.time}`, had = myJobs.get(n.id);
  myJobs.set(n.id, sig);
  if (quiet || n.status !== "todo") return;
  const with_ = (n.mates || []).length || n.tech_id !== me.id ? ` · avec ${crewOf(n).filter((id) => id !== me.id).map((id) => firstName(id)).join(", ")}` : "";
  if (had === undefined) notifyMe("📅", "start", "Nouvelle intervention pour toi", `${n.client} · ${when}${with_}`, n.id, "job-" + n.id);
  else if (had !== sig) notifyMe("🕑", "break", "Intervention déplacée", `${n.client} · maintenant ${when}`, n.id, "job-" + n.id);
}

function subscribeRealtime() {
  if (channel) return;
  const refresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      const counting = current === "stock" && stockTab === "pointage"; // ne pas effacer un pointage en cours de saisie
      if (dragging) return refresh();   // on attend que le bloc soit posé
      if (!$("#backdrop").classList.contains("open") && !counting) go();
    }, 400);
  };
  channel = sb.channel("infoconcept")
    .on("postgres_changes", { event: "*", schema: "public", table: "jobs" }, (p) => { onJobChange(p); refresh(); })
    .on("postgres_changes", { event: "*", schema: "public", table: "to_plan" }, () => { if (!dragging && (current === "planning" || current === "accueil")) drawToPlan().catch(() => {}); })
    .on("postgres_changes", { event: "*", schema: "public", table: "items" }, refresh)
    .on("postgres_changes", { event: "*", schema: "public", table: "requests" }, refresh)
    .on("postgres_changes", { event: "*", schema: "public", table: "job_items" }, refresh)
    .on("postgres_changes", { event: "*", schema: "public", table: "breaks" }, refresh)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "reactions" }, onReaction)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "activity" }, onActivity)
    .subscribe();
}

// Appli installable : service worker
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
}
