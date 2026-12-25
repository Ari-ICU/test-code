'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Dropdown } from '@/components/ui/dropdown';

const styles = [
  'natural',
  'cinematic',
  'classical',
  'literary',
  'literal',
  'subtitle',
  'dubbing',
  'historical',
  'dialogue',
  'fantasy',
  'custom'
];
const types = ['novel', 'subtitle', 'Donghua', 'animation', 'film', 'TV drama', 'audiobook', 'other'];
const options = (values: string[]) => values.map((value) => <option key={value}>{value}</option>);

export function Create({ create, busy }) {
  const [kind, setKind] = useState('novel');
  const [file, setFile] = useState<File>();
  return (
    <section>
      <h2>New project</h2>
      <p>1 · Choose your source</p>
      <div className="row">
        {['novel', 'subtitle', 'video or audio'].map((type) => (
          <button
            key={type}
            aria-pressed={kind === type}
            onClick={() => {
              setKind(type);
              setFile(undefined);
            }}
          >
            {type}
          </button>
        ))}
      </div>
      {kind === 'video or audio' ? (
        <div className="card">
          <p>
            Use local speech recognition and on-screen text extraction in the media workspace. Import the
            resulting Chinese subtitles here for three-room review.
          </p>
          <Link href="/">Open media workspace →</Link>
        </div>
      ) : (
        <form
          key={kind}
          onSubmit={(e) => {
            e.preventDefault();
            create(file, Object.fromEntries(new FormData(e.currentTarget)));
          }}
        >
          <label>
            {kind === 'novel' ? 'UTF-8 TXT, Markdown, JSON, EPUB or plain DOCX' : 'Chinese SRT, VTT or ASS'}
            <input
              type="file"
              required
              accept={kind === 'novel' ? '.txt,.md,.json,.epub,.docx' : '.srt,.vtt,.ass'}
              onChange={(e) => setFile(e.target.files?.[0])}
            />
          </label>
          {file && (
            <>
              <p>2 · Set project defaults</p>
              <label>
                Project title
                <input
                  name="title"
                  key={file.name}
                  defaultValue={file.name.replace(/\.[^.]+$/, '')}
                  required
                />
              </label>
              <div className="pair">
                <label>
                  Content
                  <Dropdown
                    size="sm"
                    ariaLabel="Content"
                    name="contentType"
                    defaultValue={kind}
                    options={types.map((v) => ({ value: v, label: v }))}
                  />
                </label>
                <label>
                  Style
                  <Dropdown
                    size="sm"
                    ariaLabel="Style"
                    name="style"
                    defaultValue={kind === 'novel' ? 'literary' : 'subtitle'}
                    options={styles.map((v) => ({ value: v, label: v }))}
                  />
                </label>
              </div>
              <label>
                Genre
                <input name="genre" defaultValue="auto" />
              </label>
              <button className="primary" disabled={busy}>
                Import and inspect
              </button>
            </>
          )}
        </form>
      )}
    </section>
  );
}

const ranges = {
  batchSize: [1, 32],
  budget: [4000, 48000],
  timeoutSec: [30, 900],
  maxLines: [1, 6],
  maxUnits: [10, 150],
  speed: [5, 60],
  minMs: [50, 3000],
  maxMs: [3000, 30000]
};
export function Profile({ p, s, save }) {
  const [scope, setScope] = useState('project');
  const chapter = p.chapters[s.chapter];
  const current = (scope === 'project' ? p : scope === 'chapter' ? chapter : s).settings || {};
  const switches = [
    'characterIntelligence',
    'terminologyConsistency',
    'translationMemory',
    'strictSourceMeaning'
  ];
  return (
    <section>
      <h2>Prompt settings</h2>
      <div className="row">
        {['project', 'chapter', 'segment'].map((k) => (
          <button key={k} aria-pressed={k === scope} onClick={() => setScope(k)}>
            {k}
          </button>
        ))}
      </div>
      <form
        key={scope}
        onSubmit={(e) => {
          e.preventDefault();
          const values: any = Object.fromEntries(new FormData(e.currentTarget));
          const { summary, ...settings } = values;
          for (const key of ['contextDepth', ...Object.keys(ranges)]) {
            if (!settings[key]) delete settings[key];
            else settings[key] = Number(settings[key]);
          }
          switches.forEach((k) => {
            if (settings[k]) settings[k] = settings[k] === 'on';
            else delete settings[k];
          });
          save({ action: 'settings', scope, settings, summary });
        }}
      >
        <p>Blank fields inherit broader settings. A segment override takes priority.</p>
        {scope === 'chapter' && (
          <label>
            Chapter or episode summary
            <textarea name="summary" defaultValue={chapter.summary} />
          </label>
        )}
        <div className="pair">
          <label>
            Profile
            <Dropdown
              size="sm"
              ariaLabel="Profile"
              name="style"
              defaultValue={current.style || ''}
              options={[{ value: '', label: 'Inherit' }, ...styles.map((v) => ({ value: v, label: v }))]}
            />
          </label>
          <label>
            Content
            <Dropdown
              size="sm"
              ariaLabel="Content"
              name="contentType"
              defaultValue={current.contentType || ''}
              options={[{ value: '', label: 'Inherit' }, ...types.map((v) => ({ value: v, label: v }))]}
            />
          </label>
          {[
            'genre',
            'volume',
            'era',
            'world',
            'speaker',
            'listener',
            'relationship',
            'rank',
            'emotion',
            'register',
            'mode',
            'scene',
            'sourceConfidence'
          ].map((k) => (
            <label key={k}>
              {k}
              <input name={k} defaultValue={current[k]} />
            </label>
          ))}
          <label>
            Context depth
            <input
              type="number"
              name="contextDepth"
              min="0"
              max="1"
              step=".05"
              defaultValue={current.contextDepth ?? ''}
            />
          </label>
          {Object.entries(ranges).map(([key, [min, max]]) => (
            <label key={key}>
              {key.replace(/([A-Z])/g, ' $1')}
              <input
                type="number"
                name={key}
                min={min}
                max={max}
                placeholder={'Inherit · ' + min + '–' + max}
                defaultValue={current[key] ?? ''}
              />
            </label>
          ))}
          {switches.map((k) => (
            <label key={k}>
              {k.replace(/([A-Z])/g, ' $1')}
              <Dropdown
                size="sm"
                ariaLabel={k}
                name={k}
                defaultValue={current[k] == null ? '' : current[k] ? 'on' : 'off'}
                options={[
                  { value: '', label: 'Inherit' },
                  { value: 'on', label: 'on' },
                  { value: 'off', label: 'off' }
                ]}
              />
            </label>
          ))}
        </div>
        <label>
          Editorial preferences
          <textarea name="notes" defaultValue={current.notes} />
        </label>
        <button className="primary">Save settings</button>
      </form>
    </section>
  );
}

