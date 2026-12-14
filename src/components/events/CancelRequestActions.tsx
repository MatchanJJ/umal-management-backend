'use client';

import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useCancelAssignment, useRejectCancelRequest } from '@/lib/api';

/** Adviser answer to a member's "can't make it" request: confirm (cancel the assignment) or keep them on. */
export function CancelRequestActions({ assignmentId, name, reason, eventId }: { assignmentId: number; name: string; reason: string; eventId?: number }) {
  const cancel = useCancelAssignment(eventId);
  const reject = useRejectCancelRequest(eventId);
  const busy = cancel.isPending || reject.isPending;
  return (
    <div className="flex gap-2">
      <Button
        size="sm"
        variant="destructive"
        disabled={busy}
        // mutateAsync, not mutate(…, { onSuccess }): the refetch removes this row before mutate's callbacks would run,
        // and TanStack Query drops those callbacks once the component unmounts. A promise still settles.
        onClick={() =>
          cancel
            .mutateAsync({ id: assignmentId, reason: `Can't make it: ${reason}`.slice(0, 300) })
            .then(() => toast.success(`Removed ${name}. The shift is open again.`), (e: Error) => toast.error(e.message))
        }
      >
        Confirm removal
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => reject.mutateAsync(assignmentId).then(() => toast.success(`Kept ${name} on the shift`), (e: Error) => toast.error(e.message))}
      >
        Keep on shift
      </Button>
    </div>
  );
}
