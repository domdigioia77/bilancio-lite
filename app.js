/* ============================================================
   Bilancio Lite — saldo e movimenti di Bilancio Famiglia dal telefono
   - a ogni apertura: accesso Google + PIN dell'app del PC
   - i dati arrivano da Google Drive (BF_lite.bfm, cifrato con il PIN),
     vengono decifrati e tenuti SOLO in memoria: sul telefono non si salva nulla
   - le entrate e le uscite aggiunte tornano al PC come file cifrati
     (BF_dal_telefono_*.bfm) nella stessa cartella di Drive; finché il PC
     non le applica, qui vengono già sommate al saldo ("in attesa del PC")
   Stessa base di EFM Lite (accesso, Drive, cifratura Argon2id + XSalsa20-Poly1305).
   ============================================================ */
"use strict";

const VERSIONE = "1.0";
const CLIENT_ID = "214816832496-4aljuon9t9dpb7usqstupk0gs27utf2k.apps.googleusercontent.com";   // progetto Google condiviso con EFM Lite
const SCOPE = "https://www.googleapis.com/auth/drive";
const DRIVE = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const LITE_FILE = "BF_lite.bfm";
const TEL_PREF = "BF_dal_telefono_";
const MAGIC = "BFLITE01";
const BLOCCO_MINUTI = 5;          // in background per più di 5 minuti: si richiudono i dati

/* ---------- utilità ---------- */
const $ = (id) => document.getElementById(id);
const app = () => $("app");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const enc = new TextEncoder(), dec = new TextDecoder();
const pad = (n) => String(n).padStart(2, "0");
const isoData = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const isoOggi = () => isoData(new Date());
const dataDa = (iso) => { const [y, m, d] = String(iso).split("-").map(Number); return new Date(y, m - 1, d); };
const dataIt = (iso) => iso ? String(iso).slice(0, 10).split("-").reverse().join("/") : "";
const MESI = ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"];
const MESI_L = ["Gennaio", "Febbraio", "Marzo", "Aprile", "Maggio", "Giugno", "Luglio", "Agosto", "Settembre", "Ottobre", "Novembre", "Dicembre"];
const fineMese = (iso) => { const d = dataDa(iso); return isoData(new Date(d.getFullYear(), d.getMonth() + 1, 0)); };
const piuGiorni = (iso, n) => { const d = dataDa(iso); d.setDate(d.getDate() + n); return isoData(d); };
const ggTra = (a, b) => Math.round((dataDa(b) - dataDa(a)) / 86400000);

const _eur = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR", useGrouping: "always" });
const _eur0 = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR", maximumFractionDigits: 0, useGrouping: "always" });
const euro = (c, intero = false) => (intero ? _eur0 : _eur).format((c || 0) / 100);
const euroSegno = (c) => (c > 0 ? "+" : c < 0 ? "−" : "") + euro(Math.abs(c));

/** "1.234,56" / "12.50" / "1.200" -> centesimi (come sul PC) */
function centesimi(v) {
  v = String(v).replace(/[€\s]/g, "");
  if (v.includes(",")) v = v.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(v)) v = v.replace(/\./g, "");
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