export function Knowledge({ p, s, save }) {
  const [entry, setEntry] = useState<any>({});
  const [search, setSearch] = useState('');
  const records = p.knowledge.filter((k) => (k.source + ' ' + k.value + ' ' + k.type).includes(search));
  const memory = p.segments.filter((x) => x.stage === 'approved' && (x.source + x.target).includes(search));
  return (
    <section>
      <h2>Story knowledge</h2>
      <input
        aria-label="Find terms or approved translations"
        placeholder="Find terms or approved translations"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <div className="scroll">
        {records.map((k) => (
          <button key={k.id} aria-pressed={entry.id === k.id} onClick={() => setEntry(k)}>
            {k.source} · {k.value} · {k.scope} {k.approved ? '✓' : 'draft'}
          </button>
        ))}
      </div>
      <details>
        <summary>Approved translations ({memory.length})</summary>
        <div className="scroll">
          {memory.map((x) => (
            <p key={x.id}>
              {x.source} → {x.target} · {x.status}
            </p>
          ))}
        </div>
      </details>
      <button onClick={() => setEntry({})}>+ New record</button>
      <form
        key={entry.id || 'new'}
        onSubmit={(e) => {
          e.preventDefault();
          const v: any = Object.fromEntries(new FormData(e.currentTarget));
          save({
            action: 'knowledge',
            entry: { ...v, id: entry.id, confidence: Number(v.confidence), approved: v.approved === 'on' }
          });
        }}
      >
        <div className="pair">
          <label>
            Record
            <Dropdown
              size="sm"
              ariaLabel="Record"
              name="type"
              defaultValue={entry.type || 'term'}
              options={['term', 'character', 'relationship', 'rule', 'memory'].map((v) => ({ value: v, label: v }))}
            />
          </label>
          <label>
            Scope
            <Dropdown
              size="sm"
              ariaLabel="Scope"
              name="scope"
              defaultValue={entry.scope || 'project'}
              options={['global', 'genre', 'project', 'volume', 'chapter', 'segment'].map((v) => ({ value: v, label: v }))}
            />
          </label>
          <label>
            Scope key
            <input name="key" defaultValue={entry.key} />
          </label>
          <label>
            Confidence
            <input
              name="confidence"
              type="number"
              min="0"
              max="1"
              step=".01"
              defaultValue={entry.confidence ?? 0.5}
              required
            />
          </label>
        </div>
        <p>
          Use a genre, volume, chapter number ({s.chapter + 1}) or segment ID ({s.id}). Global and project
          records need no key. All entries stay in this project.
        </p>
        <label>
          Chinese source or speaker
          <input name="source" required defaultValue={entry.source} />
        </label>
        <label>
          Khmer name, translation, relationship or rule
          <textarea name="value" required defaultValue={entry.value} />
        </label>
        <label>
          Source of information
          <input name="provenance" required defaultValue={entry.provenance} />
        </label>
        <details open={['character', 'relationship'].includes(entry.type)}>
          <summary>Scope, evidence and relationships</summary>
          <div className="pair">
            {[
              'listener',
              'aliases',
              'domain',
              'sense',
              'excludedContexts',
              'effectiveFrom',
              'effectiveUntil',
              'ageGroup',
              'familiarity',
              'seniority',
              'emotion',
              'evidenceIds',
              'titles',
              'gender',
              'rank',
              'personality',
              'speech',
              'pronouns',
              'historyNote',
              'condition'
            ].map((k) => (
              <label key={k}>
                {k}
                <input name={k} defaultValue={entry[k]} />
              </label>
            ))}
          </div>
        </details>
        {entry.history?.length > 0 && (
          <details>
            <summary>Previous versions</summary>
            <pre>{JSON.stringify(entry.history, null, 2)}</pre>
          </details>
        )}
        <label>
          <input type="checkbox" name="approved" defaultChecked={entry.approved} /> Approve for prompt use
        </label>
        <button className="primary">Save record</button>
      </form>
    </section>
  );
}
