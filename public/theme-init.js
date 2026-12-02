/* Set the theme BEFORE the page paints. The black "bakehouse" look is the
   brand default for everyone; the light theme is only used when the
   visitor picks it with the toggle (saved on their phone).

   Before this, the site followed the phone's dark-mode setting the wrong
   way round: phones in dark mode got the white site.

   A same-origin <script src>, not inline: the CSP (public/_headers) only
   allows script-src 'self' plus the map library's host. */
(function () {
  try {
    if (localStorage.getItem("theme") === "light")
      document.documentElement.setAttribute("data-theme", "light");
  } catch (e) {}
})();