const ICO = {
  piu: '<path d="M12 5v14M5 12h14"/>', meno: '<path d="M5 12h14"/>',
  aggiorna: '<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/>',
  lucchetto: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  sblocca: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>',
  canc: '<path d="M9 5h11v14H9l-6-7Z"/><path d="m12 9 5 6M17 9l-5 6"/>', fatto: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  orologio: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', chiudi: '<path d="M6 6l12 12M18 6 6 18"/>',
  telefono: '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18.5h2"/>',
};
const ico = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICO[n] || ""}</svg>`;
const icona = `<img class="logo" src="icone/icona-192.png" alt="">`;

let toastT;
function toast(msg, err = false) {
  clearTimeout(toastT);
  $("toast").innerHTML = `<div class="${err ? "err" : ""}">${esc(msg)}</div>`;
  toastT = setTimeout(() => ($("toast").innerHTML = ""), err ? 6000 : 3500);
}

/* ---------- stato (solo in memoria) ---------- */
let S = null;
function azzera(tieniAccesso = false) {
  if (S?.chiave) try { sodium.memzero(S.chiave); } catch (e) { /* già azzerata */ }
  const prima = S;
  S = { token: null, scade: 0, lite: null, bin: null, sale: null, chiave: null, D: null, pend: {}, periodo: "mese", errori: 0, attesa: 0, vista: null, nascosta: 0 };
  if (tieniAccesso && prima) Object.assign(S, { token: prima.token, scade: prima.scade, lite: prima.lite, bin: prima.binFile || prima.bin, sale: prima.sale, errori: prima.errori, attesa: prima.attesa, periodo: prima.periodo });
}
azzera();
if ("serviceWorker" in navigator) window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));

/* ---------- accesso Google ---------- */
let tokenClient = null;
class ErroreAccesso extends Error {}

function attendiGoogle() {
  return new Promise((ok, ko) => {
    let n = 0;
    const t = setInterval(() => {
      if (window.google?.accounts?.oauth2) { clearInterval(t); ok(); }
      else if (++n > 100) { clearInterval(t); ko(new Error("Non riesco a contattare Google: controlla la connessione a internet.")); }
    }, 100);
  });
}

async function chiediToken() {
  await attendiGoogle();
  return new Promise((ok, ko) => {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID, scope: SCOPE, prompt: "",
      callback: (r) => {
        if (r.error) return ko(new Error(r.error === "access_denied" ? "Accesso a Google Drive non consentito." : "Accesso Google non riuscito (" + r.error + ")."));
        if (!google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) return ko(new Error("Serve il permesso di vedere i file di Google Drive: riprova e lascia la casella spuntata."));
        S.token = r.access_token;
        S.scade = Date.now() + (Number(r.expires_in) || 3600) * 1000 - 60000;
        ok();
      },
      error_callback: (e) => ko(new Error(e?.type === "popup_closed" ? "Accesso annullato." : e?.type === "popup_failed_to_open" ? "Il browser ha bloccato la finestra di Google: consenti i popup e riprova." : "Accesso Google non riuscito.")),
    });
    tokenClient.requestAccessToken();
  });
}

async function gd(url, opt = {}) {
  if (!S.token || Date.now() > S.scade) throw new ErroreAccesso("Accesso a Google scaduto.");
  let r;
  try { r = await fetch(url, { ...opt, headers: { ...(opt.headers || {}), Authorization: "Bearer " + S.token } }); }
  catch (e) { throw new Error("Connessione a Google Drive non riuscita: controlla internet."); }
  if (r.status === 401) { S.token = null; throw new ErroreAccesso("Accesso a Google scaduto."); }
  if (!r.ok) {
    let m = ""; try { m = (await r.json()).error?.message || ""; } catch (e) { /* risposta non JSON */ }
    const e = new Error(`Google Drive ha risposto con un errore (${r.status})${m ? ": " + m : ""}`);
    e.stato = r.status;
    throw e;
  }
  return r;
}
const q = (s) => encodeURIComponent(s);
const elenca = async (query, campi = "files(id,name,parents,modifiedTime,size)") =>
  (await (await gd(`${DRIVE}/files?q=${q(query)}&fields=${q(campi)}&orderBy=modifiedTime desc&pageSize=100&spaces=drive`)).json()).files || [];
const scarica = async (id) => new Uint8Array(await (await gd(`${DRIVE}/files/${id}?alt=media`)).arrayBuffer());

async function ancoraSuDrive(id) {
  try { const f = await (await gd(`${DRIVE}/files/${id}?fields=id,trashed`)).json(); return f.trashed ? null : f; }
  catch (e) { if (e.stato === 404) return null; throw e; }
}
/** Toglie da Drive un file inviato dal telefono. false = il PC l'aveva già preso. */
async function eliminaDaDrive(id) {
  if (!(await ancoraSuDrive(id))) return false;
  try { await gd(`${DRIVE}/files/${id}`, { method: "DELETE" }); } catch (e) { if (e.stato !== 404) throw e; return false; }
  return true;
}
async function carica(nome, cartella, bytes) {
  const b = "bf" + Array.from(sodium.randombytes_buf(12), (x) => x.toString(16).padStart(2, "0")).join("");
  const meta = { name: nome, parents: [cartella], mimeType: "application/octet-stream" };
  const corpo = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: application/octet-stream\r\n\r\n`, bytes, `\r\n--${b}--`]);
  return (await gd(`${UPLOAD}/files?uploadType=multipart&fields=id,name`, { method: "POST", headers: { "Content-Type": "multipart/related; boundary=" + b }, body: corpo })).json();
}

