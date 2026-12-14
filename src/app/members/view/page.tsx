'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { toast } from 'sonner';
import { AdviserShell } from '@/components/layout/AdviserShell';
import { AppGate } from '@/components/layout/AppGate';
import { AssignmentStatus } from '@/components/member/AssignmentStatus';
import { MemberLeadRoles, MemberTeams } from '@/components/members/MemberTeams';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useEraseMember, useMember, useUpdateMember } from '@/lib/api';
import { hoursLabel, shiftWhen } from '@/lib/format';
import type { MemberDetail, MemberPatch } from '../../../../shared/api';
import { isStaff, ROLE_LABEL, type Role } from '../../../../shared/enums';
import { manilaNow } from '../../../../shared/time';

type Action = { patch: MemberPatch; title: string; body: string; confirm: string; destructive?: boolean };

/** True when the viewer may change this account: never their own, and an admin's only by another admin (same rules as the server). */
const canChange = (m: MemberDetail['member'], viewer: { id: number; role: Role }) => m.id !== viewer.id && (m.role !== 'admin' || viewer.role === 'admin');

function roleActions(m: MemberDetail['member'], name: string, viewer: Role): Action[] {
  if (m.role === 'member') {
    return [{ patch: { role: 'adviser' }, title: `Make ${name} an adviser?`, body: 'Advisers can manage members, events, assignments, settings and the audit log.', confirm: 'Make adviser' }];
  }
  if (m.role === 'admin') {
    return [{ patch: { role: 'adviser' }, title: `Make ${name} an adviser?`, body: 'They keep staff access but can no longer change admin accounts or grant admin.', confirm: 'Make adviser', destructive: true }];
  }
  return [
    { patch: { role: 'member' }, title: `Make ${name} a member?`, body: 'They lose adviser access immediately.', confirm: 'Make member', destructive: true },
    // Admin is reserved: only an admin can grant it.
    ...(viewer === 'admin'
      ? [{ patch: { role: 'admin' as const }, title: `Make ${name} an admin?`, body: 'Admins can do everything advisers can, and can also change admin accounts and grant admin.', confirm: 'Make admin' }]
      : []),
  ];
}

function actionsFor(d: MemberDetail, name: string, viewer: Role): Action[] {
  const m = d.member;
  // Same rule as the server: not-yet-started shifts still marked assigned (history is capped at 100, newest first).
  const now = manilaNow();
  const upcoming = d.assignments.filter((a) => a.status === 'assigned' && a.startAt > now).length;
  return [
    ...roleActions(m, name, viewer),
    m.status === 'active'
      ? {
          patch: { status: 'inactive' },
          title: `Deactivate ${name}?`,
          body:
            upcoming > 0
              ? `They can't sign in or be assigned, and they're removed from their ${upcoming} upcoming ${upcoming === 1 ? 'shift' : 'shifts'} (reason "Member deactivated"). Reactivating won't bring those shifts back.`
              : "They can't sign in or be assigned.",
          confirm: 'Deactivate',
          destructive: true,
        }
      : { patch: { status: 'active' }, title: `Reactivate ${name}?`, body: 'They can sign in and be assigned again.', confirm: 'Reactivate' },
  ];
}

