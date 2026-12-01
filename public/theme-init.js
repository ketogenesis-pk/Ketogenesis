/* Set the theme BEFORE the page paints, so nobody sees a flash of the
   wrong colours. Reads the saved choice if there is one; otherwise the
   site opens in its dark "bakehouse" look, which is the brand's default
   (the light theme is the alternative, one tap on the toggle away).

   This must be a same-origin <script src> rather than an inline <script>:
   the site's CSP (public/_headers) sets `script-src 'self'` with no
   `'unsafe-inline'`, so an inline block here would simply be blocked by
   the browser and never run. <script src> without defer/async blocks
   rendering just like an inline block would, so it still runs early. */
(function () {
  try {
    var saved = localStorage.getItem("theme");
    var dark = saved ? saved === "dark" : true;
    if (dark) document.documentElement.setAttribute("data-theme", "dark");
  } catch (e) {
    document.documentElement.setAttribute("data-theme", "dark");
  }
})();
