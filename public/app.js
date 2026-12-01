/* ------------------------------------------------------------------
   Keto Genesis menu site.

   menu.json ships with the page, so browsing, filtering and search all
   run in the browser with no network calls. Only the Ask button talks
   to the Worker, and the site stays fully usable if that ever fails.
   ------------------------------------------------------------------ */

const $ = (id) => document.getElementById(id);

// config.js declares these. If it failed to load, keep the menu working
// rather than throwing a ReferenceError and rendering nothing.
const CFG_NUMBER = typeof ORDER_NUMBER === "string" ? ORDER_NUMBER : "";
const CFG_ASK = typeof ASK_URL === "string" ? ASK_URL : "";

let MENU = [];
let activeCat = "All";
let cart = [];

// "default" | "price-asc" | "price-desc". "default" means catalogue order
// while browsing and best-match order while searching — see applySort().
let sortMode = "default";

// The items the Worker last handed back from Ask, or null. Kept so that
// changing the sort after an Ask re-sorts THOSE results instead of
// silently dropping back to whatever the local search finds for the same
// text. Cleared by anything that supersedes an answer: a keystroke, a
// category change.
let askRows = null;

// Bumped on every new question and on every keystroke. A reply whose
// ticket no longer matches is stale and gets discarded, so overlapping
// or out-of-order responses can never overwrite a newer one.
let askTicket = 0;

// False while the customer is actively typing. Only the wording of the
// hint depends on it: "nothing matched" is a claim about a finished
// query, and word count was a poor proxy for finished. Idle time is the
// direct measure, so "alm" on the way to "almond" never flashes a
// failure. The grid itself never waits on this.
let settled = true;
let settleTimer;

const rs = (n) => "Rs " + n.toLocaleString("en-PK");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ---------- theme ----------
   public/theme-init.js already set the initial theme before paint (it is
   its own file rather than an inline block because the CSP forbids
   inline scripts — see the comment in that file). Here we wire the
   toggle button and remember the choice. If the
   visitor never taps the button, we keep following their OS setting even
   if it changes mid-visit (e.g. an auto night switch). Once they choose
   manually, that wins and persists. localStorage works here because this
   is a real page on Cloudflare, not a sandboxed artifact. */
function initTheme() {
  const btn = $("theme");
  if (!btn) return;

  const apply = (dark) =>
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");

  btn.addEventListener("click", () => {
    const dark = document.documentElement.getAttribute("data-theme") !== "dark";
    apply(dark);
    try { localStorage.setItem("theme", dark ? "dark" : "light"); } catch {}
  });

  // No OS-following: the dark bakehouse look is the brand default (see
  // theme-init.js), and the light theme is a choice the visitor makes.
}

