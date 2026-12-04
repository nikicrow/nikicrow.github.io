import { newsletterFormUrl } from '../data/newsletter';

export function Newsletter() {
  // Don't advertise a subscription that cannot yet be completed.
  if (!newsletterFormUrl) return null;

  return (
    <section aria-labelledby="newsletter-title" style={{ marginTop: 48, padding: '28px clamp(20px, 4vw, 36px)', border: '1px dashed var(--zine-ink2)', borderRadius: 12, background: 'var(--zine-cream)' }}>
      <h2 id="newsletter-title" style={{ fontFamily: 'var(--zine-display)', fontSize: 28, marginBottom: 10 }}>A little note when there’s something new</h2>
      <p style={{ fontSize: 16, lineHeight: 1.7, maxWidth: 600, marginBottom: 20 }}>New blog posts, new projects, and a link to explore them. Delivered to your inbox. Unsubscribe whenever you like.</p>
      <a href={newsletterFormUrl} className="zine-tape-button" style={{ display: 'inline-block', background: 'var(--zine-terracotta)', color: '#fff', borderRadius: 999, padding: '12px 22px', fontSize: 16, fontWeight: 700, textDecoration: 'none' }}>Subscribe to updates</a>
      <p style={{ marginTop: 14, fontSize: 14, color: 'var(--zine-ink2)' }}>Enter your name and email on the signup form, then confirm your email to join.</p>
    </section>
  );
}
