// Keto Genesis storefront — cart + WhatsApp checkout (demo: cart lives in memory for this session)
const WA_NUMBER = "923215374880";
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
let appliedVoucher = null;
let activeCat = "All";
let query = "";

const grid = document.getElementById("grid");
const catNav = document.getElementById("catNav");
const noResults = document.getElementById("noResults");
const cartCount = document.getElementById("cartCount");
const drawer = document.getElementById("cartDrawer");
const overlay = document.getElementById("cartOverlay");
const toast = document.getElementById("toast");

// Ticker — one phrase set, duplicated for a seamless loop
(function () {
  const phrases = ["Zero sugar", "Low carb", "Baked fresh to order", "Rawalpindi & Islamabad", "Free delivery on orders of Rs. 8,000 or above", "Rs. 200 off orders between Rs. 5,000 and Rs. 8,000", "Rated 4.9 on Google"];
  const seq = phrases.map(p => `<span>${p} <b>✦</b></span>`).join("");
  document.getElementById("tickerTrack").innerHTML = seq + seq;
})();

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
    activeCat = b.dataset.cat; renderCats(); renderGrid();
  });
}

function cardHTML(p) {
  const q = cart[p.id] || 0;
  const action = p.oos
    ? `<button class="add-btn oos-btn" disabled>Out of stock</button>`
    : q === 0
    ? `<button class="add-btn" data-add="${p.id}">Add to crate +</button>`
    : `<div class="stepper"><button data-dec="${p.id}" aria-label="Remove one">−</button><b>${q} in your crate</b><button data-inc="${p.id}" aria-label="Add one">+</button></div>`;
  const flag = p.oos
    ? `<span class="flag oos">Out of stock</span>`
    : p.gf
    ? `<span class="flag gf">Gluten-free</span>`
    : `<span class="flag warn">Contains gluten</span>`;
  return `<article class="pcard${p.oos ? " is-oos" : ""}">
    <div class="pcard-media" data-view="${p.id}" title="See full details">
      <img src="${p.img}" srcset="${p.imgS} 440w, ${p.img} 800w" sizes="(max-width:640px) 46vw, 320px" alt="${p.name}" loading="lazy" decoding="async">
      ${flag}
      <span class="price-tag">${rs(p.price)}</span>
    </div>
    <div class="pcard-body">
      <h3 data-view="${p.id}" title="See full details">${p.name}</h3>
      ${p.macros ? `<div class="macros">${p.macros}</div>` : ""}
      ${p.ing ? `<p class="ing"><b>${p.ingLabel || "Key ingredients"}:</b> ${p.ing}</p>` : ""}
      ${p.desc ? `<p class="desc" data-view="${p.id}" title="See full details">${p.desc}</p>` : ""}
      <div class="add-row">${action}</div>
    </div>
  </article>`;
}

function renderGrid() {
  const items = PRODUCTS.filter(p =>
    (activeCat === "All" || p.cat === activeCat) &&
    (query === "" || (p.name + " " + p.cat + " " + p.desc + " " + (p.ing || "")).toLowerCase().includes(query)));
  grid.innerHTML = items.map(cardHTML).join("");
  noResults.hidden = items.length > 0;
  grid.querySelectorAll("[data-view]").forEach(el => el.onclick = () => openProduct(+el.dataset.view));
  grid.querySelectorAll("[data-add]").forEach(b => b.onclick = () => changeQty(+b.dataset.add, 1, true));
  grid.querySelectorAll("[data-inc]").forEach(b => b.onclick = () => changeQty(+b.dataset.inc, 1));
  grid.querySelectorAll("[data-dec]").forEach(b => b.onclick = () => changeQty(+b.dataset.dec, -1));
  updateBadge();
}

function changeQty(id, delta, announce) {
  const prod = PRODUCTS.find(x => x.id === id);
  if (prod && prod.oos) return;
  cart[id] = (cart[id] || 0) + delta;
  if (cart[id] <= 0) delete cart[id];
  renderGrid(); renderCart();
  if (announce && delta > 0) {
    const p = PRODUCTS.find(x => x.id === id);
    toastMsg("In the crate: " + (p ? p.name : "item"));
  }
}

