import type { ScoreNote } from "../lib/api";

interface Props {
  notes: ScoreNote[] | undefined;
  // The Board has no room for a sentence per lane, so it shows labels only;
  // tapping the athlete opens the drawer, which has the full explanation.
  withDetail?: boolean;
}

export function ScoreNotes({ notes, withDetail = false }: Props) {
  if (!notes || notes.length === 0) return null;
  return (
    <div className="score-notes">
      {notes.map((n) => (
        <div className="score-note" key={n.kind}>
          ⚠ {n.label}
          {withDetail && <span className="score-note-detail">{n.detail}</span>}
        </div>
      ))}
    </div>
  );
}