/* ---------- boot ---------- */
async function boot() {
  initTheme();
  try {
    const res = await fetch("menu.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(res.status);
    MENU = await res.json();
  } catch {
    $("list").innerHTML =
      '<p class="empty">The menu could not load.<br>Please refresh the page.</p>';
    return;
  }

  // Restore before anything renders, and reconcile before anything is
  // shown or priced, so a stale line never reaches the screen at all.
  cart = loadCart();
  reconcileCart();

  const cats = ["All", ...new Set(MENU.map((m) => m.cat))];
  $("chips").innerHTML = cats.map((c) =>
    `<button class="chip" aria-pressed="${c === "All"}" data-cat="${esc(c)}">${esc(c)}</button>`
  ).join("");
  initChipScroll();

  $("askBtn").hidden = !CFG_ASK;
  setHint(false);
  $("waPlain").href = `https://wa.me/${CFG_NUMBER}`;
  $("waHero").href = `https://wa.me/${CFG_NUMBER}`;
  initDelivery();
  fillCollage();

  // Came back after sending: offer the way back instead of a refilled cart.
  if (cart.length === 0 && loadLast()) $("sent").hidden = false;

  render();
  renderCart();
}

/* ---------- category row ----------
   The chip row scrolls horizontally, but its scrollbar is hidden, so
   nothing indicated that more categories existed past the right edge —
   the row just appeared to end. CSS draws a fade there whenever .more is
   set; this decides when that is true.

   "More to the right" rather than "is scrollable", so the fade clears
   once the customer reaches the end and never shows at all on a screen
   wide enough to fit every chip. The 2px slack absorbs the fractional
   scroll positions browsers report at high zoom or on retina displays,
   which would otherwise leave the fade stuck on at the end of the row. */
function initChipScroll() {
  const row = $("chips");
  if (!row) return;

  const update = () => {
    const more = row.scrollWidth - row.clientWidth - row.scrollLeft > 2;
    row.classList.toggle("more", more);
  };

  row.addEventListener("scroll", update, { passive: true });
  addEventListener("resize", update);
  update();
}

/* ---------- local search ----------
   Scored, not all-or-nothing. Requiring every word to appear meant
   "sugar free" matched nothing: some items say "no added sugar", others
   say "gluten-free", none say both. This mirrors the Worker's scoring so
   typing and pressing Ask surface the same items.                     */
const STOPWORDS = new Set([
  "aap", "aapka", "about", "above", "acha", "achi", "after", "again",
  "against", "agar", "alaikum", "all", "and", "any", "anyone", "anything",
  "apka", "are", "aren", "ask", "assalam", "aur", "availability",
  "available", "baji", "bata", "batao", "because", "been", "before",
  "being", "below", "between", "bhai", "bhej", "both", "but", "buy",
  "buying", "can", "chahie", "chahiye", "cost", "costs", "couldn", "dedo",
  "deliver", "delivery", "dena", "deni", "did", "didn", "does", "doesn",
  "doing", "don", "down", "during", "each", "everything", "few", "for",
  "from", "further", "get", "give", "got", "had", "hadn", "hai", "hain",
  "hamara", "hamari", "has", "hasn", "have", "haven", "having", "hello",
  "her", "here", "hers", "herself", "hey", "him", "himself", "his", "hoga",
  "hogi", "hoon", "hota", "hoti", "how", "hum", "into", "isn", "its",
  "itself", "just", "kab", "kahan", "kaisa", "kaise", "kar", "karo",
  "kaun", "kaunsa", "kia", "kindly", "kitna", "kitne", "kitni", "know",
  "koi", "konsa", "kuch", "kuchh", "kya", "lekin", "lena", "leni", "look",
  "looking", "madam", "main", "many", "mein", "mera", "meri", "mightn",
  "mil", "milega", "milegi", "milta", "milti", "more", "most", "much",
  "mujhe", "mustn", "myself", "nahi", "nahin", "need", "needn", "needs",
  "nor", "not", "now", "off", "once", "only", "order", "ordering",
  "orders", "other", "our", "ours", "ourselves", "out", "over", "own",
  "phir", "please", "price", "prices", "pricing", "purchase", "question",
  "raha", "rahi", "rate", "rates", "sab", "sabhi", "sakta", "sakti",
  "salam", "same", "send", "shan", "she", "should", "shouldn", "show",
  "sir", "some", "someone", "something", "such", "tell", "tha", "than",
  "thank", "thanks", "that", "the", "theek", "their", "theirs", "them",
  "themselves", "then", "there", "these", "they", "thi", "thik", "this",
  "those", "through", "too", "tum", "tumhara", "under", "until", "very",
  "wala", "walaikum", "walay", "wali", "want", "wants", "was", "wasn",
  "were", "weren", "what", "when", "where", "which", "while", "who",
  "whom", "why", "will", "with", "woh", "wouldn", "yeh", "you", "your",
  "yours", "yourself", "yourselves", "zara"
]);

/* Normalise before matching: lowercase, then treat any punctuation as a
   space. Without this, "brownie?" and "sugar-free" both scored zero,
   because the query term kept its trailing "?" or its hyphen while the
   text did not. \p{L}/\p{N} keep letters and digits of ANY script, so
   Urdu descriptions would survive this unchanged.                    */
/* Fraction of a query's meaningful terms an item must match to count as
   a hit at all. See the coverage note at the bottom of the scorer. */
const MIN_COVERAGE = 0.7;

/* Words that name the business rather than a product. Every item here is
   keto, so these narrow nothing and are stripped from a query before it
   is scored. Whole words only.

   "genesis" is deliberately NOT here. On its own it is far more likely
   to be someone looking for the business than for a product, and
   returning all 77 items would answer a question they did not ask. Left
   out, it matches nothing and the no-match fallback shows the menu with
   an explanation, which is the better shape for that case. */
const BRAND = new Set(["keto", "ketogenesis"]);

function norm(text) {
  return String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function scoreItem(item, query) {
  let q = norm(query);
  if (!q) return 1;

  // A bare "keto" search returned 72 of 77 items. The 5 it dropped (the
  // Vanilla Sponge Cake, the 19-B Special Soup and three others) were
  // missing only because their names never happen to say "keto" — a
  // naming artefact, not a search result. Everything on this menu is
  // keto, so the word narrows nothing and the honest response to it is
  // the whole catalogue.
  //
  // Stripping here rather than adding it to STOPWORDS is deliberate:
  // that list is consulted below the whole-phrase check, and the
  // `words.length ? words : raw` fallback puts the word straight back
  // when it is the entire query, so neither reaches this case.
  //
  // It also stops the brand word acting as a free coverage point. With
  // it counted, "keto almond flour bread" cleared the floor below on
  // only two of its three real words and returned 12 items instead of 2.
  q = q.split(/\s+/).filter((w) => !BRAND.has(w)).join(" ");
  if (!q) return 1;          // nothing but brand words: match everything

  const name = norm(item.name);
  // `alt` holds the text dedupe() merged away from a cross-listed copy:
  // its category and whichever description lost the card. Searchable but
  // never rendered, so collapsing the duplicate card costs no matches.
  const hay = norm(`${item.name} ${item.desc} ${item.cat} ${item.alt || ""}`);

  // Gated to 3+ chars: below that, hay.includes(q) matches almost every
  // item (nearly everything contains a given single letter), so a 1-2
  // char query would score ~everything 100 instead of falling through to
  // the empty-terms path below and correctly matching nothing yet.
  if (q.length > 2 && hay.includes(q)) return 100;   // whole phrase present

  // Drop filler words. If the query is nothing but filler, fall back to
  // the raw words so a customer still gets something rather than nothing.
  // 3+ chars: two-letter fragments match inside unrelated words
  // ("do" inside "alfredo"). Short queries are already handled above
  // by the whole-phrase check.
  const raw = q.split(/\s+/).filter((w) => w.length > 2);
  const words = raw.filter((w) => !STOPWORDS.has(w));
  const terms = words.length ? words : raw;
  if (!terms.length) return 0;

  let s = 0;
  let hits = 0;
  for (const w of terms) {
    if (name.includes(w)) { s += 2; hits += 1; }
    else if (hay.includes(w)) { s += 1; hits += 1; }
  }

  // Coverage floor. Summing per-term hits with no floor meant an item
  // matching one term out of three ranked alongside one matching all
  // three, so "almond milk" returned 16 items on the strength of
  // "almond" alone while nothing on the menu was almond milk. Requiring
  // most of the query to land turns that into an honest miss.
  //
  // At 0.7 a two- or three-word query needs every word, and a four-word
  // query needs three of them. Raised from 0.6 because two thirds
  // cleared that bar: "sugar free coffee" still returned six items on
  // "sugar" and "free" alone, none of them coffee. Single-word queries
  // are unaffected, and the whole-phrase check above short-circuits
  // before this.
  if (hits / terms.length < MIN_COVERAGE) return 0;
  return s;
}

/* ---------- cross-listed items ----------
   Four products are filed under two categories each: the Pizza is in
   both Savoury Stuff and Italian Cuisine, and the Zera Biscuits, Silky
   Chocolate Spread and Tea Creamer are each in two as well. That is
   correct in the catalogue — someone browsing Italian Cuisine should
   find the pizza there — but it means the "All" view was rendering the
   same product twice, and the two cards behaved as two different
   products all the way into the WhatsApp message.

   MERGED, not first-wins. The two copies carry the same price and the
   same macros but DIFFERENT descriptions, written for their own section:
   the pizza reads "Personal-size keto pizza" under Savoury Stuff and
   "Juicy chicken, melted cheese, herbs and condiments on a coconut-flour
   crust" under Italian Cuisine. Simply keeping the first would show the
   thinner of the two AND drop the other's words out of the search index,
   so "chicken", "melted cheese" and "italian" would all stop finding the
   pizza in the All view. So:

     - the longer description wins the card, being the more informative
       one in all four cases here;
     - the discarded description and the second category are kept in
       `alt`, which is never rendered but IS part of the search haystack,
       so every word that used to match still matches.

   Keyed on name, so it only ever collapses the same product. First
   occurrence holds the position, which keeps catalogue order intact.
   Within a single category there is nothing to collapse, so this is a
   no-op when a chip is active — each category page keeps its own copy.

   The real fix is one row per product in catalogue.xlsx, and this stays
   correct if that ever happens: with nothing to merge it just passes
   rows through. */
function dedupe(rows) {
  const out = [];
  const at = new Map();                       // name -> index in out
  for (const m of rows) {
    const i = at.get(m.name);
    if (i === undefined) {
      at.set(m.name, out.length);
      out.push({ ...m, alt: [] });
      continue;
    }
    const keep = out[i];
    keep.alt.push(m.cat);                     // the other section's name
    if ((m.desc || "").length > (keep.desc || "").length) {
      keep.alt.push(keep.desc);               // demote, never delete
      keep.desc = m.desc;
    } else {
      keep.alt.push(m.desc);
    }
    // Fill any gap the first copy happened to have. The build gives both
    // rows of a cross-listed product the same photo, since they share a
    // name, so this only matters if the sheet ever sets an image column
    // on one row and not the other.
    if (!keep.macros && m.macros) { keep.macros = m.macros; keep.serving = m.serving; }
    if (!keep.image && m.image) keep.image = m.image;
  }
  return out.map((m) => ({ ...m, alt: m.alt.filter(Boolean).join(" ") }));
}

/* ---------- sort ----------
   Copy before sorting: the array handed in is sometimes the pool itself,
   and sorting in place would quietly reorder it for every later render.

   "default" is two different orders depending on context, which is why it
   is a no-op here rather than a sort of its own. With no query it is the
   order the catalogue is written in — related items sit together, which
   is how a menu is meant to read. With a query it is the score order
   render() already produced, best match first. Price sorting replaces
   whichever of those applied.

   Sorting is stable, so equal prices keep their previous relative order:
   the two Rs 1,350 items stay in menu order rather than shuffling
   between renders. */
function applySort(rows) {
  if (sortMode === "price-asc") return [...rows].sort((a, b) => a.price - b.price);
  if (sortMode === "price-desc") return [...rows].sort((a, b) => b.price - a.price);
  return rows;
}

function macroStrip(m, serving) {
  if (!m) return "";
  const label = { carbs: "carbs", fat: "fat", protein: "protein", kcal: "energy" };
  const parts = Object.entries(m).map(([k, v]) =>
    `<b><i>${label[k] || esc(k)}</i> ${v}${k === "kcal" ? " kcal" : "g"}</b>`);
  if (serving) parts.push(`<b><i>per</i> ${esc(serving)}</b>`);
  return `<p class="macros">${parts.join("")}</p>`;
}

/* Shown on any product that has no photo yet. Its own class rather than
   just a different src: a real photo should fill the frame, but the logo
   has to sit inside it whole, so the two are styled differently. Dropping
   a correctly named file into public/img replaces it on the next deploy;
   see tools/build_menu.mjs for the naming rule. */
const PLACEHOLDER = "img/placeholder.webp";
// Real photos carry the product name as alt text so Google Images can
// match them to searches; the logo stand-in stays alt="" because it is
// decoration, not a picture of the product.

/* Resized copies come from tools/build_menu.mjs: image_sm (240px) for the
   76px phone thumbnail, image (720px) for the wide laptop card. The browser
   picks one from srcset, so a phone never downloads the big one.

   The first card is the largest thing on screen when the page opens
   (PageSpeed's "LCP"), so it loads straight away at high priority; the
   rest stay lazy and load as they scroll into view. */
function card(m, i) {
  // The first two photos are on screen at load, so they skip lazy
  // loading. No fetchpriority boost: the hero headline is the largest
  // thing on the first screen now, and the fonts matter more than these.
  const load = i < 2 ? 'loading="eager"' : 'loading="lazy"';
  const src = m.image_sm
    ? `src="${esc(m.image_sm)}" srcset="${esc(m.image_sm)} 240w, ${esc(m.image)} 720w"
       sizes="(min-width:900px) 340px, (min-width:600px) 300px, 80px"`
    : `src="${esc(m.image || "")}"`;
  const img = m.image
    ? `<img class="thumb" ${src} alt="${esc(m.name)}" ${load} decoding="async">`
    : `<img class="thumb ph" src="${PLACEHOLDER}" alt="" ${load} decoding="async">`;
  return `<article class="item">
  <div class="media">${img}<span class="price" aria-hidden="true">${rs(m.price)}</span></div>
  <div class="body">
    <div class="row">
      <h3 class="name">${esc(m.name)}</h3>
      <span class="price">${rs(m.price)}</span>
    </div>
    ${m.desc ? `<p class="desc">${esc(m.desc)}</p>` : ""}
    ${macroStrip(m.macros, m.serving)}
    <button class="add" data-name="${esc(m.name)}" data-cat="${esc(m.cat)}"
            data-price="${m.price}">Add to order</button>
  </div>
</article>`;
}

/* ---------- delivery ----------
   Areas and charges come from DELIVERY in config.js. The quote is a
   range ("Rs 200 to Rs 300"): the exact charge is confirmed on WhatsApp,
   and the message says so, so nobody is held to a number the site
   guessed. */
const DLV = (typeof DELIVERY === "object" && DELIVERY && Array.isArray(DELIVERY.areas))
  ? DELIVERY : { freeOver: 0, areas: [] };
const CUST_KEY = "customer";

function areaById(id) { return DLV.areas.find((a) => a.id === id) || DLV.areas[0]; }

function deliveryQuote(sub, area) {
  if (!sub) return { line: "", note: "" };
  if (DLV.freeOver && sub > DLV.freeOver)
    return { line: "FREE", note: `Orders over ${rs(DLV.freeOver)} get free delivery.` };
  if (!area || area.min == null)
    return { line: "To confirm", note: "We'll confirm the delivery charge for your area on WhatsApp." };
  return { line: `${rs(area.min)} to ${rs(area.max)}`,
           note: "The exact charge for your area is confirmed on WhatsApp before payment." };
}

function initDelivery() {
  $("custArea").innerHTML = DLV.areas.map((a) =>
    `<option value="${esc(a.id)}">${esc(a.label)}</option>`).join("");
  $("deliveryList").innerHTML = DLV.areas.map((a) => a.min == null
      ? `<li>${esc(a.label)}: confirmed on WhatsApp</li>`
      : `<li>${esc(a.label)}: ${rs(a.min)} to ${rs(a.max)}</li>`).join("")
    + (DLV.freeOver ? `<li>Orders over ${rs(DLV.freeOver)}: FREE delivery</li>` : "");

  // Remembered on this phone only, so a returning customer does not
  // retype their address. Never sent anywhere except inside their own
  // WhatsApp message.
  try {
    const c = JSON.parse(localStorage.getItem(CUST_KEY) || "{}");
    if (typeof c.name === "string") $("custName").value = c.name.slice(0, 60);
    if (typeof c.address === "string") $("custAddress").value = c.address.slice(0, 300);
    if (DLV.areas.some((a) => a.id === c.area)) $("custArea").value = c.area;
  } catch {}

  for (const id of ["custName", "custArea", "custAddress"]) {
    $(id).addEventListener("input", () => {
      try {
        localStorage.setItem(CUST_KEY, JSON.stringify({
          name: $("custName").value, area: $("custArea").value, address: $("custAddress").value }));
      } catch {}
      renderCart();
    });
  }
}

/* ---------- laptop photo collage ----------
   Only on wide screens, and only after the menu is in, so phones never
   download these. The collage box already has its final size in CSS. */
function fillCollage() {
  if (!matchMedia("(min-width:900px)").matches) return;
  const withPhoto = MENU.filter((m) => m.image);
  const picks = [];
  for (const re of [/pizza/i, /chocolate|cake/i, /bread|roti/i]) {
    const hit = withPhoto.find((m) => re.test(m.name) && !picks.includes(m));
    if (hit) picks.push(hit);
  }
  for (const m of withPhoto) if (picks.length < 3 && !picks.includes(m)) picks.push(m);
  $("collage").insertAdjacentHTML("afterbegin", picks.slice(0, 3).map((m, i) =>
    `<figure class="photo p${i + 1}"><img src="${esc(m.image)}" alt="" decoding="async"
       ${i ? 'fetchpriority="low"' : ""}><figcaption>${esc(m.name)} · ${rs(m.price)}</figcaption></figure>`
  ).join(""));
}

/* Distinguishing a search from a question.

   Word count alone was wrong: "sugar free chocolate brownie box" is five
   words and a perfectly good product search, but it was being treated as
   a question and the menu stopped filtering.

   So results decide first. If the query matches anything it was a search,
   however long it is, and the matches are shown.

   Only when it matches NOTHING do we choose between two failures:

     "Nothing matches"  - a finished search that failed. Correct for a
                          single typed-out word like "xyzzyplugh".
     keep the menu up   - the customer is mid-sentence. Correct for "do y"
                          on the way to "do you have anything sweet", and
                          for anything containing a question mark.

   Getting this wrong is what made the page feel broken: filtering every
   keystroke of a question flashed "Nothing matches" on nine of twenty-six
   keystrokes.                                                          */
function stillComposing(q) {
  if (q.includes("?")) return true;                    // clearly a question
  if (q.length < 3) return true;                       // barely started
  if (q.split(/\s+/).filter(Boolean).length > 1) return true;   // mid-sentence
  // A lone filler word ("kya", "price", "what") is the first word of a
  // question, not a search that failed.
  return norm(q).split(/\s+/).every((t) => t.length < 3 || STOPWORDS.has(t));
}

/* The grid and the message are now two separate decisions, which is why
   stillComposing() no longer gates what gets rendered.

   Which items to show: matches when there are any, the full pool
   otherwise. Never empty, no criteria required. A blank grid was the
   worst outcome available — it told someone we had nothing when the
   honest position was that this particular wording found nothing.

   Whether to say so: debounced, and suppressed while the query still
   looks like a half-formed question. Getting that wrong now costs a
   mistimed line of text instead of a blanked menu. */
function setHint(mode, q) {
  const hint = $("hint");

  if (mode === "fallback") {
    hint.textContent = `Nothing matched \u201C${q}\u201D. Showing the full menu`
      + (CFG_ASK ? ", or press Ask for a written answer." : ".");
    return;
  }

  // Four states, not three: questionMode can now be reached with the Ask
  // feature switched off, and telling someone to press a button that is
  // not on the page would be worse than the blank menu this replaced.
  const questionMode = mode === "question";
  hint.textContent =
    questionMode && CFG_ASK ? "That looks like a question. Press Ask."
    : questionMode ? "Keep typing to filter the menu."
    : CFG_ASK ? "Typing filters instantly. Press Ask for a written answer."
    : "Type to filter the menu instantly.";
}

function render(rows) {
  // Nothing to render against. boot() has already put a "could not load"
  // message in the list, and rendering an empty grid over it would leave
  // a blank page with no explanation. Reachable from the sort control and
  // from typing, both of which stay live after a failed menu fetch.
  if (!MENU.length) return;

  const q = $("q").value.trim();
  let mode = "normal";
  let fellBack = false;

  if (rows) {
    // Handed to us by Ask. The Worker retrieves from the same catalogue,
    // duplicates included, so it needs the same collapsing the pool gets.
    rows = dedupe(rows);
  } else {
    const pool = dedupe(
      MENU.filter((m) => activeCat === "All" || m.cat === activeCat));
    if (!q) {
      rows = pool;                                    // browsing: catalogue order
    } else {
      rows = pool
        .map((m) => ({ m, s: scoreItem(m, q) }))      // searching: best first
        .filter((r) => r.s > 0)
        .sort((a, b) => b.s - a.s)
        .map((r) => r.m);

      if (!rows.length) {
        // The one rule: never render an empty grid. Whether this reads as
        // a question, a typo or a product we do not carry, the useful
        // response is the same — put the menu back and say why.
        rows = pool;
        fellBack = true;
        mode = stillComposing(q) ? "question"
             : settled ? "fallback"
             : "normal";     // mid-word: no claim yet, just the menu
      }
    }
  }

  setHint(mode, q);

  // A count belongs to a result set. Labelling the fallback "77 items"
  // was the part that actively misled: it read as a confident answer to
  // a query that had in fact matched nothing.
  $("count").textContent = !fellBack && q && rows.length
    ? `${rows.length} item${rows.length > 1 ? "s" : ""}` : "";

  // Say what "default" currently means. Ranked by relevance only when a
  // query actually filtered something; the no-match fallback puts the
  // menu back in catalogue order, so it must not claim to be a ranking.
  //
  // Guarded for the same reason CFG_ASK is at the top of this file: this
  // site is deployed by editing one file at a time, so there is a window
  // where this script is live against the previous index.html. Without
  // the guard that window is a blank menu rather than a missing control.
  const sortEl = $("sort");
  const def = sortEl && sortEl.querySelector('option[value="default"]');
  if (def) def.textContent = q && !fellBack ? "Best match" : "Menu order";

  $("list").innerHTML = applySort(rows).map(card).join("");
}

/* ---------- order ----------
   The cart survives a reload. On a phone, tabbing away to check something
   and coming back is completely normal, and losing a half-built order to
   that is the kind of thing people do not retry — they just leave.

   Persisting it introduces a problem that did not exist while the cart was
   in memory: a saved order can outlive a catalogue update. Someone leaves
   the tab open for a week, the .xlsx is republished with new prices, and
   the WhatsApp message quotes figures nobody honours any more. So the
   saved cart is never trusted as-is; reconcileCart() rebuilds every line
   against the menu that actually loaded. */
const CART_KEY = "cart";

function saveCart() {
  try { localStorage.setItem(CART_KEY, JSON.stringify(cart)); } catch {}
}

/* Anything in storage is untrusted input: it may be from an older version
   of this code, hand-edited, or corrupt. Validate shape rather than
   assuming, and fall back to an empty cart on anything unexpected. */
function loadCart() {
  try {
    const raw = JSON.parse(localStorage.getItem(CART_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((c) => c && typeof c.name === "string"
                       && Number.isFinite(+c.qty) && +c.qty > 0)
      .map((c) => ({ name: c.name, cat: String(c.cat || ""), price: +c.price,
                     qty: Math.min(99, Math.floor(+c.qty)) }));
  } catch { return []; }
}

/* Price and existence both come from the live menu, never from storage.
   A line whose product has been removed from the catalogue is dropped
   rather than kept at its old price — quoting a discontinued item is
   worse than silently losing it.

   Matching on name alone, not name + category. A cross-listed product
   used to match only the copy whose category happened to be saved, so
   the same pizza added from Savoury Stuff and from Italian Cuisine
   became two lines quoting the same product twice on WhatsApp. Merging
   here rather than only at the Add button also repairs any cart already
   saved in that state — those carts exist on real phones right now, and
   two lines with the same name would otherwise leave the second one's
   +/- buttons inert, since findIndex always lands on the first. */
function reconcileCart() {
  const merged = new Map();
  for (const c of cart) {
    const live = MENU.find((m) => m.name === c.name);
    if (!live) continue;                       // discontinued: drop the line
    const prev = merged.get(c.name);
    merged.set(c.name, {
      name: live.name,
      cat: live.cat,
      price: live.price,
      qty: Math.min(99, (prev ? prev.qty : 0) + c.qty),
    });
  }
  cart = [...merged.values()];
}

function setPanel(open) {
  $("panel").hidden = !open;
  $("tally").setAttribute("aria-expanded", String(open));
}

function renderCart() {
  const n = cart.reduce((s, c) => s + c.qty, 0);
  const total = cart.reduce((s, c) => s + c.qty * c.price, 0);

  // Any new line means a new order is being built, so the "sent" notice
  // for the previous one has done its job.
  if (n > 0) setSent(false);
  const sentShown = !$("sent").hidden;

  $("bar").classList.toggle("up", n > 0 || sentShown);
  $("barrow").hidden = n === 0;
  $("cartN").textContent = `${n} item${n === 1 ? "" : "s"} in your order`;
  $("cartT").textContent = rs(total);

  $("lines").innerHTML = cart.map((c) => `<li class="line">
      <span class="ln">${esc(c.name)}</span>
      <span class="lt">${rs(c.qty * c.price)}</span>
      <span class="qty">
        <button class="q" data-op="dec" data-name="${esc(c.name)}"
                type="button" aria-label="One fewer ${esc(c.name)}">&minus;</button>
        <span class="qn">${c.qty}</span>
        <button class="q" data-op="inc" data-name="${esc(c.name)}"
                type="button" aria-label="One more ${esc(c.name)}">+</button>
        <button class="rm" data-op="rm" data-name="${esc(c.name)}"
                type="button" aria-label="Remove ${esc(c.name)}">&times;</button>
      </span>
    </li>`).join("");

  // Nothing left to review, so the panel must not stay open behind the
  // bar as it slides away.
  if (!n) setPanel(false);

  const area = areaById($("custArea").value);
  const quote = deliveryQuote(total, area);
  $("subT").textContent = rs(total);
  $("delT").textContent = quote.line;
  $("delNote").textContent = quote.note;
  renderShip(total);

  const name = $("custName").value.trim();
  const address = $("custAddress").value.trim();
  const lines = cart.map((c) => `- ${c.name} x${c.qty} — ${rs(c.qty * c.price)}`);
  const text = "Assalam o Alaikum! I'd like to place this order:\n\n"
    + lines.join("\n") + `\n\nSubtotal: ${rs(total)}`
    + (area ? `\nDelivery (${area.label}): ${quote.line}` : "")
    + "\nPre-order for tomorrow, please."
    + (name ? `\nName: ${name}` : "")
    + (address ? `\nAddress: ${address}` : "");
  $("go").href = `https://wa.me/${CFG_NUMBER}?text=${encodeURIComponent(text)}`;

  // Every mutation path ends here, so this is the one place that needs to
  // persist. Keeping it single-sited is why no caller has to remember to.
  saveCart();
}

function renderShip(sub) {
  const box = $("ship");
  if (!DLV.freeOver) { box.hidden = true; return; }
  const free = sub > DLV.freeOver;
  box.classList.toggle("free", free);
  // Set through the CSSOM, which the CSP allows (a style="" attribute in
  // markup would be blocked by style-src 'self').
  $("shipFill").style.width = (free ? 100 : Math.min(100, Math.round(sub / DLV.freeOver * 100))) + "%";
  $("shipText").textContent = free
    ? "FREE delivery unlocked."
    : `Add ${rs(DLV.freeOver - sub + 1)} more for FREE delivery.`;
}

/* ---------- ask ----------
   Models reach for markdown however firmly the prompt says not to; the
   WhatsApp version of this project emitted "**Rs 450**" regularly. Escape
   first so any real HTML is neutralised, then turn the leftover literal
   asterisks into emphasis. Doing it in that order keeps it XSS-safe. */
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
  $("answer").innerHTML =
    `<div class="answer"><span class="who">Keto Genesis</span>${html}</div>`;
  revealAnswer();
}

/* The answer renders below the sticky bar but above the list. If the
   customer asked while scrolled down the page, it would appear
   off-screen and only the list would visibly change. Scroll it into
   view, allowing for the sticky bar's height. */
function revealAnswer() {
  const el = $("answer");
  const bar = document.querySelector(".askbar");
  const top = el.getBoundingClientRect().top;
  const offset = (bar ? bar.getBoundingClientRect().height : 0) + 12;
  if (top < offset || top > window.innerHeight * 0.6) {
    window.scrollBy({ top: top - offset, behavior: "smooth" });
  }
}

async function ask() {
  const q = $("q").value.trim();
  if (!q || !CFG_ASK) return;

  const ticket = ++askTicket;
  $("askBtn").disabled = true;
  bubble('<span class="dots"><span></span><span></span><span></span></span>');

  try {
    const res = await fetch(CFG_ASK, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ q }),
    });
    const data = await res.json();
    if (ticket !== askTicket) return;      // superseded; drop this reply

    // An error from the Worker still parses as JSON, so `res.json()`
    // succeeding is not the same as the request having worked. Without
    // this check a 403 or 400 fell through to the line below: the
    // customer was told "Here are the closest matches" while `data.items`
    // was undefined, so nothing re-rendered and the sentence pointed at a
    // menu that had not changed.
    if (!res.ok || data.error) {
      bubble("We couldn't answer that just now. The menu below still works, "
           + "or message us on WhatsApp.");
      return;                              // `finally` still frees the button
    }

    bubble(data.answer
      ? formatAnswer(data.answer)
      : "Here are the closest matches from our menu.");

    if (Array.isArray(data.items) && data.items.length) {
      setCategory("All");          // results can span categories
      askRows = data.items;        // so a later re-sort keeps them
      render(askRows);
    }
  } catch {
    if (ticket === askTicket) {
      bubble("We couldn't answer that just now. The menu below still works, "
           + "or message us on WhatsApp.");
    }
  } finally {
    if (ticket === askTicket) $("askBtn").disabled = false;
  }
}

