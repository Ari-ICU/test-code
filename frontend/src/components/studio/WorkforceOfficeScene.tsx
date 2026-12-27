'use client';

import React from 'react';

const KHMER_TRANSLATOR_ROSTER = ['បញ្ញា (Panya)', 'សុភាព (Sopheap)', 'វិជ្ជា (Vichea)', 'សោភា (Sophea)', 'រតនា (Ratana)', 'ធីតា (Thida)'];
const KHMER_PRO_REVIEWER_NAME = 'ឧត្តម (Oudom)';
const KHMER_CHATGPT_ROSTER = ['គតិ (Kati)', 'នាថ (Neath)', 'មេត្តា (Meta)', 'បុប្ផា (Bopha)'];

function resolveKhmerAgentName(rawName: string | undefined, roster: string[], idx: number, genericPrefix: RegExp): string {
  const trimmed = String(rawName || '').trim();
  if (trimmed && !genericPrefix.test(trimmed)) return trimmed;
  return roster[idx % roster.length] || trimmed || roster[0];
}
import { ReviewError } from './BatchReviewResults';
import { motion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Cpu,
  Moon,
  ShieldAlert,
  ShieldCheck,
  Sparkles
} from 'lucide-react';
import {
  AccountAuthState,
  BrowserConnectionState,
  DerivedEmployeeStatus,
  EmployeeCardData,
  ModelAvailabilityState,
  ModelTier,
  SubscriptionVerificationState,
  TranslatorPoolMemberData,
  VerificationSource
} from './StudioWorkforcePanel';

export type AccessStatusValue =
  | 'LOCKED'
  | 'AVAILABLE'
  | 'SELECTABLE'
  | 'SELECTION_VERIFIED'
  | 'CURRENTLY_SELECTED'
  | 'UNAVAILABLE'
  | 'DISCOVERED';

export function formatAccessStatusLabel(access: AccessStatusValue | string | null | undefined): string {
  switch (access) {
    case 'LOCKED':
      return 'LOCKED';
    case 'CURRENTLY_SELECTED':
      return 'CURRENTLY SELECTED';
    case 'SELECTION_VERIFIED':
      return 'SELECTION VERIFIED';
    case 'AVAILABLE':
    case 'SELECTABLE':
    case 'DISCOVERED':
      return 'AVAILABLE';
    case 'UNAVAILABLE':
    default:
      return 'UNAVAILABLE';
  }
}

export function getAccessBadgeClasses(access: AccessStatusValue | string | null | undefined): string {
  switch (access) {
    case 'CURRENTLY_SELECTED':
    case 'SELECTION_VERIFIED':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35';
    case 'AVAILABLE':
    case 'SELECTABLE':
    case 'DISCOVERED':
      return 'bg-sky-500/15 text-sky-300 border-sky-500/35';
    case 'LOCKED':
      return 'bg-zinc-700/40 text-zinc-400 border-zinc-600/40';
    case 'UNAVAILABLE':
    default:
      return 'bg-red-500/15 text-red-300 border-red-500/35';
  }
}

export function formatDynamicPlanDisplay(planLabel?: string | null, planCode?: string | null): string {
  const code = (planCode || '').toUpperCase().trim();
  if (code === 'FREE') return 'Google AI Free';
  if (code === 'GOOGLE_AI_PLUS') return 'Google AI Plus';
  if (code === 'GOOGLE_AI_PRO') return 'Google AI Pro';
  if (code === 'GOOGLE_AI_ULTRA') return 'Google AI Ultra';
  if (code === 'WORKSPACE_OR_ORGANIZATION') return 'Google Workspace';
  if (code === 'UNKNOWN') return 'Unknown';

  const raw = (planLabel || '').trim();
  if (!raw || /^unknown$/i.test(raw)) return 'Unknown';
  if (/chatgpt/i.test(raw)) return raw;
  if (/^free$/i.test(raw) || /google ai free/i.test(raw)) return 'Google AI Free';
  if (/plus/i.test(raw)) return 'Google AI Plus';
  if (/ultra/i.test(raw)) return 'Google AI Ultra';
  if (/\bpro\b/i.test(raw)) return 'Google AI Pro';
  if (/workspace|organization/i.test(raw)) return 'Google Workspace';
  return raw;
}

interface EmployeeDeskProps {
  employee?: EmployeeCardData;
  variant: 'translator' | 'reviewer' | 'chatgpt';
  stageTag: string;
  accountEmail?: string | null;
  accountDebugPort?: number | null;
  accountPlanLabel?: string | null;
  accountPlanVerified?: boolean;
  compact?: boolean;
}

function formatBrowserState(state?: BrowserConnectionState): { label: string; cls: string } {
  switch (state) {
    case 'CONNECTED':
      return { label: 'Connected', cls: 'text-emerald-400' };
    case 'STARTING':
      return { label: 'Starting', cls: 'text-blue-300' };
    case 'ERROR':
      return { label: 'Error', cls: 'text-red-400' };
    case 'DISCONNECTED':
    default:
      return { label: 'Disconnected', cls: 'text-zinc-400' };
  }
}

function formatAuthState(state?: AccountAuthState): { label: string; cls: string } {
  switch (state) {
    case 'SIGNED_IN':
      return { label: 'Signed in', cls: 'text-emerald-400' };
    case 'SIGNED_OUT':
      return { label: 'Signed out', cls: 'text-amber-300' };
    case 'SESSION_EXPIRED':
      return { label: 'Session expired', cls: 'text-amber-300' };
    case 'CHECKING':
      return { label: 'Checking', cls: 'text-blue-300' };
    case 'ERROR':
      return { label: 'Error', cls: 'text-red-400' };
    case 'UNKNOWN':
    default:
      return { label: 'Unknown', cls: 'text-zinc-400' };
  }
}

function formatModelAvailability(state?: ModelAvailabilityState): { label: string; cls: string } {
  switch (state) {
    case 'AVAILABLE':
      return { label: 'Available', cls: 'text-emerald-400' };
    case 'UNAVAILABLE':
      return { label: 'Unavailable', cls: 'text-amber-300' };
    case 'UNKNOWN':
    default:
      return { label: 'Unknown', cls: 'text-zinc-400' };
  }
}

function formatDerivedEmployeeLabel(state?: DerivedEmployeeStatus): { label: string; cls: string } {
  switch (state) {
    case 'READY':
      return { label: 'Ready', cls: 'text-emerald-400' };
    case 'SLEEPING':
      return { label: 'Sleeping', cls: 'text-emerald-300' };
    case 'BUSY':
      return { label: 'Busy', cls: 'text-blue-300' };
    case 'INITIALIZING':
      return { label: 'Initializing', cls: 'text-blue-300' };
    case 'WAITING_FOR_SIGN_IN':
      return { label: 'Waiting for sign-in', cls: 'text-amber-300' };
    case 'WAITING_FOR_MODEL':
      return { label: 'Waiting for model', cls: 'text-amber-300' };
    case 'ERROR':
      return { label: 'Error', cls: 'text-red-400' };
    case 'OFFLINE':
    default:
      return { label: 'Offline', cls: 'text-zinc-400' };
  }
}

function formatSubVerification(state?: SubscriptionVerificationState): string {
  switch (state) {
    case 'VERIFIED':
      return 'Verified';
    case 'CHECKING':
      return 'Checking';
    case 'FAILED':
      return 'Failed';
    case 'UNVERIFIED':
    default:
      return 'Unverified';
  }
}

