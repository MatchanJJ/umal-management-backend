'use client';

import type { UseMutationResult } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

type Ref = { id: number; name: string };

/** Member profile: staff tick which of `active` (teams, lead roles, …) this member has and save. Read-only once their data is erased. */
export function MemberChecklist({
  title,
  current,
  active,
  save,
  readOnly,
  empty,
  unpicked,
}: {
  title: string;
  current: Ref[];
  /** The options that are on; anything in `current` that's off is added so it can be removed. */
  active: Ref[] | undefined;
  save: UseMutationResult<unknown, Error, number[]>;
  readOnly: boolean;
  /** Shown when there's nothing to pick from. */
  empty: string;
  /** Shown when nothing is ticked. */
  unpicked?: string;
}) {
  const [picked, setPicked] = useState(() => new Set(current.map((t) => t.id)));
  const options = [...(active ?? []), ...current.filter((c) => !active?.some((a) => a.id === c.id))].sort((a, b) => a.name.localeCompare(b.name));
  const changed = picked.size !== current.length || current.some((t) => !picked.has(t.id));
  const id = `${title.toLowerCase().replace(/\W+/g, '-')}-title`;

  return (
    <section aria-labelledby={id} className="space-y-2">
      <h3 id={id} className="font-semibold">
        {title}
      </h3>
      {readOnly ? (
        <p className="text-sm text-muted-foreground">{current.map((t) => t.name).join(', ') || 'None'}</p>
      ) : (
        <form
          className="flex flex-wrap items-center gap-x-5 gap-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutateAsync([...picked]).then(
              () => toast.success(`${title} saved`),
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
          {active && !options.length && <span className="text-sm text-muted-foreground">{empty}</span>}
          {changed && (
            <Button type="submit" size="sm" disabled={save.isPending}>
              Save {title.toLowerCase()}
            </Button>
          )}
          {!picked.size && unpicked && <span className="text-sm text-muted-foreground">{unpicked}</span>}
        </form>
      )}
    </section>
  );
}