/* ---------- cifratura (come il PC: Argon2id + XSalsa20-Poly1305) ---------- */
function apriFile(bin, chiave) {
  if (dec.decode(bin.slice(0, 8)) !== MAGIC) return null;
  const sb = sodium.crypto_pwhash_SALTBYTES, nb = sodium.crypto_secretbox_NONCEBYTES;
  try { return dec.decode(sodium.crypto_secretbox_open_easy(bin.slice(8 + sb + nb), bin.slice(8 + sb, 8 + sb + nb), chiave)); }
  catch (e) { return null; }
}
function chiudiFile(testo) {
  const nonce = sodium.randombytes_buf(sodium.crypto_secretbox_NONCEBYTES);
  const box = sodium.crypto_secretbox_easy(enc.encode(testo), nonce, S.chiave);
  const out = new Uint8Array(8 + S.sale.length + nonce.length + box.length);
  out.set(enc.encode(MAGIC), 0); out.set(S.sale, 8); out.set(nonce, 8 + S.sale.length); out.set(box, 8 + S.sale.length + nonce.length);
  return out;
}
const stessoSale = (bin) => S.sale && bin.length > 24 && sodium.memcmp(bin.slice(8, 8 + S.sale.length), S.sale);

/* ---------- schermate di accesso ---------- */
function schermataAccesso(errore = "") {
  S.vista = "accesso";
  app().innerHTML = `<section class="accesso">
    ${icona}
    <h1>Bilancio <em>Lite</em></h1>
    <p>Saldo e movimenti di Bilancio Famiglia. Ogni volta: accesso Google e PIN dell'app del PC. Sul telefono non restano dati.</p>
    ${errore ? `<div class="err" role="alert">${esc(errore)}</div>` : ""}
    <button class="btn pri lg" id="bAccedi">${ico("sblocca")} Accedi con Google</button>
    <span class="ver">Bilancio Lite ${VERSIONE}</span>
  </section>`;
  $("bAccedi").onclick = accedi;
}

function attesa(testo) {
  app().innerHTML = `<section class="accesso">${icona}<h1>Bilancio <em>Lite</em></h1><div class="attesa"><span class="giro"></span>${esc(testo)}</div></section>`;
}

async function accedi() {
  try {
    if (!window.sodium) throw new Error("Componente di cifratura non caricato: ricarica la pagina.");
    await sodium.ready;
    await chiediToken();
    await scaricaLite();
    schermataPin();
  } catch (e) {
    schermataAccesso(e.message);
  }
}

async function scaricaLite() {
  attesa("Cerco i dati su Google Drive…");
  const f = await elenca(`name = '${LITE_FILE}' and trashed = false`);
  if (!f.length) throw new Error(`Su Google Drive non trovo ${LITE_FILE}. Sul PC: Impostazioni › Telefono, attiva lo scambio e aspetta che Drive sincronizzi.`);
  S.lite = f[0];
  if (!S.lite.parents?.length) throw new Error("Non riesco a capire in quale cartella di Drive si trova " + LITE_FILE + ".");
  attesa("Scarico i dati…");
  S.bin = await scarica(S.lite.id);
  if (dec.decode(S.bin.slice(0, 8)) !== MAGIC) throw new Error(LITE_FILE + " non è un file di Bilancio Lite (o è incompleto).");
  S.sale = S.bin.slice(8, 8 + sodium.crypto_pwhash_SALTBYTES);
}

