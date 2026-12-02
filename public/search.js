/* ------------------------------------------------------------------
   Keto Genesis search scoring: ONE copy, used in two places.

   - The page loads this file as a normal script, so typing in the
     search box filters and ranks the menu instantly, in the browser.
   - The Ask endpoint (src/index.js) uses the very same functions:
     tools/build_worker_menu.mjs copies this file to src/search.js and
     adds an export line on every deploy.

   One copy matters because typing a query and pressing Ask must surface
   the SAME products; when the two drifted apart, that read as a bug.
   Ported from the original site's scoreItem() (public/app.js on main),
   unchanged in behaviour, adapted to the Muse product fields.
   ------------------------------------------------------------------ */

/* Filler words, English and Roman Urdu, dropped before scoring so a
   question like "kya aap ke paas brownies hain?" is scored on
   "brownies", not on "kya" and "hain". Includes words about ordering,
   price and delivery, which describe the question, not the product. */
const KG_STOPWORDS = new Set([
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
  "yours", "yourself", "yourselves", "zara",
  // Added on the Muse site: common Roman Urdu filler the original list
  // missed. Without "paas", "kya aap ke paas pizza hai?" needed the word
  // "paas" to appear in a product and so found nothing.
  "paas", "pass", "hy", "kiya", "chahye", "mujhay", "milenge", "sakte",
  "dein", "dain", "plz", "pls"
]);

/* Fraction of a query's meaningful words a product must match to count
   at all. At 0.7 a two- or three-word query needs every word and a
   four-word query needs three. Without a floor, "almond milk" returned
   16 products on "almond" alone while nothing was almond milk. */
const KG_MIN_COVERAGE = 0.7;

/* Words that name the business, not a product. Everything is keto, so
   they narrow nothing and are stripped before scoring; a search that is
   ONLY these words shows the whole menu. "genesis" is deliberately not
   here: alone it means the business, and the no-match fallback (full
   menu plus an explanation) is the better answer to that. */
const KG_BRAND = new Set(["keto", "ketogenesis"]);

/* Lowercase, and treat any punctuation as a space, so "brownie?" and
   "sugar-free" match "brownie" and "sugar free". Unicode-aware, so Urdu
   script survives unchanged. */
function kgNorm(text) {
  return String(text == null ? "" : text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/* Score one product against a query. 0 = not a match. Higher = better.
     100  the whole phrase appears somewhere in the product
     +2   per word found in the product NAME
     +1   per word found anywhere else (description, ingredients, category)
   then the coverage floor above. */
function kgScore(item, query) {
  let q = kgNorm(query);
  if (!q) return 1;

  q = q.split(/\s+/).filter((w) => !KG_BRAND.has(w)).join(" ");
  if (!q) return 1;                       // nothing but brand words: everything

  const name = kgNorm(item.name);
  const hay = kgNorm(`${item.name} ${item.desc || ""} ${item.ing || ""} ${item.cat || ""}`);

  // 3+ characters only: one or two letters appear inside nearly everything.
  // A phrase in the product NAME outranks the same phrase in a
  // description (an addition to the original scorer): "pizza" should put
  // the pizzas above a paratha whose description mentions pizza cheese.
  if (q.length > 2 && hay.includes(q)) return name.includes(q) ? 150 : 100;

  // Drop filler; if the query was ONLY filler, fall back to its words so
  // the customer still gets something. 3+ characters again ("do" would
  // match inside "alfredo").
  const raw = q.split(/\s+/).filter((w) => w.length > 2);
  const words = raw.filter((w) => !KG_STOPWORDS.has(w));
  const terms = words.length ? words : raw;
  if (!terms.length) return 0;

  let s = 0, hits = 0;
  for (const w of terms) {
    if (name.includes(w)) { s += 2; hits += 1; }
    else if (hay.includes(w)) { s += 1; hits += 1; }
  }
  if (hits / terms.length < KG_MIN_COVERAGE) return 0;
  return s;
}

/* Rank a list of products for a query: matches only, best first, and on
   a tie in-stock before out-of-stock, then menu order. */
function kgRank(items, query) {
  return items
    .map((item, i) => ({ item, i, s: kgScore(item, query) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => (b.s - a.s) || ((a.item.oos ? 1 : 0) - (b.item.oos ? 1 : 0)) || (a.i - b.i))
    .map((r) => r.item);
}

/* True while a query still looks like a half-typed question rather than
   a finished search, so the page does not announce "nothing matched"
   for "alm" on the way to "almond", or for "kya" at the start of a
   sentence. */
function kgStillComposing(q) {
  if (q.includes("?")) return true;                              // clearly a question
  if (q.length < 3) return true;                                 // barely started
  if (q.split(/\s+/).filter(Boolean).length > 1) return true;   // mid-sentence
  return kgNorm(q).split(/\s+/).every((t) => t.length < 3 || KG_STOPWORDS.has(t));
}
