/**
 * Line-based unified diff (Myers O(ND)). Used for edit previews and tool results.
 */

type Op = { kind: ' ' | '-' | '+'; line: string };

function myers(a: string[], b: string[], maxD: number): Op[] | undefined {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, maxD);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        // backtrack
        const ops: Op[] = [];
        let cx = n;
        let cy = m;
        for (let dd = d; dd > 0; dd--) {
          const pv = trace[dd];
          const kk = cx - cy;
          let prevK: number;
          if (kk === -dd || (kk !== dd && pv[offset + kk - 1] < pv[offset + kk + 1])) {
            prevK = kk + 1;
          } else {
            prevK = kk - 1;
          }
          const px = pv[offset + prevK];
          const py = px - prevK;
          while (cx > px && cy > py) {
            ops.push({ kind: ' ', line: a[--cx] });
            cy--;
          }
          if (cx === px) {
            ops.push({ kind: '+', line: b[--cy] });
          } else {
            ops.push({ kind: '-', line: a[--cx] });
          }
        }
        while (cx > 0 && cy > 0) {
          ops.push({ kind: ' ', line: a[--cx] });
          cy--;
        }
        return ops.reverse();
      }
    }
  }
  return undefined;
}

export function splitLines(text: string): string[] {
  if (text === '') {
    return [];
  }
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

export interface DiffResult {
  diff: string;
  added: number;
  removed: number;
}

/** Unified diff with `context` lines around changes. */
export function unifiedDiff(oldText: string, newText: string, path: string, context = 3): DiffResult {
  const a = splitLines(oldText);
  const b = splitLines(newText);

  // trim common prefix/suffix to keep Myers cheap
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) {
    pre++;
  }
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) {
    suf++;
  }
  const midA = a.slice(pre, a.length - suf);
  const midB = b.slice(pre, b.length - suf);
  let mid = myers(midA, midB, 4000);
  if (!mid) {
    // too different: show as full replacement
    mid = [...midA.map(line => ({ kind: '-' as const, line })), ...midB.map(line => ({ kind: '+' as const, line }))];
  }
  const ops: Op[] = [
    ...a.slice(0, pre).map(line => ({ kind: ' ' as const, line })),
    ...mid,
    ...a.slice(a.length - suf).map(line => ({ kind: ' ' as const, line })),
  ];

  let added = 0;
  let removed = 0;
  for (const o of ops) {
    if (o.kind === '+') {
      added++;
    } else if (o.kind === '-') {
      removed++;
    }
  }
  if (added === 0 && removed === 0) {
    return { diff: '', added, removed };
  }

  // group into hunks
  const out: string[] = [`--- a/${path}`, `+++ b/${path}`];
  let i = 0;
  let aLine = 1;
  let bLine = 1;
  const lineNo: { a: number; b: number }[] = ops.map(o => {
    const r = { a: aLine, b: bLine };
    if (o.kind !== '+') {
      aLine++;
    }
    if (o.kind !== '-') {
      bLine++;
    }
    return r;
  });
  while (i < ops.length) {
    if (ops[i].kind === ' ') {
      i++;
      continue;
    }
    const start = Math.max(0, i - context);
    let end = i;
    // extend while changes are within 2*context of each other
    let lastChange = i;
    while (end < ops.length && end - lastChange <= context * 2) {
      if (ops[end].kind !== ' ') {
        lastChange = end;
      }
      end++;
    }
    end = Math.min(ops.length, lastChange + context + 1);
    const hunk = ops.slice(start, end);
    const aCount = hunk.filter(o => o.kind !== '+').length;
    const bCount = hunk.filter(o => o.kind !== '-').length;
    out.push(`@@ -${lineNo[start].a},${aCount} +${lineNo[start].b},${bCount} @@`);
    for (const o of hunk) {
      out.push(o.kind + o.line);
    }
    i = end;
  }
  return { diff: out.join('\n'), added, removed };
}
