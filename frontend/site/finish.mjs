/**
 * Completes the static site after `vite build --mode site`: the home page becomes index.html,
 * the task pages (site/tasks.mjs) and the /tools index are made from it, the feedback form (built by
 * Vite from site/feedback.html) moves to /feedback, and the privacy page,
 * search engine files, redirects for the shop's old addresses and security headers are added.
 * The result in dist-site/ is what Cloudflare serves at forkframe.app (wrangler.jsonc).
 */
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { commonFaq, groups, tasks } from './tasks.mjs';

const here = import.meta.dirname, out = resolve(here, '../dist-site');
const ORIGIN = 'https://forkframe.app';
const read = (name) => readFileSync(resolve(here, name), 'utf8');
const esc = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const json = (data) => JSON.stringify(data).replace(/</g, '\\u003c');
const lower = (text) => text[0].toLowerCase() + text.slice(1);

// ---------- Search and link previews ----------

/** The page's title and description, its address, a link preview and structured data. */
function head({ title, description, path, data }) {
  const url = ORIGIN + path;
  return [
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(description)}">`,
    `<link rel="canonical" href="${url}">`,
    '<link rel="manifest" href="/site.webmanifest">',
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="Forkframe">',
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:image" content="${ORIGIN}/og.png">`,
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    '<meta property="og:image:alt" content="Forkframe: convert, compress and edit files in bulk, in your browser.">',
    '<meta name="twitter:card" content="summary_large_image">',
    data ? `<script type="application/ld+json">${json({ '@context': 'https://schema.org', '@graph': data })}</script>` : '',
  ].filter(Boolean).join('\n    ');
}

/** The page with its <title> and description replaced by `head(...)`. */
function withHead(html, page) {
  const at = /<title>[\s\S]*?<\/title>\s*<meta name="description"[^>]*>/;
  if (!at.test(html)) throw new Error('No <title> and description to replace in ' + page.path);
  return html.replace(at, head(page));
}

const app = (name, url, description) => ({
  '@type': 'WebApplication', name, url, description,
  applicationCategory: 'MultimediaApplication', operatingSystem: 'Any, in a web browser',
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
});
const crumbs = (...items) => ({
  '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: ORIGIN + path })),
});
const where = (t) => t.cloud
  ? 'Runs in <a href="/plans">Forkframe Cloud</a> with a free account: 20 minutes a month, and the files are deleted after the run.'
  : 'Runs in your browser: the files stay on your device and nothing is uploaded. Free, with no account and no watermark.';
const link = (t) => `<li><a href="/${t.slug}">${esc(t.h1)}</a>${t.cloud ? ' <small>Cloud</small>' : ''}</li>`;
const byGroup = (render) => groups.map((g) => {
  const list = tasks.filter((t) => t.group === g);
  return list.length ? `<h3 class="group">${g}</h3>\n<ul class="tools">${list.map(render).join('')}</ul>` : '';
}).join('\n');

// ---------- Pages ----------

const shell = readFileSync(resolve(out, 'start.html'), 'utf8');
renameSync(resolve(out, 'start.html'), resolve(out, 'index.html'));
const after = '<div id="root"></div>';
if (!shell.includes(after)) throw new Error('No #root in the home page');

const homeText = 'Free file tools that run in your browser: compress and merge PDFs, resize and convert images, remove metadata, rename and zip files in bulk. No upload, no account.';
writeFileSync(resolve(out, 'index.html'), withHead(shell, {
  title: 'Forkframe · Convert, compress and edit files in your browser', description: homeText, path: '/',
  data: [
    { '@type': 'WebSite', name: 'Forkframe', url: ORIGIN + '/' },
    { '@type': 'Organization', name: 'Forkframe', url: ORIGIN + '/', logo: ORIGIN + '/icon-512.png', email: 'support@forkframe.app' },
    app('Forkframe', ORIGIN + '/', homeText),
  ],
}).replace(after, `${after}
    <section id="guide" aria-labelledby="all-tools">
      <h2 id="all-tools">Free file tools</h2>
      <p>Each tool opens with its action ready. Tools without the Cloud mark run in your browser, need no account and never upload your files.</p>
      ${byGroup(link)}
      <p class="runs">Need several steps at once? <a href="/editor">Build a workflow in the editor</a> and run it again on new files.</p>
    </section>`));

