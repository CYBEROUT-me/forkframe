import { describe, expect, it } from 'vitest';
import { detailLines, fromReport, mailto, payload, problem, referrerPath, technicalDetails, topicFrom } from './form';

describe('feedback form', () => {
  it('reads the topic from the address', () => {
    expect(topicFrom('?topic=mac')).toBe('mac');
    expect(topicFrom('?topic=bug&x=1')).toBe('bug');
    expect(topicFrom('?topic=nope')).toBe('idea');
    expect(topicFrom('')).toBe('idea');
  });

  it('keeps only the path of a page on this site', () => {
    expect(referrerPath('https://forkframe.app/merge-pdf?files=secret#x', 'https://forkframe.app')).toBe('/merge-pdf');
    expect(referrerPath('https://elsewhere.test/page', 'https://forkframe.app')).toBe('');
    expect(referrerPath('', 'https://forkframe.app')).toBe('');
  });

  it('describes the browser as it is sent', () => {
    const d = technicalDetails('Mozilla/5.0 Test', { width: 1440, height: 900 }, 2, '/editor');
    expect(d).toEqual({ browser: 'Mozilla/5.0 Test', screen: '1440×900 @2x', page: '/editor' });
    expect(technicalDetails('UA', { width: 375, height: 812 }, 1, '')).toEqual({ browser: 'UA', screen: '375×812' });
    expect(detailLines(d)).toEqual(['Browser: Mozilla/5.0 Test', 'Screen: 1440×900 @2x', 'Page: /editor']);
    expect(detailLines(null)).toEqual([]);
  });

  it('checks the message and the email', () => {
    expect(problem('too short', '')).toMatch(/at least 10/);
    expect(problem('x'.repeat(5001), '')).toMatch(/under 5000/);
    expect(problem('A real message here', 'nope')).toMatch(/email/);
    expect(problem('A real message here', 'me@example.com')).toBe('');
    expect(problem('A real message here', '  ')).toBe('');
  });

  it('sends only what was given', () => {
    expect(payload('idea', '  Hello there, a thought  ', ' ', null, '')).toEqual({ topic: 'idea', message: 'Hello there, a thought', website: '' });
    const d = { browser: 'UA', screen: '1×1' };
    expect(payload('bug', 'It broke badly', 'a@b.co', d, 'bot')).toEqual({ topic: 'bug', message: 'It broke badly', email: 'a@b.co', details: d, website: 'bot' });
  });

  it('writes the message into an email when sending fails', () => {
    const link = mailto('mac', 'I would use it & love it', { browser: 'UA', screen: '1×1' });
    expect(link.startsWith('mailto:support@forkframe.app?subject=')).toBe(true);
    const body = decodeURIComponent(link.split('&body=')[1]);
    expect(body).toBe('I would use it & love it\n\n--\nBrowser: UA\nScreen: 1×1');
    expect(decodeURIComponent(link.split('subject=')[1].split('&')[0])).toBe('Forkframe feedback · Mac app');
    expect(fromReport('Boom')).toContain('“Boom”');
  });
});
