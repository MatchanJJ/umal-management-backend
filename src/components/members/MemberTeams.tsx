'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useSetMemberTeams, useTeams } from '@/lib/api';
import type { TeamRef } from '../../../shared/api';

/** Member profile → Teams: staff tick the teams this member belongs to; they're only offered for those teams' shifts. Read-only once their data is erased. */
export function MemberTeams({ memberId, current, readOnly }: { memberId: number; current: TeamRef[]; readOnly: boolean }) {
  const { data: active } = useTeams();
  const save = useSetMemberTeams(memberId);
  const [picked, setPicked] = useState(() => new Set(current.map((t) => t.id)));
  // Active teams, plus any inactive team they're still in (so it can be removed).
  const options = [...(active ?? []), ...current.filter((c) => !active?.some((a) => a.id === c.id))].sort((a, b) => a.name.localeCompare(b.name));
  const changed = picked.size !== current.length || current.some((t) => !picked.has(t.id));

  return (
    <section aria-labelledby="teams-title" className="space-y-2">
      <h3 id="teams-title" className="font-semibold">
        Teams
      </h3>
      {readOnly ? (
        <p className="text-sm text-muted-foreground">{current.map((t) => t.name).join(', ') || 'No team'}</p>
      ) : (
        <form
          className="flex flex-wrap items-center gap-x-5 gap-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutateAsync([...picked]).then(
              () => toast.success('Teams saved'),
              (err: Error) => toast.error(err.message),
            );
          }}
        >
          {options.map((t) => (
            <label key={t.id} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={picked.has(t.id)}
                onChange={(e) =>
                  setPicked((s) => {
                    const next = new Set(s);
                    if (e.target.checked) next.add(t.id);
                    else next.delete(t.id);
                    return next;
                  })
                }
              />
              {t.name}
            </label>
          ))}
          {!options.length && <span className="text-sm text-muted-foreground">No teams yet. Add them in Settings → Teams.</span>}
          {changed && (
            <Button type="submit" size="sm" disabled={save.isPending}>
              Save teams
            </Button>
          )}
          {!picked.size && <span className="text-sm text-muted-foreground">Not in any team, so they won&apos;t be offered for shifts.</span>}
        </form>
      )}
    </section>
  );
}
