// Assignment emails with a calendar file (roadmap item 5). Off unless RESEND_API_KEY and EMAIL_FROM are set;
// local and test runs log instead. Members only hear about published events, so a draft never leaks.
import type { Context } from 'hono';
import type { AppEnv, Env } from '../env';

export type Mail = { to: string; subject: string; text: string; ics: string };
export type Mailer = (m: Mail) => Promise<void>;
type Kind = 'assigned' | 'cancelled';

export function mailerFromEnv(env: Env): Mailer | null {
  if (env.RESEND_API_KEY && env.EMAIL_FROM) {
    return async (m) => {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          from: env.EMAIL_FROM,
          to: m.to,
          subject: m.subject,
          text: m.text,
          attachments: [{ filename: 'shift.ics', content: btoa(String.fromCharCode(...new TextEncoder().encode(m.ics))), content_type: 'text/calendar' }],
        }),
      });
      if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
    };
  }
  if (env.ENV === 'local' || env.ENV === 'test') return async (m) => console.log(`[email] to ${m.to}: ${m.subject}`);
  return null;
}

/** Manila local "2027-03-04T08:00" → iCalendar UTC "20270304T000000Z" (Manila is UTC+8, no daylight saving). */
const utc = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsTime = (local: string) => utc(new Date(`${local}:00+08:00`));
const icsText = (s: string) => s.replace(/[\\;,]/g, (ch) => `\\${ch}`).replace(/\r?\n/g, '\\n');

type Row = { id: number; email: string; firstName: string | null; title: string; venue: string | null; label: string; startAt: string; endAt: string; reason: string | null };

// shortcut: lines aren't folded at 75 octets; calendar apps accept long lines, fold if one ever rejects a long title.
export function icsFor(r: Row, kind: Kind, now = new Date()): string {
  const cancelled = kind === 'cancelled';
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//UMAL//Management//EN',
    `METHOD:${cancelled ? 'CANCEL' : 'PUBLISH'}`,
    'BEGIN:VEVENT',
    `UID:assignment-${r.id}@umal`,
    `DTSTAMP:${utc(now)}`,
    `DTSTART:${icsTime(r.startAt)}`,
    `DTEND:${icsTime(r.endAt)}`,
    `SUMMARY:${icsText(`${r.title}: ${r.label}`)}`,
    ...(r.venue ? [`LOCATION:${icsText(r.venue)}`] : []),
    `STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    `SEQUENCE:${cancelled ? 1 : 0}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

const when = (r: Row) => `${r.startAt.replace('T', ' ')} to ${r.startAt.slice(0, 10) === r.endAt.slice(0, 10) ? r.endAt.slice(11) : r.endAt.replace('T', ' ')}`;

export function mailFor(r: Row, kind: Kind, appUrl: string): Mail {
  const hi = `Hi ${r.firstName || 'there'},`;
  const where = r.venue ? `\nWhere: ${r.venue}` : '';
  const text =
    kind === 'assigned'
      ? `${hi}\n\nYou're assigned to ${r.title}, ${r.label}.\nWhen: ${when(r)} (Manila time)${where}\n\nOpen the attached file to add it to your calendar.\nIf you can't make it, send a request from your shifts: ${appUrl}/me/\n`
      : `${hi}\n\nYou're no longer assigned to ${r.title}, ${r.label} (${when(r)}).${r.reason ? `\nReason: ${r.reason}` : ''}\n\nOpen the attached file to remove it from your calendar.\nYour shifts: ${appUrl}/me/\n`;
  return { to: r.email, subject: `${kind === 'assigned' ? "You're on" : "You're off"} ${r.title}: ${r.label}`, text, ics: icsFor(r, kind) };
}

/**
 * Emails the members of these assignments. Only events that are published (or, for cancellations, cancelled) count;
 * the caller skips events that were drafts. Who to email is read before the response, so a later publish can't double
 * it; sending happens after. A failed email never fails the request.
 */
export async function notify(c: Context<AppEnv>, kind: Kind, assignmentIds: number[]) {
  const mailer = c.get('mailer') ?? mailerFromEnv(c.env);
  if (!mailer || !assignmentIds.length) return;
  const rows = (
    await c.env.DB.prepare(
      `SELECT a.id, m.email, m.first_name AS firstName, e.title, e.venue, s.label, s.start_at AS startAt, s.end_at AS endAt, a.cancel_reason AS reason
       FROM assignments a JOIN members m ON m.id = a.member_id JOIN events e ON e.id = a.event_id JOIN shifts s ON s.id = a.shift_id
       WHERE a.id IN (SELECT value FROM json_each(?1)) AND e.status IN (${kind === 'assigned' ? `'published'` : `'published', 'cancelled'`})`,
    )
      .bind(JSON.stringify(assignmentIds))
      .all<Row>()
  ).results;
  const send = (async () => {
    for (const [i, r] of rows.entries()) {
      if (i) await new Promise((done) => setTimeout(done, 600)); // Resend allows about 2 requests a second.
      await mailer(mailFor(r, kind, c.env.BETTER_AUTH_URL)).catch((e) => console.error('[email] failed', r.id, e));
    }
  })();
  try {
    c.executionCtx.waitUntil(send);
  } catch {
    // No execution context (in-process tests): sending still runs in the background.
  }
}
