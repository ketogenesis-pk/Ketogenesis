// Keto Genesis storefront — cart + WhatsApp checkout (demo: cart lives in memory for this session)
const WA_NUMBER = "923215374880";
// The Ask endpoint (src/index.js on the same Worker). "" hides the Ask
// button; search and browsing keep working without it.
const ASK_URL = "/ask";
const FREE_DELIVERY_OVER = 8000;
const DISCOUNT_OVER = 5000;
const DISCOUNT_AMOUNT = 200;
const SHIPPING_CAP_OTHER = 700;
const DELIVERY = {
  rawalpindi: { label: "Rawalpindi (around Bahria Town)", min: 200, max: 300 },
  islamabad:  { label: "Islamabad", min: 450, max: 650 },
  other:      { label: "Other / ask on WhatsApp", min: null, max: null }
};
const rs = n => "Rs. " + n.toLocaleString("en-PK");

let cart = {};
let activeCat = "All";
let query = "";
let sortBy = "default";

/* ---------- remembered on this phone ----------
   The cart, and the customer's name / area / address, are kept in the
   browser's own storage so closing the tab or reloading no longer loses
   them. Nothing is sent anywhere except inside their WhatsApp message. */
const CART_KEY = "kg_cart", CUST_KEY = "kg_customer", LAST_KEY = "kg_last_order";
const LAST_TTL = 2 * 60 * 60 * 1000;      // "Restore order" is offered for 2 hours
function store(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
function load(k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (e) { return null; } }
// Keep only products that still exist and are in stock, with sane quantities.
function cleanCart(c) {
  const out = {};
  for (const [id, q] of Object.entries(c || {})) {
    const p = PRODUCTS.find(x => x.id == id);
    const n = Math.floor(+q);
    if (p && !p.oos && n > 0) out[id] = Math.min(n, 99);
  }
  return out;
}
cart = cleanCart(load(CART_KEY));

const grid = document.getElementById("grid");
const catNav = document.getElementById("catNav");
const cartCount = document.getElementById("cartCount");
const drawer = document.getElementById("cartDrawer");
const overlay = document.getElementById("cartOverlay");
const toast = document.getElementById("toast");

// Ticker text now lives in index.html, so the banner has its full height
// from the first paint instead of growing (and shoving the page down)
// when this script runs.

document.getElementById("itemCount").textContent = PRODUCTS.length + " items on the board";

function cartQty() { return Object.values(cart).reduce((a, b) => a + b, 0); }
function subtotal() { return Object.entries(cart).reduce((sum, [id, q]) => {
  const p = PRODUCTS.find(x => x.id == id); return p ? sum + p.price * q : sum;
}, 0); }

function toastMsg(msg) {
  toast.textContent = msg; toast.classList.add("show");
  clearTimeout(toast._t); toast._t = setTimeout(() => toast.classList.remove("show"), 1800);
}

function renderCats() {
  const cats = ["All", ...CATEGORIES];
  catNav.innerHTML = cats.map(c =>
    `<button class="${c === activeCat ? "active" : ""}" data-cat="${c}">${c}</button>`).join("");
  catNav.querySelectorAll("button").forEach(b => b.onclick = () => {
    activeCat = b.dataset.cat; askIds = null; renderCats(); renderGrid();
  });
}

function cardHTML(p) {
  const q = cart[p.id] || 0;
  const action = p.oos
    ? `<button class="add-btn oos-btn" disabled>Out of stock</button>`
    : q === 0
    ? `<button class="add-btn" data-add="${p.id}">Add to cart +</button>`
    : `<div class="stepper"><button data-dec="${p.id}" aria-label="Remove one">−</button><b>${q} in your cart</b><button data-inc="${p.id}" aria-label="Add one">+</button></div>`;
  // Gluten badge only when the spreadsheet says so: Yes / No / blank.
  const flag = p.oos
    ? `<span class="flag oos">Out of stock</span>`
    : p.gf === true ? `<span class="flag gf">Gluten-free</span>`
    : p.gf === false ? `<span class="flag warn">Contains gluten</span>`
    : "";
  return `<article class="pcard${p.oos ? " is-oos" : ""}">
    <div class="pcard-media">
      ${p.img.endsWith("placeholder.webp")
        ? `<img class="ph" src="${p.img}" alt="" loading="lazy" decoding="async">`
        : `<img src="${p.img}" srcset="${p.imgS} 440w, ${p.img} 800w" sizes="(max-width:640px) 46vw, 320px" alt="${esc(p.name)}" loading="lazy" decoding="async">`}
      ${flag}
      <span class="price-tag">${rs(p.price)}</span>
    </div>
    <div class="pcard-body">
      <h3>${esc(p.name)}</h3>
      ${p.macros ? `<div class="macros">${esc(p.macros)}</div>` : ""}
      ${p.ing ? `<p class="ing"><b>${p.ingLabel || "Key ingredients"}:</b> ${esc(p.ing)}</p>` : ""}
      ${p.desc ? `<p class="desc">${esc(p.desc)}</p>` : ""}
      <div class="add-row">${action}</div>
    </div>
  </article>`;
}

/* ---------- search + Ask (ported from the original site) ----------
   Scoring lives in search.js (kgRank / kgScore), shared with the Ask
   endpoint so typing and asking surface the same products.

   askIds: the products the last Ask answer was about, or null. Kept so
   re-sorting or adding to the cart after an answer keeps showing THOSE
   products. Cleared by anything that supersedes the answer: a keystroke,
   a category change.
   askTicket: bumped on every question and keystroke; a reply whose
   ticket no longer matches is stale and is dropped.
   settled: false while the customer is still typing. Only the wording of
   the hint waits on it, so "alm" on the way to "almond" never flashes
   "nothing matched"; the grid itself never waits. */
let askIds = null, askTicket = 0, settled = true, settleTimer;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function setHint(mode, q) {
  const hint = document.getElementById("hint");
  if (mode === "fallback") {
    hint.textContent = `Nothing matched \u201C${q}\u201D. Showing the full menu` + (ASK_URL ? ", or press Ask for a written answer." : ".");
    return;
  }
  const question = mode === "question";
  hint.textContent = question && ASK_URL ? "That looks like a question. Press Ask."
    : question ? "Keep typing to filter the menu."
    : ASK_URL ? "Typing filters instantly. Press Ask for a written answer."
    : "Type to filter the menu instantly.";
}

function renderGrid() {
  const q = query;
  let items, mode = "normal", fellBack = false, ranked = false;
  if (askIds) {
    // An Ask answer is showing: its products, in the order it ranked them.
    items = askIds.map(id => PRODUCTS.find(p => p.id === id)).filter(Boolean);
    ranked = true;
  } else {
    const pool = PRODUCTS.filter(p => activeCat === "All" || p.cat === activeCat);
    if (!q) items = pool;                                  // browsing: menu order
    else {
      items = kgRank(pool, q);                             // searching: best first
      ranked = true;
      if (!items.length) {
        // Never an empty grid: whatever this wording was (a question, a
        // typo, something we don't make), put the menu back and say why.
        items = pool; fellBack = true; ranked = false;
        mode = kgStillComposing(q) ? "question" : settled ? "fallback" : "normal";
      }
    }
  }
  setHint(mode, document.getElementById("search").value.trim());

  // A count belongs to a real result set, never to the fallback.
  document.getElementById("count").textContent = (q || askIds) && !fellBack && items.length
    ? `${items.length} item${items.length > 1 ? "s" : ""}` : "";
  // Say what "default" means right now.
  document.querySelector('#sortSel option[value="default"]').textContent = ranked ? "Best match" : "Menu order";

  if (sortBy !== "default") {
    // In-stock first, then by price; previous order kept for ties.
    const dir = sortBy === "price-asc" ? 1 : -1;
    items = items.map((p, i) => [p, i]).sort((a, b) =>
      (a[0].oos - b[0].oos) || dir * (a[0].price - b[0].price) || a[1] - b[1]).map(x => x[0]);
  }
  grid.innerHTML = items.map(cardHTML).join("");
  grid.querySelectorAll("[data-add]").forEach(b => b.onclick = () => changeQty(b.dataset.add, 1, true));
  grid.querySelectorAll("[data-inc]").forEach(b => b.onclick = () => changeQty(b.dataset.inc, 1));
  grid.querySelectorAll("[data-dec]").forEach(b => b.onclick = () => changeQty(b.dataset.dec, -1));
  updateBadge();
}

/* Models reach for markdown however firmly the prompt says not to.
   Escape first (so any real HTML is neutralised), then turn leftover
   asterisks into bold. In that order it stays XSS-safe. */
function formatAnswer(text) {
  return esc(text)
    .replace(/\*\*\*(.+?)\*\*\*/g, "<strong>$1</strong>")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|\s)\*(\S[^*]*?)\*(?=\s|[.,!?]|$)/g, "$1<strong>$2</strong>")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/^\s*[-+]\s+/gm, "• ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
}
function bubble(html) {
  document.getElementById("answer").innerHTML =
    `<div class="answer"><span class="who">Keto Genesis</span>${html}</div>`;
  // The answer sits under the sticky header and search bar; if the
  // customer asked while scrolled down, bring it into view.
  const el = document.getElementById("answer");
  const offset = document.querySelector(".site-header").getBoundingClientRect().height
    + document.querySelector(".toolbar").getBoundingClientRect().height + 12;
  const top = el.getBoundingClientRect().top;
  if (top < offset || top > window.innerHeight * 0.6) window.scrollBy({ top: top - offset, behavior: "smooth" });
}
async function ask() {
  const q = document.getElementById("search").value.trim();
  if (!q || !ASK_URL) return;
  const btn = document.getElementById("askBtn");
  const ticket = ++askTicket;
  btn.disabled = true;
  bubble('<span class="dots"><span></span><span></span><span></span></span>');
  try {
    const res = await fetch(ASK_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ q }) });
    const data = await res.json();
    if (ticket !== askTicket) return;                 // superseded: drop it
    // An error reply still parses as JSON, so check it was a success.
    if (!res.ok || data.error) {
      bubble("We couldn't answer that just now. The menu below still works, or message us on WhatsApp.");
      return;
    }
    bubble(data.answer ? formatAnswer(data.answer) : "Here are the closest matches from our menu.");
    if (Array.isArray(data.ids) && data.ids.length) {
      activeCat = "All"; renderCats();                // results can span categories
      askIds = data.ids;
      renderGrid();
    }
  } catch (e) {
    if (ticket === askTicket) bubble("We couldn't answer that just now. The menu below still works, or message us on WhatsApp.");
  } finally {
    if (ticket === askTicket) btn.disabled = !document.getElementById("search").value.trim();
  }
}

