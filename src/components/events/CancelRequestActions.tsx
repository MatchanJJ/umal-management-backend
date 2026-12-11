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
        onClick={() =>
          cancel.mutate(
            { id: assignmentId, reason: `Can't make it: ${reason}`.slice(0, 300) },
            { onSuccess: () => toast.success(`Removed ${name}. The shift is open again.`), onError: (e) => toast.error(e.message) },
          )
        }
      >
        Confirm removal
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => reject.mutate(assignmentId, { onSuccess: () => toast.success(`Kept ${name} on the shift`), onError: (e) => toast.error(e.message) })}
      >
        Keep on shift
      </Button>
    </div>
  );
}
