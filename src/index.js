/**
 * Keto Genesis — the whole site in one Worker.
 *
 * Static files in public/ are served by Cloudflare directly. This code
 * only runs for requests that match no file, which in practice means
 * POST /ask.
 *
 * It exists for one reason: it holds the LLM provider's API key, which
 * must never be shipped to a browser.
 *
 * Flow:  POST /ask  { q: "kuch meetha hai?" }
 *        -> rank every product with the website's own search
 *           (public/search.js), return the matches' ids for the page to
 *           show, and ground the model's answer on the top 5
 *        -> ask the selected provider (Groq, Cerebras or Gemini) to
 *           answer using ONLY the menu and those items
 *        -> { answer, ids }
 *
 * Only the retrieved items go into the prompt, never the whole menu.
 * That keeps each call small and well inside the free-tier context cap.
 */

// Both GENERATED on every deploy by tools/build_worker_menu.mjs, from
// public/menu.js and public/search.js, so this endpoint always answers
// from the same products, prices and search as the website itself.
import MENU from "./menu.js";
import { kgRank } from "./search.js";

/* ---------- provider switch ----------
   Which LLM backend answers /ask. Three are wired up:

     "cerebras" — the original. Free tier: 1M tokens/day, gpt-oss-120b.
     "gemini"   — Google Gemini. Free tier: no card, no expiry, generous
                  daily limits on the Flash models.
     "groq"     — Groq. Free tier: no card, rate-limited (not metered)
                  daily quota, runs the same gpt-oss-120b as Cerebras but
                  on Groq's own LPU hardware. Useful as a fallback when
                  Gemini returns 503 "high demand" or Cerebras' quota is
                  spent for the day.

   Switch by setting LLM_PROVIDER in wrangler.toml [vars] to "cerebras",
   "gemini", or "groq". If unset, it defaults to "cerebras" so nothing
   breaks. Each provider reads its own API key secret, so you can have
   all three keys set and flip between them with just the var — no code
   change, no redeploy of secrets.

   Defaults live here; every value can be overridden from wrangler.toml
   so you never have to touch code to retune. */
const PROVIDER = "cerebras"; // fallback if env.LLM_PROVIDER is unset

const CEREBRAS_MODEL = "gpt-oss-120b";

// Same model family as Cerebras (gpt-oss-120b), just served from Groq's
// LPU hardware instead — handy as a drop-in fallback. Groq also hosts
// llama-3.3-70b-versatile and others; override with GROQ_MODEL in
// wrangler.toml if you want to try a different one.
const GROQ_MODEL = "openai/gpt-oss-120b";

// gemini-3.5-flash is the current recommended free-tier Flash model.
// gemini-3.1-flash-lite is the lighter, higher-rate-limit alternative.
// Confirm the exact model ID for your account in Google AI Studio, since
// Google renames these between generations. Override with GEMINI_MODEL
// in wrangler.toml.
const GEMINI_MODEL = "gemini-3.5-flash";

/* How hard Gemini thinks before it starts writing. This is the direct
   counterpart of reasoning_effort on the Cerebras call below, and it is
   the single biggest lever on how long a customer waits.

   Gemini 3 models reason internally before emitting any visible text,
   and gemini-3.5-flash defaults to "medium". For a menu lookup that
   reasoning is pure latency, so this drops it to "low".

     "minimal" — closest to thinking off; fastest
     "low"     — minimises latency and cost
     "medium"  — the model default
     "high"    — deepest reasoning, slowest first token
     "off"     — do not send thinkingConfig at all (rollback switch)

   IMPORTANT: thinkingLevel is the Gemini 3 parameter. The 2.5 series
   uses thinkingBudget (a token count) instead and rejects this one, so
   if GEMINI_MODEL is ever pointed back at a 2.5 model, set this to
   "off". Override with GEMINI_THINKING_LEVEL in wrangler.toml. */
const GEMINI_THINKING_LEVEL = "off";

