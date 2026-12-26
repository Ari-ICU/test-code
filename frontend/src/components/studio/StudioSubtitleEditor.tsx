'use client';
import type {WorkforceSnapshotData} from './StudioWorkforcePanel';
import {DuplicateReview} from './DuplicateReview';
import {ChangedText} from './ReviewChanges';
import {Dropdown} from '../ui/dropdown';

import { studyCue, pronunciation, searchReading } from './pronunciation';
import React, { useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Captions, Lock, Unlock, Check, AlertTriangle,
  CheckCircle2,
  FileText,
  Loader2,
  Play,
  Search,
  Sparkles,
  Trash2,
  Volume2,
  X,
  Zap
} from 'lucide-react';
import { StudioCue, formatMsToSrtShort, parseSrtTimestampToMs } from './types';
import { jobsService } from '../../services/jobsService';

export type AutomatedReport = {
  errorCount:number; warningCount:number; score:number;
  checks?:{dialogueIntegrity?:{duplicateCount:number};translation?:{errorCount:number};glossary?:{mismatchCount:number};timing?:{overlapCount:number;timingAnomalyCount:number}};
  issues?:Array<{category:string;message:string;cueIndex:number|null}>;
};
interface StudioSubtitleEditorProps {
  review?: WorkforceSnapshotData['jobs'][string];
  cuesVersion?: number;
  report?:AutomatedReport;
  duplicateCheck?:{checked:number;fixed:number[];unavailable:boolean};
  reviewDuplicates?:React.ComponentProps<typeof DuplicateReview>['run'];

  cast: {id:string;chinese:string;khmer:string}[];
  onReview: (cue:StudioCue,action:string,details?:Record<string,unknown>)=>void;
  busy: boolean;
  cueListRef: React.RefObject<HTMLDivElement | null>;
  cues: StudioCue[];
  activeCueIndex: number | null;
  retranslatingIndex: number | null;
  subtitleSearch: string;
  showPinyin: boolean;
  pinyinMode?: 'all'|'off';
  onPinyinMode?: (mode:'all'|'off')=>void;
  onTogglePinyin: () => void;
  autoFollowCues: boolean;
  onSearchChange: (val: string) => void;
  onToggleAutoFollow: () => void;
  onJumpToCue: (cue: StudioCue, idx: number) => void;
  onCueTextChange: (idx: number, newVal: string) => void;
  onOriginalTextChange: (idx: number, newVal: string) => void;
  onCueTimestampChange: (idx: number, field: 'start' | 'end', newMs: number) => void;
  onCueBlur?: () => void;
  onRetranslateCue: (idx: number, styleOverride?: string) => void;
  onDeleteCue: (idx: number) => void;
  jobId?: string;
  onSaveGlossaryTerm?: (source: string, khmer: string) => Promise<void> | void;
}

type FilterMode = 'pending' | 'all' | 'untranslated' | 'issues';

const CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;

function getCueStatus(cue: StudioCue): { kind: 'ok' | 'missing' | 'warning'; label: string } {
  const km = (cue.translatedText || '').trim();
  if (!km) return { kind: 'missing', label: 'Untranslated' };
  if (CJK_RE.test(km)) return { kind: 'warning', label: 'CJK Leak' };
  if ((cue.endMs || 0) <= (cue.startMs || 0)) return { kind: 'warning', label: 'Bad Time' };
  return { kind: 'ok', label: 'Translated' };
}