function EmployeeDesk({
  employee,
  variant,
  stageTag,
  accountEmail,
  accountDebugPort,
  accountPlanLabel,
  accountPlanVerified = false,
  compact = false
}: EmployeeDeskProps) {
  const isTranslator = variant === 'translator';
  const isChatGpt = variant === 'chatgpt';
  const isReviewer = variant === 'reviewer' || variant === 'chatgpt';

  const status = employee?.status || 'IDLE';
  const tier: ModelTier = employee?.modelTier || 'UNKNOWN';
  const verSource: VerificationSource = employee?.verificationSource || 'UNVERIFIED';
  const isExplicitFallback = Boolean(employee?.isExplicitFallback);
  const browserStatus: BrowserConnectionState =
    employee?.browserStatus ||
    (employee?.connectionStatus === 'connected' ? 'CONNECTED' : 'DISCONNECTED');
  const authStatus: AccountAuthState =
    employee?.authStatus ||
    (browserStatus === 'CONNECTED' ? 'SIGNED_IN' : 'UNKNOWN');
  const modelAvailability: ModelAvailabilityState =
    employee?.modelAvailability ||
    (employee?.actualModel ? 'AVAILABLE' : status === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'UNKNOWN');
  const subVerification: SubscriptionVerificationState =
    employee?.subscriptionVerification || (accountPlanVerified ? 'VERIFIED' : 'UNVERIFIED');
  const derivedStatus: DerivedEmployeeStatus =
    employee?.derivedStatus ||
    (status === 'WORKING' || status === 'REVIEWING'
      ? 'BUSY'
      : status === 'CONNECTING'
      ? 'INITIALIZING'
      : status === 'ERROR'
      ? 'ERROR'
      : status === 'UNAVAILABLE'
      ? browserStatus === 'CONNECTED'
        ? authStatus === 'SIGNED_OUT' || authStatus === 'SESSION_EXPIRED'
          ? 'WAITING_FOR_SIGN_IN'
          : 'WAITING_FOR_MODEL'
        : 'OFFLINE'
      : browserStatus === 'CONNECTED'
      ? 'READY'
      : 'OFFLINE');

  const isVerifiedPro =
    variant === 'reviewer' &&
    !isExplicitFallback &&
    tier === 'PRO' &&
    browserStatus === 'CONNECTED' &&
    authStatus === 'SIGNED_IN' &&
    modelAvailability === 'AVAILABLE' &&
    (verSource === 'LIVE' || verSource === 'CACHE');

  const isWorking =
    derivedStatus === 'BUSY' ||
    derivedStatus === 'INITIALIZING' ||
    status === 'WORKING' ||
    status === 'REVIEWING' ||
    status === 'CONNECTING';
  const isWaitingAttention =
    derivedStatus === 'WAITING_FOR_SIGN_IN' || derivedStatus === 'WAITING_FOR_MODEL';
  const isOfflineOrError = derivedStatus === 'OFFLINE' || derivedStatus === 'ERROR';
  const isUnavailableOrError = isOfflineOrError || isWaitingAttention;
  const isCompleted = status === 'COMPLETED' && !isUnavailableOrError;
  const isSleeping = !isWorking && !isUnavailableOrError;

  const accentHex = derivedStatus === 'OFFLINE' ? '#64748b' : isOfflineOrError
    ? '#ef4444'
    : isWaitingAttention
    ? '#f59e0b'
    : isChatGpt
    ? '#14b8a6'
    : isTranslator
    ? isWorking
      ? '#3b82f6'
      : '#10b981'
    : isVerifiedPro
    ? '#a855f7'
    : '#f59e0b';

  const cardRing = derivedStatus === 'OFFLINE' ? 'border-slate-700/50' : isOfflineOrError
    ? 'border-red-500/40'
    : isWaitingAttention
    ? 'border-amber-500/40'
    : isWorking
    ? isChatGpt
      ? 'border-teal-400/60 shadow-[0_0_24px_rgba(20,184,166,0.12)]'
      : isTranslator
      ? 'border-blue-400/60 shadow-[0_0_24px_rgba(59,130,246,0.12)]'
      : 'border-purple-400/60 shadow-[0_0_24px_rgba(168,85,247,0.12)]'
    : 'border-[#232836]';

  const hoodieFill = isChatGpt
    ? '#134e4a'
    : isTranslator
    ? '#1e3a5f'
    : isVerifiedPro
    ? '#3b1f5e'
    : '#3d2c14';

  const displayName =
    employee?.name ||
    (isChatGpt ? KHMER_CHATGPT_ROSTER[0] : isTranslator ? KHMER_TRANSLATOR_ROSTER[0] : KHMER_PRO_REVIEWER_NAME);
  const displayRole =
    employee?.role ||
    (isChatGpt ? 'Final Khmer QA · Pass 2' : isTranslator ? 'Draft Translation' : 'Senior QA · Pass 1');
  const displayModel =
    employee?.actualModelName && employee.actualModelName !== 'UNKNOWN'
      ? employee.actualModelName
      : employee?.actualModel ||
        (isChatGpt
          ? employee?.modelDetectionStatus === 'WEB_SESSION_DEFAULT'
            ? 'Web Session Default'
            : 'Unverified'
          : modelAvailability === 'UNAVAILABLE'
          ? 'Unavailable'
          : 'Not verified');

  const formattedPlan = isChatGpt
    ? accountPlanLabel && !/^unknown$/i.test(accountPlanLabel)
      ? accountPlanLabel
      : 'Unknown'
    : formatDynamicPlanDisplay(accountPlanLabel, employee?.subscriptionType);
  const hasValidPort = typeof accountDebugPort === 'number' && Number.isFinite(accountDebugPort) && accountDebugPort > 0;

  const statusPill =
    derivedStatus === 'ERROR'
      ? {
          label: 'ERROR',
          cls: 'bg-red-500/15 text-red-300 border-red-500/35'
        }
      : derivedStatus === 'OFFLINE'
      ? {
          label: 'OFFLINE',
          cls: 'bg-slate-500/10 text-slate-300 border-slate-500/30'
        }
      : derivedStatus === 'WAITING_FOR_SIGN_IN'
      ? {
          label: 'SIGN IN',
          cls: 'bg-amber-500/15 text-amber-300 border-amber-500/35'
        }
      : derivedStatus === 'WAITING_FOR_MODEL'
      ? {
          label: 'WAITING MODEL',
          cls: 'bg-amber-500/15 text-amber-300 border-amber-500/35'
        }
      : derivedStatus === 'INITIALIZING'
      ? {
          label: 'INITIALIZING',
          cls: 'bg-blue-500/15 text-blue-200 border-blue-400/45'
        }
      : isWorking
      ? {
          label: isReviewer ? 'REVIEWING' : 'WORKING',
          cls: isChatGpt
            ? 'bg-teal-500/15 text-teal-200 border-teal-400/45'
            : isTranslator
            ? 'bg-blue-500/15 text-blue-200 border-blue-400/45'
            : 'bg-purple-500/15 text-purple-200 border-purple-400/45'
        }
      : isCompleted
      ? {
          label: 'DONE · Zzz',
          cls: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
        }
      : {
          label: 'READY',
          cls: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
        };

  const browserBadge = formatBrowserState(browserStatus);
  const authBadge = formatAuthState(authStatus);
  const modelBadge = formatModelAvailability(modelAvailability);
  const empBadge = formatDerivedEmployeeLabel(derivedStatus);
  const subVerLabel = formatSubVerification(subVerification);

  const statusLineText = isWorking
    ? employee?.currentTask ||
      employee?.statusReason ||
      (derivedStatus === 'INITIALIZING'
        ? 'Initializing browser & verifying account...'
        : isReviewer
        ? 'Reviewing Khmer lines...'
        : 'Translating dialogue...')
    : isUnavailableOrError
    ? employee?.statusReason ||
      employee?.unavailableReason ||
      employee?.currentTask ||
      empBadge.label
    : isCompleted
    ? 'Finished — ready for next job'
    : 'Ready — sleeping until next task';

  return (
    <div
      className={`relative rounded-xl bg-[#11141b] border ${cardRing} p-3.5 flex flex-col justify-between overflow-hidden transition-all`}
    >
      {/* Subtle top glow only when awake & working */}
      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute -top-16 left-1/2 -translate-x-1/2 w-56 h-32 rounded-full blur-3xl"
        style={{ backgroundColor: isWorking ? accentHex : 'transparent' }}
        animate={isWorking ? { opacity: [0.14, 0.3, 0.14] } : { opacity: 0.04 }}
        transition={{ duration: 2.2, repeat: Infinity, ease: 'easeInOut' }}
      />

      {/* Header: Stage Tag, Name, Account, Working/Sleeping Pill */}
      <div className="relative z-10 flex items-start justify-between gap-2 mb-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 mb-0.5">
            <span className="text-[9px] font-bold tracking-wider uppercase px-1.5 py-0.5 rounded bg-white/[0.05] text-zinc-400 border border-white/[0.08]">
              {stageTag}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {isTranslator ? (
              <Cpu className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
            ) : isChatGpt ? (
              <Sparkles className="w-3.5 h-3.5 text-teal-400 flex-shrink-0" />
            ) : (
              <ShieldCheck
                className={`w-3.5 h-3.5 flex-shrink-0 ${
                  isVerifiedPro ? 'text-purple-400' : 'text-amber-400'
                }`}
              />
            )}
            <h3 className="text-sm font-semibold text-zinc-100 truncate">{displayName}</h3>
          </div>
          <p className="text-[11px] text-zinc-500 truncate">{displayRole}</p>
          {(accountEmail || hasValidPort) && (
            <div className="flex items-center gap-1.5 mt-0.5 text-[10px] font-mono text-zinc-500">
              {accountEmail && (
                <span className="truncate max-w-[165px]" title={accountEmail}>
                  {accountEmail}
                </span>
              )}
              {hasValidPort && <span className="text-zinc-600">:{accountDebugPort}</span>}
            </div>
          )}
        </div>

        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-semibold flex-shrink-0 ${statusPill.cls}`}
        >
          {isWorking ? (
            <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />
          ) : isSleeping ? (
            <Moon className="w-2.5 h-2.5" />
          ) : (
            <span className="w-1.5 h-1.5 rounded-full bg-red-400" />
          )}
          {statusPill.label}
        </span>
      </div>

      {/* Animated SVG Workstation: Working vs Sleeping Character */}
      <div className="relative z-10 rounded-lg bg-[#0b0d12] border border-[#1e222d] px-2.5 pt-2.5 pb-1.5 mb-2.5 overflow-hidden">
        {/* Compact Status Line */}
        <div className="mb-1.5 flex items-center justify-between gap-2 rounded bg-[#141821] border border-[#222736] px-2 py-1 text-[10px]">
          <span className="truncate text-zinc-300 flex items-center gap-1.5">
            {isWorking && <Sparkles className="w-3 h-3 text-blue-400 flex-shrink-0 animate-pulse" />}
            {isCompleted && <CheckCircle2 className="w-3 h-3 text-emerald-400 flex-shrink-0" />}
            {isUnavailableOrError && (
              <ShieldAlert className={`w-3 h-3 flex-shrink-0 ${isWaitingAttention ? 'text-amber-400' : 'text-red-400'}`} />
            )}
            {isSleeping && !isCompleted && <Moon className="w-3 h-3 text-zinc-500 flex-shrink-0" />}
            {statusLineText}
          </span>
          <span className="font-mono text-zinc-400 flex-shrink-0">{employee?.progress ?? 0}%</span>
        </div>

        <svg
          viewBox="0 0 360 185"
          className={`w-full ${derivedStatus === 'OFFLINE' ? 'hidden' : compact ? 'h-[105px]' : 'h-[135px]'} select-none`}
          role="img"
          aria-label={`${displayName} ${isWorking ? 'working' : 'sleeping'} at desk`}
        >
          {/* Studio Room Wall & Floor */}
          <rect x="8" y="8" width="344" height="118" rx="8" fill="#10131a" stroke="#1c202c" strokeWidth="1" />
          {/* Room Wall Trim / Baseboard */}
          <line x1="8" y1="114" x2="352" y2="114" stroke="#1b202e" strokeWidth="1" />

          {/* Studio Room Window (right wall: starry night when sleeping, bright studio light when working) */}
          <g>
            <rect
              x="252"
              y="18"
              width="78"
              height="48"
              rx="4"
              fill={isWorking ? '#172033' : '#090c14'}
              stroke="#262d3f"
              strokeWidth="1.5"
            />
            <line x1="291" y1="18" x2="291" y2="66" stroke="#262d3f" strokeWidth="1.2" />
            <line x1="252" y1="42" x2="330" y2="42" stroke="#262d3f" strokeWidth="1.2" />
            {isSleeping ? (
              <g>
                <circle cx="266" cy="30" r="1.2" fill="#94a3b8" opacity="0.8" />
                <circle cx="279" cy="25" r="1" fill="#cbd5e1" opacity="0.6" />
                <circle cx="310" cy="29" r="4" fill="#e2e8f0" opacity="0.75" />
                <circle cx="312" cy="28" r="3.4" fill="#090c14" />
                <circle cx="302" cy="52" r="1" fill="#94a3b8" opacity="0.55" />
              </g>
            ) : (
              <g>
                <rect x="255" y="21" width="34" height="19" fill={accentHex} opacity="0.1" />
                <rect x="293" y="21" width="34" height="19" fill={accentHex} opacity="0.14" />
                <circle cx="312" cy="30" r="4.5" fill={accentHex} opacity="0.45" />
              </g>
            )}
          </g>

          {/* Small Wall Shelf / Poster (left wall) */}
          <g opacity="0.85">
            <rect x="64" y="22" width="46" height="28" rx="3" fill="#141824" stroke="#252b3b" strokeWidth="1" />
            <rect x="70" y="28" width="22" height="3" rx="1" fill={accentHex} opacity="0.55" />
            <rect x="70" y="34" width="32" height="2.5" rx="1" fill="#334155" />
            <rect x="70" y="40" width="26" height="2.5" rx="1" fill="#273043" />
          </g>

          {/* Potted Plant on Desk Far Right */}
          <g>
            <polygon points="316,111 330,111 328,123 318,123" fill="#3f3f46" stroke="#52525b" strokeWidth="1" />
            <path d="M323 111 C318 103, 315 99, 319 96 C322 99, 323 105, 323 111 Z" fill="#10b981" opacity={isWorking ? '0.85' : '0.45'} />
            <path d="M323 111 C328 102, 333 100, 331 95 C327 98, 324 104, 323 111 Z" fill="#059669" opacity={isWorking ? '0.85' : '0.45'} />
          </g>

          {/* Ambient lamp beam (bright when working, dim when sleeping) */}
          <motion.polygon
            points="44,44 10,124 96,124"
            fill={accentHex}
            animate={isWorking ? { opacity: [0.08, 0.16, 0.08] } : { opacity: 0.025 }}
            transition={{ duration: 2.2, repeat: Infinity }}
          />

          {/* Desk Lamp */}
          <g>
            <rect x="28" y="118" width="24" height="5" rx="2" fill="#2a2f3d" />
            <path d="M40 118 L32 80 L48 48" fill="none" stroke="#3f4659" strokeWidth="3.5" strokeLinecap="round" />
            <polygon points="40,42 56,50 48,58 36,52" fill="#4f5870" />
            <circle cx="48" cy="54" r="3.5" fill={isWorking ? accentHex : '#3f4659'} />
          </g>

          {/* Chair */}
          <rect x="142" y="52" width="76" height="72" rx="14" fill="#1b1f2a" stroke="#2a3040" strokeWidth="2" />

          {/* Floating Zzz Bubbles ONLY when Sleeping (relative CSS translate so they stay right above the head!) */}
          {isSleeping && (
            <g fontFamily="sans-serif" fontWeight="800" fill="#a5b4fc">
              <motion.g
                initial={{ x: 0, y: 0, opacity: 0, scale: 0.7 }}
                animate={{ x: [0, 12], y: [0, -24], opacity: [0, 0.95, 0], scale: [0.75, 1.15, 0.9] }}
                transition={{ duration: 2.4, repeat: Infinity, ease: 'easeOut' }}
              >
                <text x="202" y="48" fontSize="12">z</text>
              </motion.g>
              <motion.g
                initial={{ x: 0, y: 0, opacity: 0, scale: 0.7 }}
                animate={{ x: [0, 16], y: [0, -28], opacity: [0, 1, 0], scale: [0.8, 1.25, 0.95] }}
                transition={{ duration: 2.4, delay: 0.8, repeat: Infinity, ease: 'easeOut' }}
              >
                <text x="210" y="42" fontSize="15">Z</text>
              </motion.g>
              <motion.g
                initial={{ x: 0, y: 0, opacity: 0, scale: 0.7 }}
                animate={{ x: [0, 18], y: [0, -26], opacity: [0, 0.85, 0], scale: [0.7, 1.1, 0.85] }}
                transition={{ duration: 2.4, delay: 1.6, repeat: Infinity, ease: 'easeOut' }}
              >
                <text x="218" y="36" fontSize="11">z</text>
              </motion.g>
            </g>
          )}

          {/* Employee Character (positioned so entire face & sleeping eyes stay clearly above monitor!) */}
          <motion.g
            animate={
              isUnavailableOrError
                ? { y: 4, opacity: 0.5 }
                : isWorking
                ? { y: [0, -2.5, 0] }
                : { y: [0, 3, 0] }
            }
            transition={{
              duration: isWorking ? 0.6 : 2.8,
              repeat: Infinity,
              ease: 'easeInOut'
            }}
          >
            {/* Torso / hoodie */}
            <path
              d="M148 124 C148 84, 212 84, 212 124 Z"
              fill={hoodieFill}
              stroke={accentHex}
              strokeWidth="1.4"
              strokeOpacity={isWorking ? '0.8' : '0.4'}
            />
            {/* Neck */}
            <rect x="174" y="70" width="12" height="14" rx="4" fill="#e6b89c" />

            {/* Head: upright & active when working, nodding gently when sleeping */}
            <motion.g
              animate={
                isWorking
                  ? { rotate: [-2, 2, -2] }
                  : isSleeping
                  ? { rotate: [-8, 10, -8] }
                  : { rotate: 0 }
              }
              transition={{
                duration: isWorking ? 1.1 : 2.8,
                repeat: Infinity,
                ease: 'easeInOut'
              }}
              style={{ transformOrigin: '180px 66px' }}
            >
              <circle cx="180" cy="53" r="19" fill="#f0c4a8" />
              {/* Hair */}
              <path
                d="M161 51 C161 31, 199 31, 199 51 C196 41, 166 41, 161 51 Z"
                fill={isChatGpt ? '#111827' : isTranslator ? '#181b24' : '#231f2e'}
              />
              {/* Headphones */}
              <path d="M160 53 C160 29, 200 29, 200 53" fill="none" stroke="#363d4f" strokeWidth="3.5" />
              <rect x="156" y="48" width="6" height="12" rx="3" fill={accentHex} />
              <rect x="198" y="48" width="6" height="12" rx="3" fill={accentHex} />

              {/* Eyes: awake dots vs closed sleeping eyelids */}
              {isSleeping ? (
                <g stroke="#1f2430" strokeWidth="1.9" fill="none" strokeLinecap="round">
                  <path d="M169 54 Q173 58 177 54" />
                  <path d="M183 54 Q187 58 191 54" />
                </g>
              ) : (
                <g fill="#181b24">
                  <circle cx="173" cy="54" r="2.2" />
                  <circle cx="187" cy="54" r="2.2" />
                </g>
              )}

              {/* Glasses for Reviewer & ChatGPT QA */}
              {isReviewer && (
                <g stroke="#cbd5e1" strokeWidth="1.15" fill="none" opacity={isSleeping ? 0.65 : 0.95}>
                  <rect x="167" y="50" width="11" height="8" rx="2" />
                  <rect x="182" y="50" width="11" height="8" rx="2" />
                  <line x1="178" y1="54" x2="182" y2="54" />
                </g>
              )}

              {/* Mouth: focused smile vs animated breathing sleep 'o' */}
              {isSleeping ? (
                <motion.circle
                  cx="180"
                  cy="63"
                  r="2.1"
                  fill="#7c4a34"
                  opacity="0.75"
                  animate={{ r: [1.7, 2.7, 1.7] }}
                  transition={{ duration: 2.8, repeat: Infinity, ease: 'easeInOut' }}
                />
              ) : (
                <path
                  d={isUnavailableOrError ? 'M175 64 Q180 61 185 64' : 'M175 62 Q180 66 185 62'}
                  fill="none"
                  stroke="#7c4a34"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              )}
            </motion.g>

            {/* Hands: typing fast when working, resting flat on desk when sleeping */}
            <motion.circle
              cx="162"
              cy="122"
              r="5.2"
              fill="#f0c4a8"
              animate={isWorking ? { y: [0, -4.5, 0, -2.5, 0] } : { y: 1 }}
              transition={{ duration: 0.42, repeat: isWorking ? Infinity : 0 }}
            />
            <motion.circle
              cx="198"
              cy="122"
              r="5.2"
              fill="#f0c4a8"
              animate={isWorking ? { y: [-2.5, 0, -4.5, 0, -2.5] } : { y: 1 }}
              transition={{ duration: 0.42, repeat: isWorking ? Infinity : 0 }}
            />
          </motion.g>

          {/* Studio Monitor */}
          <g>
            <rect x="172" y="114" width="16" height="10" fill="#2a2f3d" />
            <rect x="160" y="121" width="40" height="4" rx="2" fill="#3b4254" />
            <rect x="128" y="72" width="104" height="46" rx="5" fill="#181c26" stroke="#343b4d" strokeWidth="2" />
            <rect x="133" y="77" width="94" height="36" rx="3" fill="#0b0e14" />

            {isUnavailableOrError ? (
              <g>
                <motion.rect
                  x="133"
                  y="77"
                  width="94"
                  height="36"
                  rx="3"
                  fill="#ef4444"
                  animate={{ opacity: [0.06, 0.2, 0.06] }}
                  transition={{ duration: 1.4, repeat: Infinity }}
                />
                <text
                  x="180"
                  y="98"
                  textAnchor="middle"
                  fill={isWaitingAttention ? '#fcd34d' : '#fca5a5'}
                  fontSize="8.5"
                  fontFamily="monospace"
                >
                  {derivedStatus === 'WAITING_FOR_SIGN_IN'
                    ? 'SIGN IN'
                    : derivedStatus === 'WAITING_FOR_MODEL'
                    ? 'NO MODEL'
                    : derivedStatus}
                </text>
              </g>
            ) : isWorking ? (
              <g>
                {[0, 1, 2, 3].map((row) => (
                  <motion.rect
                    key={row}
                    x="140"
                    y={83 + row * 7}
                    width={24 + row * 8}
                    height="3.5"
                    rx="1.5"
                    fill={row % 2 === 0 ? accentHex : '#94a3b8'}
                    animate={{ width: [24 + row * 8, 74 - row * 6, 36 + row * 5] }}
                    transition={{
                      duration: 0.85 + row * 0.18,
                      repeat: Infinity,
                      repeatType: 'reverse',
                      ease: 'easeInOut'
                    }}
                  />
                ))}
                {isReviewer && (
                  <motion.line
                    x1="135"
                    x2="225"
                    y1={80}
                    y2={80}
                    stroke={accentHex}
                    strokeWidth="1.5"
                    animate={{ y1: [80, 110, 80], y2: [80, 110, 80] }}
                    transition={{ duration: 1.5, repeat: Infinity, ease: 'linear' }}
                  />
                )}
              </g>
            ) : (
              <g>
                <motion.circle
                  cx="161"
                  cy="95"
                  r="3"
                  fill="#64748b"
                  animate={{ opacity: [0.25, 0.75, 0.25] }}
                  transition={{ duration: 2.8, repeat: Infinity }}
                />
                <text x="185" y="98" textAnchor="middle" fill="#64748b" fontSize="8.5" fontFamily="monospace">
                  Zzz · IDLE
                </text>
              </g>
            )}
          </g>

          {/* Coffee Mug */}
          <g>
            <rect x="278" y="108" width="16" height="15" rx="3" fill="#2b3140" stroke="#475569" strokeWidth="1.2" />
            <path d="M294 111 C300 111, 300 119, 294 119" fill="none" stroke="#475569" strokeWidth="1.6" />
            {isWorking && (
              <>
                <motion.path
                  d="M283 104 Q285 99 283 94"
                  fill="none"
                  stroke="#94a3b8"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                  animate={{ opacity: [0.15, 0.6, 0.15], y: [0, -3, 0] }}
                  transition={{ duration: 2.0, repeat: Infinity }}
                />
                <motion.path
                  d="M289 104 Q291 99 289 94"
                  fill="none"
                  stroke="#94a3b8"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                  animate={{ opacity: [0.45, 0.1, 0.45], y: [-1, -4, -1] }}
                  transition={{ duration: 2.0, repeat: Infinity }}
                />
              </>
            )}
          </g>

          {/* Script Stack */}
          <g>
            <rect x="76" y="117" width="34" height="5" rx="1" fill="#334155" />
            <rect x="78" y="112" width="32" height="5" rx="1" fill="#475569" />
            <rect x="80" y="107" width="30" height="5" rx="1" fill={accentHex} opacity={isWorking ? '0.8' : '0.35'} />
          </g>

          {/* Desk Surface & Nameplate */}
          <rect x="12" y="123" width="336" height="12" rx="4" fill="#252a36" stroke="#383f52" strokeWidth="1.5" />
          <rect x="26" y="135" width="12" height="42" rx="2" fill="#1b1f29" />
          <rect x="322" y="135" width="12" height="42" rx="2" fill="#1b1f29" />
          <rect x="38" y="135" width="284" height="22" fill="#151821" />
          <rect x="116" y="139" width="128" height="15" rx="4" fill="#0f1118" stroke={accentHex} strokeOpacity="0.45" />
          <text
            x="180"
            y="149.5"
            textAnchor="middle"
            fill="#e4e4e7"
            fontSize="8.5"
            fontFamily="monospace"
            fontWeight="600"
          >
            {displayModel.slice(0, 22)}
          </text>
        </svg>
      </div>

      {/* Clean Footer: Model + Plan + Separated Status Dimensions + Metrics */}
      <div className="relative z-10 space-y-2">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="font-mono text-zinc-200 bg-[#181c26] px-2 py-0.5 rounded border border-[#262b38] truncate">
            {displayModel}
          </span>
          <span className="text-zinc-400 truncate">
            {formattedPlan} · {subVerLabel}
          </span>
        </div>

        {/* Independent Status Dimensions (Browser / Account / Model / Employee) */}
        <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[10px] bg-[#131720] rounded-md px-2 py-1.5 border border-[#1f2433]">
          <div className="flex items-center justify-between gap-1">
            <span className="text-zinc-500">Browser</span>
            <span className={`font-medium ${browserBadge.cls}`}>{browserBadge.label}</span>
          </div>
          <div className="flex items-center justify-between gap-1">
            <span className="text-zinc-500">Account</span>
            <span className={`font-medium ${authBadge.cls}`}>{authBadge.label}</span>
          </div>
          <div className="flex items-center justify-between gap-1">
            <span className="text-zinc-500">Model</span>
            <span className={`font-medium ${modelBadge.cls}`}>{modelBadge.label}</span>
          </div>
          <div className="flex items-center justify-between gap-1">
            <span className="text-zinc-500">Employee</span>
            <span className={`font-medium truncate ${empBadge.cls}`}>{empBadge.label}</span>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1.5 text-[10px] bg-[#161922] rounded-md p-2 border border-[#222634]">
          {isTranslator ? (
            <>
              <div>
                <span className="text-zinc-500 block">Status</span>
                <span className={empBadge.cls}>{empBadge.label}</span>
              </div>
              <div>
                <span className="text-zinc-500 block">Translated</span>
                <span className="font-mono text-zinc-100">{employee?.completedCount ?? 0}</span>
              </div>
              <div>
                <span className="text-zinc-500 block">Failed</span>
                <span className={`font-mono ${(employee?.failedCount || 0) > 0 ? 'text-red-400' : 'text-zinc-400'}`}>
                  {employee?.failedCount ?? 0}
                </span>
              </div>
            </>
          ) : isChatGpt ? (
            <>
              <div>
                <span className="text-zinc-500 block">Status</span>
                <span className={empBadge.cls}>{empBadge.label}</span>
              </div>
              <div>
                <span className="text-zinc-500 block">Scope</span>
                <span className="text-zinc-200">Final QA</span>
              </div>
              <div>
                <span className="text-zinc-500 block">Failover</span>
                <span className="text-zinc-300">Gemini</span>
              </div>
            </>
          ) : (
            <>
              <div>
                <span className="text-zinc-500 block">Approved</span>
                <span className="font-mono text-emerald-400">{employee?.approvedLines ?? 0}</span>
              </div>
              <div>
                <span className="text-zinc-500 block">Corrected</span>
                <span className="font-mono text-amber-300">{employee?.correctedLines ?? 0}</span>
              </div>
              <div>
                <span className="text-zinc-500 block">Timing QA</span>
                <span className="font-mono text-purple-300">{employee?.timestampIssuesFound ?? 0}</span>
              </div>
            </>
          )}
        </div>

        {employee?.lastError && (
          <div className="rounded bg-red-500/10 border border-red-500/30 px-2 py-1.5 text-[10px] text-red-300 flex items-start gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
            <ReviewError message={employee.lastError}/>
          </div>
        )}
      </div>
    </div>
  );
}

interface WorkforceOfficeSceneProps {
  translator?: EmployeeCardData;
  translatorWorkers?: TranslatorPoolMemberData[];
  chatgptReviewer?: EmployeeCardData;
  chatgptReviewers?: Array<{
    accountId: string;
    emailMasked: string;
    debugPort: number;
    status: string;
    ready: boolean;
    plan?: string;
    planLabel?: string;
    planVerified?: boolean;
    selectedModel?: string | null;
    selectedModelLabel?: string | null;
    modelVerified?: boolean;
    modelDetectionStatus?: string;
    sessionHealth?: string;
    browserStatus?: BrowserConnectionState;
    authStatus?: AccountAuthState;
    subscriptionType?: 'FREE' | 'PRO' | 'PLUS' | 'ULTRA' | 'WORKSPACE' | 'UNKNOWN';
    subscriptionVerification?: SubscriptionVerificationState;
    modelAvailability?: ModelAvailabilityState;
    derivedStatus?: DerivedEmployeeStatus;
    statusReason?: string | null;
  }>;
  reviewer?: EmployeeCardData;
  reviewerEmail?: string | null;
  reviewerDebugPort?: number | null;
  reviewerPlanLabel?: string | null;
  reviewerPlanVerified?: boolean;
  reviewerModelAccessStatus?: AccessStatusValue | null;
  activeBatchCount?: number;
  approvedBatchCount?: number;
}

interface StudioRoomProps {
  roomNumber: string;
  roomName: string;
  subtitle: string;
  accent: 'emerald' | 'purple' | 'teal';
  activeCount: number;
  readyCount?: number;
  waitingCount?: number;
  totalCount: number;
  children: React.ReactNode;
}

function StudioRoom({
  roomNumber,
  roomName,
  subtitle,
  accent,
  activeCount,
  readyCount,
  waitingCount = 0,
  totalCount,
  children
}: StudioRoomProps) {
  const isRoomActive = activeCount > 0;
  const effectiveReady = readyCount !== undefined ? readyCount : Math.max(0, totalCount - waitingCount);
  const statusSummary = isRoomActive
    ? `${activeCount}/${totalCount} active`
    : effectiveReady > 0
    ? `${effectiveReady} ready`
    : waitingCount > 0
    ? `${waitingCount} waiting`
    : `${totalCount} offline`;
  const styles =
    accent === 'emerald'
      ? {
          border: isRoomActive ? 'border-emerald-400/50' : 'border-[#232938]',
          headerBg: 'bg-emerald-500/[0.06]',
          roomPill: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
          dot: isRoomActive ? 'bg-emerald-400 animate-pulse' : 'bg-zinc-600'
        }
      : accent === 'purple'
      ? {
          border: isRoomActive ? 'border-purple-400/50' : 'border-[#232938]',
          headerBg: 'bg-purple-500/[0.06]',
          roomPill: 'bg-purple-500/15 text-purple-300 border-purple-500/35',
          dot: isRoomActive ? 'bg-purple-400 animate-pulse' : 'bg-zinc-600'
        }
      : {
          border: isRoomActive ? 'border-teal-400/50' : 'border-[#232938]',
          headerBg: 'bg-teal-500/[0.06]',
          roomPill: 'bg-teal-500/15 text-teal-300 border-teal-500/35',
          dot: isRoomActive ? 'bg-teal-400 animate-pulse' : 'bg-zinc-600'
        };

  return (
    <div
      className={`relative rounded-2xl bg-[#0d1016] border-2 ${styles.border} flex flex-col overflow-hidden transition-colors`}
    >
      {/* Room Architectural Door Header */}
      <div className={`px-3.5 py-2.5 border-b border-[#1f2432] ${styles.headerBg} flex items-center justify-between gap-2`}>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className={`text-[9px] font-bold tracking-wider uppercase px-1.5 py-0.5 rounded border ${styles.roomPill}`}>
              {roomNumber}
            </span>
            <h4 className="text-xs font-semibold text-zinc-100 truncate">{roomName}</h4>
          </div>
          <p className="text-[10px] text-zinc-500 mt-0.5 truncate">{subtitle}</p>
        </div>

        <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#131722] border border-[#242a3a] text-[10px] font-medium flex-shrink-0">
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              isRoomActive ? styles.dot : effectiveReady > 0 ? 'bg-emerald-400/70' : waitingCount > 0 ? 'bg-amber-400' : 'bg-zinc-600'
            }`}
          />
          <span className={isRoomActive ? 'text-zinc-100' : waitingCount > 0 && effectiveReady === 0 ? 'text-amber-300' : 'text-zinc-400'}>
            {statusSummary}
          </span>
        </div>
      </div>

      {/* Subtle Floorplan Grid Interior */}
      <div
        className="p-3 space-y-3 flex-1"
        style={{
          backgroundImage:
            'radial-gradient(rgba(148, 163, 184, 0.07) 1px, transparent 1px)',
          backgroundSize: '18px 18px'
        }}
      >
        {children}
      </div>
    </div>
  );
}

function RoomCorridorConnector({ active, color }: { active: boolean; color: string }) {
  return (
    <div className="hidden xl:flex flex-col items-center justify-center w-8 self-stretch relative select-none">
      <div className="w-full h-[2px] bg-[#232938] relative overflow-hidden rounded-full">
        {active && (
          <motion.div
            className="absolute top-0 bottom-0 w-4 rounded-full"
            style={{ backgroundColor: color }}
            animate={{ x: [-16, 32] }}
            transition={{ duration: 0.9, repeat: Infinity, ease: 'linear' }}
          />
        )}
      </div>
      <ArrowRight className={`w-3.5 h-3.5 mt-1 ${active ? 'text-zinc-200' : 'text-zinc-600'}`} />
    </div>
  );
}

export function WorkforceOfficeScene({
  translator,
  translatorWorkers,
  chatgptReviewer,
  chatgptReviewers,
  reviewer,
  reviewerEmail,
  reviewerDebugPort,
  reviewerPlanLabel,
  reviewerPlanVerified = false,
  activeBatchCount = 0,
  approvedBatchCount = 0
}: WorkforceOfficeSceneProps) {
  const pool = Array.isArray(translatorWorkers) && translatorWorkers.length > 0 ? translatorWorkers : null;
  const hasMultipleTranslators = Boolean(pool && pool.length > 1);
  const gptList = Array.isArray(chatgptReviewers) && chatgptReviewers.length > 0 ? chatgptReviewers : [];

  const anyTranslatorWorking =
    translator?.status === 'WORKING' ||
    Boolean(pool?.some((w) => w.status === 'WORKING'));

  const anyTranslatorCompleted =
    !anyTranslatorWorking &&
    (translator?.status === 'COMPLETED' ||
      Boolean(pool?.some((w) => w.status === 'COMPLETED')));

  const hasMultipleChatGpt = gptList.length > 1;
  const anyChatGptReady = gptList.some((c) => c.ready);
  const isChatGptActiveNow =
    chatgptReviewer?.status === 'REVIEWING' ||
    gptList.some((c) => c.status === 'REVIEWING');

  const isGeminiReviewerActiveNow = reviewer?.status === 'REVIEWING' || reviewer?.status === 'WORKING';
  const hasApproved = approvedBatchCount > 0;

  // Stage 2 (Gemini Pro QA) and Stage 3 (ChatGPT Final QA) are tracked independently
  // and can run concurrently when pipelining batches.
  const effectiveGeminiReviewer: EmployeeCardData | undefined = reviewer
    ? {
        ...reviewer,
        name: resolveKhmerAgentName(reviewer.name, [KHMER_PRO_REVIEWER_NAME], 0, /^Gemini Pro Reviewer/i)
      }
    : reviewer;

  const buildChatGptEmployee = (
    acc: {
      accountId: string;
      agentName?: string;
      emailMasked: string;
      debugPort: number;
      status: string;
      ready: boolean;
      plan?: string;
      planLabel?: string;
      planVerified?: boolean;
      selectedModel?: string | null;
      selectedModelLabel?: string | null;
      modelVerified?: boolean;
      modelDetectionStatus?: string;
      sessionHealth?: string;
      browserStatus?: BrowserConnectionState;
      authStatus?: AccountAuthState;
      subscriptionType?: 'FREE' | 'PRO' | 'PLUS' | 'ULTRA' | 'WORKSPACE' | 'UNKNOWN';
      subscriptionVerification?: SubscriptionVerificationState;
      modelAvailability?: ModelAvailabilityState;
      derivedStatus?: DerivedEmployeeStatus;
      statusReason?: string | null;
    } | null,
    idx: number
  ): EmployeeCardData => {
    const isThisActive =
      Boolean(acc && acc.status === 'REVIEWING') ||
      (chatgptReviewer?.status === 'REVIEWING' && !gptList.some((c) => c.status === 'REVIEWING') && idx === 0);
    const observedModelLabel =
      acc?.selectedModel ||
      (acc?.modelDetectionStatus === 'WEB_SESSION_DEFAULT'
        ? 'Web Session Default'
        : acc?.selectedModelLabel && acc.selectedModelLabel !== 'UNKNOWN'
        ? acc.selectedModelLabel
        : 'Unverified');
    return {
      workerId: 'chatgpt_reviewer',
      name: resolveKhmerAgentName(acc?.agentName, KHMER_CHATGPT_ROSTER, idx, /^ChatGPT Final QA/i),
      role: `ChatGPT Final QA · ${acc?.sessionHealth ? acc.sessionHealth.replace(/_/g, ' ') : 'Chrome Web'}`,
      configuredModel: acc?.selectedModel || acc?.modelDetectionStatus || 'UNKNOWN',
      actualModel: acc?.selectedModel || null,
      actualModelName: observedModelLabel,
      modelTier: acc?.plan === 'PRO' || acc?.plan === 'PLUS' ? 'PRO' : 'UNKNOWN',
      verificationSource: acc?.modelVerified ? 'LIVE' : 'UNVERIFIED',
      verifiedAt: null,
      isExplicitFallback: false,
      connectionStatus: acc?.browserStatus === 'CONNECTED' ? 'connected' : 'disconnected',
      status: !acc || !acc.ready
        ? 'UNAVAILABLE'
        : isThisActive
        ? 'REVIEWING'
        : chatgptReviewer?.status === 'ERROR'
        ? 'ERROR'
        : chatgptReviewer?.status === 'COMPLETED'
        ? 'COMPLETED'
        : 'IDLE',
      currentTask: isThisActive
        ? chatgptReviewer?.currentTask || 'Polishing final Khmer lines...'
        : acc?.statusReason ||
          (acc?.ready
            ? chatgptReviewer?.status === 'COMPLETED'
              ? chatgptReviewer.currentTask
              : null
            : acc
            ? `Session ${acc.sessionHealth || 'login_required'} — open /accounts`
            : 'Add ChatGPT (QA) in /accounts'),
      currentJobId: chatgptReviewer?.currentJobId || null,
      currentBatchIndex: chatgptReviewer?.currentBatchIndex ?? null,
      totalBatches: chatgptReviewer?.totalBatches ?? 0,
      progress: isThisActive
        ? chatgptReviewer?.progress ?? 0
        : chatgptReviewer?.status === 'COMPLETED'
        ? 100
        : 0,
      completedCount: chatgptReviewer?.completedCount ?? 0,
      failedCount: chatgptReviewer?.failedCount ?? 0,
      approvedLines: chatgptReviewer?.approvedLines ?? 0,
      rejectedLines: 0,
      correctedLines: chatgptReviewer?.correctedLines ?? 0,
      timestampIssuesFound: 0,
      lastActivity: chatgptReviewer?.lastActivity ?? null,
      lastError: chatgptReviewer?.lastError ?? null,
      unavailableReason: acc ? acc.statusReason || null : 'Add ChatGPT (QA) in /accounts',
      sessionHealth: acc?.sessionHealth || chatgptReviewer?.sessionHealth,
      modelDetectionStatus: acc?.modelDetectionStatus || chatgptReviewer?.modelDetectionStatus,
      retryCount: chatgptReviewer?.retryCount ?? 0,
      browserStatus: acc?.browserStatus || 'DISCONNECTED',
      authStatus: acc?.authStatus || 'UNKNOWN',
      subscriptionType: acc?.subscriptionType || 'UNKNOWN',
      subscriptionVerification: acc?.subscriptionVerification || (acc?.planVerified ? 'VERIFIED' : 'UNVERIFIED'),
      modelAvailability: acc?.modelAvailability || 'UNKNOWN',
      derivedStatus: isThisActive ? 'BUSY' : acc?.derivedStatus || 'OFFLINE',
      statusReason: acc?.statusReason || (acc ? null : 'No ChatGPT Chrome account connected')
    };
  };

  return (
    <div className="space-y-3">
      {/* Clean, Easy-to-Read 3-Stage Pipeline Bar */}
      <div className="rounded-xl bg-[#11141b] border border-[#222736] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border font-medium ${
              anyTranslatorWorking
                ? 'bg-blue-500/15 text-blue-200 border-blue-400/45'
                : 'bg-[#171b24] text-emerald-300 border-emerald-500/30'
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${anyTranslatorWorking ? 'bg-blue-400 animate-pulse' : 'bg-emerald-400'}`} />
            1. Gemini Free ({pool?.length || 1})
          </span>

          <ArrowRight className={`w-3.5 h-3.5 ${anyTranslatorWorking ? 'text-blue-400' : 'text-zinc-600'}`} />

          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border font-medium ${
              isGeminiReviewerActiveNow
                ? 'bg-purple-500/20 text-purple-200 border-purple-400/50'
                : 'bg-[#171b24] text-purple-300 border-purple-500/30'
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${isGeminiReviewerActiveNow ? 'bg-purple-400 animate-pulse' : 'bg-purple-400/60'}`} />
            2. Gemini Pro QA
          </span>

          <ArrowRight className={`w-3.5 h-3.5 ${isChatGptActiveNow ? 'text-teal-400' : 'text-zinc-600'}`} />

          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border font-medium ${
              isChatGptActiveNow
                ? 'bg-teal-500/20 text-teal-200 border-teal-400/50'
                : anyChatGptReady
                ? 'bg-[#171b24] text-teal-300 border-teal-500/30'
                : 'bg-[#171b24] text-zinc-500 border-[#282d3a]'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                isChatGptActiveNow ? 'bg-teal-400 animate-pulse' : anyChatGptReady ? 'bg-teal-400/70' : 'bg-zinc-600'
              }`}
            />
            3. ChatGPT Final QA ({gptList.length})
          </span>

          <ArrowRight className="w-3.5 h-3.5 text-zinc-600" />

          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border font-medium ${
              hasApproved
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                : 'bg-[#171b24] text-zinc-400 border-[#282d3a]'
            }`}
          >
            Approved ({approvedBatchCount}/{activeBatchCount})
          </span>
        </div>

        <span className="text-[11px] text-zinc-400">
          {anyTranslatorWorking
            ? 'Stage 1 active — translating Khmer drafts...'
            : isGeminiReviewerActiveNow
            ? 'Stage 2 active — Gemini Pro reviewing QA...'
            : isChatGptActiveNow
            ? 'Stage 3 active — ChatGPT polishing final QA...'
            : anyTranslatorCompleted
            ? 'Drafts ready — click "Review Drafts" to run QA'
            : 'No active batch'}
        </span>
      </div>

      {/* 3-Room Studio Floorplan: Room 101 (Translation) ──▶ Room 102 (Pro QA) ──▶ Room 103 (Final QA) */}
      <div className="rounded-2xl bg-[#090b10] border border-[#1d2230] p-3.5">
        <div className="flex items-center justify-between mb-3 px-1">
          <span className="text-[10px] font-semibold uppercase tracking-widest text-zinc-500">
            Studio rooms
          </span>
          <span className="text-[10px] text-zinc-500">
            Room 101 → 102 → 103
          </span>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] gap-3 items-stretch">
          {/* ROOM 101: Translation Room (Gemini Free Translators) */}
          <StudioRoom
            roomNumber="ROOM 101"
            roomName="Translation Room"
            subtitle="Gemini Free accounts · Draft Khmer dubbing"
            accent="emerald"
            activeCount={
              pool
                ? pool.filter((w) => w.status === 'WORKING' || w.derivedStatus === 'BUSY').length
                : translator?.status === 'WORKING' || translator?.derivedStatus === 'BUSY'
                ? 1
                : 0
            }
            readyCount={
              pool
                ? pool.filter((w) => w.derivedStatus === 'READY' || w.derivedStatus === 'SLEEPING' || w.derivedStatus === 'BUSY').length
                : translator?.derivedStatus === 'READY' || translator?.derivedStatus === 'SLEEPING' || translator?.derivedStatus === 'BUSY'
                ? 1
                : 0
            }
            waitingCount={
              pool
                ? pool.filter((w) => w.derivedStatus === 'WAITING_FOR_MODEL' || w.derivedStatus === 'WAITING_FOR_SIGN_IN' || w.derivedStatus === 'INITIALIZING').length
                : translator?.derivedStatus === 'WAITING_FOR_MODEL' || translator?.derivedStatus === 'WAITING_FOR_SIGN_IN' || translator?.derivedStatus === 'INITIALIZING'
                ? 1
                : 0
            }
            totalCount={pool?.length || 1}
          >
            {hasMultipleTranslators && pool ? (
              pool.map((w, idx) => {
                const cardEmployee: EmployeeCardData = {
                  workerId: 'gemini_translator',
                  name: resolveKhmerAgentName(w.workerName, KHMER_TRANSLATOR_ROSTER, idx, /^Gemini Translator/i),
                  role: `Gemini Translator #${idx + 1} · Draft Translation`,
                  configuredModel: w.actualModel || 'auto',
                  actualModel: w.actualModel,
                  actualModelName: w.actualModelName,
                  modelTier: w.modelTier,
                  verificationSource: w.verificationSource,
                  verifiedAt: w.lastActivity,
                  isExplicitFallback: false,
                  connectionStatus: w.connectionStatus,
                  status: w.status,
                  currentTask: w.currentTask,
                  currentJobId: translator?.currentJobId || null,
                  currentBatchIndex: w.currentBatchIndex,
                  totalBatches: w.totalBatches,
                  progress: w.progress,
                  completedCount: w.completedCount,
                  failedCount: w.failedCount,
                  approvedLines: 0,
                  rejectedLines: 0,
                  correctedLines: 0,
                  timestampIssuesFound: 0,
                  lastActivity: w.lastActivity,
                  lastError: w.lastError,
                  unavailableReason: null,
                  browserStatus: w.browserStatus,
                  authStatus: w.authStatus,
                  subscriptionType: w.subscriptionType,
                  subscriptionVerification: w.subscriptionVerification,
                  modelAvailability: w.modelAvailability,
                  derivedStatus: w.derivedStatus,
                  statusReason: w.statusReason
                };
                return (
                  <EmployeeDesk
                    key={w.accountId}
                    employee={cardEmployee}
                    variant="translator"
                    stageTag={`Desk #${idx + 1}`}
                    accountEmail={w.emailMasked}
                    accountDebugPort={w.debugPort}
                    accountPlanLabel={w.planLabel || w.plan}
                    accountPlanVerified={Boolean(w.planVerified)}
                    compact
                  />
                );
              })
            ) : (
              <EmployeeDesk
                employee={
                  pool && pool.length === 1
                    ? {
                        ...(translator || {
                          workerId: 'gemini_translator',
                          name: 'Gemini Translator',
                          role: 'Draft Translation',
                          configuredModel: 'auto',
                          actualModel: pool[0].actualModel,
                          actualModelName: pool[0].actualModelName,
                          modelTier: pool[0].modelTier,
                          verificationSource: pool[0].verificationSource,
                          verifiedAt: pool[0].lastActivity,
                          isExplicitFallback: false,
                          connectionStatus: pool[0].connectionStatus,
                          status: pool[0].status,
                          currentTask: pool[0].currentTask,
                          currentJobId: null,
                          currentBatchIndex: pool[0].currentBatchIndex,
                          totalBatches: pool[0].totalBatches,
                          progress: pool[0].progress,
                          completedCount: pool[0].completedCount,
                          failedCount: pool[0].failedCount,
                          approvedLines: 0,
                          rejectedLines: 0,
                          correctedLines: 0,
                          timestampIssuesFound: 0,
                          lastActivity: pool[0].lastActivity,
                          lastError: pool[0].lastError,
                          unavailableReason: null,
                          browserStatus: pool[0].browserStatus,
                          authStatus: pool[0].authStatus,
                          subscriptionType: pool[0].subscriptionType,
                          subscriptionVerification: pool[0].subscriptionVerification,
                          modelAvailability: pool[0].modelAvailability,
                          derivedStatus: pool[0].derivedStatus,
                          statusReason: pool[0].statusReason
                        }),
                        name: resolveKhmerAgentName(pool[0].workerName, KHMER_TRANSLATOR_ROSTER, 0, /^Gemini Translator/i),
                        browserStatus: pool[0].browserStatus ?? translator?.browserStatus,
                        authStatus: pool[0].authStatus ?? translator?.authStatus,
                        subscriptionType: pool[0].subscriptionType ?? translator?.subscriptionType,
                        subscriptionVerification:
                          pool[0].subscriptionVerification ?? translator?.subscriptionVerification,
                        modelAvailability: pool[0].modelAvailability ?? translator?.modelAvailability,
                        derivedStatus: pool[0].derivedStatus ?? translator?.derivedStatus,
                        statusReason: pool[0].statusReason ?? translator?.statusReason
                      }
                    : translator
                }
                variant="translator"
                stageTag="Desk #1"
                accountEmail={pool?.[0]?.emailMasked ?? null}
                accountDebugPort={pool?.[0]?.debugPort ?? null}
                accountPlanLabel={pool?.[0]?.planLabel || pool?.[0]?.plan || null}
                accountPlanVerified={Boolean(pool?.[0]?.planVerified)}
              />
            )}
          </StudioRoom>

          <RoomCorridorConnector active={anyTranslatorWorking || isGeminiReviewerActiveNow} color="#34d399" />

          {/* ROOM 102: Pro QA Room (Gemini Pro Reviewer) */}
          <StudioRoom
            roomNumber="ROOM 102"
            roomName="Pro QA Studio"
            subtitle="Gemini Pro · Pass 1 Khmer & timing review"
            accent="purple"
            activeCount={
              effectiveGeminiReviewer?.status === 'REVIEWING' ||
              effectiveGeminiReviewer?.status === 'WORKING' ||
              effectiveGeminiReviewer?.derivedStatus === 'BUSY'
                ? 1
                : 0
            }
            readyCount={
              effectiveGeminiReviewer?.derivedStatus === 'READY' ||
              effectiveGeminiReviewer?.derivedStatus === 'SLEEPING' ||
              effectiveGeminiReviewer?.derivedStatus === 'BUSY'
                ? 1
                : 0
            }
            waitingCount={
              effectiveGeminiReviewer?.derivedStatus === 'WAITING_FOR_MODEL' ||
              effectiveGeminiReviewer?.derivedStatus === 'WAITING_FOR_SIGN_IN' ||
              effectiveGeminiReviewer?.derivedStatus === 'INITIALIZING'
                ? 1
                : 0
            }
            totalCount={1}
          >
            <EmployeeDesk
              employee={effectiveGeminiReviewer}
              variant="reviewer"
              stageTag="QA Lead Desk"
              accountEmail={reviewerEmail ?? null}
              accountDebugPort={reviewerDebugPort ?? null}
              accountPlanLabel={reviewerPlanLabel ?? null}
              accountPlanVerified={reviewerPlanVerified}
            />
          </StudioRoom>

          <RoomCorridorConnector active={isChatGptActiveNow} color="#2dd4bf" />

          {/* ROOM 103: Final QA Room (ChatGPT Chrome Reviewers) */}
          <StudioRoom
            roomNumber="ROOM 103"
            roomName="Final QA Room"
            subtitle="ChatGPT Chrome · Pass 2 final Khmer polish"
            accent="teal"
            activeCount={
              gptList.filter((c) => c.status === 'REVIEWING' || c.derivedStatus === 'BUSY').length || (isChatGptActiveNow ? 1 : 0)
            }
            readyCount={
              gptList.filter((c) => c.derivedStatus === 'READY' || c.derivedStatus === 'SLEEPING' || c.derivedStatus === 'BUSY').length
            }
            waitingCount={
              gptList.filter((c) => c.derivedStatus === 'WAITING_FOR_MODEL' || c.derivedStatus === 'WAITING_FOR_SIGN_IN' || c.derivedStatus === 'INITIALIZING').length
            }
            totalCount={Math.max(1, gptList.length)}
          >
            <a href="/accounts#chatgpt" className="flex justify-center gap-2 items-center rounded-lg text-xs py-2 text-teal-300 border border-dashed border-teal-400/30 hover:bg-teal-400/10">+ Add ChatGPT profile</a>
            {gptList.length > 0 ? (
              gptList.map((cg, idx) => (
                <EmployeeDesk
                  key={cg.accountId}
                  employee={buildChatGptEmployee(cg, idx)}
                  variant="chatgpt"
                  stageTag={hasMultipleChatGpt ? `QA Desk #${idx + 1}` : 'Final QA Desk'}
                  accountEmail={cg.emailMasked}
                  accountDebugPort={cg.debugPort}
                  accountPlanLabel={cg.planLabel || (cg.plan && cg.plan !== 'UNKNOWN' ? `ChatGPT ${cg.plan}` : 'Unknown')}
                  accountPlanVerified={Boolean(cg.planVerified)}
                  compact={hasMultipleChatGpt}
                />
              ))
            ) : (
              <EmployeeDesk
                employee={buildChatGptEmployee(null, 0)}
                variant="chatgpt"
                stageTag="Final QA Desk"
                accountEmail={null}
                accountDebugPort={null}
                accountPlanLabel="Unknown"
                accountPlanVerified={false}
              />
            )}
          </StudioRoom>
        </div>
      </div>
    </div>
  );
}