function changeQty(id, delta, announce) {
  const prod = PRODUCTS.find(x => x.id === id);
  if (prod && prod.oos) return;
  cart[id] = (cart[id] || 0) + delta;
  if (delta > 0 && lastCart) { lastCart = null; store(LAST_KEY, null); document.getElementById("sentBar").hidden = true; }
  if (cart[id] <= 0) delete cart[id];
  renderGrid(); renderCart();
  if (announce && delta > 0) {
    const p = PRODUCTS.find(x => x.id === id);
    toastMsg("Added to cart: " + (p ? p.name : "item"));
  }
}

function updateBadge() { cartCount.textContent = cartQty(); }

function discount() { const s = subtotal(); return (s > DISCOUNT_OVER && s < FREE_DELIVERY_OVER) ? DISCOUNT_AMOUNT : 0; }

function deliveryInfo() {
  const area = document.getElementById("custArea").value;
  const d = DELIVERY[area]; const sub = subtotal();
  if (sub === 0) return { line: "—", note: "" };
  // No area picked yet: never guess one (it used to default to Rawalpindi,
  // so Islamabad orders went out with Rawalpindi prices).
  if (!d) return sub >= FREE_DELIVERY_OVER
    ? { line: "FREE in Rawalpindi & Islamabad", note: "Choose your area above. Other cities: shipping covered up to " + rs(SHIPPING_CAP_OTHER) + "." }
    : { line: "Choose your area", note: "Pick your delivery area above to see the charge. It is confirmed on WhatsApp before payment." };
  if (area === "other" && sub >= FREE_DELIVERY_OVER) return { line: "Up to " + rs(SHIPPING_CAP_OTHER) + " covered", note: "For other cities, orders of " + rs(FREE_DELIVERY_OVER) + " or above get shipping covered up to " + rs(SHIPPING_CAP_OTHER) + " — any amount above that is paid by you. Exact shipping is confirmed on WhatsApp." };
  if (sub >= FREE_DELIVERY_OVER) return { line: "FREE", note: "Your order is " + rs(FREE_DELIVERY_OVER) + " or above — delivery is on us." };
  if (d.min === null) return { line: "To confirm", note: "We'll confirm the delivery charge for your area on WhatsApp." };
  return { line: rs(d.min) + "–" + rs(d.max), note: "Exact charge for your area is confirmed on WhatsApp before payment." };
}