export function StudioSubtitleEditor({
  cast, onReview, busy, cueListRef, review, cuesVersion, report, reviewDuplicates, duplicateCheck,
  cues,
  activeCueIndex,
  retranslatingIndex,
  subtitleSearch,
  showPinyin,
  onTogglePinyin, pinyinMode, onPinyinMode,
  autoFollowCues,
  onSearchChange,
  onToggleAutoFollow,
  onJumpToCue,
  onCueTextChange,
  onOriginalTextChange,
  onCueTimestampChange,
  onCueBlur,
  onRetranslateCue,
  onDeleteCue,
  jobId,
  onSaveGlossaryTerm
}: StudioSubtitleEditorProps) {
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [ttsLoadingIdx, setTtsLoadingIdx] = useState<number | null>(null);
  const [ttsError, setTtsError] = useState<string | null>(null);
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const [glossaryDraft, setGlossaryDraft] = useState<{ idx: number; source: string; khmer: string; saving: boolean } | null>(null);

  const handlePreviewDub = async (cue: StudioCue, idx: number) => {
    const text = (cue.translatedText || '').trim();
    if (!text) return;
    setTtsError(null);
    if (ttsAudioRef.current) {
      ttsAudioRef.current.pause();
      ttsAudioRef.current = null;
    }
    setTtsLoadingIdx(idx);
    try {
      const blob = await jobsService.synthesizeTts({
        text,
        lang: 'km',
        jobId,
        cueIndex: cue.index
      });
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      ttsAudioRef.current = audio;
      audio.onended = () => URL.revokeObjectURL(url);
      audio.onerror = () => URL.revokeObjectURL(url);
      await audio.play();
    } catch (err: any) {
      setTtsError(err?.message || 'Dubbing preview failed');
    } finally {
      setTtsLoadingIdx(null);
    }
  };

  const handleSaveGlossary = async () => {
    if (!glossaryDraft || !onSaveGlossaryTerm) return;
    const src = glossaryDraft.source.trim();
    const km = glossaryDraft.khmer.trim();
    if (!src || !km) return;
    setGlossaryDraft((d) => (d ? { ...d, saving: true } : null));
    try {
      await onSaveGlossaryTerm(src, km);
      setGlossaryDraft(null);
    } catch {
      setGlossaryDraft((d) => (d ? { ...d, saving: false } : null));
    }
  };

  // One undo entry per editing session, so an IME composition is never
  // replayed character by character. A later provider edit invalidates it.
  type Edit = {id:number; source:string; before:string; after:string};
  const editing = useRef<Edit | null>(null);
  const [undo,setUndo] = useState<Edit[]>([]);
  const [redo,setRedo] = useState<Edit[]>([]);
  const finishEdit = () => {
    const entry = editing.current;
    editing.current = null;
    if (entry && entry.before !== entry.after) {
      setUndo(list=>[...list.slice(-99),entry]);
      setRedo([]);
    }
    onCueBlur?.();
  };
  const replay = (back:boolean) => {
    const source = back ? undo : redo;
    const entry = source.at(-1);
    if (!entry || busy) return;
    const index = cues.findIndex(c=>c.index===entry.id);
    const cue = cues[index];
    if (!cue || cue.locked || cue.humanApproved || cue.text !== entry.source ||
        cue.translatedText !== (back ? entry.after : entry.before)) {
      (back ? setUndo : setRedo)(source.slice(0,-1));
      return;
    }
    (back ? setUndo : setRedo)(source.slice(0,-1));
    (back ? setRedo : setUndo)(list=>[...list,entry]);
    onCueTextChange(index,back ? entry.before : entry.after);
  };

  const reviewById = useMemo(() => {
    const lines = new Map<number, {batch:number; label:string; details:string[]; issue:boolean}>();
    if (!review || review.cuesVersion !== cuesVersion) return lines;
    for (const batch of review.batches) {
      const result = batch.geminiReview;
      const error = result?.error || batch.lastError || '';
      const ids = batch.cueIds || (cuesVersion != null
        ? cues.slice(batch.startCueIndex, batch.endCueIndex + 1).map(c => c.subtitleId ?? c.index) : []);
      for (const id of ids) {
        const missing = batch.missingReviewIds?.includes(id);
        let label = 'រង់ចាំការពិនិត្យ';
        if (result?.status === 'failed') {
          label = error.startsWith('Not submitted') ? 'មិនទាន់ផ្ញើទៅ Gemini' :
            /timed out/i.test(error) ? 'Gemini ផុតពេលរង់ចាំ' : 'ការពិនិត្យ Gemini បរាជ័យ';
        } else if (missing) label = 'ខ្វះលទ្ធផលពិនិត្យ';
        else if (result?.status === 'completed') label = 'Gemini បានពិនិត្យ';
        else if (result?.status === 'running') label = 'Gemini កំពុងពិនិត្យ';
        lines.set(id, {batch:batch.batchIndex + 1, label,
          details:error ? [error] : [], issue:result?.status === 'failed' || !!missing});
      }
    }
    for (const finding of review.translationFindings || []) {
      if (finding.humanApproved || finding.reverted) continue;
      const cue = cues[finding.cueIndex];
      const id = finding.subtitleId ?? (cuesVersion != null && cue ? cue.subtitleId ?? cue.index : undefined);
      const line = id == null ? undefined : lines.get(id);
      if (!line) continue;
      line.issue = true;
      if (finding.message) line.details.push(finding.message);
      if (finding.suggestedKhmer) line.details.push('សំណើកែ · ' + finding.suggestedKhmer);
    }
    return lines;
  }, [review, cuesVersion, cues]);

  const counts = useMemo(() => {
    let untranslated = 0;
    let issues = 0;
    for (const c of cues) {
      const st = getCueStatus(c);
      if (st.kind === 'missing') untranslated++;
      if (st.kind !== 'ok' || reviewById.get(c.subtitleId ?? c.index)?.issue) issues++;
    }
    return { all: cues.length, untranslated, issues, approved:cues.filter(c=>c.humanApproved).length };
  }, [cues, reviewById]);

  const visibleItems = useMemo(() => {
    const q = subtitleSearch.trim().toLowerCase();
    const phoneticQuery = /^[a-züā-ǜÀ-ÿ\s]+$/iu.test(q) ? searchReading(q) : '';
    return cues
      .map((cue, idx) => ({ cue: studyCue(cue), idx, status: getCueStatus(cue),
        reading: showPinyin || phoneticQuery ? pronunciation(cue.text) : '' }))
      .filter(({ cue, status, reading }) => {
        if (filterMode === 'pending' && cue.humanApproved) return false;
        if (filterMode === 'untranslated' && status.kind !== 'missing') return false;
        if (filterMode === 'issues' && status.kind === 'ok' && !reviewById.get(cue.subtitleId ?? cue.index)?.issue) return false;
        if (!q) return true;
        return (
          (cue.translatedText || '').toLowerCase().includes(q) ||
          (cue.text || '').toLowerCase().includes(q) ||
          (phoneticQuery && searchReading(reading).includes(phoneticQuery)) ||
          String(cue.index || '').includes(q)
        );
      });
  }, [cues, filterMode, subtitleSearch, showPinyin, reviewById]);

  return (
    <aside className="cue-rail w-full lg:w-[370px] xl:w-[420px] flex-shrink-0 bg-[#181a1f] border-t lg:border-t-0 lg:border-l border-[#2a2e37] flex flex-col overflow-hidden">
      {/* Inspector Header */}
      <div className="min-h-9 py-1.5 px-3 border-b border-[#2a2e37] flex flex-wrap items-center gap-2 flex-shrink-0">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            <Captions size={17} className="inline mr-2 text-teal-300"/>Subtitles
          </span>
          <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#121316] border border-[#2a2e37] text-zinc-400">
            {cues.length}
          </span>
        </div>
        <button type="button" disabled={busy || !undo.length} className="text-xs text-teal-300 disabled:text-zinc-500" onClick={()=>replay(true)}>Undo</button>
        <button type="button" disabled={busy || !redo.length} className="text-xs text-teal-300 disabled:text-zinc-500" onClick={()=>replay(false)}>Redo</button>
        {onPinyinMode ? (
          <Dropdown
            size="sm"
            ariaLabel="Pinyin"
            title="Pinyin"
            align="right"
            className="ml-auto !w-[112px]"
            popoverClassName="w-36"
            triggerClassName="border-amber-400/30 text-amber-200 px-2"
            value={pinyinMode}
            onChange={(val) => onPinyinMode(val as 'all' | 'off')}
            options={[
              { value: 'all', label: 'Pinyin · ទាំងអស់' },
              { value: 'off', label: 'Pinyin · បិទ' }
            ]}
          />
        ) : <button type="button" aria-pressed={showPinyin} onClick={onTogglePinyin}
          title="Show Pinyin for subtitles without pausing playback"
          className={`ml-auto px-2 py-0.5 rounded border text-[11px] font-medium ${showPinyin
            ? 'bg-amber-500/10 text-amber-200 border-amber-400/35'
            : 'border-zinc-700 text-zinc-400 hover:text-zinc-100'}`}>
          Pinyin
        </button>}
        <button
          type="button"
          aria-pressed={autoFollowCues} onClick={onToggleAutoFollow}
          title="Automatically scroll to the active subtitle during playback"
          className={`px-2 py-0.5 rounded text-[10px] font-medium border transition-colors ${
            autoFollowCues
              ? 'bg-teal-500/15 border-teal-500/40 text-teal-300'
              : 'bg-[#1f2229] border-[#2a2e37] text-zinc-400 hover:text-zinc-200'
          }`}
        >
          {autoFollowCues ? 'Following' : 'Follow playhead'}
        </button>
      </div>

      <progress aria-label="Approved subtitles" value={counts.approved} max={Math.max(1, counts.all)} />
      <details className="text-[11px] px-3 py-2 text-zinc-400 border-b border-zinc-800 max-h-48 overflow-y-auto shrink-0">
        <summary className="cursor-pointer text-zinc-300">Review · {counts.approved} of {counts.all} approved</summary>
        {report ? <div className="space-y-1 pt-2">
          <p>Automated checks · {report.score}/100 · {report.errorCount} errors · {report.warningCount} warnings</p>
          <p>{report.checks?.translation?.errorCount || 0} translation errors · {report.checks?.glossary?.mismatchCount || 0} term conflicts · {(report.checks?.timing?.overlapCount || 0)+(report.checks?.timing?.timingAnomalyCount || 0)} timing issues</p>
          {report.issues?.map((issue,i)=>{
            const idx = cues.findIndex(c=>c.index===issue.cueIndex);
            return <button key={i} className="block text-left text-teal-200 disabled:text-zinc-400" disabled={idx<0} onClick={()=>onJumpToCue(cues[idx],idx)}>{issue.message}</button>
          })}
        </div> : <p className="mt-2">Run the timing and quality check for a detailed report.</p>}
      </details>
      {duplicateCheck && !busy && cues.length>1 && <div className="px-3 pt-2 text-[11px] text-teal-200">
        Auto-check · {duplicateCheck.checked} checked · {duplicateCheck.fixed.length} fixed
        {duplicateCheck.unavailable && <span className="text-amber-200"> · Incomplete check, drafts kept</span>}
      </div>}
      {reviewDuplicates && cues.length>1 && <DuplicateReview cues={cues} busy={busy}
        count={report?.checks?.dialogueIntegrity?.duplicateCount} run={reviewDuplicates} jump={onJumpToCue}/>}
      {/* Search & Filter Bar */}
      <div className="p-2.5 border-b border-[#2a2e37] bg-[#15171c] space-y-2 flex-shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
          <input
            type="text"
            value={subtitleSearch}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search Chinese, Pinyin or Khmer…"
            className="w-full h-7 bg-[#121316] border border-[#2a2e37] rounded pl-8 pr-7 text-xs text-zinc-200 focus:outline-none focus:border-teal-500/60 placeholder:text-zinc-400"
          />
          {subtitleSearch && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              className="absolute right-2 top-1.5 text-slate-400 hover:text-zinc-300"
              title="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 text-[10px]">
          {(
            [
              { id: 'all', label: `All (${counts.all})` },
              { id: 'pending', label: `Pending (${counts.all-counts.approved})` },
              { id: 'untranslated', label: `Empty (${counts.untranslated})` },
              { id: 'issues', label: `Issues (${counts.issues})` }
            ] as const
          ).map((tab) => (
            <button
              key={tab.id} aria-pressed={filterMode===tab.id}
              type="button"
              onClick={() => setFilterMode(tab.id)}
              className={`px-2 py-1 rounded font-medium transition-colors ${
                filterMode === tab.id
                  ? 'bg-teal-500/20 text-teal-300 border border-teal-500/40'
                  : 'bg-[#1f2229] text-zinc-400 hover:text-zinc-200 border border-transparent'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Subtitle Segment List */}
      <div ref={cueListRef} className="cue-stack flex-1 overflow-y-auto">
        {visibleItems.length > 0 ? (
          visibleItems.map(({ cue, idx, status, reading }) => {
            const lineReview = reviewById.get(cue.subtitleId ?? cue.index);
            const protectedLine = busy || cue.humanApproved || cue.locked;
            const active = activeCueIndex === idx;
            const isRetranslating = retranslatingIndex === idx;
            const rowLines = Math.min(4, Math.max(1, Math.ceil((cue.translatedText || '').length / 44)));

            return (
              <div
                key={`${cue.index}-${idx}`}
                data-idx={idx} data-active={active}
                className={`p-3 space-y-2 border-l-2 transition-colors ${
                  active
                    ? 'bg-[#21252e] border-l-teal-500'
                    : 'border-l-transparent hover:bg-[#1c1f26]'
                }`}
              >
                {/* Row Meta: Index, Timestamps, Status Badges, Quick Actions */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <button
                      type="button"
                      onClick={() => onJumpToCue(cue, idx)}
                      title="Seek video to this subtitle"
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-mono text-[10px] transition-colors ${
                        active
                          ? 'bg-teal-500 text-black font-semibold'
                          : 'bg-[#121316] border border-[#2a2e37] text-zinc-300 hover:border-teal-500/50'
                      }`}
                    >
                      <Play className="w-2.5 h-2.5 fill-current" />
                      #{cue.index}
                    </button>

                    <input
                      readOnly={protectedLine} type="text"
                      defaultValue={(cue.startTime || formatMsToSrtShort(cue.startMs)).slice(0, 12)}
                      key={`s-${cue.index}-${idx}-${cue.startMs}`}
                      onBlur={(e) => {
                        const parsed = parseSrtTimestampToMs(e.target.value);
                        if (parsed !== null && parsed !== cue.startMs) {
                          onCueTimestampChange(idx, 'start', parsed);
                        }
                      }}
                      title="Start timestamp (HH:MM:SS,mmm)"
                      className="w-[84px] bg-[#121316] border border-[#2a2e37] focus:border-teal-500/60 rounded px-1.5 py-0.5 font-mono text-[10px] text-zinc-300 focus:outline-none"
                    />
                    <span className="text-zinc-400 text-[10px]">-</span>
                    <input
                      readOnly={protectedLine} type="text"
                      defaultValue={(cue.endTime || formatMsToSrtShort(cue.endMs)).slice(0, 12)}
                      key={`e-${cue.index}-${idx}-${cue.endMs}`}
                      onBlur={(e) => {
                        const parsed = parseSrtTimestampToMs(e.target.value);
                        if (parsed !== null && parsed !== cue.endMs) {
                          onCueTimestampChange(idx, 'end', parsed);
                        }
                      }}
                      title="End timestamp (HH:MM:SS,mmm)"
                      className="w-[84px] bg-[#121316] border border-[#2a2e37] focus:border-teal-500/60 rounded px-1.5 py-0.5 font-mono text-[10px] text-zinc-300 focus:outline-none"
                    />
                  </div>

                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button
                      type="button"
                      onClick={() => handlePreviewDub(cue, idx)}
                      disabled={ttsLoadingIdx !== null || !(cue.translatedText || '').trim()}
                      title="Preview Khmer dubbing voice for this line"
                      aria-label={`Preview Khmer voice #${idx + 1}`}
                      className="p-1 rounded text-zinc-400 hover:text-teal-300 hover:bg-[#2a2e37] disabled:opacity-35 transition-colors"
                    >
                      {ttsLoadingIdx === idx ? <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-400" /> : <Volume2 className="w-3.5 h-3.5" />}
                    </button>
                    {onSaveGlossaryTerm && (
                      <button
                        type="button"
                        onClick={() =>
                          setGlossaryDraft((prev) =>
                            prev?.idx === idx
                              ? null
                              : { idx, source: (cue.text || '').trim(), khmer: (cue.translatedText || '').trim(), saving: false }
                          )
                        }
                        disabled={!(cue.text || '').trim() || !(cue.translatedText || '').trim()}
                        title="Save term or character name to Glossary"
                        aria-label={`Save glossary from #${idx + 1}`}
                        className={`p-1 rounded transition-colors disabled:opacity-35 ${
                          glossaryDraft?.idx === idx
                            ? 'text-teal-300 bg-teal-500/20'
                            : 'text-zinc-400 hover:text-teal-300 hover:bg-[#2a2e37]'
                        }`}
                      >
                        <BookmarkPlus className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onRetranslateCue(idx)}
                      disabled={isRetranslating || protectedLine}
                      title="Re-translate and refine Khmer phrasing"
                      className={`p-1 rounded text-zinc-400 hover:text-teal-300 hover:bg-[#2a2e37] transition-colors ${
                        isRetranslating ? 'animate-spin text-teal-400' : ''
                      }`}
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRetranslateCue(idx, 'simple')}
                      disabled={isRetranslating || protectedLine}
                      title="Shorten Khmer subtitle for faster speech"
                      className="p-1 rounded text-zinc-400 hover:text-teal-300 hover:bg-[#2a2e37] transition-colors"
                    >
                      <Zap className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteCue(idx)}
                      disabled={protectedLine || retranslatingIndex !== null}
                      title="Delete this subtitle line"
                      aria-label={`Delete subtitle #${idx + 1}`}
                      className="p-1 rounded text-zinc-400 hover:text-red-400 hover:bg-red-500/15 disabled:opacity-40 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {glossaryDraft?.idx === idx && (
                  <div className="rounded border border-teal-500/30 bg-[#121316] p-2 space-y-1.5 text-[11px]">
                    <div className="flex items-center justify-between text-teal-300 font-medium">
                      <span>Save to Glossary</span>
                      <button type="button" onClick={() => setGlossaryDraft(null)} className="text-zinc-400 hover:text-white">
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      <input
                        type="text"
                        value={glossaryDraft.source}
                        onChange={(e) => setGlossaryDraft((d) => (d ? { ...d, source: e.target.value } : null))}
                        placeholder="Chinese term (e.g. 林风)"
                        className="bg-[#1b1e25] border border-[#2a2e37] rounded px-2 py-1 text-zinc-100 focus:outline-none focus:border-teal-500/60"
                      />
                      <input
                        type="text"
                        value={glossaryDraft.khmer}
                        onChange={(e) => setGlossaryDraft((d) => (d ? { ...d, khmer: e.target.value } : null))}
                        placeholder="Khmer spelling"
                        className="font-khmer bg-[#1b1e25] border border-[#2a2e37] rounded px-2 py-1 text-zinc-100 focus:outline-none focus:border-teal-500/60"
                      />
                    </div>
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setGlossaryDraft(null)}
                        className="px-2 py-0.5 rounded bg-[#1f2229] text-zinc-300 hover:text-white"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={glossaryDraft.saving || !glossaryDraft.source.trim() || !glossaryDraft.khmer.trim()}
                        onClick={handleSaveGlossary}
                        className="px-2.5 py-0.5 rounded bg-teal-500 text-black font-medium hover:bg-teal-400 disabled:opacity-40"
                      >
                        {glossaryDraft.saving ? 'Saving...' : 'Save Term'}
                      </button>
                    </div>
                  </div>
                )}
                {ttsError && active && (
                  <div className="text-[11px] text-amber-300">{ttsError}</div>
                )}

                {/* Unified Bilingual Subtitle Card (ZH + PY + KM) */}
                <div className="cue-bilingual rounded-lg border border-[#2a3342] bg-[#0e1219] overflow-hidden transition-colors focus-within:border-teal-400/70">
                  {/* Chinese Source Strip */}
                  <div className="bg-[#141a24]/90 border-b border-[#222a38] px-2.5 py-1.5 space-y-1">
                    <label className="cue-language flex items-start gap-2">
                      <span className="mt-1 shrink-0 inline-flex items-center justify-center rounded bg-sky-500/15 border border-sky-400/25 px-1.5 py-0.5 text-[9px] font-semibold tracking-wider text-sky-300">
                        ZH
                      </span>
                      <input
                        type="text"
                        lang="zh"
                        aria-label="Chinese source"
                        readOnly={protectedLine}
                        value={cue.text || ''}
                        onChange={(e) => onOriginalTextChange(idx, e.target.value)}
                        onBlur={() => onCueBlur?.()}
                        className="w-full bg-transparent hover:bg-[#0e1219]/60 focus:bg-[#0e1219] border border-transparent focus:border-[#2e3a4d] rounded px-1.5 py-0.5 text-[12.5px] leading-snug text-zinc-300 focus:text-zinc-100 focus:outline-none transition-colors"
                        placeholder="Original Chinese dialogue..."
                      />
                    </label>
                    {showPinyin && reading && (
                      <div className="cue-language cue-pinyin flex items-start gap-2 pt-0.5">
                        <span
                          aria-hidden="true"
                          className="mt-0.5 shrink-0 inline-flex items-center justify-center rounded bg-amber-500/15 border border-amber-400/25 px-1.5 py-0.5 text-[9px] font-semibold tracking-wider text-amber-300"
                        >
                          PY
                        </span>
                        <p
                          lang="zh-Latn-pinyin"
                          aria-label="Pinyin"
                          className="px-1.5 text-[12px] leading-5 text-amber-200/90 break-words select-text"
                        >
                          {reading}
                        </p>
                      </div>
                    )}
                  </div>

                  {/* Khmer Translation Body */}
                  <div className="px-2.5 py-2 bg-[#0d1118]">
                    <label className="cue-language flex items-start gap-2">
                      <span className="mt-1.5 shrink-0 inline-flex items-center justify-center rounded bg-teal-500/15 border border-teal-400/30 px-1.5 py-0.5 text-[9px] font-semibold tracking-wider text-teal-300">
                        KM
                      </span>
                      <textarea
                        lang="km"
                        aria-label="Khmer translation"
                        readOnly={protectedLine}
                        rows={rowLines}
                        value={cue.translatedText || ''}
                        onChange={(e) => {
                          if (!editing.current || editing.current.id !== cue.index)
                            editing.current = {
                              id: cue.index,
                              source: cue.text,
                              before: cue.translatedText || '',
                              after: ''
                            };
                          editing.current.after = e.target.value;
                          onCueTextChange(idx, e.target.value);
                        }}
                        onBlur={finishEdit}
                        className="w-full bg-transparent border-0 px-1.5 py-0.5 text-[15px] text-zinc-100 font-khmer leading-[1.85] focus:outline-none resize-none placeholder:text-zinc-500"
                        placeholder="Enter or generate Khmer translation..."
                      />
                    </label>
                  </div>
                </div>
                {lineReview && (lineReview.details.length ? (
                  <details className="text-xs text-amber-300">
                    <summary className="cursor-pointer">ក្រុម {lineReview.batch} · {lineReview.label} · ព័ត៌មានលម្អិត</summary>
                    <ul className="mt-1 list-disc pl-5">{lineReview.details.map((detail,i)=><li key={i}>{detail}</li>)}</ul>
                  </details>
                ) : <p className="text-xs text-zinc-400">ក្រុម {lineReview.batch} · {lineReview.label}</p>)}
                <div className="cue-actions">
                  <button disabled={protectedLine} className="disabled:text-slate-400" onClick={()=>onReview(cue,'approve')}><Check size={13}/>{cue.humanApproved?'Approved':'Approve'}</button>
                  <button disabled={busy} onClick={()=>onReview(cue,cue.locked?'unlock':'lock')}>{cue.locked?<Unlock size={12}/>:<Lock size={12}/>}{cue.locked?'Unlock':'Lock'}</button>
                  <span className="text-slate-400">{((cue.endMs-cue.startMs)/1000).toFixed(2)} s</span>
                </div>
                <details className="text-[11px] text-zinc-400">
                  <summary className="cursor-pointer">History &amp; dubbing</summary>
                  <p className="my-2">First draft · {cue.originalTranslation || cue.translatedText}</p>
                  {cue.geminiSuggestion && <p className="mb-2">Gemini · <ChangedText draft={cue.originalTranslation || ''} text={cue.geminiSuggestion}/></p>}
                  {cue.chatgptSuggestion && <p className="mb-2">ChatGPT · <ChangedText draft={cue.geminiSuggestion || cue.originalTranslation || ''} text={cue.chatgptSuggestion}/></p>}
                  {cue.revisionHistory?.map((r,i)=><div key={i} className="my-2 border-t border-zinc-700 pt-2">
                    <span>{r.agent} · {new Date(r.timestamp).toLocaleString()}</span>
                    <p className="text-zinc-200">{r.text}</p>{r.reason}
                    {!protectedLine && <button className="ml-2 text-teal-300" onClick={()=>onReview(cue,'restore',{revision:i})}>Restore</button>}
                  </div>)}
                  <form className="grid gap-2 mt-2" onSubmit={e=>{e.preventDefault();onReview(cue,'dialogue',Object.fromEntries(new FormData(e.currentTarget)))}}>
                    <Dropdown
                      size="sm"
                      ariaLabel="Character"
                      name="characterId"
                      defaultValue={cue.characterId || ''}
                      options={[
                        { value: '', label: 'Unassigned speaker' },
                        ...cast.map((c) => ({ value: c.id, label: `${c.chinese} · ${c.khmer}` }))
                      ]}
                    />
                    <input aria-label="Emotion" name="emotion" placeholder="Emotional tone" defaultValue={cue.emotion} className="bg-zinc-900 p-1"/>
                    <textarea aria-label="Dubbing dialogue" name="dialogue" defaultValue={cue.dubbingText} placeholder="Separate dubbing adaptation" className="bg-zinc-900 p-2 text-zinc-200"/>
                    <button disabled={busy} className="text-teal-300">Save dialogue</button>
                  </form>
                </details>
                {/* Status Footer */}
                <div className="flex items-center justify-between text-[10px] pt-0.5">
                  <div className="flex items-center gap-2">
                    {status.kind === 'ok' ? (
                      <span className="inline-flex items-center gap-1 text-emerald-400">
                        <CheckCircle2 className="w-3 h-3" />
                        {status.label}
                      </span>
                    ) : (
                      <span
                        className={`inline-flex items-center gap-1 ${
                          status.kind === 'missing' ? 'text-red-400' : 'text-teal-400'
                        }`}
                      >
                        <AlertTriangle className="w-3 h-3" />
                        {status.label}
                      </span>
                    )}

                    {(cue.speakerId || cue.voiceProfile?.speakerId) && (
                      <span className="inline-flex items-center gap-1 text-violet-300 bg-violet-500/10 border border-violet-500/25 px-1.5 py-0.2 rounded">
                        <Volume2 className="w-2.5 h-2.5" />
                        {cue.speakerId || cue.voiceProfile?.speakerId}
                      </span>
                    )}
                  </div>

                </div>
              </div>
            );
          })
        ) : (
          <div className="flex flex-col items-center justify-center py-16 px-6 text-center text-slate-400">
            <FileText className="w-7 h-7 mb-2 opacity-35" />
            <p className="text-xs font-medium text-zinc-400">
              {cues.length > 0 ? 'No matching subtitle lines' : 'No subtitles loaded yet'}
            </p>
            <p className="text-[11px] text-zinc-400 mt-1">
              {cues.length > 0
                ? 'Adjust your search query or filter tab.'
                : 'Click Translate or load an existing SRT file to begin editing.'}
            </p>
          </div>
        )}
      </div>
    </aside>
  );
}
