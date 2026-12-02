/* ------------------------------------------------------------------
   Build the menu from the catalogue spreadsheet.

       node tools/build_menu.mjs        (runs on every deploy)

   tools/catalogue.xlsx is the ONE place to change what the website
   sells. Upload a new version to GitHub and, on the next deploy, the
   website AND the Ask chatbot both use it:

     tools/catalogue.xlsx  ->  public/menu.js   the menu the page shows
                           ->  src/menu.js      the same, for Ask
     public/search.js      ->  src/search.js    the shared search
     public/img/<photo>    ->  public/images/auto/...  resized photos

   Columns (first sheet; header names matched loosely, order free):

     Collection        category / section, e.g. "Cakes & Desserts"
                       (sections appear in the order they first occur)
     Item Name         product name, exactly as customers should see it
     Price (PKR)       a number; "Rs 2,450" is fine too
     Description       optional. An old-style "macros per X: Fat .."
                       clause at the end is moved into the macros strip.
     Key ingredients   optional, shown as "Key ingredients: ..."
     Includes          optional, for combos: shown as "Includes: ..."
     Macros            optional, e.g. "Macros per slice Fat 18g Carbs 2g"
     Gluten-free       Yes / No / blank. Yes shows a "Gluten-free" badge,
                       No shows "Contains gluten", blank shows nothing.
     In stock          Yes / No (blank = Yes). No = shown greyed out with
                       "Out of stock", and it cannot be ordered.
     Show on website   Yes / No (blank = Yes). No = not on the site at all.
     Photo             optional: a file in public/img, or a photo key
                       like "p73" for the ones already in public/images.

   Photos: the easiest way is to upload a photo into public/img named
   exactly like the product ("Keto nachos.jpg"); it is found by name and
   resized automatically, and it wins over the Photo column. Products
   with no photo show the logo.

   Only two dependencies: xlsx (reads the sheet) and sharp (resizes
   photos; if it is missing the original photo is used unresized).
   ------------------------------------------------------------------ */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as XLSX from "xlsx";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHEET = join(ROOT, "tools", "catalogue.xlsx");
const IMG_IN = join(ROOT, "public", "img");          // uploads, any size
const IMG_OUT = join(ROOT, "public", "images");      // what the page serves
const AUTO = join(IMG_OUT, "auto");                  // resized uploads
const PLACEHOLDER = "img/placeholder.webp";

const warnings = [];
const warn = (m) => warnings.push(m);

/* ---------- read the sheet ---------- */
const wb = XLSX.read(readFileSync(SHEET), { type: "buffer" });
const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "", raw: true });
if (rows.length < 2) throw new Error("tools/catalogue.xlsx has no product rows");

const key = (s) => String(s).toLowerCase().replace(/[^a-z]/g, "");
const HEADERS = {
  cat: ["collection", "category", "section"],
  name: ["itemname", "item", "name", "product", "productname"],
  price: ["pricepkr", "price", "rate", "amount", "pricers"],
  desc: ["description", "desc", "details"],
  ing: ["keyingredients", "ingredients"],
  inc: ["includes", "comboincludes"],
  macros: ["macros", "nutrition"],
  gf: ["glutenfree", "gf"],
  stock: ["instock", "stock", "available"],
  show: ["showonwebsite", "show", "visible", "onwebsite"],
  photo: ["photo", "image", "picture", "img"],
};
const head = rows[0].map(key);
const col = {};
for (const [field, names] of Object.entries(HEADERS)) {
  const i = head.findIndex((h) => names.includes(h));
  if (i >= 0) col[field] = i;
}
for (const need of ["name", "price"]) {
  if (col[need] === undefined) throw new Error(`catalogue.xlsx: no "${HEADERS[need][0]}" column found in the first row`);
}

const cell = (r, f) => (col[f] === undefined ? "" : String(r[col[f]] ?? "").trim());
const yesNo = (v, dflt) => {
  const t = key(v);
  if (!t) return dflt;
  if (["yes", "y", "true", "1", "haan", "ha"].includes(t)) return true;
  if (["no", "n", "false", "0", "nahi", "nahin"].includes(t)) return false;
  return dflt;
};
const slug = (s) => String(s).toLowerCase().normalize("NFKD")
  .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item";

