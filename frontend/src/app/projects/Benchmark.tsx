'use client';
import { useState } from 'react';
import { apiRequest } from '@/services';
import { Dropdown } from '@/components/ui/dropdown';

type Summary = { name: string; count: number; score: number | null; critical: number | null };
type Result = Summary & {
  room: string;
  metrics: Record<string, number | null>;
  errors: Record<string, number>;
  agreement: number | null;
  paired: number;
  improved: number | null;
  regressed: number | null;
  latencyMs: number | null;
  retries: number | null;
  validationFailures: number | null;
  genre: Summary[];
  content: Summary[];
};
type Report = {
  id: string;
  created: string;
  report: {
    targets: string;
    heldout: number;
    subtitles: number;
    novels: number;
    stories: number;
    status: string;
    results: Result[];
  };
};
export default function Benchmark() {
  const [rows, set] = useState<Report[]>([]);
  const [index, select] = useState(0);
  const [status, message] = useState('');
  const report = rows[index]?.report;
  async function refresh() {
    message('Loading evaluations…');
    try {
      const list: Report[] = await apiRequest('/api/projects/benchmarks');
      set(list);
      select(0);
      message(
        list.length
          ? ''
          : 'Unverified · No human evaluations imported. Run benchmark:v4 with authorized references and ratings.'
      );
    } catch {
      message('Could not load evaluations.');
    }
  }
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open) void refresh();
      }}
    >
      <summary>Quality benchmark</summary>
      <div aria-live="polite">
        {status.startsWith('Unverified') ? (
          <div className="mt-3 rounded-xl border border-slate-700 bg-slate-900/50 p-5 text-sm text-slate-300">
            <strong className="text-slate-100">Unverified · No human evaluations yet</strong>
            <div className="mt-2">Run <code>benchmark:v4</code> with authorized references and ratings to see quality scores here.</div>
          </div>
        ) : status && <p role="status">{status}</p>}
      </div>
      {report && (
        <>
          <Dropdown
            size="sm"
            ariaLabel="Evaluation date"
            value={index}
            onChange={(val) => select(Number(val))}
            options={rows.map((row, i) => ({
              value: i,
              label: `${new Date(row.created).toLocaleString()} · ${row.id.slice(0, 8)}`
            }))}
          />
          <p>
            {report.status} · {report.targets} · {report.heldout} held out across {report.stories} stories ·{' '}
            {report.subtitles} subtitle lines · {report.novels} novel paragraphs
          </p>
          <p>Scores out of 100. Critical counts show affected cases. Expand a stage for details.</p>
          {report.results.map((r) => (
            <details key={r.room}>
              <summary>
                {r.room} · {r.count} rated · score {r.score ?? '—'} · critical {r.critical ?? '—'}
              </summary>
              {r.count > 0 ? (
                <>
                  <p>
                    {Object.entries(r.metrics)
                      .map(([k, v]) => k + ' ' + v)
                      .join(' · ')}
                  </p>
                  <p>
                    {Object.entries(r.errors)
                      .map(([k, v]) => k + ' ' + v)
                      .join(' · ')}
                  </p>
                  <p>
                    Agreement {r.agreement ?? '—'} · {r.paired} paired · improved {r.improved ?? '—'}% ·
                    regressed {r.regressed ?? '—'}%
                  </p>
                  <p>
                    Mean latency {r.latencyMs ?? '—'} ms · retries {r.retries ?? '—'} · validation failures{' '}
                    {r.validationFailures ?? '—'}
                  </p>
                  {[...r.genre, ...r.content].map((g, i) => (
                    <p key={i}>
                      {g.name} · {g.count} rated · score {g.score} · critical {g.critical}
                    </p>
                  ))}
                </>
              ) : (
                <p>No held-out ratings for this stage.</p>
              )}
            </details>
          ))}
        </>
      )}
    </details>
  );
}
