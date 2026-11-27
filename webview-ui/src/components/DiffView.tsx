import { memo } from 'react';

/** Renders a unified diff with added/removed line colouring. */
export const DiffView = memo(function DiffView({ diff, maxLines = 400 }: { diff: string; maxLines?: number }) {
  const lines = diff.split('\n').filter(l => !l.startsWith('--- ') && !l.startsWith('+++ '));
  const shown = lines.slice(0, maxLines);
  return (
    <pre className="diff">
      {shown.map((l, i) => {
        const cls = l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : 'ctx';
        return (
          <div key={i} className={`diff-line ${cls}`}>
            {l || ' '}
          </div>
        );
      })}
      {lines.length > maxLines && <div className="diff-line hunk">… {lines.length - maxLines} more lines</div>}
    </pre>
  );
});