/* Old-style rows carry the macros inside the description:
     "...; macros per square: Fat 19.5g, Protein 3.1g, Carbs 2.3g, Energy 198kcal"
   Lift that clause into the macros strip and keep the rest as the
   description. Also drop the "Hidden item;" marker that WhatsApp exports
   put on hidden products (it marks the product out of stock instead). */
function splitDescription(text) {
  let desc = String(text || "").replace(/\s+/g, " ").trim();
  let hidden = false;
  if (/^hidden\s+item\b/i.test(desc)) { hidden = true; desc = desc.replace(/^hidden\s+item\s*[;:.\-]*\s*/i, ""); }
  let macros = "";
  const m = desc.match(/[;.,]?\s*(macros?\b[^]*)$/i);
  if (m) { macros = m[1].replace(/\s+/g, " ").replace(/[.;\s]+$/, ""); desc = desc.slice(0, m.index).trim(); }
  macros = macros ? macros.charAt(0).toUpperCase() + macros.slice(1) : "";
  return { desc: desc.replace(/[;,\s]+$/, ""), macros, hidden };
}

/* ---------- products ---------- */
const products = [];
const seen = new Map();
rows.slice(1).forEach((r, n) => {
  const line = n + 2;                                  // spreadsheet row number
  const name = cell(r, "name").replace(/\s+/g, " ");
  if (!name) return;
  if (!yesNo(cell(r, "show"), true)) return;           // Show on website: No

  const priceRaw = col.price === undefined ? "" : r[col.price];
  const price = typeof priceRaw === "number" ? priceRaw : Number(String(priceRaw).replace(/[^0-9.]/g, ""));
  if (!Number.isFinite(price) || price <= 0) { warn(`row ${line} "${name}": no valid price, skipped`); return; }

  let id = slug(name);
  if (seen.has(id)) { warn(`row ${line} "${name}": same name as row ${seen.get(id)}, both kept`); id += "-" + line; }
  seen.set(id, line);

  const { desc, macros: inlineMacros, hidden } = splitDescription(cell(r, "desc"));
  const inc = cell(r, "inc");
  const gfCell = cell(r, "gf");
  const p = {
    id, name, price: Math.round(price),
    cat: cell(r, "cat") || "Menu",
    desc,
    macros: cell(r, "macros") || inlineMacros,
    oos: !yesNo(cell(r, "stock"), !hidden),
  };
  if (inc) { p.ing = inc; p.ingLabel = "Includes"; }
  else if (cell(r, "ing")) p.ing = cell(r, "ing");
  if (gfCell) p.gf = yesNo(gfCell, null);              // true / false; absent = say nothing
  p._photo = cell(r, "photo");
  products.push(p);
});
if (!products.length) throw new Error("catalogue.xlsx: no products to show");

/* ---------- photos ---------- */
const IMG_EXT = /\.(jpe?g|png|webp|avif|jfif)$/i;
const uploads = existsSync(IMG_IN) ? readdirSync(IMG_IN).filter((f) => IMG_EXT.test(f)) : [];
const uploadBySlug = new Map();
for (const f of uploads) {
  const s = slug(f.replace(IMG_EXT, ""));
  if (!uploadBySlug.has(s)) uploadBySlug.set(s, f);
}

let sharp = null;
try { sharp = (await import("sharp")).default; }
catch { warn("sharp is not installed: uploaded photos are used without resizing"); }

/* Many catalogue photos are WhatsApp screenshots with flat white/grey
   strips down the sides. Find those strips (light, almost no variation)
   and cut them off, so the card shows only the food. At most a quarter
   of each side is ever removed. */
async function margins(src) {
  const { data, info } = await sharp(src).rotate().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h, channels: ch } = info;
  const flat = (get, n) => {
    let sum = 0, sq = 0;
    for (let i = 0; i < n; i++) { const v = get(i); sum += v; sq += v * v; }
    const mean = sum / n;
    return mean > 190 && Math.sqrt(Math.max(0, sq / n - mean * mean)) < 9;
  };
  const lum = (x, y) => { const o = (y * w + x) * ch; return (data[o] + data[o + 1] + data[o + 2]) / 3; };
  const col = (x) => flat((i) => lum(x, i), h);
  const row = (y) => flat((i) => lum(i, y), w);
  // Walk in from an edge; thin divider lines (up to 3px) inside a strip
  // don't end it, so a white strip + line + grey strip is cut as one.
  const edge = (isFlat, limit) => {
    let cut = 0, gap = 0;
    for (let i = 0; i < limit; i++) {
      if (isFlat(i)) { cut = i + 1; gap = 0; }
      else if (++gap > 3) break;
    }
    return cut;
  };
  const l = edge((i) => col(i), w / 4), r = edge((i) => col(w - 1 - i), w / 4);
  const t = edge((i) => row(i), h / 4), b = edge((i) => row(h - 1 - i), h / 4);
  if (l + r + t + b < 4) return null;
  return { left: l, top: t, width: w - l - r, height: h - t - b };
}

