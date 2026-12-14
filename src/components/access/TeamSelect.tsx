'use client';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { TeamDTO } from '../../../shared/api';

/** The team a new member joins when approved: Ambassadors if it's active, else the first active team. */
export function defaultTeam(teams: TeamDTO[] | undefined): string {
  return String((teams?.find((t) => t.name === 'Ambassadors') ?? teams?.[0])?.id ?? 'none');
}

/** Team id as a string, or 'none'. */
export const teamIdsOf = (v: string) => (v === 'none' ? [] : [Number(v)]);

export function TeamSelect({
  teams,
  value,
  onChange,
  id,
  label,
  size = 'default',
  className,
}: {
  teams: TeamDTO[];
  value: string;
  onChange: (v: string) => void;
  id?: string;
  label?: string;
  size?: 'sm' | 'default';
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} size={size} aria-label={label} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {teams.map((t) => (
          <SelectItem key={t.id} value={String(t.id)}>
            {t.name}
          </SelectItem>
        ))}
        <SelectItem value="none">No team</SelectItem>
      </SelectContent>
    </Select>
  );
}
