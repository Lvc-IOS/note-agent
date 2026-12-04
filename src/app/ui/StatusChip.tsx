import type { NoteStatus } from '../api';
import { statusLabel } from './time';

export function StatusChip({ status }: { status: NoteStatus }) {
  return (
    <span className="chip" data-status={status}>
      <span className="chip__dot" />
      {statusLabel(status)}
    </span>
  );
}