async function resized(src, id) {
  if (!sharp) {
    const url = src.startsWith(IMG_IN) ? "img/" + encodeURIComponent(src.slice(IMG_IN.length + 1)) : null;
    return url ? { img: url, imgS: url } : null;
  }
  mkdirSync(AUTO, { recursive: true });
  const crop = await margins(src);
  // A thin sliver (a badly cut screenshot) looks broken on a card: use the logo.
  const size = crop || await sharp(src).rotate().metadata();
  if (size.height < 150 || size.width / size.height > 2.5) throw new Error("photo is only a thin strip");
  const out = {};
  for (const [field, px] of [["imgS", 440], ["img", 800]]) {
    const name = `${id}-${px}.webp`;
    let img = sharp(src).rotate();                     // respect the phone's orientation
    if (crop) img = img.extract(crop);
    await img.resize({ width: px, height: px, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 78 }).toFile(join(AUTO, name));
    out[field] = `images/auto/${name}`;
  }
  return out;
}

let fromUpload = 0, fromKey = 0, none = 0;
for (const p of products) {
  const photo = p._photo; delete p._photo;
  let set = null;
  try {
    const named = uploadBySlug.get(p.id.replace(/-\d+$/, ""));
    if (named) { set = await resized(join(IMG_IN, named), p.id); fromUpload++; }
    else if (photo && existsSync(join(IMG_IN, photo))) { set = await resized(join(IMG_IN, photo), p.id); fromUpload++; }
    else if (photo && existsSync(join(IMG_OUT, `${photo}-800.webp`)) && existsSync(join(IMG_OUT, `${photo}-440.webp`))) {
      // Already-sized photos: trimmed copies when sharp is there, else as they are.
      set = (sharp && await resized(join(IMG_OUT, `${photo}-800.webp`), p.id))
        || { img: `images/${photo}-800.webp`, imgS: `images/${photo}-440.webp` };
      fromKey++;
    } else if (photo) warn(`"${p.name}": photo "${photo}" not found, showing the logo`);
  } catch (e) { warn(`"${p.name}": photo not usable (${e.message}), showing the logo`); }
  if (!set) { set = { img: PLACEHOLDER, imgS: PLACEHOLDER }; none++; }
  Object.assign(p, set);
}

/* ---------- write ---------- */
const categories = [...new Set(products.map((p) => p.cat))];
writeFileSync(join(ROOT, "public", "menu.js"),
  "// GENERATED from tools/catalogue.xlsx by tools/build_menu.mjs on every deploy.\n"
  + "// Do not edit: change the spreadsheet instead.\n"
  + "const PRODUCTS = " + JSON.stringify(products, null, 1) + ";\n"
  + "const CATEGORIES = " + JSON.stringify(categories) + ";\n");

const forWorker = products.map(({ id, name, price, cat, desc, ing, macros, oos }) =>
  ({ id, name, price, cat, desc, ing: ing || "", macros: macros || "", oos }));
mkdirSync(join(ROOT, "src"), { recursive: true });
writeFileSync(join(ROOT, "src", "menu.js"),
  "// GENERATED from tools/catalogue.xlsx by tools/build_menu.mjs. Do not edit.\n"
  + "export default " + JSON.stringify(forWorker, null, 1) + ";\n");
writeFileSync(join(ROOT, "src", "search.js"),
  "// GENERATED from public/search.js by tools/build_menu.mjs. Do not edit.\n"
  + readFileSync(join(ROOT, "public", "search.js"), "utf8")
  + "\nexport { kgNorm, kgScore, kgRank, kgStillComposing, KG_STOPWORDS };\n");

const oos = products.filter((p) => p.oos).length;
console.log(`Menu: ${products.length} products in ${categories.length} sections (${oos} out of stock)`);
console.log(`Photos: ${fromUpload} from public/img, ${fromKey} existing, ${none} showing the logo`);
for (const w of warnings) console.log("  WARNING: " + w);