function updateBadge() { cartCount.textContent = cartQty(); }

function discount() { const s = subtotal(); return (s > DISCOUNT_OVER && s < FREE_DELIVERY_OVER) ? DISCOUNT_AMOUNT : 0; }

function deliveryInfo() {
  const area = document.getElementById("custArea").value;
  const d = DELIVERY[area]; const sub = subtotal();
  if (sub === 0) return { line: "—", note: "" };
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
  } else if (sub > DISCOUNT_OVER) {
    meter.classList.remove("free");
    fill.style.width = Math.min(100, Math.round(sub / FREE_DELIVERY_OVER * 100)) + "%";
    text.textContent = rs(DISCOUNT_AMOUNT) + " OFF applied! Add " + rs(FREE_DELIVERY_OVER - sub) + " more and delivery is FREE.";
  } else {
    meter.classList.remove("free");
    fill.style.width = Math.min(100, Math.round(sub / (DISCOUNT_OVER + 1) * 100)) + "%";
    text.textContent = sub === 0
      ? "Get " + rs(DISCOUNT_AMOUNT) + " OFF on orders above " + rs(DISCOUNT_OVER) + " — and FREE delivery at " + rs(FREE_DELIVERY_OVER) + " or above."
      : "Add " + rs(DISCOUNT_OVER + 1 - sub) + " more to unlock " + rs(DISCOUNT_AMOUNT) + " OFF.";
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
  box.querySelectorAll("[data-cinc]").forEach(b => b.onclick = () => changeQty(+b.dataset.cinc, 1));
  box.querySelectorAll("[data-cdec]").forEach(b => b.onclick = () => changeQty(+b.dataset.cdec, -1));
  document.getElementById("subTotal").textContent = rs(subtotal());
  const disc = discount();
  document.getElementById("discountRow").style.display = disc ? "" : "none";
  if (disc) document.getElementById("discountLine").textContent = "−" + rs(disc);
  const vRow = document.getElementById("voucherRow");
  if (vRow) {
    vRow.style.display = appliedVoucher ? "" : "none";
    if (appliedVoucher) document.getElementById("voucherLine").textContent = "−" + rs(appliedVoucher.value);
  }
  const d = deliveryInfo();
  document.getElementById("deliveryLine").textContent = d.line;
  document.getElementById("totalsNote").textContent = d.note;
  document.getElementById("checkoutBtn").disabled = entries.length === 0;
  renderShipMeter();
  updateBadge();
}

function openCart() { drawer.classList.add("open"); drawer.removeAttribute("inert"); drawer.setAttribute("aria-hidden", "false"); overlay.hidden = false; renderCart(); }
function closeCart() { drawer.classList.remove("open"); drawer.setAttribute("inert", ""); drawer.setAttribute("aria-hidden", "true"); overlay.hidden = true; }
document.getElementById("cartBtn").onclick = openCart;
document.getElementById("closeCart").onclick = closeCart;
overlay.onclick = closeCart;
document.addEventListener("keydown", e => { if (e.key === "Escape") closeCart(); });
document.getElementById("custArea").onchange = renderCart;