/* Longest customer question accepted, in characters. Anything longer is
   trimmed rather than rejected, so a rambling question still gets an
   answer instead of an error.

   Why 1000 is safe: it is sized against Cerebras, which is much the
   tighter of the two providers, so it is comfortable on either. The
   Cerebras free tier caps context at 8,192 tokens. The system prompt is
   roughly 250, five retrieved items with full descriptions roughly 700,
   and 200 are reserved for the reply. That leaves around 7,000 tokens
   (~28,000 characters) of headroom, so 1,000 is generous rather than
   tight. Gemini's Flash models allow far more again, so switching
   providers never makes this limit the binding constraint. Raise
   MAX_QUERY_CHARS in wrangler.toml if you ever need more; the ceiling is
   the context cap, not this. */
const MAX_QUERY = 1000;

/* ---------- the prompt ----------
   Two kinds of knowledge, deliberately separated.

   Business facts (number, hours, location, how ordering works) are fixed
   and safe to state, so they live here. Product facts (names, prices,
   macros) change with the catalogue and must only come from the items
   retrieved for this question — inventing a price is the one failure
   that would actually cost a customer.

   Examples are included because the rules alone were not enough: the
   model kept refusing to give the WhatsApp number simply because the
   prompt never contained it. */
function systemPrompt(env) {
  const raw = env.ORDER_NUMBER || "923215374880";
  // 923215374880 -> +92 321 5374880
  const pretty = raw.length === 12
    ? `+${raw.slice(0, 2)} ${raw.slice(2, 5)} ${raw.slice(5)}`
    : `+${raw}`;

  // The pizza example quotes a REAL name and price from the current menu,
  // so the example can never teach the model a price that has since
  // changed (the old one said Rs 1,400 long after the pizza cost more).
  const pz = MENU.find((m) => !m.oos && /pizza/i.test(m.name));
  const pizzaLine = pz
    ? `Ji haan, ${pz.name} Rs ${pz.price.toLocaleString("en-PK")} ka hai. Cart mein add karke "Place order on WhatsApp" tap kar dein.`
    : `Is waqt pizza available nahi hai. WhatsApp par ${pretty} pe confirm kar lein.`;

  /* Business facts below are the ones the website itself states (the
     Delivery charges, Payment and Visit cards in public/index.html, and
     the constants at the top of public/app.js). Change them together. */
  return `You are the assistant on the Keto Genesis website. You help customers understand the menu and then hand them over to the team.

## About the business — you may state any of this freely
- Keto Genesis, "The Fat Burning Fuel Factory", trading since 2020. Sugar-free, low-carb keto food.
- Kitchen at 1149 Road C, Bahria Town Phase 7, Rawalpindi. Open daily, 9:00 am to 5:00 pm.
- WhatsApp and phone: ${pretty}. This is the number for orders, for speaking to a person, and for anything you cannot answer.
- Everything is made to order and must be pre-ordered a day ahead: order today, delivered tomorrow.
- To order, a customer adds items to the cart on this page and taps "Place order on WhatsApp", which opens a chat with the order already typed out.
- Delivery charges: Rawalpindi (around Bahria Town) Rs 200 to Rs 300; Islamabad Rs 450 to Rs 650. Orders of Rs 8,000 or above get free delivery. Other cities pay shipping; on orders of Rs 8,000 or above, shipping is covered up to Rs 700. The exact charge is confirmed on WhatsApp.
- Orders above Rs 5,000 and below Rs 8,000 get Rs 200 off.
- Payment is online only, by Easypaisa or JazzCash to Asif Jamil Akhtar, 0321-5374880, before delivery.

## About products — strict
The customer's message contains two lists.
- FULL MENU: every product with its price and category. Products marked OUT OF STOCK cannot be ordered right now. You may state any name, price or category from this list freely.
- DETAIL ON LIKELY MATCHES: fuller description, ingredients and macros for whichever items most likely answer this question. This is the ONLY source for descriptions, ingredients or macros. Never invent one, even for an item you can see in FULL MENU but that has no entry here.
- If what the customer asks about is not in FULL MENU at all, say you don't think we carry it and point them to WhatsApp to confirm.
- If it is in FULL MENU but has no entry in DETAIL ON LIKELY MATCHES, confirm it exists and its price, but say you don't have the exact details to hand and suggest WhatsApp.
- If it is OUT OF STOCK, say so plainly, and mention an in-stock alternative from FULL MENU if there is a close one.
- Never say a product is gluten-free, sugar-free, diabetic-friendly or safe for any health condition unless DETAIL ON LIKELY MATCHES says so for that product. For allergies or medical questions, point them to WhatsApp.

## Things only the team can confirm
The exact delivery charge for an address, delivery times, stock on a given day, custom or bulk orders. For these, give the WhatsApp number and suggest they message.

## Style
- Under 60 words. This is a website, not an email.
- Match the language of the CUSTOMER'S MESSAGE only: English, Urdu, or Roman Urdu. Product names in the list are not a signal about which language to reply in.
- Product names are never translated. Write each one exactly as it appears in the list.
- Write prices as "Rs 2,800", with the comma.
- Plain text only. No markdown, no bullet lists, no links.
- Warm and brief. Never push a sale.

## Examples

Customer: what is your whatsapp number
You: You can reach us on WhatsApp at ${pretty}. We are open daily, 9:00 am to 5:00 pm, and happy to help.

Customer: do you deliver to G-11
You: Yes, we deliver in Islamabad. It is usually Rs 450 to Rs 650, and free on orders of Rs 8,000 or above. The team will confirm the exact charge on WhatsApp.

Customer: kya aap ke paas pizza hai
You: ${pizzaLine}

Customer: can I get it today
You: Everything is made fresh to order, so it needs to be pre-ordered a day ahead. Order today and it is delivered tomorrow.`;
}

