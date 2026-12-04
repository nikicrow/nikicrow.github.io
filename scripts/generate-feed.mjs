import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const root = fileURLToPath(new URL('../', import.meta.url));
const site = 'https://nikicrow.github.io';
export const escapeXml = value => String(value).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

export function feedItem(source, kind, filename, now = new Date()) {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) throw new Error(`Missing frontmatter: ${filename}`);
  const data = yaml.load(match[1], { schema: yaml.JSON_SCHEMA });
  if (kind === 'blog' ? data.published === false : data.draft === true) return null;
  const id = kind === 'blog' ? data.slug : data.id;
  // publishedDate lets a newly released project use its release date rather
  // than an older completion date. Never use build time: it causes re-sends.
  const rawDate = data.publishedDate || (kind === 'blog' ? data.date : data.completedDate);
  const date = new Date(rawDate);
  if (!id || !data.title || !rawDate || Number.isNaN(date.getTime())) {
    throw new Error(`Feed requires an ID, title and publication date: ${filename}`);
  }
  if (date > now) return null;
  const url = `${site}/${kind === 'blog' ? 'blog' : 'portfolio'}/${encodeURIComponent(id)}`;
  return { title: data.title, description: (kind === 'blog' ? data.excerpt : data.description) || '', url, date, kind };
}

export function renderFeed(items) {
  const sorted = [...items].sort((a, b) => b.date - a.date || a.url.localeCompare(b.url));
  const urls = new Set();
  for (const item of sorted) {
    if (urls.has(item.url)) throw new Error(`Duplicate feed URL: ${item.url}`);
    urls.add(item.url);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>
<title>Niki Crow — blogs and projects</title>
<link>${site}</link>
<description>New writing and projects from Niki Crow.</description>
<language>en-au</language>
<atom:link href="${site}/feed.xml" rel="self" type="application/rss+xml" />
${sorted.length ? `<lastBuildDate>${sorted[0].date.toUTCString()}</lastBuildDate>` : ''}
${sorted.map(item => `<item>
<title>${escapeXml(item.title)}</title>
<link>${escapeXml(item.url)}</link>
<guid isPermaLink="true">${escapeXml(item.url)}</guid>
<pubDate>${item.date.toUTCString()}</pubDate>
<category>${item.kind === 'blog' ? 'Blog' : 'Project'}</category>
<description>${escapeXml(item.description)}</description>
</item>`).join('\n')}
</channel></rss>\n`;
}

async function generate() {
  const items = [];
  for (const [folder, kind] of [['blog_posts', 'blog'], ['projects', 'project']]) {
    const dir = path.join(root, 'frontend/src', folder);
    for (const filename of (await readdir(dir)).filter(name => name.endsWith('.md'))) {
      const item = feedItem(await readFile(path.join(dir, filename), 'utf8'), kind, filename);
      if (item) items.push(item);
    }
  }
  await mkdir(path.join(root, 'build'), { recursive: true });
  await writeFile(path.join(root, 'build/feed.xml'), renderFeed(items));
  console.log(`Generated feed.xml with ${items.length} published blogs and projects.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await generate();