for (const t of tasks) {
  const path = '/' + t.slug;
  const faq = [...t.faq, ...commonFaq[t.cloud ? 'cloud' : 'browser']];
  const related = t.related.map((slug) => tasks.find((r) => r.slug === slug) ?? fail(`${t.slug}: no task ${slug}`));
  const page = withHead(shell, {
    title: `${t.title} · Forkframe`, description: t.description, path,
    data: [
      app(`Forkframe · ${t.h1}`, ORIGIN + path, t.description),
      crumbs(['Forkframe', '/'], ['Tools', '/tools'], [t.h1, path]),
      { '@type': 'FAQPage', mainEntity: faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
    ],
  }).replace(after, `${after}
    <script type="application/json" id="task">${json({ action: t.action, values: t.values, h1: t.h1, lead: t.lead, drop: t.drop })}</script>
    <section id="guide" aria-labelledby="how">
      <div class="cols">
        <div>
          <h2 id="how">How to ${esc(lower(t.h1))}</h2>
          <ol>${t.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
          <p class="runs">${where(t)}</p>
        </div>
        <div>
          <h2>Questions</h2>
          ${faq.map(([q, a]) => `<h3>${esc(q)}</h3><p>${esc(a)}</p>`).join('\n          ')}
        </div>
      </div>
      <h2>Related tools</h2>
      <ul class="tools">${related.map(link).join('')}</ul>
      <p class="runs"><a href="/tools">All file tools</a> · <a href="/editor">Build your own workflow in the editor</a></p>
    </section>`);
  writeFileSync(resolve(out, t.slug + '.html'), page);
}

function fail(message) { throw new Error(message); }

// The index of every task, made from the privacy page so it shares its look.
const privacy = read('privacy.html');
writeFileSync(resolve(out, 'tools.html'), withHead(privacy, {
  title: 'Free online file tools · Forkframe',
  description: 'Every Forkframe tool: compress, merge and split PDFs, resize, compress and convert images, remove metadata, batch rename and zip files. Free in your browser.',
  path: '/tools',
  data: [crumbs(['Forkframe', '/'], ['Tools', '/tools'])],
}).replace(/<main>[\s\S]*<\/main>/, `<main>
  <nav><a href="/">← Forkframe</a><a href="/editor">Editor</a><a href="/plans">Pricing</a><a href="/privacy">Privacy</a><a href="/feedback">Feedback</a></nav>
  <h1>File tools</h1>
  <p class="lead">Convert, compress, edit and organize files, many at once. Tools without the Cloud mark run in your browser: free, no account, and your files are never uploaded.</p>
  ${groups.map((g) => {
    const list = tasks.filter((t) => t.group === g);
    return list.length ? `<h2>${g}</h2>\n  <ul>${list.map((t) => `<li><a href="/${t.slug}"><b>${esc(t.h1)}</b></a>${t.cloud ? ' · Cloud' : ''}<br>${esc(t.lead)}</li>`).join('\n    ')}</ul>` : '';
  }).join('\n  ')}
  <h2>Your own workflow</h2>
  <p>Chain steps in the <a href="/editor">node editor</a>: resize and watermark, then rename and zip, all in one run you can repeat on new files.</p>
</main>`));

copyFileSync(resolve(here, '404.html'), resolve(out, '404.html'));
writeFileSync(resolve(out, 'privacy.html'), withHead(privacy, {
  title: 'Privacy · Forkframe', path: '/privacy',
  description: 'What Forkframe keeps: files processed in your browser are never uploaded; Forkframe Cloud deletes files after each run.',
}));
writeFileSync(resolve(out, 'plans.html'), withHead(read('plans.html'), {
  title: 'Plans and pricing · Forkframe', path: '/plans',
  description: 'Forkframe is free in your browser. Forkframe Cloud adds video, audio, scans and office files: free for 20 minutes a month, Pro for $12.',
}));
// Bugs, ideas and votes for the Mac app, sent to Forkframe Cloud (forkframe_ee/feedback.py).
writeFileSync(resolve(out, 'feedback.html'), withHead(readFileSync(resolve(out, 'site/feedback.html'), 'utf8'), {
  title: 'Feedback · Forkframe', path: '/feedback',
  description: 'Report a bug, suggest an improvement or tell us you would use Forkframe for Mac. Every message is read by the people who build Forkframe.',
}));
rmSync(resolve(out, 'site'), { recursive: true });
const editor = resolve(out, 'editor.html');
writeFileSync(editor, withHead(readFileSync(editor, 'utf8'), {
  title: 'Workflow editor · Forkframe', path: '/editor',
  description: 'Build file workflows with nodes: branch, convert, resize, merge and rename many files at once, and run them again on new files. Free in your browser.',
  data: [app('Forkframe workflow editor', ORIGIN + '/editor', 'A node editor for batch file workflows that runs in the browser.')],
}));

// Every page worth finding, for search engines.
const today = new Date().toISOString().slice(0, 10);
const listed = ['/', '/tools', ...tasks.map((t) => '/' + t.slug), '/editor', '/plans', '/privacy', '/feedback'];
writeFileSync(resolve(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${listed.map((p) => `  <url><loc>${ORIGIN}${p}</loc><lastmod>${today}</lastmod></url>`).join('\n')}
</urlset>
`);
writeFileSync(resolve(out, 'robots.txt'), `User-agent: *
Allow: /

Sitemap: ${ORIGIN}/sitemap.xml
`);

// pdf.js loads these when a PDF needs them: standard fonts, character maps, colour profiles, image decoders.
// Its script sandbox (quickjs) is left out: PDF scripts never run.
const pdfjs = resolve(here, '../node_modules/pdfjs-dist');
for (const dir of ['standard_fonts', 'cmaps', 'iccs', 'wasm']) {
  cpSync(resolve(pdfjs, dir), resolve(out, 'pdfjs', dir), { recursive: true, filter: (f) => !/quickjs/i.test(f) });
}
copyFileSync(resolve(pdfjs, 'LICENSE'), resolve(out, 'pdfjs', 'LICENSE'));

// The shop lived at forkframe.app until it moved to buy.forkframe.app.
const shop = 'https://buy.forkframe.app';
writeFileSync(resolve(out, '_redirects'), [
  `/start / 301`,
  `/pricing /plans 301`,
  `/business ${shop}/ 302`,
  `/thanks ${shop}/thanks 301`,
  `/terms ${shop}/terms 301`,
  `/refunds ${shop}/refunds 301`,
  `/install ${shop}/install 301`,
  `/install/* ${shop}/install/:splat 301`,
  '',
].join('\n'));

// The pages' small inline scripts (the theme, set before the first paint) are allowed by their hash.
const inline = new Set();
for (const page of readdirSync(out).filter((f) => f.endsWith('.html'))) {
  for (const [, code] of readFileSync(resolve(out, page), 'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    inline.add(`'sha256-${createHash('sha256').update(code).digest('base64')}'`);
  }
}

// Files never leave the page: no connections except to this site and Forkframe Cloud. The one script
// from elsewhere is Cloudflare Web Analytics, which counts visits without cookies (see privacy.html).
const analytics = { script: 'https://static.cloudflareinsights.com', beacon: 'https://cloudflareinsights.com' };
const policy = [
  "default-src 'self'",
  `script-src 'self' 'wasm-unsafe-eval' ${analytics.script} ${[...inline].join(' ')}`.trim(),
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  // Forkframe Cloud: accounts and the steps that run on its servers.
  `connect-src 'self' data: blob: ${process.env.VITE_CLOUD_ORIGIN || 'https://cloud.forkframe.app'} ${analytics.beacon}`,
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
writeFileSync(resolve(out, '_headers'), `/*
  Content-Security-Policy: ${policy}
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Cross-Origin-Opener-Policy: same-origin

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/pdfjs/*
  Cache-Control: public, max-age=86400
`);
console.log('site ready in', out);