/* ---------- events ---------- */
$("q").addEventListener("input", () => {
  const q = $("q").value.trim();
  $("askBtn").disabled = !q;
  askTicket++;                  // invalidate any reply still in flight
  $("answer").innerHTML = "";   // an old answer must not outlive its question
  askRows = null;               // nor the items that answer was about

  // Filtering stays synchronous — only the "nothing matched" wording
  // waits for the typing to stop.
  settled = false;
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => { settled = true; render(); }, 400);

  render();                     // render() sets the hint from what it decided
});
$("q").addEventListener("keydown", (e) => {
  // Guard on the button's own state: Enter would otherwise bypass it.
  if (e.key === "Enter" && !$("askBtn").disabled) ask();
});
$("askBtn").addEventListener("click", ask);

/* Re-render rather than re-sorting the DOM: render() is cheap at this
   catalogue size and it is the single place that decides what is on
   screen. Passing askRows back in is what stops a sort from throwing
   away an Ask result — with plain render() the same text would be re-run
   through the local search instead, which finds a different set.

   Guarded: boot() is the last statement in this file, so an unguarded
   listener on markup that isn't there yet would throw before the menu
   ever renders. Sorting is a convenience; browsing is the site. */
/* An image is the one thing on a card that can still fail after the card
   has rendered. A missing file would otherwise leave the browser's broken
   image icon in place, and because every unphotographed product points at
   the same stand-in, one missing file would do that to every card at
   once. Dropping the element instead falls back to the text-only card the
   site had before photos existed.

   Capture phase because `error` does not bubble, and one listener on the
   container rather than 73 on the images, which are replaced on every
   render. */
