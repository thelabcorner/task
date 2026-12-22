/* Pre-React, CSP-compatible, bounded and read-only theme restoration. */
(() => {
  try {
    const hex = /^#[0-9a-f]{6}$/i;
    const idPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
    const legacy = localStorage.getItem("task.theme");
    let id = legacy === "light" ? "light" : "dark";
    try {
      const raw = localStorage.getItem("task.workspace.v1");
      if (raw && raw.length <= 16384) {
        const envelope = JSON.parse(raw);
        if (envelope?.version === 1 && envelope.preferences &&
            typeof envelope.preferences === "object" && !Array.isArray(envelope.preferences) &&
            Object.hasOwn(envelope.preferences, "theme")) {
          const candidate = envelope.preferences.theme;
          id = typeof candidate === "string" && idPattern.test(candidate) ? candidate : "dark";
        }
      }
    } catch { /* Legacy selection still works. */ }
    const source = document.querySelector('meta[name="task-boot-palettes"]');
    const { palettes, tokens } = JSON.parse(source?.content || "{}");
    let palette = palettes && Object.hasOwn(palettes, id) ? palettes[id] : undefined;
    if (!palette && /^custom-[a-z0-9-]{1,50}$/.test(id) && Array.isArray(tokens)) {
      try {
        const raw = localStorage.getItem("task.custom-themes.v1");
        if (raw && raw.length <= 131072) {
          const library = JSON.parse(raw);
          if (library?.version === 1 && Array.isArray(library.themes)) {
            const valid = theme => theme?.id === id && typeof theme.name === "string" &&
              theme.name.trim().length >= 1 && theme.name.length <= 48 &&
              !/[\u0000-\u001f\u007f]/.test(theme.name) &&
              (theme.mode === "dark" || theme.mode === "light") && theme.colors &&
              typeof theme.colors === "object" && !Array.isArray(theme.colors) &&
              Object.keys(theme.colors).every(key => tokens.includes(key)) &&
              tokens.every(key => typeof theme.colors[key] === "string" && hex.test(theme.colors[key]));
            const theme = library.themes.slice(0, 48).find(valid);
            if (theme) palette = [theme.colors.background, theme.colors["header-surface"],
              theme.colors.foreground, theme.colors["task-accent"]];
          }
        }
      } catch { /* Invalid custom palettes fall back to Task Dark. */ }
    }
    if (!Array.isArray(palette) || palette.length !== 4 ||
        !palette.every(value => typeof value === "string" && hex.test(value))) {
      palette = ["#18181b", "#222226", "#fafafa", "#80b5ee"];
    }
    const keys = ["bg", "tile", "fg", "ink"];
    keys.forEach((key, i) => document.documentElement.style.setProperty("--task-boot-" + key, palette[i]));
  } catch { /* Startup and recovery must remain independent of cosmetic preferences. */ }
})();