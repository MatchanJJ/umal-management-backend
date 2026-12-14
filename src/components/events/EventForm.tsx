'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { defaultTeam } from '@/components/access/TeamSelect';
import { ApiError, useCreateEvent, useDailyShifts, usePatchEvent, useTags, useTeams } from '@/lib/api';
import { client } from '@/lib/api';
import type { EventDTO } from '../../../shared/events';
import { emptyShifts, ShiftsEditor, withTeam, type CustomShift, type ShiftsValue } from './ShiftsEditor';

/** The fields the API accepts for a shift (drops read-only counts). Call after every shift has a team. */
const toInput = (s: CustomShift) => ({ id: s.id, label: s.label, startAt: s.startAt, endAt: s.endAt, requiredVolunteers: s.requiredVolunteers, teamId: s.teamId! });

const message = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong');

/**
 * Create (no `event`) or edit an event. Edit keeps shift ids so staffed shifts are recognised by the API.
 * `leadTagIds`: a lead's form offers only these tags (their roles' event tags); staff get every tag.
 */
export function EventForm({ event, leadTagIds }: { event?: EventDTO; leadTagIds?: number[] }) {
  const router = useRouter();
  const create = useCreateEvent();
  const patch = usePatchEvent(event?.id ?? 0);
  const daily = useDailyShifts(event?.id ?? 0);
  const teams = useTeams();
  const [title, setTitle] = useState(event?.title ?? '');
  const [venue, setVenue] = useState(event?.venue ?? '');
  const [description, setDescription] = useState(event?.description ?? '');
  const activeTags = useTags();
  const [tagIds, setTagIds] = useState(() => event?.tags.map((t) => t.id) ?? []);
  // Tags that are on, plus any turned-off tag the event still has (so it can be removed).
  const tagOptions = [...(activeTags.data ?? []), ...(event?.tags ?? []).filter((t) => !activeTags.data?.some((a) => a.id === t.id))].filter(
    (t) => !leadTagIds || leadTagIds.includes(t.id),
  );
  const [picked, setShifts] = useState<ShiftsValue>(() => {
    if (!event) return emptyShifts();
    // Switching an event to Daily block keeps its first shift's team.
    const empty = emptyShifts();
    return { ...empty, mode: 'custom', daily: { ...empty.daily, teamId: event.shifts[0]?.teamId ?? null }, custom: event.shifts };
  });
  // Shifts without a team get Ambassadors (or the first active team) once the teams load.
  const fallback = Number(defaultTeam(teams.data)) || null;
  const shifts = withTeam(picked, fallback);
  const [error, setError] = useState<string | null>(null);
  const busy = create.isPending || patch.isPending || daily.isPending;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const teamless = { single: [shifts.single], daily: [shifts.daily], custom: shifts.custom }[shifts.mode].some((s) => s.teamId === null);
    if (teamless) return setError('Add a team in Settings → Teams first.');
    if (leadTagIds && !tagIds.length) return setError('Pick at least one of your role’s tags.');
    const details = { title: title.trim(), venue: venue.trim() || null, description: description.trim() || null, tagIds };
    try {
      if (!event) {
        // Daily: create with the first day as a single block, then expand with the daily helper.
        const first =
          shifts.mode === 'daily'
            ? {
                startAt: `${shifts.daily.fromDate}T${shifts.daily.startTime}`,
                endAt: `${shifts.daily.fromDate}T${shifts.daily.endTime}`,
                requiredVolunteers: shifts.daily.requiredVolunteers,
                teamId: shifts.daily.teamId!,
              }
            : { ...shifts.single, teamId: shifts.single.teamId! };
        const created = await create.mutateAsync(
          shifts.mode === 'custom' ? { ...details, shifts: shifts.custom.map(toInput) } : { ...details, ...first },
        );
        if (shifts.mode === 'daily') {
          const res = await client.api.events[':id'].shifts.daily.$post({
            param: { id: String(created.id) },
            json: { ...shifts.daily, teamId: shifts.daily.teamId!, expectedVersion: created.version },
          });
          if (!res.ok) throw new ApiError(res.status, 'DAILY', ((await res.json()) as { error: { message: string } }).error.message);
        }
        toast.success('Event created');
        router.push(`/events/view/?id=${created.id}`);
      } else if (shifts.mode === 'daily') {
        await patch.mutateAsync({ ...details, expectedVersion: event.version });
        await daily.mutateAsync({ ...shifts.daily, teamId: shifts.daily.teamId!, expectedVersion: event.version + 1 });
        toast.success('Event saved');
        router.push(`/events/view/?id=${event.id}`);
      } else {
        await patch.mutateAsync({
          ...details,
          shifts: shifts.custom.map(toInput),
          expectedVersion: event.version,
        });
        toast.success('Event saved');
        router.push(`/events/view/?id=${event.id}`);
      }
    } catch (err) {
      setError(message(err));
    }
  }

  return (
    <form onSubmit={submit} noValidate className="max-w-3xl space-y-6">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="ev-title">
            Title <span className="text-primary">*</span>
          </Label>
          <Input id="ev-title" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ev-venue">Venue</Label>
          <Input id="ev-venue" maxLength={120} value={venue} onChange={(e) => setVenue(e.target.value)} />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="ev-desc">Description</Label>
          <Textarea id="ev-desc" maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <fieldset className="space-y-1.5 sm:col-span-2">
          <legend className="text-sm font-medium">
            Tags{leadTagIds && <span className="text-primary"> *</span>}
          </legend>
          {leadTagIds && <p className="text-[13px] text-muted-foreground">Your role&apos;s tags. Pick at least one.</p>}
          <div className="flex flex-wrap gap-x-5 gap-y-1">
            {tagOptions.map((t) => (
              <label key={t.id} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={tagIds.includes(t.id)}
                  onChange={(e) => setTagIds((ids) => (e.target.checked ? [...ids, t.id] : ids.filter((id) => id !== t.id)))}
                />
                {t.name}
              </label>
            ))}
            {activeTags.data && !tagOptions.length && (
              <p className="text-sm text-muted-foreground">{leadTagIds ? 'Your role’s tags are turned off. Ask an adviser.' : 'No tags yet. Add them in Settings → Tags.'}</p>
            )}
          </div>
        </fieldset>
      </div>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Schedule</h2>
        <ShiftsEditor value={shifts} onChange={setShifts} teams={teams.data ?? []} allowModes={event ? ['custom', 'daily'] : ['single', 'daily', 'custom']} />
      </section>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        {/* Until the teams load, shifts have no default team and submit would wrongly say there are no teams. */}
        <Button type="submit" disabled={busy || !title.trim() || teams.isPending}>
          {busy ? 'Saving…' : event ? 'Save changes' : 'Create event'}
        </Button>
        <Button type="button" variant="outline" onClick={() => router.back()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
