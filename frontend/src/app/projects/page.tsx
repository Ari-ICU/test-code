'use client';
import Context from './Context';
import Benchmark from './Benchmark';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { BookOpen, Captions, LibraryBig } from 'lucide-react';
import { apiRequest } from '@/services';
import { Create, Profile, Knowledge } from './Forms';
import { Dropdown } from '@/components/ui/dropdown';
import './studio.css';

const base = '/api/projects';
const stages = {
  '101': '101 · Translate',
  '102': '102 · Verify',
  '103': '103 · Edit Khmer',
  recheck: '102 · Verify proposal',
  human: 'Human review',
  approved: 'Approved'
};

function draftKey(project: string, segment: string) {
  return 'studio:project-draft:' + project + ':' + segment;
}

function Editor({ p, s, save, perform, select }) {
  const key = draftKey(p.id, s.id);
  const [stored, setStored] = useState(() => {
    try {
      const value = JSON.parse(sessionStorage.getItem(key) || 'null');
      return typeof value?.target === 'string' && typeof value.answer === 'string' ? value : null;
    } catch {
      return null;
    }
  });
  const draft = stored?.revision === p.revision ? stored : null;
  const olderDraft = stored && !draft;
  const [target, setTarget] = useState(draft?.target ?? s.target);
  const [preview, setPreview] = useState<any>();
  const [answer, setAnswer] = useState(draft?.answer ?? '');
  const [storageError, setStorageError] = useState(false);
  const [reviewer, setReviewer] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [reopening, setReopening] = useState(false);
  const qa = p.qa.find((x) => x.id === s.id);
  const approved = s.stage === 'approved';
  const running = p.task?.state === 'running';
  const dirty = target !== s.target;
  useEffect(() => {
    try {
      if (dirty || answer)
        sessionStorage.setItem(key, JSON.stringify({ revision: p.revision, target, answer }));
      else if (!olderDraft) sessionStorage.removeItem(key);
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }, [key, p.revision, dirty, target, answer, olderDraft]);
  function next() {
    const i = p.segments.indexOf(s);
    const item =
      p.segments.slice(i + 1).find((x) => x.stage !== 'approved') ||
      p.segments.find((x) => x.stage !== 'approved');
    if (item) select(item.id);
  }
  return (
    <section>
      <div className="row">
        <strong>{stages[s.stage]}</strong>
        <span>
          {s.id} · {s.status}
        </span>
        {s.startMs != null && (
          <span>
            {s.startMs} – {s.endMs} ms
          </span>
        )}
        <button onClick={next} disabled={dirty || !!answer}>
          Next open →
        </button>
      </div>
      <div className="pair">
        <label>
          Chinese · {s.kind || 'subtitle'}
          <div className="source" lang="zh">
            {s.source}
          </div>
        </label>
        <label>
          Khmer
          <textarea
            lang="km"
            rows={6}
            value={target}
            readOnly={approved || running}
            onChange={(e) => setTarget(e.target.value)}
          />
        </label>
      </div>
      <Context p={p} s={s} />
      {s.proposal && (
        <div className="card">
          Room 103 proposal awaiting Room 102<p lang="km">{s.proposal}</p>
        </div>
      )}
      {[...qa.errors, ...qa.warnings, ...(s.issues || [])].map((x, i) => (
        <p className="warning" key={i}>
          {x}
        </p>
      ))}
      <div className="row">
        {!approved && (
          <button disabled={!dirty || running || !!answer} onClick={() => save({ action: 'edit', target })}>
            Save draft for verification
          </button>
        )}
        {['102', '103', 'recheck'].includes(s.stage) && (
          <button
            disabled={dirty || !!answer || running || qa.errors.length > 0}
            onClick={() => setReviewing(true)}
          >
            Record human review
          </button>
        )}
        {s.stage === 'human' && (
          <button
            className="primary"
            disabled={dirty || qa.errors.length > 0 || running}
            onClick={() => save({ action: 'approve' })}
          >
            Approve and lock
          </button>
        )}
        {approved && !reopening && <button onClick={() => setReopening(true)}>Reopen</button>}
        {approved && reopening && (
          <div className="row">
            <span>Remove approval and unlock this translation for editing?</span>
            <button onClick={() => setReopening(false)}>Cancel</button>
            <button onClick={() => save({ action: 'reopen', confirm: true })}>Unlock for revision</button>
          </div>
        )}
        {!running && !approved && s.stage !== 'human' && (
          <button
            className="primary"
            disabled={dirty || (!!answer && !!preview)}
            onClick={() =>
              perform(async () => {
                const data = await apiRequest(base + '/' + p.id + '/prompt/' + s.id);
                if (data.revision !== p.revision) throw Error('Project changed. Reload before reviewing.');
                setPreview(data);
              })
            }
          >
            Preview batch
          </button>
        )}
      </div>
      {olderDraft && !dirty && !answer && (
        <details>
          <summary>Draft from revision {stored.revision}</summary>
          <pre>{stored.target}</pre>
          {stored.answer && <pre>{stored.answer}</pre>}
          <button onClick={() => setStored(null)}>Discard old draft</button>
        </details>
      )}
      {(dirty || answer) && (
        <div className="row">
          <span>
            {storageError
              ? 'Draft storage unavailable. Save before leaving.'
              : 'Unsaved draft in this tab for this revision.'}
          </span>
          <button
            onClick={() => {
              setTarget(s.target);
              setAnswer('');
            }}
          >
            Discard draft
          </button>
        </div>
      )}
      {answer && !preview && <p>Preview this batch again to check your saved response.</p>}
      {reviewing && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            if (reviewer.trim()) save({ action: 'review', reviewer: reviewer.trim() });
          }}
        >
          <p>
            By signing, you confirm you checked the saved Khmer against the available Chinese evidence,
            reviewed the language and rejected any pending alternative.
          </p>
          <label>
            Reviewer name
            <input
              name="reviewer"
              value={reviewer}
              onChange={(e) => setReviewer(e.target.value)}
              maxLength={120}
              autoFocus
            />
          </label>
          <div className="row">
            <button type="button" onClick={() => setReviewing(false)}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={!reviewer.trim() || dirty || !!answer || running || qa.errors.length > 0}
            >
              Sign review
            </button>
          </div>
        </form>
      )}
      {preview && (!dirty || !!answer) && !running && (
        <div className="card">
          <h3>
            {stages[preview.stage]} · {preview.ids.length} segments
          </h3>
          <p>
            Prompt {preview.version} · {preview.ids.join(', ')}
          </p>
          <textarea readOnly aria-label="Batch prompt" value={preview.prompt} rows={8} />
          <div className="row">
            <button onClick={() => perform(() => navigator.clipboard.writeText(preview.prompt))}>
              Copy prompt
            </button>
            <button disabled={dirty || !!answer} onClick={() => save({ action: 'run', provider: 'local' })}>
              Run locally
            </button>
            <button
              disabled={dirty || !!answer}
              className="primary"
              onClick={() => save({ action: 'run', provider: 'browser' })}
            >
              Send to {s.stage === '103' ? 'ChatGPT' : 'Gemini'}
            </button>
          </div>
          <label>
            Manual JSON response
            <textarea value={answer} rows={4} onChange={(e) => setAnswer(e.target.value)} />
          </label>
          <button
            disabled={dirty || !answer.trim()}
            onClick={() => save({ action: 'reply', schemaVersion: '4.0', response: answer })}
          >
            Validate and apply batch
          </button>
        </div>
      )}
      <details open={s.stage === 'human' || s.stage === 'recheck'}>
        <summary>Compare translations</summary>
        <p lang="zh">{s.source}</p>
        {Object.keys(s.versions || {}).map((key) => (
          <article key={key}>
            <strong>
              {
                {
                  101: '101 · Translation',
                  102: '102 · Semantic review',
                  103: '103 · Khmer QA',
                  human: 'Human edit',
                  recheck: '102 · Recheck',
                  approved: 'Approved'
                }[key]
              }{' '}
              · {s.versions[key].provider}
            </strong>
            <p lang="km">{s.versions[key].target}</p>
          </article>
        ))}
        {['human', 'recheck'].includes(s.stage) && (
          <button disabled={dirty || !!answer || running} onClick={() => save({ action: 'reject' })}>
            Return to semantic review
          </button>
        )}
      </details>
      <details>
        <summary>Review checklist</summary>
        <p>
          Compare agency, negation, quantities, missing and invented details with the original. Verify
          spelling, address, hierarchy and pronouns against the cast.
        </p>
        <p>
          Read aloud for syntax, emotion and natural dialogue. Check narrative voice and continuity across
          chapter breaks. For timed text, check duration and line breaks.
        </p>
      </details>
      <details>
        <summary>Revision history ({s.history.length})</summary>
        {[...s.history].reverse().map((r, i) => (
          <article key={i}>
            <strong>
              {stages[r.stage]} · {r.provider} · {r.action}
            </strong>
            <p>{r.at}</p>
            <div lang="km">
              {r.target} {r.proposal && ' → ' + r.proposal}
            </div>
            <p>{r.issues?.join(' · ')}</p>
            {r.target && !approved && <button onClick={() => setTarget(r.target)}>Use as draft</button>}
          </article>
        ))}
      </details>
    </section>
  );
}

