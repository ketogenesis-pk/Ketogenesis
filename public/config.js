/* ------------------------------------------------------------------
   The only file you normally need to edit.
   ------------------------------------------------------------------ */

// Keto Genesis orders number. Country code, no + and no spaces.
const ORDER_NUMBER = "923215374880";

// The Ask endpoint. It lives on the same Worker that serves this page,
// so this is a plain path, not a full URL — no CORS, nothing to keep in
// sync when the domain changes.
// Set it to "" to hide the Ask button; browsing and search still work.
const ASK_URL = "/ask";

// Delivery charges shown in the order panel and the "Delivery" card.
// min/max are the range quoted to the customer; null means "we'll tell
// you on WhatsApp". Orders ABOVE freeOver get free delivery.
const DELIVERY = {
  freeOver: 8090,
  areas: [
    { id: "rawalpindi", label: "Rawalpindi (around Bahria Town)", min: 200, max: 300 },
    { id: "islamabad",  label: "Islamabad",                       min: 450, max: 650 },
    { id: "other",      label: "Other / ask on WhatsApp",         min: null, max: null },
  ],
};
