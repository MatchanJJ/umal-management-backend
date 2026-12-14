'use client';

import type { UseMutationResult } from '@tanstack/react-query';
import { PencilIcon, PlusIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';

type Item = { id: number; name: string; active: boolean };
type Save = UseMutationResult<unknown, Error, { id?: number; name?: string; active?: boolean }>;
type Props<T extends Item> = {
  items: T[] | undefined;
  save: Save;
  /** Lower case, singular: 'team', 'tag'. */
  noun: string;
  intro: string;
  placeholder: string;
  maxLength: number;
  /** e.g. '3 active members'. */
  count: (item: T) => string;
};

const onError = (e: Error) => toast.error(e.message);

function Row<T extends Item>({ item, save, maxLength, count }: { item: T } & Pick<Props<T>, 'save' | 'maxLength' | 'count'>) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(item.name);

  return (
    <li className="flex flex-wrap items-center gap-3 p-3">
      {editing ? (
        <form
          className="flex flex-1 flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim() || name.trim() === item.name) return setEditing(false);
            save
              .mutateAsync({ id: item.id, name })
              .then(() => (setEditing(false), toast.success(`Renamed to ${name.trim()}`)), onError);
          }}
        >
          <Input aria-label={`New name for ${item.name}`} className="w-56" value={name} maxLength={maxLength} onChange={(e) => setName(e.target.value)} autoFocus />
          <Button type="submit" size="sm" disabled={save.isPending}>
            Save
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setName(item.name);
              setEditing(false);
            }}
          >
            Cancel
          </Button>
        </form>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className={cn('font-semibold', !item.active && 'text-muted-foreground line-through')}>{item.name}</span>
          <span className="text-xs text-muted-foreground tabular-nums">· {count(item)}</span>
          <Button size="icon" variant="ghost" className="size-8 pointer-coarse:size-11" aria-label={`Rename ${item.name}`} onClick={() => setEditing(true)}>
            <PencilIcon className="size-4" aria-hidden />
          </Button>
        </div>
      )}
      <Switch checked={item.active} aria-label={`${item.name} active`} onCheckedChange={(active) => save.mutateAsync({ id: item.id, active }).catch(onError)} />
    </li>
  );
}

/** A Settings tab of named things staff add, rename and turn on or off (teams, event tags). */
export function NamedListSettings<T extends Item>({ items, save, noun, intro, placeholder, maxLength, count }: Props<T>) {
  const [name, setName] = useState('');

  if (!items) return <Skeleton className="h-48" />;
  const Noun = noun[0].toUpperCase() + noun.slice(1);
  return (
    <div className="space-y-4">
      <p className="max-w-2xl text-sm text-muted-foreground">{intro}</p>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          save.mutateAsync({ name }).then(() => (toast.success(`Added ${name.trim()}`), setName('')), onError);
        }}
      >
        <div className="min-w-48 flex-1 space-y-1 sm:max-w-sm">
          <Label htmlFor={`${noun}-name`} className="text-xs">
            {Noun} name
          </Label>
          <Input id={`${noun}-name`} value={name} maxLength={maxLength} onChange={(e) => setName(e.target.value)} placeholder={placeholder} />
        </div>
        <Button type="submit" variant="outline" disabled={save.isPending}>
          <PlusIcon className="size-4" aria-hidden /> Add {noun}
        </Button>
      </form>
      {items.length > 0 ? (
        <ul className="divide-y rounded-lg border">
          {items.map((t) => (
            <Row key={t.id} item={t} save={save} maxLength={maxLength} count={count} />
          ))}
        </ul>
      ) : (
        <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">No {noun}s yet.</p>
      )}
    </div>
  );
}
