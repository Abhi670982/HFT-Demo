"use client";

// Small recruiter pieces shared by the feed (RadarShell) and the map popup (RadarMap): the avatar,
// the email line (masked until the client asks; then the address with a Copy button) and the
// LinkedIn link. The address only ever arrives from POST .../radar/hr-reveal, one recruiter at a time.
import Icon from "./Icon";
import { initialsOf, type RadarHr, type RevealState } from "./radarData";

export function HrAvatar({ name }: { name: string }) {
  return (
    <span className="radar-avatar" aria-hidden="true">
      {initialsOf(name)}
      <span className="radar-avatar-dot" />
    </span>
  );
}

export function HrEmail({ hr, rv }: { hr: RadarHr; rv: RevealState }) {
  const email = rv.emails[hr.id];
  if (email) {
    return (
      <span className="radar-hr-mail">
        <span className="radar-hr-addr is-open">{email}</span>
        <button type="button" className="radar-btn is-hr" onClick={() => rv.copy(email)} aria-label={`Copy ${email}`}>
          <Icon name="copy" size={12} /> Copy
        </button>
      </span>
    );
  }
  if (!hr.maskedEmail) return <span className="radar-hr-mail"><span className="radar-hr-addr">No email on file</span></span>;
  const busy = rv.pending.has(hr.id);
  return (
    <span className="radar-hr-mail">
      <span className="radar-hr-addr" aria-label={`Email hidden: ${hr.maskedEmail}`}>{hr.maskedEmail}</span>
      <button type="button" className="radar-btn is-hr" onClick={() => rv.reveal(hr.id)} disabled={busy} aria-label={`Show email of ${hr.name}`}>
        <Icon name="eye" size={12} /> {busy ? "Showing…" : "Show email"}
      </button>
    </span>
  );
}

export function HrLinkedIn({ hr }: { hr: RadarHr }) {
  if (!hr.linkedinUrl) return null;
  const search = hr.linkedinKind === "search";
  const label = search ? `Find ${hr.name} on LinkedIn (opens a new tab)` : `${hr.name} on LinkedIn (opens a new tab)`;
  return (
    <a className="radar-x radar-hr-li" href={hr.linkedinUrl} target="_blank" rel="noopener noreferrer" aria-label={label} title={search ? "Find on LinkedIn" : "LinkedIn profile"}>
      <Icon name="linkedin" size={14} />
    </a>
  );
}