function renderShipMeter() {
  const sub = subtotal();
  const meter = document.getElementById("shipMeter");
  const fill = document.getElementById("shipFill");
  const text = document.getElementById("shipText");
  if (sub >= FREE_DELIVERY_OVER) {
    meter.classList.add("free");
    fill.style.width = "100%";
    text.textContent = "FREE delivery unlocked — nice haul.";
  } else {
    meter.classList.remove("free");
    fill.style.width = Math.min(100, Math.round(sub / FREE_DELIVERY_OVER * 100)) + "%";
    text.textContent = sub === 0
      ? "Free delivery kicks in at " + rs(FREE_DELIVERY_OVER) + " or above."
      : "Add " + rs(FREE_DELIVERY_OVER - sub) + " more and delivery is FREE.";
  }
}

function renderCart() {
  const box = document.getElementById("cartItems");
  const entries = Object.entries(cart);
  document.getElementById("cartEmpty").style.display = entries.length ? "none" : "block";
  box.innerHTML = entries.map(([id, q]) => {
    const p = PRODUCTS.find(x => x.id == id); if (!p) return "";
    return `<div class="cart-item">
      <img src="${p.imgS}" alt="${p.name}" loading="lazy" decoding="async">
      <div class="ci-body"><h4>${p.name}</h4><div class="ci-price">${rs(p.price)} × ${q} = <b>${rs(p.price * q)}</b></div></div>
      <div class="stepper"><button data-cdec="${p.id}" aria-label="Remove one">−</button><b>${q}</b><button data-cinc="${p.id}" aria-label="Add one">+</button></div>
    </div>`;
  }).join("");
  box.querySelectorAll("[data-cinc]").forEach(b => b.onclick = () => changeQty(b.dataset.cinc, 1));
  box.querySelectorAll("[data-cdec]").forEach(b => b.onclick = () => changeQty(b.dataset.cdec, -1));
  document.getElementById("subTotal").textContent = rs(subtotal());
  const disc = discount();
  document.getElementById("discountRow").style.display = disc ? "" : "none";
  if (disc) document.getElementById("discountLine").textContent = "−" + rs(disc);
  const d = deliveryInfo();
  document.getElementById("deliveryLine").textContent = d.line;
  document.getElementById("totalsNote").textContent = d.note;
  document.getElementById("checkoutBtn").disabled = entries.length === 0;
  renderShipMeter();
  updateBadge();
  store(CART_KEY, Object.keys(cart).length ? cart : null);
}