function schermataPin(err = "") {
  S.vista = "pin";
  let pin = "";
  app().innerHTML = `<section class="accesso">
    ${icona}
    <h1>PIN</h1>
    <p>Inserisci il PIN dell'app Bilancio Famiglia del PC</p>
    <div class="pallini" id="pall" aria-label="cifre inserite"></div>
    <div class="err" id="pinErr" role="alert" ${err ? "" : "hidden"}>${esc(err)}</div>
    <div class="tastiera" id="tast">
      ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button data-n="${n}">${n}</button>`).join("")}
      <button class="az" data-a="canc" aria-label="Cancella">${ico("canc")}</button><button data-n="0">0</button>
      <button class="ok" data-a="ok" aria-label="Conferma">${ico("fatto")}</button>
    </div>
    <span class="ver">Bilancio Lite ${VERSIONE}</span>
  </section>`;
  const mostraErr = (m) => { $("pinErr").hidden = false; $("pinErr").className = "err"; $("pinErr").textContent = m; };
  const disegna = () => {
    $("pall").innerHTML = Array.from({ length: Math.max(4, pin.length) }, (_, i) => `<i class="${i < pin.length ? "on" : ""}"></i>`).join("");
    $("tast").querySelector("[data-a=ok]").disabled = pin.length < 4;
  };
  const conferma = async () => {
    if (pin.length < 4) return;
    const attendi = Math.ceil((S.attesa - Date.now()) / 1000);
    if (attendi > 0) { mostraErr(`Troppi tentativi: riprova tra ${attendi} secondi.`); return; }
    $("tast").querySelectorAll("button").forEach((b) => (b.disabled = true));
    $("pinErr").hidden = false; $("pinErr").className = "attesa"; $("pinErr").innerHTML = `<span class="giro"></span>Apro i dati…`;
    await new Promise((r) => setTimeout(r, 30));   // lascia disegnare la rotellina: il calcolo della chiave dura un attimo
    const k = sodium.crypto_pwhash(sodium.crypto_secretbox_KEYBYTES, pin, S.sale, sodium.crypto_pwhash_OPSLIMIT_INTERACTIVE,
      sodium.crypto_pwhash_MEMLIMIT_INTERACTIVE, sodium.crypto_pwhash_ALG_ARGON2ID13);
    pin = "";
    const testo = apriFile(S.bin, k);
    if (testo === null) {
      sodium.memzero(k);
      S.errori++;
      if (S.errori >= 5) S.attesa = Date.now() + Math.min(900, 30 * 2 ** (S.errori - 5)) * 1000;
      $("tast").querySelectorAll("button").forEach((b) => (b.disabled = false));
      mostraErr("PIN errato.");
      disegna();
      $("pall").classList.remove("scuoti"); void $("pall").offsetWidth; $("pall").classList.add("scuoti");
      return;
    }
    S.chiave = k; S.errori = 0; S.binFile = S.bin; S.bin = null;
    try { S.D = JSON.parse(testo); } catch (e) { schermataAccesso("Dati del PC non leggibili."); return; }
    attesa("Controllo i movimenti già inviati…");
    try { await caricaInAttesa(); } catch (e) { if (e instanceof ErroreAccesso) return chiediDiNuovo(); }
    home();
  };
  $("tast").onclick = (e) => {
    const b = e.target.closest("button");
    if (!b || b.disabled) return;
    if (b.dataset.n !== undefined && pin.length < 8) pin += b.dataset.n;
    if (b.dataset.a === "canc") pin = pin.slice(0, -1);
    if (b.dataset.a === "ok") return conferma();
    disegna();
    if ($("pinErr").className === "err") $("pinErr").hidden = true;
  };
  document.onkeydown = (e) => {
    if (S.vista !== "pin") return;
    if (/^\d$/.test(e.key) && pin.length < 8) { pin += e.key; disegna(); }
    else if (e.key === "Backspace") { pin = pin.slice(0, -1); disegna(); }
    else if (e.key === "Enter") conferma();
  };
  disegna();
}

/* ---------- movimenti inviati dal telefono e non ancora applicati dal PC ---------- */
async function caricaInAttesa() {
  S.pend = {};
  const applicati = new Set(S.D.applicati || []);
  const f = await elenca(`'${S.lite.parents[0]}' in parents and name contains '${TEL_PREF}' and trashed = false`);
  for (const x of f) {
    if (S.pend[x.name]) continue;
    const bin = await scarica(x.id);
    if (!stessoSale(bin)) continue;        // fatto con il PIN di prima: lo legge solo il PC
    const t = apriFile(bin, S.chiave);
    if (!t) continue;
    const p = JSON.parse(t);
    if (applicati.has(p.id)) continue;     // il PC l'ha già applicato (il file sparirà presto)
    S.pend[x.name] = { id: x.id, p };
  }
}
const inAttesa = () => Object.values(S.pend).map((x) => x.p.mov).filter(Boolean);
const segnoMov = (m) => (m.tipo === "E" ? m.importo : -m.importo);

/** Saldo del giorno iso, compresi i movimenti in attesa del PC con data <= iso. null se fuori dalla serie. */
function saldoDel(iso) {
  const s = S.D.serie;
  const i = ggTra(s.dal, iso);
  let v;
  if (i < 0) return null;
  if (i >= s.giorni.length) v = s.giorni[s.giorni.length - 1];
  else v = s.giorni[i];
  for (const m of inAttesa()) if (m.data <= iso && m.data >= s.dal) v += segnoMov(m);
  return v;
}

/* ---------- home: saldo, grafico, + entrata / − uscita ---------- */
function home() {
  S.vista = "home";
  const D = S.D, oggi = isoOggi();
  const pend = Object.entries(S.pend).sort((a, b) => (b[1].p.creato || "").localeCompare(a[1].p.creato || ""));
  const saldoOggi = saldoDel(oggi) ?? D.saldo_oggi;
  const fm = fineMese(oggi);
  const saldoFine = saldoDel(fm);
  const progMese = (D.programmati || []).filter((m) => m.data <= fm);
  const aggPC = D.scritto ? new Date(D.scritto) : null;
  const vecchio = D.oggi !== oggi;
  app().innerHTML = `
    <header class="testa">
      <div class="marchio">${icona}<span>Bilancio <em>Lite</em></span></div>
      <button class="ibtn" id="bAgg" aria-label="Aggiorna dal Drive">${ico("aggiorna")}</button>
      <button class="ibtn" id="bBlocca" aria-label="Blocca">${ico("lucchetto")}</button>
    </header>
    <section class="pag">
      <div class="card saldo">
        <div class="etich">Saldo di oggi</div>
        <div class="grande ${saldoOggi < 0 ? "neg" : ""}">${euro(saldoOggi)}</div>
        <div class="sotto">
          ${progMese.length || pend.some(([, x]) => x.p.mov.data > oggi) ? `<span>${ico("orologio")} previsto a fine mese: <b>${euro(saldoFine)}</b></span>` : ""}
          ${pend.length ? `<span class="att">${ico("telefono")} ${pend.length} ${pend.length === 1 ? "movimento" : "movimenti"} in attesa del PC: già compresi</span>` : ""}
        </div>
        <div class="agg">Dati del PC: ${aggPC ? `${dataIt(isoData(aggPC))} ${pad(aggPC.getHours())}:${pad(aggPC.getMinutes())}` : "—"}${vecchio ? " · il PC non è stato aperto oggi" : ""}</div>
      </div>

      <div class="card">
        <div class="seg" id="seg">
          <button data-p="mese">Mese</button><button data-p="3m">3 mesi</button><button data-p="12m">12 mesi</button>
        </div>
        <div id="graf" class="graf"></div>
        <div class="leg"><span><i class="l"></i>saldo</span><span><i class="l tr"></i>previsto (programmati)</span></div>
      </div>

      ${pend.length ? `<div class="card"><h2>${ico("telefono")} In attesa del PC</h2>
        <ul class="lista">${pend.map(([nome, x]) => `<li>
          <span class="d">${dataIt(x.p.mov.data)}</span><span class="c">${esc(x.p.mov.causale)}</span>
          <span class="n ${x.p.mov.tipo === "E" ? "pos" : ""}">${x.p.mov.tipo === "E" ? "+" : "−"}${euro(x.p.mov.importo)}</span>
          <button class="ibtn pic" data-annulla="${esc(nome)}" aria-label="Annulla">${ico("chiudi")}</button></li>`).join("")}</ul></div>` : ""}

      ${(D.ultimi || []).length ? `<div class="card"><h2>Ultimi movimenti sul PC</h2>
        <ul class="lista">${D.ultimi.slice(0, 8).map((m) => `<li>
          <span class="d">${dataIt(m.data)}</span><span class="c">${esc(m.causale)}${m.tel ? " 📱" : ""}</span>
          <span class="n ${m.tipo === "E" ? "pos" : ""}">${m.tipo === "E" ? "+" : "−"}${euro(m.importo)}</span></li>`).join("")}</ul></div>` : ""}

      <p class="ver">Bilancio Lite ${VERSIONE} · PC ${esc(D.pc || "?")}${D.lite && D.lite !== VERSIONE ? ` · il PC si aspetta Bilancio Lite ${esc(D.lite)}: ricarica la pagina` : ""}</p>
    </section>
    <nav class="azioni">
      <button class="btn entrata" id="bEntrata">${ico("piu")} Entrata</button>
      <button class="btn uscita" id="bUscita">${ico("meno")} Uscita</button>
    </nav>`;
  $("seg").onclick = (e) => { const p = e.target.closest("button")?.dataset.p; if (p) { S.periodo = p; grafico(); } };
  $("bEntrata").onclick = () => modulo("E");
  $("bUscita").onclick = () => modulo("U");
  $("bAgg").onclick = aggiorna;
  $("bBlocca").onclick = () => { azzera(true); schermataPin(); };
  app().querySelectorAll("[data-annulla]").forEach((b) => (b.onclick = () => annulla(b.dataset.annulla)));
  grafico();
}

/* ---------- grafico del saldo (SVG, una sola scala) ---------- */
function grafico() {
  $("seg").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.p === S.periodo));
  const oggi = isoOggi(), fm = fineMese(oggi);
  let punti = [];   // { k, et, v, prev }
  const t = dataDa(oggi);
  if (S.periodo === "12m") {
    for (let i = 11; i >= 0; i--) {
      const d = new Date(t.getFullYear(), t.getMonth() - i, 1);
      const fine = i === 0 ? oggi : isoData(new Date(d.getFullYear(), d.getMonth() + 1, 0));
      const v = saldoDel(fine);
      punti.push({ k: fine, et: MESI[d.getMonth()], tit: i === 0 ? "oggi" : `fine ${MESI_L[d.getMonth()].toLowerCase()} ${d.getFullYear()}`, v, prev: false });
    }
    const vf = saldoDel(fm);
    if (vf !== null && fm !== oggi) punti.push({ k: fm, et: "", tit: "previsto a fine mese", v: vf, prev: true });
  } else {
    const da = S.periodo === "mese" ? isoData(new Date(t.getFullYear(), t.getMonth(), 1)) : isoData(new Date(t.getFullYear(), t.getMonth() - 2, 1));
    for (let d = da; d <= fm; d = piuGiorni(d, 1)) {
      const g = dataDa(d);
      punti.push({ k: d, et: g.getDate() === 1 ? MESI[g.getMonth()] : String(g.getDate()), tit: dataIt(d), v: saldoDel(d), prev: d > oggi });
    }
  }
  punti = punti.filter((p) => p.v !== null);
  const el = $("graf");
  if (punti.length < 2) { el.innerHTML = `<p class="vuoto">Non ci sono ancora dati per questo periodo.</p>`; return; }

  const W = Math.max(280, el.clientWidth || 340), H = 190, m = { t: 10, r: 10, b: 22, l: 56 };
  const pw = W - m.l - m.r, ph = H - m.t - m.b;
  let lo = Math.min(...punti.map((p) => p.v)), hi = Math.max(...punti.map((p) => p.v));
  if (lo === hi) { lo -= 10000; hi += 10000; }
  const margine = (hi - lo) * 0.12; lo -= margine; hi += margine;
  const x = (i) => m.l + (pw * i) / (punti.length - 1);
  const y = (v) => m.t + ph - ((v - lo) / (hi - lo)) * ph;
  const tick = [hi - margine, (hi + lo) / 2, lo + margine];
  const linea = (filtro) => {
    let d = "", su = false;
    punti.forEach((p, i) => { if (!filtro(p, i)) { su = false; return; } d += (su ? "L" : "M") + x(i).toFixed(1) + "," + y(p.v).toFixed(1); su = true; });
    return d;
  };
  const ultimoReale = punti.reduce((a, p, i) => (p.prev ? a : i), 0);
  const reale = linea((p) => !p.prev);
  const prev = linea((p, i) => p.prev || i === ultimoReale);
  const area = `${reale} L${x(ultimoReale).toFixed(1)},${(m.t + ph).toFixed(1)} L${m.l},${(m.t + ph).toFixed(1)} Z`;
  const ogni = Math.max(1, Math.ceil(punti.length / 6));
  const zero = lo < 0 && hi > 0 ? `<line x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}" class="zero"/>` : "";
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Andamento del saldo">
    ${tick.map((v) => `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}" class="gr"/><text x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end">${esc(euro(Math.round(v / 100) * 100, true))}</text>`).join("")}
    ${zero}
    <path d="${area}" class="area"/>
    <path d="${reale}" class="lin"/>
    ${prev && punti.some((p) => p.prev) ? `<path d="${prev}" class="lin prev"/>` : ""}
    ${punti.map((p, i) => (i % ogni === 0 || i === punti.length - 1) && p.et ? `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${esc(p.et)}</text>` : "").join("")}
    <circle cx="${x(ultimoReale)}" cy="${y(punti[ultimoReale].v)}" r="4" class="punto"/>
    <line id="mir" y1="${m.t}" y2="${m.t + ph}" class="mir" visibility="hidden"/>
  </svg><div class="tip" id="tip" hidden></div>`;
  // tocco o passaggio: valore del giorno
  const svg = el.querySelector("svg");
  const mostra = (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(punti.length - 1, Math.round(((px - m.l) / pw) * (punti.length - 1))));
    const mir = $("mir"); mir.setAttribute("x1", x(i)); mir.setAttribute("x2", x(i)); mir.setAttribute("visibility", "visible");
    const tip = $("tip");
    tip.hidden = false;
    tip.innerHTML = `<b>${esc(punti[i].tit)}</b> ${euro(punti[i].v)}${punti[i].prev ? " <small>previsto</small>" : ""}`;
    tip.style.left = Math.min(Math.max(0, (x(i) / W) * r.width - 70), r.width - 150) + "px";
  };
  svg.addEventListener("pointerdown", mostra);
  svg.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse" || e.buttons) mostra(e); });
}

/* ---------- nuova entrata / uscita ---------- */
function modulo(tipo) {
  const D = S.D;
  const cat = (t) => (D.categorie || []).filter((c) => c.tipo === t);
  const sheet = document.createElement("div");
  sheet.className = "foglio";
  sheet.innerHTML = `<form class="pannello" id="fm" autocomplete="off" novalidate>
      <div class="tit"><h2 id="fTit"></h2><button type="button" class="ibtn" id="fChiudi" aria-label="Chiudi">${ico("chiudi")}</button></div>
      <div class="seg tipo" id="fTipo"><button type="button" data-t="E">Entrata</button><button type="button" data-t="U">Uscita</button></div>
      <label>Importo (€)<input name="importo" class="importo" inputmode="decimal" placeholder="0,00" required></label>
      <label>Causale<input name="causale" list="fCaus" maxlength="200" required placeholder="es. Spesa, Benzina, Bolletta"></label>
      <datalist id="fCaus"></datalist>
      <div class="due">
        <label>Data<input name="data" type="date" required value="${isoOggi()}"></label>
        <label>Categoria<select name="cat"></select></label>
      </div>
      <p class="nota" id="fNota"></p>
      <div class="err" id="fErr" hidden></div>
      <button class="btn pri lg" id="fSalva">Salva</button>
    </form>`;
  document.body.appendChild(sheet);
  const f = $("fm");
  const impostaTipo = (t) => {
    tipo = t;
    $("fTit").textContent = t === "E" ? "Nuova entrata" : "Nuova uscita";
    $("fTipo").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.t === t));
    f.cat.innerHTML = `<option value="">— nessuna —</option>` + cat(t).map((c) => `<option value="${c.id}">${esc(c.nome)}</option>`).join("");
    $("fCaus").innerHTML = (D.causali || []).filter((c) => c.tipo === t).map((c) => `<option value="${esc(c.causale)}">`).join("");
  };
  impostaTipo(tipo);
  $("fTipo").onclick = (e) => { const t = e.target.dataset.t; if (t) impostaTipo(t); };
  // punto del tastierino numerico = virgola (come sul PC)
  f.importo.addEventListener("keydown", (e) => {
    if (e.code !== "NumpadDecimal") return;
    e.preventDefault();
    const a = f.importo.selectionStart ?? f.importo.value.length, b = f.importo.selectionEnd ?? a;
    f.importo.setRangeText(",", a, b, "end");
  });
  f.causale.addEventListener("change", () => {
    const c = (D.causali || []).find((x) => x.tipo === tipo && x.causale.toLowerCase() === f.causale.value.trim().toLowerCase());
    if (c?.categoria_id && !f.cat.value) f.cat.value = String(c.categoria_id);
  });
  f.data.addEventListener("change", () => { $("fNota").textContent = f.data.value > isoOggi() ? "Data futura: conterà dal giorno della scadenza." : ""; });
  const chiudi = () => sheet.remove();
  $("fChiudi").onclick = chiudi;
  sheet.addEventListener("click", (e) => { if (e.target === sheet && !f.importo.value && !f.causale.value) chiudi(); });
  setTimeout(() => f.importo.focus(), 50);

  f.onsubmit = async (e) => {
    e.preventDefault();
    const err = (m) => { $("fErr").hidden = false; $("fErr").textContent = m; };
    const imp = centesimi(f.importo.value);
    const causale = f.causale.value.trim();
    if (!(imp > 0)) return err("Inserisci un importo maggiore di zero.");
    if (imp > 100000000000) return err("Importo troppo grande.");
    if (!causale) return err("Inserisci la causale.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.data.value)) return err("Data non valida.");
    const id = "m" + Array.from(sodium.randombytes_buf(12), (x) => x.toString(16).padStart(2, "0")).join("");
    const p = { v: 1, tipo: "movimento", id, disp: dispositivo(), creato: new Date().toISOString(),
      mov: { data: f.data.value, tipo, importo: imp, causale, categoria_id: f.cat.value ? Number(f.cat.value) : null, note: "" } };
    $("fSalva").disabled = true; $("fSalva").textContent = "Invio…";
    try {
      const nome = TEL_PREF + id + ".bfm";
      const r = await carica(nome, S.lite.parents[0], chiudiFile(JSON.stringify(p)));
      S.pend[nome] = { id: r.id, p };
      chiudi();
      toast(`${tipo === "E" ? "Entrata" : "Uscita"} di ${euro(imp)} inviata: arriva sul PC alla prossima apertura.`);
      home();
    } catch (e2) {
      $("fSalva").disabled = false; $("fSalva").textContent = "Salva";
      if (e2 instanceof ErroreAccesso) { chiudi(); return chiediDiNuovo(); }
      err(e2.message);
    }
  };
}

function dispositivo() {
  const u = navigator.userAgent;
  return /iPhone/.test(u) ? "iPhone" : /iPad/.test(u) ? "iPad" : /Android/.test(u) ? "Android" : "Telefono";
}

async function annulla(nome) {
  const x = S.pend[nome];
  if (!x || !confirm(`Annullare "${x.p.mov.causale}" di ${euro(x.p.mov.importo)}?`)) return;
  try {
    const tolto = await eliminaDaDrive(x.id);
    delete S.pend[nome];
    toast(tolto ? "Movimento annullato." : "Il PC l'aveva già preso: eliminalo dal PC.", !tolto);
    home();
  } catch (e) {
    if (e instanceof ErroreAccesso) return chiediDiNuovo();
    toast(e.message, true);
  }
}

/* ---------- aggiornare e riaccedere ---------- */
async function aggiorna() {
  try {
    const f = await elenca(`name = '${LITE_FILE}' and trashed = false`);
    if (f.length) {
      const bin = await scarica(f[0].id);
      if (stessoSale(bin)) {
        const t = apriFile(bin, S.chiave);
        if (t) { S.D = JSON.parse(t); S.lite = f[0]; S.binFile = bin; }
      } else {
        // il PIN è cambiato sul PC: serve il PIN nuovo
        azzera(true); S.lite = f[0]; S.bin = bin; S.sale = bin.slice(8, 8 + sodium.crypto_pwhash_SALTBYTES);
        return schermataPin("Il PIN è cambiato sul PC: inserisci quello nuovo.");
      }
    }
    await caricaInAttesa();
    home();
    toast("Aggiornato.");
  } catch (e) {
    if (e instanceof ErroreAccesso) return chiediDiNuovo();
    toast(e.message, true);
  }
}

/** Il token Google dura 1 ora: si chiede di nuovo, i dati in memoria restano. */
function chiediDiNuovo() {
  const box = document.createElement("div");
  box.className = "foglio";
  box.innerHTML = `<div class="pannello"><h2>Accesso a Google scaduto</h2><p>Per continuare a leggere e inviare i dati serve di nuovo l'accesso Google (dura un'ora).</p>
    <button class="btn pri lg" id="bRi">${ico("sblocca")} Accedi di nuovo</button></div>`;
  document.body.appendChild(box);
  $("bRi").onclick = async () => {
    try { await chiediToken(); box.remove(); await aggiorna(); }
    catch (e) { toast(e.message, true); }
  };
}

/* ---------- in background troppo a lungo: si richiudono i dati ---------- */
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { S.nascosta = Date.now(); return; }
  if (S.chiave && S.nascosta && Date.now() - S.nascosta > BLOCCO_MINUTI * 60000) {
    document.querySelectorAll(".foglio").forEach((x) => x.remove());
    azzera(true);
    schermataPin();
  }
});

schermataAccesso();