function Exports({ p, s, perform }) {
  const [chapterOnly, limit] = useState(false);
  const [bilingual, setBilingual] = useState(false);
  const timed = p.segments[0].startMs != null;
  const ready = p.segments.every(
    (x, i) => (chapterOnly && x.chapter !== s.chapter) || (x.stage === 'approved' && !p.qa[i].errors.length)
  );
  async function download(format: string) {
    const res = await fetch(
      base +
        '/' +
        p.id +
        '/export/' +
        format +
        '?revision=' +
        p.revision +
        '&bilingual=' +
        bilingual +
        (chapterOnly ? '&chapter=' + s.chapter : '')
    );
    if (!res.ok) throw Error((await res.json()).message);
    const el = document.createElement('a');
    el.href = URL.createObjectURL(await res.blob());
    el.download =
      p.title +
      (chapterOnly ? '-chapter-' + (s.chapter + 1) : '') +
      '.' +
      (format === 'dubbing' ? 'dubbing.json' : format);
    el.click();
    setTimeout(() => URL.revokeObjectURL(el.href), 30000);
  }
  return (
    <section>
      <h2>Release files</h2>
      {!timed && (
        <label>
          <input type="checkbox" checked={chapterOnly} onChange={(e) => limit(e.target.checked)} /> Only
          chapter {s.chapter + 1}
        </label>
      )}
      <p>
        {ready
          ? 'All segments approved. Review any warnings before publication.'
          : 'Complete human approval and resolve blocking errors to enable downloads.'}
      </p>
      <label>
        <input type="checkbox" checked={bilingual} onChange={(e) => setBilingual(e.target.checked)} /> Include
        Chinese in TXT, Markdown, EPUB and SRT
      </label>
      <div className="row">
        {[
          'txt',
          'md',
          'epub',
          ...(chapterOnly ? [] : ['json']),
          ...(timed ? ['srt', 'ass', 'vtt', 'dubbing'] : [])
        ].map((f) => (
          <button key={f} disabled={!ready} onClick={() => perform(() => download(f))}>
            {f.toUpperCase()}
          </button>
        ))}
      </div>
      {timed && (
        <p>
          <Link href="/">Open media workspace</Link> to attach subtitles and export MP4 or MKV.
        </p>
      )}
    </section>
  );
}

