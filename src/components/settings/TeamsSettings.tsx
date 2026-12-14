'use client';

import { PencilIcon, PlusIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { useSaveTeam, useTeams } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { TeamDTO } from '../../../shared/api';

function TeamRow({ team }: { team: TeamDTO }) {
  const save = useSaveTeam();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(team.name);
  const onError = (e: Error) => toast.error(e.message);

  return (
    <li className="flex flex-wrap items-center gap-3 p-3">
      {editing ? (
        <form
          className="flex flex-1 flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim() || name.trim() === team.name) return setEditing(false);
            save
              .mutateAsync({ id: team.id, name })
              .then(() => (setEditing(false), toast.success(`Renamed to ${name.trim()}`)), onError);
          }}
        >
          <Input aria-label={`New name for ${team.name}`} className="w-56" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoFocus />
          <Button type="submit" size="sm" disabled={save.isPending}>
            Save
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setName(team.name);
              setEditing(false);
            }}
          >
            Cancel
          </Button>
        </form>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className={cn('font-semibold', !team.active && 'text-muted-foreground line-through')}>{team.name}</span>
          <span className="text-xs text-muted-foreground tabular-nums">
            · {team.memberCount} active {team.memberCount === 1 ? 'member' : 'members'}
          </span>
          <Button size="icon" variant="ghost" className="size-8 pointer-coarse:size-11" aria-label={`Rename ${team.name}`} onClick={() => setEditing(true)}>
            <PencilIcon className="size-4" aria-hidden />
          </Button>
        </div>
      )}
      <Switch checked={team.active} aria-label={`${team.name} active`} onCheckedChange={(active) => save.mutate({ id: team.id, active }, { onError })} />
    </li>
  );
}

/** Settings → Teams: the groups members belong to (Ambassadors, Production, …). */
export function TeamsSettings() {
  const { data, isLoading } = useTeams(true);
  const save = useSaveTeam();
  const [name, setName] = useState('');

  if (isLoading || !data) return <Skeleton className="h-48" />;
  return (
    <div className="space-y-4">
      <p className="max-w-2xl text-sm text-muted-foreground">
        Members can be in more than one team. Turning a team off hides it when approving access and editing members; the people in it keep it on
        their profile.
      </p>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          save.mutateAsync({ name }).then(
            () => (toast.success(`Added ${name.trim()}`), setName('')),
            (err: Error) => toast.error(err.message),
          );
        }}
      >
        <div className="min-w-48 flex-1 space-y-1 sm:max-w-sm">
          <Label htmlFor="team-name" className="text-xs">
            Team name
          </Label>
          <Input id="team-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Production" />
        </div>
        <Button type="submit" variant="outline" disabled={save.isPending}>
          <PlusIcon className="size-4" aria-hidden /> Add team
        </Button>
      </form>
      <ul className="divide-y rounded-lg border">
        {data.map((t) => (
          <TeamRow key={t.id} team={t} />
        ))}
      </ul>
    </div>
  );
}
