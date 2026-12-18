type Line = {
  id: string;
  source: string;
  chapter: number;
  target: string;
  stage: string;
  settings?: Record<string, string>;
};
type Chapter = { summary?: string; settings?: Record<string, string> };
export default function Context({
  p,
  s
}: {
  p: { settings: Record<string, string>; segments: Line[]; chapters: Chapter[] };
  s: Line;
}) {
  const pos = p.segments.findIndex((x) => x.id === s.id);
  const chapter = p.chapters[s.chapter];
  const profile = { ...p.settings, ...chapter.settings, ...s.settings };
  const nearby = p.segments.slice(Math.max(pos - 2, 0), pos).filter((x) => x.chapter === s.chapter);
  return (
    <details>
      <summary>Scene and speaker context</summary>
      <p>
        {profile.speaker || 'Unknown speaker'} → {profile.listener || 'Unknown listener'}
      </p>
      <p>
        {[profile.relationship, profile.rank, profile.register, profile.emotion, profile.scene]
          .filter(Boolean)
          .join(' · ') || 'No relationship or scene specified'}
      </p>
      {chapter.summary && <p>{chapter.summary}</p>}
      {nearby.map((line) => (
        <article key={line.id}>
          <small>
            {line.id} · {line.stage}
          </small>
          <p lang="zh">{line.source}</p>
          {line.target && <p lang="km">{line.target}</p>}
        </article>
      ))}
      <p>These are nearby lines for editors. Preview the batch to see exactly what will be sent.</p>
    </details>
  );
}
