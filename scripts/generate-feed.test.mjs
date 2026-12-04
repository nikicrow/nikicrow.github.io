import { test } from 'node:test';
import assert from 'node:assert/strict';
import { feedItem, renderFeed } from './generate-feed.mjs';

const post = (extra = '') => `---\ntitle: 'A & B <news>'\nslug: hello\ndate: 2026-01-01\nexcerpt: 'One & two'\n${extra}\n---\nContent`;
const now = new Date('2026-11-20T00:00:00Z');
test('drafts and future posts never enter the notification feed', () => {
  assert.equal(feedItem(post('published: false'), 'blog', 'draft.md', now), null);
  assert.equal(feedItem(post('publishedDate: 2099-01-01'), 'blog', 'future.md', now), null);
  assert.equal(feedItem('---\ndraft: true\n---\n', 'project', 'draft.md', now), null);
});
test('release date overrides completion date and links to project details', () => {
  const item = feedItem('---\nid: my-project\ntitle: Project\ncompletedDate: 2020-01-01\npublishedDate: 2026-11-01\n---\n', 'project', 'project.md', now);
  assert.equal(item.url, 'https://nikicrow.github.io/portfolio/my-project');
  assert.equal(item.date.toISOString(), '2026-11-01T00:00:00.000Z');
});
test('feed escapes XML, keeps stable GUIDs and rejects duplicates', () => {
  const item = feedItem(post(), 'blog', 'post.md', now);
  const xml = renderFeed([item]);
  assert.match(xml, /A &amp; B &lt;news&gt;/);
  assert.match(xml, /<guid isPermaLink="true">https:\/\/nikicrow.github.io\/blog\/hello<\/guid>/);
  assert.equal(xml, renderFeed([feedItem(post(), 'blog', 'post.md', new Date('2027-01-01'))]));
  assert.throws(() => renderFeed([item, item]), /Duplicate/);
  assert.throws(() => feedItem(post('publishedDate: invalid'), 'blog', 'bad.md', now), /publication date/);
});
