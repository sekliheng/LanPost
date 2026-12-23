import { describe, expect, it } from 'vitest';
import { linkToRequest } from './documentLinks.ts';
import { renderMarkdown } from './markdown.ts';

const known = '11111111-1111-4111-8111-111111111111';
const render = (text: string) => renderMarkdown(text, (id) => id === known);

describe('renderMarkdown', () => {
  it('shows HTML as text', () => {
    const html = render(
      '<script>alert(1)</script> <img src=x onerror=alert(1)>\n\n<iframe></iframe>',
    );
    expect(html).not.toMatch(/<(script|img|iframe)/);
    expect(html).toContain('&lt;script&gt;');
  });

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'java&#115;cript:alert(1)',
    'data:text/html,hi',
    'file:///etc/passwd',
    'vbscript:x',
    '//evil.test/x',
    'request:not-an-id',
  ])('makes no link of %s', (url) => {
    expect(render(`[x](${url}) [y](<${url}>)`)).not.toContain('<a');
  });

  it('never loads an image', () => {
    const html = render(
      '![a "b](https://evil.test/pixel.png?q=1)\n\n![x][r]\n\n[r]: http://e.test/i',
    );
    expect(html).not.toContain('<img');
    expect(html).toContain('Image not loaded: a &quot;b');
  });

  it('links to requests, and marks links that lead nowhere', () => {
    expect(render(linkToRequest(known, 'List [all]'))).toBe(
      `<p><a href="request:${known}">List [all]</a></p>\n`,
    );
    const lost = render(linkToRequest('22222222-2222-4222-8222-222222222222', 'Gone'));
    expect(lost).toContain('class="link-broken"');
    expect(lost).not.toContain('href');
  });

  it('keeps table alignment without styles', () => {
    const html = render('|a|b|\n|--|-:|\n|1|2|');
    expect(html).toContain('<td class="align-right">2</td>');
    expect(html).not.toContain('style');
  });
});