$("list").addEventListener("error", (e) => {
  const el = e.target;
  if (el && el.tagName === "IMG" && el.classList.contains("thumb")) el.remove();
}, true);

if ($("sort")) {
  $("sort").addEventListener("change", (e) => {
    sortMode = e.target.value;
    render(askRows);
  });
}

function setCategory(cat) {
  activeCat = cat;
  [...$("chips").children].forEach((c) =>
    c.setAttribute("aria-pressed", c.dataset.cat === cat));
}

$("chips").addEventListener("click", (e) => {
  const b = e.target.closest(".chip");
  if (!b) return;
  setCategory(b.dataset.cat);
  askRows = null;               // browsing again, not reading an answer
  render();
});

$("list").addEventListener("click", (e) => {
  const b = e.target.closest(".add");
  if (!b) return;
  // Name only, never name + category: the four cross-listed products
  // are one product each, however the customer navigated to them.
  const found = cart.find((c) => c.name === b.dataset.name);
  if (found) found.qty++;
  else cart.push({ name: b.dataset.name, cat: b.dataset.cat,
                   price: +b.dataset.price, qty: 1 });
  b.textContent = "Added ✓";
  setTimeout(() => (b.textContent = "Add to order"), 900);
  renderCart();
});

$("tally").addEventListener("click", () => setPanel($("panel").hidden));