function openCart() { drawer.classList.add("open"); drawer.removeAttribute("inert"); drawer.setAttribute("aria-hidden", "false"); overlay.hidden = false; renderCart(); }
function closeCart() { drawer.classList.remove("open"); drawer.setAttribute("inert", ""); drawer.setAttribute("aria-hidden", "true"); overlay.hidden = true; }
document.getElementById("cartBtn").onclick = openCart;
document.getElementById("closeCart").onclick = closeCart;
overlay.onclick = closeCart;
document.addEventListener("keydown", e => { if (e.key === "Escape") closeCart(); });
document.getElementById("custArea").onchange = renderCart;

let buyerLoc = null;
const AREA_CENTERS = {
  rawalpindi: { lat: 33.5227, lng: 73.0897 },
  islamabad: { lat: 33.7294, lng: 73.0931 }
};
function distKm(a, b) {
  const R = 6371, dLat = (b.lat - a.lat) * Math.PI / 180, dLng = (b.lng - a.lng) * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
async function applyLocation(lat, lng) {
  buyerLoc = { lat: (+lat).toFixed(6), lng: (+lng).toFixed(6) };
  const here = { lat: +buyerLoc.lat, lng: +buyerLoc.lng };
  let best = null, bestD = Infinity;
  for (const [key, c] of Object.entries(AREA_CENTERS)) { const d = distKm(here, c); if (d < bestD) { bestD = d; best = key; } }
  document.getElementById("custArea").value = bestD <= 20 ? best : "other";
  document.getElementById("custArea").dispatchEvent(new Event("change"));   // saves it too
  document.getElementById("locStatus").textContent = "Location set ✓ — delivery area picked automatically. It will be sent with your order so the rider can find you.";
  try {
    const r = await fetch("https://nominatim.openstreetmap.org/reverse?format=json&lat=" + buyerLoc.lat + "&lon=" + buyerLoc.lng);
    const j = await r.json();
    if (j && j.display_name) {
      document.getElementById("custAddress").value = j.display_name;
      document.getElementById("custAddress").dispatchEvent(new Event("input"));
    }
  } catch (e) { /* pin alone is enough */ }
}
document.getElementById("locBtn").onclick = () => {
  const st = document.getElementById("locStatus");
  if (!navigator.geolocation) { st.textContent = "Location isn't available on this device — please type your address or pick it on the map."; return; }
  st.textContent = "Getting your location…";
  navigator.geolocation.getCurrentPosition(
    pos => applyLocation(pos.coords.latitude, pos.coords.longitude),
    () => { st.textContent = "Couldn't get your location — please type your address or pick it on the map."; },
    { enableHighAccuracy: true, timeout: 10000 }
  );
};

// The map library (Leaflet, ~45 KB plus its stylesheet) used to load for
// every visitor and its stylesheet held up the first paint. Now it is
// fetched only the first time someone opens the map picker.
const LEAFLET = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/";
let leafletLoading = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve();
  if (leafletLoading) return leafletLoading;
  leafletLoading = new Promise((resolve, reject) => {
    const css = document.createElement("link");
    css.rel = "stylesheet"; css.href = LEAFLET + "leaflet.css";
    document.head.appendChild(css);
    const js = document.createElement("script");
    js.src = LEAFLET + "leaflet.js";
    js.onload = () => resolve();
    js.onerror = () => { leafletLoading = null; reject(new Error("leaflet")); };
    document.head.appendChild(js);
  });
  return leafletLoading;
}