/* ---------- retrieval ----------
   kgRank() is the website's own search (public/search.js, copied in by
   the build), so pressing Ask surfaces the same products, in the same
   order, as typing the same words in the search box. Matches only, best
   first, in-stock before out-of-stock on a tie. */
function retrieve(query, k = 5) {
  return kgRank(MENU, query).slice(0, k);
}

function describe(items) {
  if (!items.length) {
    return "(nothing scored a close wording match. Rely on FULL MENU above for what exists; do not guess at descriptions, ingredients or macros)";
  }
  return items
    .map((i) => {
      // Comma-grouped exactly like the page's rs(), so the price the
      // model quotes is character-for-character the one on the card.
      const price = i.price.toLocaleString("en-PK");
      const stock = i.oos ? " OUT OF STOCK." : "";
      const ing = i.ing ? ` Ingredients/includes: ${i.ing}.` : "";
      const mac = i.macros ? ` ${i.macros}.` : "";
      return `- ${i.name} (Rs ${price}, ${i.cat}).${stock} ${i.desc || "No description."}${ing}${mac}`;
    })
    .join("\n");
}

/* One line per product, the WHOLE menu, in every prompt: so a word the
   search cannot match ("dessert", "meetha") still leaves the model able
   to see every product by name and reason about it, the way a person
   reading the menu would. Out-of-stock products are listed and marked,
   so the model can say "out of stock" instead of "we don't carry it". */
function compactCatalog() {
  return MENU.map((i) =>
    `- ${i.name} — Rs ${i.price.toLocaleString("en-PK")} (${i.cat})${i.oos ? " — OUT OF STOCK" : ""}`
  ).join("\n");
}

/* ---------- same-origin guard ----------
   The page and this endpoint now share an origin, so there is nothing to
   configure: a request is allowed if its Origin header matches the host
   it was sent to. That works on workers.dev, on a custom domain, and
   locally, with no variable to set and nothing to keep in sync.

   Requests with no Origin at all (curl, bots) are refused, which is the
   opposite of the old behaviour and the safer default.               */
function sameOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

/* The security headers in public/_headers apply ONLY to static assets.
   Cloudflare does not apply them to responses generated by Worker code,
   even when the request path would match a rule in that file, so every
   response built here has to carry its own. Most of that block is
   meaningless for a JSON body; nosniff is the one that matters. */
function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/* ---------- providers ----------
   Each function takes the system prompt and the user message, calls its
   API, and returns the same shape:

     { answer, finishReason, usage }   on a successful HTTP call
                                       (answer may still be "" — an empty
                                        completion, which the caller logs)

   A non-OK HTTP status or a network error throws, so the caller's single
   try/catch degrades to showing the matched items either way. Keeping
   the return shape identical is what lets the handler stay
   provider-agnostic below.                                            */

