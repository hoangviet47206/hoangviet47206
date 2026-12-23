// Builds profile/preview.html: the README cards side by side in light and dark, at GitHub's README width.
// Open the file in a browser (double-click it) - no server needed.
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const readme = await readFile(join(here, '..', 'README.md'), 'utf8');

// Turn the README into plain HTML for a given mode by picking the light or dark source of each <picture>.
function forMode(mode) {
  return readme
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<picture><source[^>]*srcset="([^"]+)"><img src="([^"]+)"([^>]*)><\/picture>/g, (_, dark, light, rest) =>
      `<img src="${(mode === 'dark' ? dark : light).replace(/^profile\//, '')}"${rest}>`)
    .replace(/\n\n/g, '<br>');
}

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Profile preview</title>
<style>
  body{margin:0;font-family:system-ui,sans-serif;display:flex;flex-wrap:wrap;gap:24px;padding:24px;background:#888}
  .pane{width:838px;padding:24px;border-radius:8px}
  .pane h2{margin:0 0 12px;font:600 14px system-ui}
  .light{background:#ffffff;color:#1f2328}
  .dark{background:#0d1117;color:#e6edf3}
  .pane div[align=center]{text-align:center}
  img{vertical-align:top;margin:2px 0}
  a{text-decoration:none}
</style></head><body>
<section class="pane light"><h2>Light mode</h2>${forMode('light')}</section>
<section class="pane dark"><h2>Dark mode</h2>${forMode('dark')}</section>
</body></html>`;

await writeFile(join(here, 'preview.html'), html);
console.log('[preview] Wrote profile/preview.html - open it in your browser.');
