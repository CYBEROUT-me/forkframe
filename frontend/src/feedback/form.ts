/** The feedback form's rules, shared by the page and its tests: topics, limits, details, the email fallback. */

export type Topic = 'bug' | 'idea' | 'mac' | 'other';

export const TOPICS: { id: Topic; label: string; prompt: string; placeholder: string }[] = [
  { id: 'bug', label: 'Bug', prompt: 'What went wrong?',
    placeholder: 'What did you do, what did you expect, and what happened instead?' },
  { id: 'idea', label: 'Idea', prompt: 'What would make Forkframe better?',
    placeholder: 'A tool you miss, a step that takes too long, something that confused you…' },
  { id: 'mac', label: 'Mac app', prompt: 'Would you use Forkframe for Mac?',
    placeholder: 'What would you use it for? Which files, how often, and what matters most: offline, speed, Finder…' },
  { id: 'other', label: 'Other', prompt: 'What is on your mind?',
    placeholder: 'Anything else you would like to tell us.' },
];

export const MESSAGE_MIN = 10;
export const MESSAGE_MAX = 5000;
export const SUPPORT = 'support@forkframe.app';

/** The topic from ?topic=, or Idea when there is none. */
export function topicFrom(search: string): Topic {
  const t = new URLSearchParams(search).get('topic');
  return TOPICS.some((x) => x.id === t) ? (t as Topic) : 'idea';
}

/** Only the path of the page someone came from on this site: no query, no fragment, no other sites. */
export function referrerPath(referrer: string, origin: string): string {
  try {
    const url = new URL(referrer);
    return url.origin === origin ? url.pathname.slice(0, 200) : '';
  } catch {
    return '';
  }
}

export type Details = { browser: string; screen: string; page?: string };

/** What a bug report adds about the browser, exactly as sent and shown. */
export function technicalDetails(userAgent: string, screen: { width: number; height: number }, ratio: number, page: string): Details {
  const d: Details = {
    browser: userAgent.slice(0, 300),
    screen: `${screen.width}×${screen.height}` + (ratio && ratio !== 1 ? ` @${Math.round(ratio * 100) / 100}x` : ''),
  };
  if (page) d.page = page;
  return d;
}

/** A problem with the fields, or '' when they can be sent. */
export function problem(message: string, email: string): string {
  const n = message.trim().length;
  if (n < MESSAGE_MIN) return `Write at least ${MESSAGE_MIN} characters.`;
  if (n > MESSAGE_MAX) return `Keep it under ${MESSAGE_MAX} characters.`;
  const e = email.trim();
  if (e && !/^[^@\s<>()[\],;:"\\]{1,64}@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(e)) return 'Check the email address, or leave it empty.';
  return '';
}

/** The body Forkframe Cloud's POST /feedback takes. */
export function payload(topic: Topic, message: string, email: string, details: Details | null, website: string) {
  return {
    topic, message: message.trim(), website,
    ...(email.trim() ? { email: email.trim() } : {}),
    ...(details ? { details } : {}),
  };
}

const LABELS: Record<keyof Details, string> = { browser: 'Browser', screen: 'Screen', page: 'Page' };

/** The details as lines, for the preview and for the email fallback. */
export function detailLines(details: Details | null): string[] {
  return details ? (Object.keys(LABELS) as (keyof Details)[]).filter((k) => details[k]).map((k) => `${LABELS[k]}: ${details[k]}`) : [];
}

/** A mailto: link with the message written in, for when sending fails. Long messages are cut to fit mail apps. */
export function mailto(topic: Topic, message: string, details: Details | null): string {
  const label = TOPICS.find((t) => t.id === topic)!.label;
  const lines = detailLines(details);
  let text = message.trim();
  if (text.length > 1800) text = text.slice(0, 1800) + '…';
  const body = text + (lines.length ? '\n\n--\n' + lines.join('\n') : '');
  return `mailto:${SUPPORT}?subject=${encodeURIComponent('Forkframe feedback · ' + label)}&body=${encodeURIComponent(body)}`;
}

/** The message a "Report this" link starts the form with. */
export function fromReport(error: string): string {
  return `The error said: “${error}”\n\nWhat I was doing: `;
}