export default function Projects() {
  const [list, setList] = useState<any[]>([]);
  const [p, set] = useState<any>();
  const [error, fail] = useState('');
  const [busy, working] = useState(false);
  const [id, choose] = useState('');
  const [tab, show] = useState('Editor');
  const [filter, find] = useState('');
  const [createMode, wizard] = useState(false);
  const refresh = () => apiRequest(base).then(setList);
  async function perform(fn: () => Promise<any>) {
    working(true);
    fail('');
    try {
      await fn();
    } catch (e: any) {
      fail(e.message);
    } finally {
      working(false);
    }
  }
  useEffect(() => {
    void perform(refresh);
  }, []);
  const running = p?.task?.state === 'running';
  useEffect(() => {
    if (!running) return;
    let stopped = false;
    const timer = setInterval(
      () =>
        apiRequest(base + '/' + p.id)
          .then((data) => {
            if (!stopped && data.revision !== p.revision) set(data);
          })
          .catch((e) => {
            if (!stopped) fail(e.message);
          }),
      2500
    );
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [p?.id, p?.revision, running]);
  const select = (key: string) => {
    choose(key);
    show('Editor');
    fail('');
  };
  function open(data: any) {
    set(data);
    find('');
    wizard(false);
    select(data.task?.ids[0] || data.segments.find((x) => x.stage !== 'approved')?.id || data.segments[0].id);
  }
  const create = (file: File, fields: any) =>
    perform(async () => {
      if (file.size > (/\.(epub|docx)$/i.test(file.name) ? 9_000_000 : 12_000_000))
        throw Error('Please split this file into smaller volumes.');
      const format = file.name.split('.').pop().toLowerCase();
      const raw = ['epub', 'docx'].includes(format)
        ? await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1]);
            reader.onerror = () => reject(Error('Cannot read book file'));
            reader.readAsDataURL(file);
          })
        : await file.text();
      const { title, ...settings } = fields;
      open(await apiRequest(base, { method: 'POST', body: { title, settings, raw, format } }));
    });
  const save = (command: any) =>
    perform(async () => {
      const updated = await apiRequest(base + '/' + p.id, {
        method: 'POST',
        body: { ...command, id, revision: p.revision }
      });
      if (command.action === 'edit' || command.action === 'reply') {
        try {
          sessionStorage.removeItem(draftKey(p.id, id));
        } catch {}
      }
      if (updated.archived) {
        set(null);
        await refresh();
      } else set(updated);
    });
  const s = p?.segments.find((x) => x.id === id);
  const approved = p?.segments.filter((x) => x.stage === 'approved').length;
  const rows =
    p?.segments.filter(
      (x) => x.chapter === s.chapter && (!filter || (x.source + x.target + x.id).includes(filter))
    ) || [];
  const page = Math.max(0, Math.floor(rows.indexOf(s) / 20));
  const issues = p?.qa.filter((q) => q.errors.length || q.warnings.length);
  return (
    <main className="projects">
      <header>
        <button
          onClick={() => {
            set(null);
            wizard(false);
            void perform(refresh);
          }}
        >
          <LibraryBig size={18} /> Projects
        </button>
        <Link href="/">Media studio</Link>
        <Link href="/workforce">Workforce</Link>
        <Link href="/accounts">Accounts</Link>
        {busy && <span>Working…</span>}
      </header>
      {error && (
        <div role="status">
          {error}{' '}
          <button
            onClick={() =>
              perform(async () => (p ? open(await apiRequest(base + '/' + p.id)) : await refresh()))
            }
          >
            Reload
          </button>
        </div>
      )}
      {!p ? (
        <div className="dashboard">
          <div className="row">
            <h1>Localization library</h1>
            <button className="primary" onClick={() => wizard(!createMode)}>
              {createMode ? 'Close' : '+ New project'}
            </button>
          </div>
          <Benchmark />
          {createMode && <Create create={create} busy={busy} />}
          {!list.length && !createMode && (
            <section>
              <h2>Start with a chapter or subtitle track</h2>
              <p>
                Inspect the Chinese source, compare Khmer revisions and approve each translation for release.
              </p>
            </section>
          )}
          {list.map((item) => (
            <article className="row" key={item.id}>
              {['srt', 'vtt', 'ass'].includes(item.format) ? <Captions /> : <BookOpen />}
              <div className="grow">
                <strong>{item.title}</strong>
                <p>
                  {item.damaged
                    ? 'Snapshot unavailable'
                    : (item.archived ? 'Archived · ' : '') +
                      item.format.toUpperCase() +
                      ' · ' +
                      item.chapters +
                      ' sections · ' +
                      item.approved +
                      '/' +
                      item.count +
                      ' approved ' +
                      ' · ' +
                      item.pendingReview +
                      ' awaiting approval · ' +
                      (item.task?.state || (item.approved === item.count ? 'complete' : 'in progress'))}
                </p>
              </div>
              <button
                onClick={() =>
                  perform(async () =>
                    open(await apiRequest(base + '/' + item.id + '/recover', { method: 'POST' }))
                  )
                }
              >
                Recover a copy
              </button>
              {!item.damaged && (
                <button
                  className="primary"
                  onClick={() => perform(async () => open(await apiRequest(base + '/' + item.id)))}
                >
                  Open
                </button>
              )}
            </article>
          ))}
        </div>
      ) : (
        <>
          <div className="row">
            <h1>{p.title}</h1>
            <span>Revision {p.revision}</span>
            <button
              disabled={running || busy}
              onClick={() => save({ action: p.archived ? 'restore' : 'archive' })}
            >
              {p.archived ? 'Restore' : 'Archive'}
            </button>
          </div>
          <p>
            {p.settings.contentType} · {p.classification.primary} {p.classification.secondary.join(' · ')} ·{' '}
            {approved} of {p.segments.length} approved
          </p>
          <details>
            <summary>Genre evidence and batch history ({p.attempts?.length || 0})</summary>
            <p>
              Heuristic weights ·{' '}
              {Object.entries(p.classification.probabilities || {})
                .map(([name, n]) => name + ' ' + Math.round(Number(n) * 100) + '%')
                .join(' · ')}
            </p>
            <p>{p.classification.clues.join(' · ') || 'No genre clues'}</p>
            {[...(p.attempts || [])]
              .reverse()
              .slice(0, 30)
              .map((a) => (
                <article key={a.batchId}>
                  <strong>
                    Room {a.room} · {a.category || a.result}
                  </strong>{' '}
                  · {a.provider} · {a.model} · {a.durationMs ?? '—'} ms
                  <p>
                    Prompt {a.version} · {a.ids[0]} · {a.ids.length} segments · attempt {a.attempt}
                  </p>
                  <code>{a.batchId}</code>
                </article>
              ))}
          </details>
          <progress value={approved} max={p.segments.length} />
          {p.task && (
            <div className="row card">
              {p.task.provider} · {p.task.state} · {p.task.ids.length} segments {p.task.reason}
              {running && <button onClick={() => save({ action: 'cancel' })}>Cancel batch</button>}
            </div>
          )}
          {!p.archived && (
            <div className="workspace">
              <aside>
                <p>
                  Chapter {s.chapter + 1} ·{' '}
                  {p.segments.filter((x) => x.chapter === s.chapter && x.stage === 'approved').length} /{' '}
                  {p.segments.filter((x) => x.chapter === s.chapter).length} approved
                </p>
                <Dropdown
                  size="sm"
                  ariaLabel="Chapter"
                  value={s.chapter}
                  onChange={(val) => {
                    find('');
                    select(p.segments.find((x) => x.chapter === Number(val)).id);
                  }}
                  options={p.chapters.map((c, i) => ({
                    value: i,
                    label: `${i + 1} · ${c.title || 'Chapter'}`
                  }))}
                />
                <input
                  placeholder="Search this section"
                  aria-label="Search section"
                  value={filter}
                  onChange={(e) => find(e.target.value)}
                />
                <div className="row">
                  <button disabled={!page} onClick={() => select(rows[page * 20 - 1].id)}>
                    ←
                  </button>
                  <span>
                    {rows.length ? page + 1 : 0} / {Math.ceil(rows.length / 20)}
                  </span>
                  <button
                    disabled={rows.length <= (page + 1) * 20}
                    onClick={() => select(rows[(page + 1) * 20].id)}
                  >
                    →
                  </button>
                </div>
                <div className="scroll">
                  {rows.slice(page * 20, page * 20 + 20).map((x) => (
                    <button key={x.id} aria-pressed={x.id === id} onClick={() => select(x.id)}>
                      {x.stage === 'approved' ? '✓' : x.stage} · {x.source.slice(0, 36)}
                    </button>
                  ))}
                </div>
              </aside>
              <div className="panel">
                <div className="row">
                  {['Editor', 'Settings', 'Knowledge', 'QA', 'Export'].map((t) => (
                    <button key={t} aria-pressed={tab === t} onClick={() => show(t)}>
                      {t}
                    </button>
                  ))}
                </div>
                <fieldset disabled={busy} key={p.id + id + p.revision}>
                  {tab === 'Editor' && <Editor {...{ p, s, save, perform, select }} />}
                  {tab === 'Settings' && <Profile {...{ p, s, save }} />}
                  {tab === 'Knowledge' && <Knowledge {...{ p, s, save }} />}
                  {tab === 'Export' && <Exports {...{ p, s, perform }} />}
                  {tab === 'QA' && (
                    <section>
                      <h2>Review queue</h2>
                      <p>
                        {issues.length} segments with findings · {p.qa.filter((q) => q.errors.length).length}{' '}
                        blocked
                      </p>
                      <div className="scroll">
                        {issues.map((q) => (
                          <button
                            key={q.id}
                            onClick={() => {
                              find('');
                              select(q.id);
                            }}
                          >
                            {q.id} · {[...q.errors, ...q.warnings].join(' · ')}
                          </button>
                        ))}
                      </div>
                    </section>
                  )}
                </fieldset>
              </div>
            </div>
          )}
        </>
      )}
    </main>
  );
}