function HistoryStatus({ status }: { status: MemberDetail['assignments'][number]['status'] }) {
  return status === 'cancelled' ? <span className="text-muted-foreground">Cancelled</span> : <AssignmentStatus status={status} />;
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg border p-3">
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className="text-xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function Profile({ viewer }: { viewer: { id: number; role: Role } }) {
  const id = Number(useSearchParams().get('id')) || null;
  const { data, isLoading, isError } = useMember(id);
  const update = useUpdateMember(id ?? 0);
  const [pending, setPending] = useState<Action | null>(null);
  const erase = useEraseMember(id ?? 0);
  const [erasing, setErasing] = useState(false);
  const [typed, setTyped] = useState('');
  if (isError) return <p className="text-sm text-destructive">Member not found.</p>;
  if (isLoading || !data) return <Skeleton className="h-96" />;

  const m = data.member;
  const name = [m.firstName, m.lastName].filter(Boolean).join(' ') || m.email;
  const fields: [string, string | number | null][] = [
    ['Student number', m.studentNumber],
    ['College', data.collegeCode],
    ['Course', data.courseName],
    ['Year level', m.yearLevel],
    ['Gender', m.gender === 'M' ? 'Male' : m.gender === 'F' ? 'Female' : null],
    ['Height', m.heightCm && `${m.heightCm} cm`],
    ['T-shirt', m.tshirtSize],
    ['Joined (school year)', m.batchYear],
  ];

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="flex flex-wrap items-center gap-2 text-xl font-semibold">
            {name}
            {isStaff(m.role) && <Badge>{ROLE_LABEL[m.role]}</Badge>}
            {m.erasedAt ? <Badge variant="outline">Erased</Badge> : m.status === 'inactive' && <Badge variant="outline">Inactive</Badge>}
          </h2>
          <p className="text-sm break-all text-muted-foreground">
            {m.erasedAt ? `Personal data erased on request, ${m.erasedAt.slice(0, 10)}. Service records are kept without a name.` : m.email}
          </p>
        </div>
        {!m.erasedAt && m.role === 'admin' && !canChange(m, viewer) && m.id !== viewer.id && (
          <p className="text-sm text-muted-foreground">Only an admin can change an admin account.</p>
        )}
        {!m.erasedAt && canChange(m, viewer) && (
          <div className="flex flex-wrap gap-2">
            {actionsFor(data, name, viewer.role).map((a) => (
              <Button key={a.confirm} variant={a.destructive ? 'outline' : 'default'} size="sm" onClick={() => setPending(a)}>
                {a.confirm}
              </Button>
            ))}
            {m.role === 'member' && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setTyped('');
                  setErasing(true);
                }}
              >
                Erase personal data
              </Button>
            )}
          </div>
        )}
      </header>

      <section aria-labelledby="stats-title" className="space-y-2">
        <h3 id="stats-title" className="font-semibold">
          {data.activeTerm ? `${data.activeTerm.name} so far` : 'No active term'}
          <span className="ml-2 text-sm font-normal text-muted-foreground">Schedule {data.scheduleSubmitted ? 'submitted' : 'missing'}</span>
        </h3>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <Stat label="Hours served" value={hoursLabel(data.stats.hours)} />
          <Stat label="Shifts" value={data.stats.shifts} />
          <Stat label="Attended" value={data.stats.attended} />
          <Stat label="No-shows" value={data.stats.noShow} />
          <Stat label="Excused" value={data.stats.excused} />
        </dl>
      </section>

      {m.role === 'member' && <MemberTeams key={data.teams.map((t) => t.id).join()} memberId={m.id} current={data.teams} readOnly={!!m.erasedAt} />}
      {m.role === 'member' && <MemberLeadRoles key={data.leadRoles.map((r) => r.id).join()} memberId={m.id} current={data.leadRoles} readOnly={!!m.erasedAt} />}

      <section aria-labelledby="profile-title" className="space-y-2">
        <h3 id="profile-title" className="font-semibold">
          Profile
        </h3>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          {fields.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3 border-b py-1.5">
              <dt className="text-muted-foreground">{k}</dt>
              <dd>{v ?? '—'}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="history-title" className="space-y-2">
        <h3 id="history-title" className="font-semibold">
          Assignment history
        </h3>
        {data.assignments.length ? (
          <>
          {/* Phones: one card per assignment instead of a table that scrolls sideways. */}
          <ul className="divide-y rounded-lg border sm:hidden">
            {data.assignments.map((a) => (
              <li key={a.id} className="space-y-1 px-4 py-3">
                <div className="flex items-start justify-between gap-3">
                  <Link href={`/events/view/?id=${a.eventId}`} className="min-w-0 font-medium underline-offset-4 hover:underline">
                    {a.eventTitle}
                  </Link>
                  <HistoryStatus status={a.status} />
                </div>
                <p className="text-sm">
                  {a.shiftLabel} <span className="text-muted-foreground">· {a.source === 'ai' ? 'AssignAI' : 'Manual'}</span>
                </p>
                <p className="text-xs text-muted-foreground tabular-nums">{shiftWhen(a.startAt, a.endAt)}</p>
              </li>
            ))}
          </ul>
          <div className="hidden rounded-lg border sm:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Event</TableHead>
                  <TableHead>Shift</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.assignments.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell>
                      <Link href={`/events/view/?id=${a.eventId}`} className="font-medium underline-offset-4 hover:underline">
                        {a.eventTitle}
                      </Link>
                    </TableCell>
                    <TableCell>
                      {a.shiftLabel}
                      <div className="text-xs text-muted-foreground tabular-nums">{shiftWhen(a.startAt, a.endAt)}</div>
                    </TableCell>
                    <TableCell>{a.source === 'ai' ? 'AssignAI' : 'Manual'}</TableCell>
                    <TableCell>
                      <HistoryStatus status={a.status} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">No assignments yet.</p>
        )}
      </section>

      <Dialog open={!!pending} onOpenChange={(o) => !o && setPending(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{pending?.title}</DialogTitle>
            <DialogDescription>{pending?.body} The change is recorded in the audit log.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPending(null)}>
              Cancel
            </Button>
            <Button
              variant={pending?.destructive ? 'destructive' : 'default'}
              disabled={update.isPending}
              onClick={() =>
                pending &&
                update.mutate(pending.patch, {
                  onSuccess: () => {
                    toast.success('Saved');
                    setPending(null);
                  },
                  onError: (e) => toast.error(e.message),
                })
              }
            >
              {pending?.confirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={erasing} onOpenChange={setErasing}>
        <DialogContent>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              erase.mutate(typed, {
                onSuccess: () => {
                  toast.success('Personal data erased');
                  setErasing(false);
                },
                onError: (err) => toast.error(err.message),
              });
            }}
          >
            <DialogHeader>
              <DialogTitle>Erase {name}&apos;s personal data?</DialogTitle>
              <DialogDescription>
                Use this when they ask for their data to be deleted. Their name, email, profile, class schedule, unavailability and
                cancel reasons are removed, and they&apos;re signed out and deactivated. Hours and attendance stay, without a name, so
                reports still add up. This can&apos;t be undone.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="erase-confirm">Type their email to confirm</Label>
              <Input id="erase-confirm" type="email" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={m.email} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setErasing(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive" disabled={erase.isPending || typed.trim().toLowerCase() !== m.email.toLowerCase()}>
                Erase personal data
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** App Flow §2: profile, term stats, history, role/status actions. */
export default function MemberViewPage() {
  return (
    <AppGate require="staff">
      {(me) => (
        <AdviserShell me={me!} title="Member">
          <Suspense fallback={<Skeleton className="h-96" />}>
            <Profile viewer={me!.member!} />
          </Suspense>
        </AdviserShell>
      )}
    </AppGate>
  );
}
