// Runs before the app starts: puts the dark scheme's class on <html> from the copy of the
// Light / Dark / System setting that ColorSchemeService keeps in localStorage, so a dark page
// does not start white (styles.scss draws the ground for the class). A file, not an inline
// script: the extension's and the desktop app's CSPs allow only 'self'. The names are the
// service's COLOR_SCHEME_HINT_KEY and DARK_MODE_CLASS.
(function () {
    try {
        var setting = window.localStorage.getItem('sv_color_scheme_hint');
        var dark = setting === 'dark'
            || (setting !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
        if (dark) {
            document.documentElement.classList.add('sv-dark-mode');
        }
    } catch (e) {
        // Storage blocked: the app sets the class itself once it starts.
    }
})();
