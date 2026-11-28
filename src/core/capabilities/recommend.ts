/**
 * Models suggested when nothing is installed yet, sized to the machine's memory.
 * All of them are in the Ollama library; sizes are approximate download sizes.
 */
export interface RecommendedModel {
  id: string;
  /** approximate download size */
  size: string;
  purpose: 'chat' | 'completion';
  note: string;
  /** the best fit for this machine */
  primary?: boolean;
}

interface Tier {
  minGb: number;
  id: string;
  size: string;
}

// qwen3: tool calling (Agent / Plan), thinking, good at code; sizes from the Ollama library
const CHAT_TIERS: Tier[] = [
  { minGb: 0, id: 'qwen3:1.7b', size: '1.4 GB' },
  { minGb: 8, id: 'qwen3:4b', size: '2.5 GB' },
  { minGb: 16, id: 'qwen3:8b', size: '5.2 GB' },
  { minGb: 32, id: 'qwen3:14b', size: '9.3 GB' },
];

export function recommendModels(totalMemoryBytes: number): RecommendedModel[] {
  const gb = totalMemoryBytes / 1024 ** 3;
  let idx = 0;
  CHAT_TIERS.forEach((t, i) => {
    if (gb >= t.minGb) {
      idx = i;
    }
  });
  const out: RecommendedModel[] = [
    {
      ...pick(CHAT_TIERS[idx]),
      purpose: 'chat',
      primary: true,
      note: `Best fit for ${Math.round(gb)} GB of memory — supports Agent and Plan mode (tool calling).`,
    },
  ];
  if (idx > 0) {
    out.push({ ...pick(CHAT_TIERS[idx - 1]), purpose: 'chat', note: 'Smaller and faster, a bit less capable.' });
  }
  out.push({ id: 'qwen2.5-coder:1.5b', size: '1.0 GB', purpose: 'completion', note: 'Fast inline code completions (fill-in-the-middle).' });
  return out;
}

function pick(t: Tier): { id: string; size: string } {
  return { id: t.id, size: t.size };
}