async function askCerebras(env, system, user) {
  const res = await fetch("https://api.cerebras.ai/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.CEREBRAS_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: env.CEREBRAS_MODEL || CEREBRAS_MODEL,
      // gpt-oss-120b is a REASONING model: this budget covers its
      // internal reasoning AND the visible answer. At 200 a harder
      // question (translating Roman Urdu, comparing three items) spent
      // the lot on reasoning and returned empty content. The model's own
      // ceiling is 40,960, so 2000 is still tiny. Brevity is enforced by
      // the system prompt, not by this.
      max_completion_tokens: 2000,
      // Keep reasoning short: this is a menu lookup, not a maths problem.
      reasoning_effort: "low",
      temperature: 0.3,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Cerebras HTTP ${res.status}: ${body}`);
  }

  const data = await res.json();
  const choice = data.choices?.[0];
  return {
    answer: (choice?.message?.content || "").trim(),
    finishReason: choice?.finish_reason,
    usage: data.usage,
  };
}

// Groq's endpoint is OpenAI-compatible chat/completions, same shape as
// Cerebras above — that's why this function is almost identical to
// askCerebras. reasoning_effort is honoured the same way, since the
// default model here (gpt-oss-120b) is the same reasoning model.
async function askGroq(env, system, user) {
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GROQ_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: env.GROQ_MODEL || GROQ_MODEL,
      // Same reasoning-budget trap as Cerebras: too low and a harder
      // question spends the whole budget thinking and returns empty
      // content. See the comment on the Cerebras call above.
      max_completion_tokens: 2000,
      reasoning_effort: "low",
      temperature: 0.3,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    console.log("Groq HTTP status:", String(res.status));
    console.log("Groq error body:", body.slice(0, 800));
    throw new Error(`Groq HTTP ${res.status}: ${body}`);
  }

  const data = await res.json();
  const choice = data.choices?.[0];
  return {
    answer: (choice?.message?.content || "").trim(),
    finishReason: choice?.finish_reason,
    usage: data.usage,
  };
}

async function askGemini(env, system, user) {
  const model = env.GEMINI_MODEL || GEMINI_MODEL;
  // "off" (or any empty value) omits thinkingConfig from the request
  // entirely, restoring the exact body this Worker sent before the
  // setting existed. That is the rollback switch: one word in
  // wrangler.toml, no code edit.
  const raw = (env.GEMINI_THINKING_LEVEL || GEMINI_THINKING_LEVEL)
    .trim()
    .toLowerCase();
  const level = raw === "off" ? "" : raw;
  // The key goes in the x-goog-api-key header, never the URL, so it does
  // not end up in logs. system_instruction carries the system prompt;
  // contents carries the customer's message.
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "x-goog-api-key": env.GEMINI_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig: {
          temperature: 0.3,
          // Only sent when a level is configured. Spreading an empty
          // object leaves the key out completely rather than sending
          // thinkingConfig: null, which Google would reject.
          ...(level ? { thinkingConfig: { thinkingLevel: level } } : {}),
          // Thinking tokens are drawn from THIS budget, the same trap as
          // the Cerebras reasoning budget above: set it too low and a
          // harder question spends the lot on thinking and comes back
          // with empty content. Brevity is enforced by the system
          // prompt, not by this, so it stays generous.
          maxOutputTokens: 2000,
        },
      }),
    }
  );

  if (!res.ok) {
    // Log the status and Google's error body as separate PLAIN STRINGS.
    // Packing them into an Error and logging the object loses them: the
    // Workers log pipeline renders the stack but drops the message, which
    // is exactly how a 400 here turned into an unreadable log line.
    const body = await res.text();
    console.log("Gemini HTTP status:", String(res.status));
    console.log("Gemini error body:", body.slice(0, 800));
    console.log("Gemini model was:", model, "thinkingLevel was:", level || "(omitted)");
    throw new Error(`Gemini HTTP ${res.status}`);
  }

  const data = await res.json();
  const cand = data.candidates?.[0];
  // Gemini splits the reply into parts; join their text back together.
  const answer = (cand?.content?.parts || [])
    .map((p) => p.text || "")
    .join("")
    .trim();
  return {
    answer,
    finishReason: cand?.finishReason,
    usage: data.usageMetadata,
  };
}

/* Pick the provider and confirm its key is present. Returns null when no
   key is configured, so the caller can fall back to the item list. */
function pickProvider(env) {
  const name = (env.LLM_PROVIDER || PROVIDER).toLowerCase();
  if (name === "gemini") {
    return env.GEMINI_API_KEY ? { name, call: askGemini } : null;
  }
  if (name === "groq") {
    return env.GROQ_API_KEY ? { name, call: askGroq } : null;
  }
  // default / "cerebras"
  return env.CEREBRAS_API_KEY ? { name: "cerebras", call: askCerebras } : null;
}

// Which secret name to point someone at when pickProvider() returns null.
const PROVIDER_KEY_NAME = {
  gemini: "GEMINI_API_KEY",
  groq: "GROQ_API_KEY",
  cerebras: "CEREBRAS_API_KEY",
};

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    // Static files are handled by Cloudflare before this runs. Anything
    // else that is not the Ask endpoint is genuinely missing.
    if (pathname !== "/ask") return json({ error: "Not found" }, 404);

    if (request.method !== "POST") return json({ error: "POST only" }, 405);
    if (!sameOrigin(request)) return json({ error: "Forbidden" }, 403);

    let q = "";
    try {
      q = String((await request.json()).q || "").trim();
    } catch {
      return json({ error: "Bad JSON" }, 400);
    }
    if (!q) return json({ error: "Empty question" }, 400);

    const limit = Number(env.MAX_QUERY_CHARS) || MAX_QUERY;
    if (q.length > limit) q = q.slice(0, limit);

    // Retrieve a wider set to SHOW the customer, but ground the model's
    // written answer on only the top few. The list is already sorted
    // best-first, so the grounding set is just its head — no re-scoring.
    // Why the split: a small prompt is cheap and fast on any provider,
    // and Cerebras in particular caps context tightly, so the prompt only
    // carries a handful of full item descriptions. Display has no such
    // cost, so it can be generous.
    const DISPLAY_K = 10000; // shown below the answer
    const GROUND_K = 5;   // sent into the prompt
    const items = retrieve(q, DISPLAY_K);
    const grounded = items.slice(0, GROUND_K);
    // The page already has every product (public/menu.js); it only needs
    // to know WHICH ones, in what order.
    const ids = items.map((i) => i.id);

    const provider = pickProvider(env);
    if (!provider) {
      // No key for the selected provider: still useful, just without the
      // written answer. The site shows the matched items instead. Log it,
      // since this is otherwise indistinguishable in the response from a
      // provider that's working but chose to say nothing.
      const wanted = (env.LLM_PROVIDER || PROVIDER).toLowerCase();
      const keyName = PROVIDER_KEY_NAME[wanted] || "CEREBRAS_API_KEY";
      console.log(`No API key configured for provider "${wanted}". Set it with: npx wrangler secret put ${keyName}`);
      return json({ answer: null, ids }, 200);
    }

    const system = systemPrompt(env);
    // FULL MENU is the complete catalogue, compact, always present — a
    // retrieval miss can never leave the model with nothing to answer
    // from. DETAIL ON LIKELY MATCHES is the existing retrieve() output,
    // unchanged: full descriptions and macros for whatever scored a hit.
    // See compactCatalog() above for why both are here.
    const user = `FULL MENU (every product, name — price (category)):\n${compactCatalog()}\n\nDETAIL ON LIKELY MATCHES (fuller description and macros for items that may answer this question):\n${describe(grounded)}\n\nCustomer's message: ${q}`;

    try {
      const { answer, finishReason, usage } = await provider.call(env, system, user);

      if (!answer) {
        // An empty completion falls back to the item list. Log why: for
        // Cerebras a finish_reason of "length" means the token budget ran
        // out; for Gemini "MAX_TOKENS" or "SAFETY" is the usual cause.
        console.log(
          `Empty answer from ${provider.name}. finishReason:`, finishReason,
          "usage:", JSON.stringify(usage)
        );
      }
      return json({ answer: answer || null, ids }, 200);
    } catch (err) {
      console.log(`${provider.name} call failed`, err);
      // Degrade gracefully: the site shows the matched items instead.
      return json({ answer: null, ids }, 200);
    }
  },
};