let leafletMap = null, pickerMarker = null, pickedLoc = null;
document.getElementById("mapBtn").onclick = async () => {
  const panel = document.getElementById("mapPanel");
  const st = document.getElementById("locStatus");
  const show = panel.style.display === "none";
  if (show && !window.L) {
    st.textContent = "Loading the map…";
    try { await loadLeaflet(); st.textContent = ""; }
    catch { st.textContent = "The map couldn't load — please type your address or use current location."; return; }
  }
  panel.style.display = show ? "" : "none";
  if (show) {
    if (!leafletMap) {
      delete L.Icon.Default.prototype._getIconUrl;
      L.Icon.Default.mergeOptions({
        iconRetinaUrl: LEAFLET + "images/marker-icon-2x.png",
        iconUrl: LEAFLET + "images/marker-icon.png",
        shadowUrl: LEAFLET + "images/marker-shadow.png"
      });
      leafletMap = L.map("mapPicker").setView([33.5651, 73.0169], 10);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap contributors" }).addTo(leafletMap);
      leafletMap.on("click", e => {
        pickedLoc = { lat: e.latlng.lat, lng: e.latlng.lng };
        if (pickerMarker) pickerMarker.setLatLng(e.latlng); else pickerMarker = L.marker(e.latlng).addTo(leafletMap);
      });
    }
    setTimeout(() => leafletMap.invalidateSize(), 60);
  }
};
document.getElementById("mapCancel").onclick = () => { document.getElementById("mapPanel").style.display = "none"; };
async function mapSearchGo() {
  const q = document.getElementById("mapSearch").value.trim();
  const st = document.getElementById("locStatus");
  if (!q || !leafletMap) return;
  try {
    const r = await fetch("https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=pk&q=" + encodeURIComponent(q));
    const j = await r.json();
    if (j && j.length) {
      const lat = +j[0].lat, lng = +j[0].lon;
      leafletMap.setView([lat, lng], 15);
      pickedLoc = { lat, lng };
      if (pickerMarker) pickerMarker.setLatLng([lat, lng]); else pickerMarker = L.marker([lat, lng]).addTo(leafletMap);
    } else st.textContent = "Couldn't find that place — try another name, or tap the map.";
  } catch (e) { st.textContent = "Search didn't work — you can still tap the map to drop the pin."; }
}
document.getElementById("mapSearchBtn").onclick = mapSearchGo;
document.getElementById("mapSearch").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); mapSearchGo(); } });
document.getElementById("mapConfirm").onclick = () => {
  const st = document.getElementById("locStatus");
  if (!pickedLoc) { st.textContent = "Tap the map to drop a pin first, then confirm."; return; }
  document.getElementById("mapPanel").style.display = "none";
  applyLocation(pickedLoc.lat, pickedLoc.lng);
};

