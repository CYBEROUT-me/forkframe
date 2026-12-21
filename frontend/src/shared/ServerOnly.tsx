import { dashboard, useCloud } from './cloud';

/** A step that runs in Forkframe Cloud rather than in the browser: what that needs, and how much is left. */
export function ServerOnly({ what = 'This action' }: { what?: string }) {
  const cloud = useCloud();
  const open = (label: string, part = '') => <a href={dashboard(part)} target="_blank" rel="noopener">{label}</a>;
  let body;
  if (!cloud) body = <span>Checking your Forkframe Cloud account…</span>;
  else if (cloud.offline) body = <span>Forkframe Cloud cannot be reached right now. Try again in a minute.</span>;
  else if (!cloud.email) {
    body = <>
      <span>Light steps run in your browser; this one needs our servers. Files are uploaded for the run and deleted after it. A free account includes 20 Cloud minutes a month.</span>
      <span>{open('Sign in or create a free account ↗')}</span>
    </>;
  } else if (!cloud.verified) {
    body = <span>Confirm your email first: we sent a link to {cloud.email}. {open('Send it again', '?tab=plan')}</span>;
  } else if ((cloud.left ?? 0) <= 0) {
    body = <span>Your Cloud minutes for this month are used. {open(cloud.plan === 'free' ? 'Upgrade to Pro' : 'See your plan', '?tab=plan')}</span>;
  } else {
    body = <span>{(cloud.left ?? 0).toFixed(0)} of {cloud.allowance} minutes left this month · files are deleted after the run · {open('Your plan', '?tab=plan')}</span>;
  }
  return (
    <div className="serverOnly" id="serverOnly" role="note">
      <b>{what} runs in Forkframe Cloud.</b>
      {body}
    </div>
  );
}
