'use client';

import { PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { useLeadRoles, useSaveLeadRole, useTags, useTeams } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { LeadRoleDTO, StaffingRule } from '../../../shared/lead-roles';

type Ref = { id: number; name: string };
const onError = (e: Error) => toast.error(e.message);

/** Options that are on, plus any the role still uses that were turned off (so they show and can be removed). */
function withCurrent(active: Ref[] | undefined, current: Ref[]): Ref[] {
  const extra = current.filter((c, i) => !active?.some((a) => a.id === c.id) && current.findIndex((x) => x.id === c.id) === i);
  return [...(active ?? []), ...extra];
}

/** 'Production (any event); Ambassadors (Photoshoot, Video shoot)'. */
function staffingSummary(r: LeadRoleDTO): string {
  const byTeam = new Map<string, string[] | null>(); // null = any event
  for (const s of r.staffing) {
    const tags = byTeam.get(s.teamName);
    if (s.tagName === null || tags === null) byTeam.set(s.teamName, null);
    else byTeam.set(s.teamName, [...(tags ?? []), s.tagName]);
  }
  return [...byTeam].map(([team, tags]) => `${team} (${tags ? tags.join(', ') : 'any event'})`).join('; ');
}

function powersSummary(r: LeadRoleDTO): string {
  const tags = r.eventTags.map((t) => t.name).join(', ');
  return [
    r.canAttendance && 'mark attendance',
    r.canAssignai && 'use AssignAI',
    r.canEvents && (tags ? `create and edit events tagged ${tags}` : 'create and edit events (no tags picked yet)'),
  ]
    .filter(Boolean)
    .join(' · ');
}

function RoleEditor({ role, onClose }: { role: LeadRoleDTO | null; onClose: () => void }) {
  const save = useSaveLeadRole();
  const teams = useTeams();
  const tags = useTags();
  const [name, setName] = useState(role?.name ?? '');
  const [flags, setFlags] = useState({ canAttendance: role?.canAttendance ?? false, canAssignai: role?.canAssignai ?? false, canEvents: role?.canEvents ?? false });
  const [rules, setRules] = useState<StaffingRule[]>(() => role?.staffing.map(({ teamId, tagId }) => ({ teamId, tagId })) ?? []);
  const [eventTagIds, setEventTagIds] = useState(() => role?.eventTags.map((t) => t.id) ?? []);
  const [error, setError] = useState<string | null>(null);

  const teamOptions = withCurrent(teams.data, role?.staffing.map((s) => ({ id: s.teamId, name: s.teamName })) ?? []);
  const tagOptions = withCurrent(tags.data, [
    ...(role?.staffing.flatMap((s) => (s.tagId === null ? [] : [{ id: s.tagId, name: s.tagName! }])) ?? []),
    ...(role?.eventTags ?? []),
  ]);
  const setRule = (i: number, patch: Partial<StaffingRule>) => setRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const flag = (key: keyof typeof flags, label: string) => (
    <Field orientation="horizontal">
      <Switch id={`role-${key}`} checked={flags[key]} onCheckedChange={(v) => setFlags((f) => ({ ...f, [key]: v }))} />
      <FieldLabel htmlFor={`role-${key}`} className="font-normal">
        {label}
      </FieldLabel>
    </Field>
  );

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{role ? `Edit ${role.name}` : 'New lead role'}</DialogTitle>
          <DialogDescription>Give it to members on their profile. Someone with several roles can do what any of them allows.</DialogDescription>
        </DialogHeader>
        <form
          id="role-form"
          noValidate
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return setError('Give the role a name');
            const body = { name: name.trim(), ...flags, staffing: rules, eventTagIds };
            save.mutateAsync(role ? { id: role.id, ...body } : body).then(
              (r) => (toast.success(role ? `Saved ${r.name}` : `Added ${r.name}`), onClose()),
              (err: Error) => setError(err.message),
            );
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="role-name">Name</Label>
            <Input id="role-name" value={name} maxLength={60} placeholder="Production Lead" onChange={(e) => setName(e.target.value)} />
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Can staff</legend>
            <p className="text-xs text-muted-foreground">A team&apos;s shifts, on any event or only on events with a tag. They can add and remove those volunteers.</p>
            {rules.length > 0 && (
              <ul className="space-y-2">
                {rules.map((r, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-2">
                    <Select value={String(r.teamId)} onValueChange={(v) => setRule(i, { teamId: Number(v) })}>
                      <SelectTrigger aria-label={`Rule ${i + 1} team`} className="w-40">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {teamOptions.map((t) => (
                          <SelectItem key={t.id} value={String(t.id)}>
                            {t.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <span className="text-sm text-muted-foreground">on</span>
                    <Select value={r.tagId === null ? 'any' : String(r.tagId)} onValueChange={(v) => setRule(i, { tagId: v === 'any' ? null : Number(v) })}>
                      <SelectTrigger aria-label={`Rule ${i + 1} events`} className="w-44">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="any">Any event</SelectItem>
                        {tagOptions.map((t) => (
                          <SelectItem key={t.id} value={String(t.id)}>
                            {t.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-8 pointer-coarse:size-11"
                      aria-label={`Remove rule ${i + 1}`}
                      onClick={() => setRules((rs) => rs.filter((_, j) => j !== i))}
                    >
                      <Trash2Icon className="size-4" aria-hidden />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <Button type="button" size="sm" variant="outline" disabled={!teamOptions.length} onClick={() => setRules((rs) => [...rs, { teamId: teamOptions[0].id, tagId: null }])}>
              <PlusIcon className="size-4" aria-hidden /> Add rule
            </Button>
          </fieldset>

          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">On shifts they can staff, they can also</legend>
            {flag('canAttendance', 'Mark attendance')}
            {flag('canAssignai', 'Use AssignAI')}
          </fieldset>

          <fieldset className="space-y-3">
            <legend className="sr-only">Events</legend>
            {flag('canEvents', 'Create and edit events')}
            {flags.canEvents && (
              <div className="space-y-1 pl-1">
                <p className="text-xs text-muted-foreground">With these tags. They can edit an event only when all of its tags are ticked here.</p>
                <div role="group" aria-label="Event tags" className="flex flex-wrap gap-x-5 gap-y-1">
                  {tagOptions.map((t) => (
                    <label key={t.id} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        checked={eventTagIds.includes(t.id)}
                        onChange={(e) => setEventTagIds((ids) => (e.target.checked ? [...ids, t.id] : ids.filter((id) => id !== t.id)))}
                      />
                      {t.name}
                    </label>
                  ))}
                  {tags.data && !tagOptions.length && <p className="text-sm text-muted-foreground">No tags yet. Add them in Settings → Tags.</p>}
                </div>
                {!eventTagIds.length && <p className="text-xs text-muted-foreground">Pick at least one tag, or they can&apos;t create events.</p>}
              </div>
            )}
          </fieldset>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="role-form" disabled={save.isPending}>
            {role ? 'Save role' : 'Add role'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Settings → Roles: lead roles staff give to members (e.g. Production Lead). */
export function LeadRolesSettings() {
  const { data } = useLeadRoles();
  const save = useSaveLeadRole();
  const [editing, setEditing] = useState<LeadRoleDTO | 'new' | null>(null);

  if (!data) return <Skeleton className="h-48" />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">
          A lead role lets a member run part of the work, like a Production Lead staffing their team. Turning a role off takes its powers away from
          everyone who has it. Leads can already staff their shifts and mark attendance; creating events and AssignAI switch on in upcoming updates.
        </p>
        <Button variant="outline" onClick={() => setEditing('new')}>
          <PlusIcon className="size-4" aria-hidden /> New role
        </Button>
      </div>
      {data.length > 0 ? (
        <ul className="divide-y rounded-lg border">
          {data.map((r) => {
            const powers = powersSummary(r);
            return (
              <li key={r.id} className="flex items-start gap-3 p-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cn('font-semibold', !r.active && 'text-muted-foreground line-through')}>{r.name}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      · {r.memberCount} active {r.memberCount === 1 ? 'member' : 'members'}
                    </span>
                    <Button size="icon" variant="ghost" className="size-8 pointer-coarse:size-11" aria-label={`Edit ${r.name}`} onClick={() => setEditing(r)}>
                      <PencilIcon className="size-4" aria-hidden />
                    </Button>
                  </div>
                  <p className="text-sm text-muted-foreground">Staffs {staffingSummary(r) || 'no shifts yet'}</p>
                  {powers && <p className="text-sm text-muted-foreground">Can also {powers}</p>}
                </div>
                <Switch checked={r.active} aria-label={`${r.name} active`} onCheckedChange={(active) => save.mutateAsync({ id: r.id, active }).catch(onError)} />
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">No lead roles yet.</p>
      )}
      {editing && <RoleEditor role={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