document.getElementById("search").addEventListener("input", e => {
  query = e.target.value.trim();
  document.getElementById("askBtn").disabled = !query;
  askTicket++;                                  // any reply in flight is now stale
  document.getElementById("answer").innerHTML = "";   // an old answer must not outlive its question
  askIds = null;                                // nor the products it was about
  settled = false;
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => { settled = true; renderGrid(); }, 400);
  renderGrid();
});
document.getElementById("search").addEventListener("keydown", e => {
  if (e.key === "Enter") { e.preventDefault(); if (!document.getElementById("askBtn").disabled) ask(); }
});
document.getElementById("askBtn").onclick = ask;
document.getElementById("askBtn").hidden = !ASK_URL;

document.getElementById("checkoutBtn").onclick = () => {
  const entries = Object.entries(cart);
  if (!entries.length) return;
  const name = document.getElementById("custName").value.trim();
  const address = document.getElementById("custAddress").value.trim();
  const areaKey = document.getElementById("custArea").value;
  const d = deliveryInfo();
  const lines = ["Assalam-o-Alaikum! I want to place an order at Keto Genesis:", ""];
  entries.forEach(([id, q]) => {
    const p = PRODUCTS.find(x => x.id == id);
    lines.push(`• ${p.name} × ${q} — ${rs(p.price * q)}`);
  });
  lines.push("", "Subtotal: " + rs(subtotal()));
  const disc = discount();
  if (disc) lines.push("Discount (Rs. 5,000–8,000 offer): −" + rs(disc));
  lines.push(DELIVERY[areaKey]
    ? "Delivery (" + DELIVERY[areaKey].label + "): " + d.line
    : "Delivery area: not chosen, please confirm the charge");
  lines.push("Pre-order for tomorrow, please.");
  if (name) lines.push("Name: " + name);
  if (address) lines.push("Address: " + address);
  if (buyerLoc) lines.push("Location: https://maps.google.com/?q=" + buyerLoc.lat + "," + buyerLoc.lng);
  const url = "https://wa.me/" + WA_NUMBER + "?text=" + encodeURIComponent(lines.join("\n"));
  window.open(url, "_blank");

  // Empty the cart once the order has gone to WhatsApp. Before this, a
  // customer who came back to the open tab and added something new sent
  // her previous order again on top of the new one. The old cart is kept
  // aside so "Restore order" can bring it back if WhatsApp never opened.
  lastCart = { ...cart };
  store(LAST_KEY, { at: Date.now(), cart: lastCart });
  cart = {};
  renderGrid(); renderCart(); closeCart();
  document.getElementById("sentBar").hidden = false;
};