/* One delegated handler for all three controls. Lines are matched on
   name, the same key the Add button uses, rather than on an
   index — indices shift the moment a line is removed, and the markup is
   rebuilt on every change. */
$("lines").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-op]");
  if (!b) return;
  const i = cart.findIndex((c) => c.name === b.dataset.name);
  if (i < 0) return;

  const op = b.dataset.op;
  if (op === "inc") cart[i].qty = Math.min(99, cart[i].qty + 1);
  else if (op === "dec" && cart[i].qty > 1) cart[i].qty--;
  // "rm", or "dec" at a quantity of one: both mean remove the line, which
  // is what people expect from a minus at 1 rather than it going inert.
  else cart.splice(i, 1);

  renderCart();
});

$("clear").addEventListener("click", () => { cart = []; renderCart(); });

/* ---------- after the order is sent ----------
   The bug this fixes: the cart used to survive being sent. A customer who
   came back later found her first order still sitting in the cart, and
   her next WhatsApp message carried it again. Now tapping "Order on
   WhatsApp" empties the cart and keeps a copy aside for a short while,
   in case WhatsApp did not open or the message was never sent. */
const LAST_KEY = "lastOrder";
const LAST_TTL = 2 * 60 * 60 * 1000;   // offer Restore for two hours

function setSent(show) {
  $("sent").hidden = !show;
  if (!show) { try { localStorage.removeItem(LAST_KEY); } catch {} }
}

