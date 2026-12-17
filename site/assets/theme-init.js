/* Runs before the page paints so the chosen theme never flashes. Kept tiny and blocking on purpose. */
(function () {
  try {
    var t = localStorage.getItem('bm-theme');
    if (t === 'dark' || t === 'light') document.documentElement.setAttribute('data-theme', t);
  } catch (e) { /* storage blocked: follow the system setting */ }
})();