let lastCart = null;
document.getElementById("restoreBtn").onclick = () => {
  if (lastCart) { cart = cleanCart(lastCart); lastCart = null; store(LAST_KEY, null); }
  document.getElementById("sentBar").hidden = true;
  renderGrid(); renderCart(); openCart();
};
document.getElementById("sentClose").onclick = () => {
  lastCart = null; store(LAST_KEY, null);
  document.getElementById("sentBar").hidden = true;
};

// Theme toggle (dark is the default; see theme-init.js)
document.getElementById("themeBtn").onclick = () => {
  const light = document.documentElement.getAttribute("data-theme") !== "light";
  if (light) document.documentElement.setAttribute("data-theme", "light");
  else document.documentElement.removeAttribute("data-theme");
  try { localStorage.setItem("theme", light ? "light" : "dark"); } catch (e) {}
};

document.getElementById("sortSel").onchange = e => { sortBy = e.target.value; renderGrid(); };

// Customer details: fill in what this phone remembered, save as they type.
(function () {
  const c = load(CUST_KEY) || {};
  if (typeof c.name === "string") document.getElementById("custName").value = c.name.slice(0, 80);
  if (typeof c.address === "string") document.getElementById("custAddress").value = c.address.slice(0, 300);
  if (c.area && DELIVERY[c.area]) document.getElementById("custArea").value = c.area;
  const save = () => store(CUST_KEY, {
    name: document.getElementById("custName").value,
    area: document.getElementById("custArea").value,
    address: document.getElementById("custAddress").value });
  for (const id of ["custName", "custArea", "custAddress"]) document.getElementById(id).addEventListener("input", save);
  document.getElementById("custArea").addEventListener("change", save);
})();

// Came back within 2 hours of sending an order: offer Restore again.
(function () {
  const last = load(LAST_KEY);
  if (last && Date.now() - last.at < LAST_TTL && !Object.keys(cart).length) {
    lastCart = last.cart; document.getElementById("sentBar").hidden = false;
  } else if (last && Date.now() - last.at >= LAST_TTL) store(LAST_KEY, null);
})();

// Two tabs share one saved cart: when another tab changes it, follow it,
// so an old tab can never send an old order.
window.addEventListener("storage", e => {
  if (e.key !== CART_KEY) return;
  cart = cleanCart(load(CART_KEY));
  renderGrid(); renderCart();
});

/* Hero photo captions quote live prices, so they follow the spreadsheet:
   a changed price updates here too, a hidden product drops its price. */
document.querySelectorAll("[data-price-of]").forEach(el => {
  const p = PRODUCTS.find(x => x.id === el.dataset.priceOf);
  el.textContent = p && !p.oos ? `${el.dataset.label} — ${rs(p.price)}` : el.dataset.label;
});

renderCats();
renderGrid();
renderCart();