function loadLast() {
  try {
    const raw = JSON.parse(localStorage.getItem(LAST_KEY) || "null");
    if (!raw || !Array.isArray(raw.cart) || !(Date.now() - raw.at < LAST_TTL)) return null;
    return raw.cart;
  } catch { return null; }
}

$("go").addEventListener("click", (e) => {
  // Take over the navigation: the href has to be read BEFORE the cart is
  // emptied, because renderCart() rewrites it to an empty order.
  e.preventDefault();
  if (!cart.length) return;
  const url = $("go").href;
  try { localStorage.setItem(LAST_KEY, JSON.stringify({ at: Date.now(), cart })); } catch {}
  cart = [];
  setPanel(false);
  renderCart();
  $("sent").hidden = false;           // after renderCart, which would hide it
  $("bar").classList.add("up");
  $("barrow").hidden = true;
  window.location.href = url;
});

$("restore").addEventListener("click", () => {
  const saved = loadLast();
  if (saved) {
    cart = saved;
    reconcileCart();                  // prices and items from the live menu
  }
  setSent(false);
  renderCart();
});

$("dismiss").addEventListener("click", () => { setSent(false); renderCart(); });

/* Two tabs used to keep two separate carts in memory while sharing one in
   storage, so an old tab could send an old order. Every tab now follows
   whatever was saved last, and a page restored with the Back button
   re-reads storage instead of trusting what it had in memory. */
function resync() {
  if (!MENU.length) return;
  cart = loadCart();
  reconcileCart();
  if (cart.length === 0 && loadLast()) { $("sent").hidden = false; }
  else if (!loadLast()) { $("sent").hidden = true; }
  renderCart();
}
window.addEventListener("storage", (e) => {
  if (e.key === CART_KEY || e.key === LAST_KEY) resync();
});
window.addEventListener("pageshow", (e) => { if (e.persisted) resync(); });

boot();
