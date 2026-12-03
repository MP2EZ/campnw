// Theme before the first paint (item 21). A classic script in <head>, so it
// runs before the stylesheet paints anything; a file, not inline, for the
// CSP. Same rule as src/lib/theme.ts: the saved choice, else the device.
// main.tsx runs applyInitialTheme() again once the app loads (it also
// migrates older saved values), so this only has to be right for the first
// frame.
(function () {
  var saved = null;
  try { saved = localStorage.getItem('campable-theme'); } catch (e) { /* private mode */ }
  var dark = saved === 'dark' ||
    (saved !== 'light' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
})();