// ---- Voucher codes (Keto Spin winnings) ----
const voucherInput = document.getElementById("voucherCode");
const voucherStatus = document.getElementById("voucherStatus");
function setVoucherStatus(msg, ok) {
  if (!voucherStatus) return;
  voucherStatus.textContent = msg || "";
  voucherStatus.className = "voucher-status" + (msg ? (ok ? " ok" : " bad") : "");
}
if (voucherInput) voucherInput.addEventListener("input", () => {
  if (appliedVoucher) { appliedVoucher = null; renderCart(); }
  setVoucherStatus("");
});
const voucherApplyBtn = document.getElementById("voucherApply");
if (voucherApplyBtn) voucherApplyBtn.onclick = async () => {
  const code = voucherInput.value.trim().toUpperCase();
  if (!code) { setVoucherStatus("Please enter a voucher code first.", false); return; }
  voucherApplyBtn.disabled = true;
  setVoucherStatus("Checking your code…", true);
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    const resp = await fetch("/api/voucher/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: ctrl.signal,
      body: JSON.stringify({ code })
    });
    clearTimeout(timer);
    const j = resp.ok ? await resp.json() : null;
    if (j && j.valid) {
      appliedVoucher = { code, value: Math.max(0, Math.round(Number(j.value) || 0)) };
      setVoucherStatus("✅ " + rs(appliedVoucher.value) + " voucher applied — it comes off your total when you place the order.", true);
    } else {
      appliedVoucher = null;
      setVoucherStatus("❌ Code not valid or already used.", false);
    }
  } catch (e) {
    appliedVoucher = null;
    setVoucherStatus("❌ Couldn't check the code — please try again.", false);
  }
  voucherApplyBtn.disabled = false;
  renderCart();
};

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
  renderCart();
  document.getElementById("locStatus").textContent = "Location set ✓ — delivery area picked automatically. It will be sent with your order so the rider can find you.";
  try {
    const r = await fetch("https://nominatim.openstreetmap.org/reverse?format=json&lat=" + buyerLoc.lat + "&lon=" + buyerLoc.lng);
    const j = await r.json();
    if (j && j.display_name) document.getElementById("custAddress").value = j.display_name;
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

let leafletMap = null, pickerMarker = null, pickedLoc = null;
document.getElementById("mapBtn").onclick = () => {
  const panel = document.getElementById("mapPanel");
  const st = document.getElementById("locStatus");
  const show = panel.style.display === "none";
  if (show && !window.L) { st.textContent = "The map couldn't load — please type your address or use current location."; return; }
  panel.style.display = show ? "" : "none";
  if (show) {
    if (!leafletMap) {
      delete L.Icon.Default.prototype._getIconUrl;
      L.Icon.Default.mergeOptions({
        iconRetinaUrl: "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/images/marker-icon-2x.png",
        iconUrl: "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/images/marker-icon.png",
        shadowUrl: "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/images/marker-shadow.png"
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
  query = e.target.value.trim().toLowerCase(); renderGrid();
});

document.getElementById("checkoutBtn").onclick = async () => {
  const entries = Object.entries(cart);
  if (!entries.length) return;
  const nameEl = document.getElementById("custName");
  const phoneEl = document.getElementById("custPhone");
  const addrEl = document.getElementById("custAddress");
  const name = nameEl.value.trim();
  const phone = phoneEl.value.trim();
  const phoneClean = phone.replace(/[\s-]/g, "");
  const phoneOk = /^(\+92|92|0)?3\d{9}$/.test(phoneClean);
  const address = addrEl.value.trim();
  const mark = (el, bad) => el.classList.toggle("req-missing", bad);
  mark(nameEl, !name);
  mark(phoneEl, !phoneOk);
  mark(addrEl, !address);
  const missing = [];
  if (!name) missing.push("your name");
  if (!phoneOk) missing.push("a valid mobile number (e.g. 0321 1234567)");
  if (!address) missing.push("your address");
  if (!buyerLoc) missing.push("your pin location — tap 'Use my current location' or 'Select location on map'");
  if (missing.length) {
    document.getElementById("locStatus").textContent = "To place your order, please add: " + missing.join("; ") + ".";
    toastMsg("Please complete the required fields");
    const firstBad = !name ? nameEl : !phoneOk ? phoneEl : !address ? addrEl : document.getElementById("locBtn");
    firstBad.scrollIntoView({ behavior: "smooth", block: "center" });
    if (firstBad.focus) firstBad.focus({ preventScroll: true });
    return;
  }
  const areaKey = document.getElementById("custArea").value;
  const d = deliveryInfo();
  // Record the order and get its KGW number. This never blocks the
  // order: if the recorder is unreachable, WhatsApp still opens as before.
  const sub = subtotal();
  const discAmt = discount();
  const delEst = sub >= FREE_DELIVERY_OVER ? 0 : (DELIVERY[areaKey].min || 0);
  let orderNo = "";
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    const resp = await fetch("/api/order", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: ctrl.signal,
      body: JSON.stringify({
        name, phone, address,
        maps: "https://maps.google.com/?q=" + buyerLoc.lat + "," + buyerLoc.lng,
        items: entries.map(([id, q]) => { const p = PRODUCTS.find(x => x.id == id); return { id: +id, name: p.name, qty: q, price: p.price }; }),
        subtotal: sub, discount: discAmt, delivery: delEst, total: sub - discAmt + delEst, voucher: appliedVoucher ? appliedVoucher.code : ""
      })
    });
    clearTimeout(timer);
    if (resp.ok) { const j = await resp.json(); if (j && j.order_no) orderNo = j.order_no; }
  } catch (e) { /* recorder unreachable — the order still goes to WhatsApp */ }
  const lines = ["Assalam-o-Alaikum! I want to place an order at Keto Genesis:"];
  if (orderNo) lines.push("Order No: " + orderNo);
  lines.push("");
  entries.forEach(([id, q]) => {
    const p = PRODUCTS.find(x => x.id == id);
    lines.push(`• ${p.name} × ${q} — ${rs(p.price * q)}`);
  });
  lines.push("", "Subtotal: " + rs(subtotal()));
  const disc = discount();
  if (disc) lines.push("Discount (Rs. 5,000–8,000 offer): −" + rs(disc));
  if (appliedVoucher) {
    lines.push("Voucher (" + appliedVoucher.code + "): −" + rs(appliedVoucher.value));
    const payable = Math.max(0, sub - disc - appliedVoucher.value) + delEst;
    lines.push("Total: " + rs(payable) + (sub >= FREE_DELIVERY_OVER ? " (FREE delivery)" : areaKey === "other" ? " (delivery to be confirmed)" : " (incl. estimated delivery)"));
  }
  lines.push("Delivery (" + DELIVERY[areaKey].label + "): " + d.line);
  lines.push("Pre-order for tomorrow, please.");
  lines.push("Name: " + name);
  lines.push("Phone: " + phone);
  lines.push("Address: " + address);
  lines.push("Location: https://maps.google.com/?q=" + buyerLoc.lat + "," + buyerLoc.lng);
  const url = "https://wa.me/" + WA_NUMBER + "?text=" + encodeURIComponent(lines.join("\n"));
  window.open(url, "_blank");
};


// ---- Product popup (full WhatsApp description + macros) ----
const pOverlay = document.createElement("div");
pOverlay.className = "overlay product-overlay";
pOverlay.hidden = true;
const pModal = document.createElement("div");
pModal.className = "product-modal";
pModal.setAttribute("role", "dialog");
pModal.setAttribute("aria-modal", "true");
pModal.hidden = true;
pModal.innerHTML = `
  <button class="icon-btn pm-close" id="pmClose" aria-label="Close">✕</button>
  <div class="pm-media"><img id="pmImg" alt=""><span class="flag" id="pmFlag"></span><span class="price-tag" id="pmPrice"></span></div>
  <div class="pm-body">
    <p class="pm-cat" id="pmCat"></p>
    <h2 class="pm-name" id="pmName"></h2>
    <p class="ing pm-ing" id="pmIng"></p>
    <div class="pm-desc" id="pmDesc"></div>
    <div class="pm-macros" id="pmMacros"></div>
    <div class="add-row pm-action" id="pmAction"></div>
    <p class="pm-note">Everything is pre-order — baked fresh for the next day. Order here or on WhatsApp 0321-5374880.</p>
  </div>`;
document.body.append(pOverlay, pModal);
let pmId = null;

const MAC_LABELS = ["Net Carbs", "Total Carbs", "Calories", "Energy", "Proteins", "Protein", "Fats", "Fat", "Carbs", "Fiber", "Fibre", "Potassium", "Sodium", "Sugar", "Cals"];
function renderMacros(el, raw) {
  el.innerHTML = "";
  if (!raw) { el.style.display = "none"; return; }
  el.style.display = "";
  const segRe = new RegExp("\\b(" + MAC_LABELS.join("|") + ")\\b\\s*:?\\s*", "gi");
  String(raw).split(" · ").forEach(block => {
    block = block.trim(); if (!block) return;
    const marked = block.replace(segRe, "\u0001$1\u0002");
    const chunks = marked.split("\u0001");
    const head = (chunks[0] || "").replace(/[*:\s]+$/, "").trim();
    if (head) { const h = document.createElement("p"); h.className = "pm-mac-head"; h.textContent = head; el.appendChild(h); }
    chunks.slice(1).forEach(ch => {
      const kv = ch.split("\u0002"); if (kv.length < 2) return;
      const row = document.createElement("div"); row.className = "pm-mac-row";
      const lab = document.createElement("span"); lab.textContent = kv[0];
      const val = document.createElement("b"); val.textContent = kv[1].trim().replace(/[*]+$/, "").trim();
      row.append(lab, val); el.appendChild(row);
    });
  });
}
function fmtDesc(t) {
  const esc = String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return esc.replace(/\*([^*\n]+)\*/g, "<strong>$1</strong>").replace(/\n/g, "<br>");
}
function pmActionHTML(p) {
  const q = cart[p.id] || 0;
  if (p.oos) return `<button class="add-btn oos-btn" disabled>Out of stock</button>`;
  if (q === 0) return `<button class="add-btn" data-madd="${p.id}">Add to crate +</button>`;
  return `<div class="stepper"><button data-mdec="${p.id}" aria-label="Remove one">−</button><b>${q} in your crate</b><button data-minc="${p.id}" aria-label="Add one">+</button></div>`;
}
function refreshPmAction() {
  const p = PRODUCTS.find(x => x.id === pmId); if (!p) return;
  const box = document.getElementById("pmAction");
  box.innerHTML = pmActionHTML(p);
  box.querySelectorAll("[data-madd]").forEach(b => b.onclick = () => { changeQty(+b.dataset.madd, 1, true); refreshPmAction(); });
  box.querySelectorAll("[data-minc]").forEach(b => b.onclick = () => { changeQty(+b.dataset.minc, 1); refreshPmAction(); });
  box.querySelectorAll("[data-mdec]").forEach(b => b.onclick = () => { changeQty(+b.dataset.mdec, -1); refreshPmAction(); });
}
function openProduct(id) {
  const p = PRODUCTS.find(x => x.id === id); if (!p) return;
  pmId = id;
  const img = document.getElementById("pmImg");
  img.src = p.img; img.srcset = `${p.imgS} 440w, ${p.img} 800w`; img.alt = p.name;
  const flag = document.getElementById("pmFlag");
  flag.textContent = p.oos ? "Out of stock" : p.gf ? "Gluten-free" : "Contains gluten";
  flag.className = "flag " + (p.oos ? "oos" : p.gf ? "gf" : "warn");
  document.getElementById("pmPrice").textContent = rs(p.price);
  document.getElementById("pmCat").textContent = p.cat;
  document.getElementById("pmName").textContent = p.name;
  renderMacros(document.getElementById("pmMacros"), p.macros || "");
  const ing = document.getElementById("pmIng");
  ing.innerHTML = p.ing ? `<b>${p.ingLabel || "Key ingredients"}:</b> ${p.ing}` : ""; ing.style.display = p.ing ? "" : "none";
  document.getElementById("pmDesc").innerHTML = fmtDesc(p.fullDesc || p.desc || "");
  refreshPmAction();
  pOverlay.hidden = false; pModal.hidden = false;
  requestAnimationFrame(() => pModal.classList.add("open"));
  document.body.style.overflow = "hidden";
}
function closeProduct() {
  pModal.classList.remove("open");
  pOverlay.hidden = true; pModal.hidden = true;
  document.body.style.overflow = "";
  pmId = null;
}
document.getElementById("pmClose").onclick = closeProduct;
pOverlay.onclick = closeProduct;
document.addEventListener("keydown", e => { if (e.key === "Escape" && pmId !== null) closeProduct(); });

renderCats();
renderGrid();
renderCart();
