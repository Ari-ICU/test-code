'use client';

import React from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  FileText,
  ShieldAlert,
  ShieldCheck,
  Sparkles
} from 'lucide-react';
import {
  EmployeeCardData,
  ModelTier,
  TranslatorPoolMemberData,
  VerificationSource,
  getStatusBadgeClasses,
  getTierBadgeClasses,
  getVerificationBadgeClasses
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
  if (code === 'WORKSPACE_OR_ORGANIZATION') return 'Google Workspace / Org';
  if (code === 'UNKNOWN') return 'Unknown';

  const raw = (planLabel || '').trim();
  if (!raw || /^unknown$/i.test(raw)) return 'Unknown';
  if (/^free$/i.test(raw) || /google ai free/i.test(raw)) return 'Google AI Free';
  if (/plus/i.test(raw)) return 'Google AI Plus';
  if (/ultra/i.test(raw)) return 'Google AI Ultra';
  if (/\bpro\b/i.test(raw)) return 'Google AI Pro';
  if (/workspace|organization/i.test(raw)) return 'Google Workspace / Org';
  return raw;
}

function getPlanBadgeClasses(planDisplay: string): string {
  if (/ultra/i.test(planDisplay)) {
    return 'bg-fuchsia-500/20 text-fuchsia-200 border-fuchsia-500/40';
  }
  if (/\bpro\b/i.test(planDisplay)) {
    return 'bg-purple-500/20 text-purple-200 border-purple-500/40';
  }
  if (/plus|workspace/i.test(planDisplay)) {
    return 'bg-blue-500/15 text-blue-300 border-blue-500/35';
  }
  if (/free/i.test(planDisplay)) {
    return 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30';
  }
  return 'bg-zinc-800/70 text-zinc-400 border-zinc-600/40';
}

interface EmployeeDeskProps {
  employee?: EmployeeCardData;
  variant: 'translator' | 'reviewer';
  accountEmail?: string | null;
  accountDebugPort?: number | null;
  accountPlanLabel?: string | null;
  accountPlanVerified?: boolean;
  modelAccessStatus?: AccessStatusValue | null;
  compact?: boolean;
}

function EmployeeDesk({
  employee,
  variant,
  accountEmail,
  accountDebugPort,
  accountPlanLabel,
  accountPlanVerified = false,
  modelAccessStatus,
  compact = false
}: EmployeeDeskProps) {
  const isTranslator = variant === 'translator';
  const status = employee?.status || 'IDLE';
  const tier: ModelTier = employee?.modelTier || 'UNKNOWN';
  const verSource: VerificationSource = employee?.verificationSource || 'UNVERIFIED';
  const isExplicitFallback = Boolean(employee?.isExplicitFallback);
  const isVerifiedPro =
    !isTranslator &&
    !isExplicitFallback &&
    tier === 'PRO' &&
    employee?.connectionStatus === 'connected' &&
    (verSource === 'LIVE' || verSource === 'CACHE');
  const isConnectedVerified =
    employee?.connectionStatus === 'connected' && (verSource === 'LIVE' || verSource === 'CACHE');

  const isWorking = status === 'WORKING' || status === 'REVIEWING' || status === 'CONNECTING';
  const isUnavailableOrError = status === 'UNAVAILABLE' || status === 'ERROR';
  const isCompleted = status === 'COMPLETED';

  const statusStyle = getStatusBadgeClasses(status, {
    isVerifiedPro,
    isFallbackOrUnverified: isExplicitFallback || (verSource === 'UNVERIFIED' && Boolean(employee?.actualModel)),
    isConnectedAndVerified: isConnectedVerified
  });

  // Theme accent colors for monitor glow, lamp, and character
  const accentHex = isUnavailableOrError
    ? '#ef4444'
    : isExplicitFallback
    ? '#f59e0b'
    : isVerifiedPro
    ? '#a855f7'
    : isWorking
    ? '#3b82f6'
    : isCompleted || isConnectedVerified
    ? '#10b981'
    : '#71717a';

  const cardRing = isUnavailableOrError
    ? 'border-red-500/40'
    : isExplicitFallback
    ? 'border-amber-500/45'
    : isVerifiedPro
    ? 'border-purple-500/45'
    : isWorking
    ? 'border-blue-500/45'
    : isCompleted || isConnectedVerified
    ? 'border-emerald-500/35'
    : 'border-[#2a2e37]';

  const displayName = employee?.name || (isTranslator ? 'Gemini Translator' : 'Gemini Pro Reviewer');
  const displayRole = employee?.role || (isTranslator ? 'Translator' : 'Senior QA Reviewer');
  const displayModel = employee?.actualModelName || employee?.actualModel || (isTranslator ? 'Not verified' : 'Unavailable');
  const effectiveAccessStatus: AccessStatusValue =
    modelAccessStatus ||
    (!employee?.actualModel || isUnavailableOrError
      ? 'UNAVAILABLE'
      : verSource === 'LIVE'
      ? 'SELECTION_VERIFIED'
      : employee?.connectionStatus === 'connected'
      ? 'AVAILABLE'
      : 'UNAVAILABLE');
  const formattedPlan = formatDynamicPlanDisplay(accountPlanLabel);
  const hasValidPort = typeof accountDebugPort === 'number' && Number.isFinite(accountDebugPort) && accountDebugPort > 0;

  return (
    <div
      className={`relative rounded-xl bg-[#12141a] border ${cardRing} p-4 flex flex-col justify-between overflow-hidden transition-colors`}
    >
      {/* Subtle ambient top glow */}
      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute -top-16 left-1/2 -translate-x-1/2 w-64 h-36 rounded-full blur-3xl opacity-20"
        style={{ backgroundColor: accentHex }}
        animate={isWorking ? { opacity: [0.16, 0.34, 0.16], scale: [0.95, 1.08, 0.95] } : { opacity: 0.14 }}
        transition={{ duration: 2.2, repeat: Infinity, ease: 'easeInOut' }}
      />

      {/* Header: Name, Role, Status */}
      <div className="relative z-10 flex items-start justify-between gap-2 mb-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            {isTranslator ? (
              <Cpu className="w-4 h-4 text-emerald-400 flex-shrink-0" />
            ) : (
              <ShieldCheck
                className={`w-4 h-4 flex-shrink-0 ${
                  isVerifiedPro ? 'text-purple-400' : isExplicitFallback ? 'text-amber-400' : 'text-red-400'
                }`}
              />
            )}
            <h3 className="text-sm font-semibold text-zinc-100 truncate">{displayName}</h3>
            {isExplicitFallback && (
              <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/50 text-amber-200 text-[9px] font-bold uppercase tracking-wide">
                STANDARD FALLBACK
              </span>
            )}
          </div>
          <p className="text-[11px] text-zinc-400 mt-0.5 truncate">{displayRole}</p>
          {(accountEmail || hasValidPort) ? (
            <div className="flex items-center gap-1.5 mt-0.5 min-w-0 text-[10px] font-mono text-zinc-500">
              {accountEmail && (
                <span className="truncate max-w-[180px] sm:max-w-[230px]" title={accountEmail}>
                  {accountEmail}
                </span>
              )}
              {hasValidPort && (
                <span className="px-1 py-0.2 rounded bg-[#181b23] border border-[#262b36] text-zinc-400 flex-shrink-0">
                  :{accountDebugPort}
                </span>
              )}
            </div>
          ) : (
            <p className="text-[10px] text-zinc-500 mt-0.5">No account connected</p>
          )}
        </div>

        <span
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[10px] font-semibold flex-shrink-0 ${statusStyle.pill}`}
        >
          <span className={`w-1.5 h-1.5 rounded-full ${statusStyle.dot}`} />
          {status}
        </span>
      </div>

      {/* Animated SVG Workstation Scene: Employee sitting at Desk/Table */}
      <div className="relative z-10 rounded-lg bg-[#0c0e12] border border-[#222630] px-3 pt-4 pb-2 mb-3 overflow-hidden">
        {/* Live Task Thought Bubble */}
        <motion.div
          initial={false}
          animate={isWorking ? { y: [0, -3, 0] } : { y: 0 }}
          transition={{ duration: 1.8, repeat: isWorking ? Infinity : 0, ease: 'easeInOut' }}
          className="mb-2 flex items-center justify-between gap-2 rounded-md bg-[#161922] border border-[#262b36] px-2.5 py-1.5 text-[10px]"
        >
          <span className="truncate text-zinc-300 flex items-center gap-1.5">
            {isWorking && <Sparkles className="w-3 h-3 text-blue-400 flex-shrink-0 animate-pulse" />}
            {isCompleted && <CheckCircle2 className="w-3 h-3 text-emerald-400 flex-shrink-0" />}
            {isUnavailableOrError && <ShieldAlert className="w-3 h-3 text-red-400 flex-shrink-0" />}
            {employee?.currentTask ||
              (isUnavailableOrError
                ? 'Waiting for verified model'
                : isTranslator
                ? 'Ready at desk — awaiting cues'
                : 'Ready at QA desk — awaiting draft batch')}
          </span>
          <span className="font-mono text-zinc-200 flex-shrink-0">{employee?.progress ?? 0}%</span>
        </motion.div>

        <svg
          viewBox="0 0 360 195"
          className={`w-full ${compact ? 'h-[145px]' : 'h-[185px]'} select-none`}
          role="img"
          aria-label={`${displayName} animated desk workstation`}
        >
          {/* Background studio grid / wall panel */}
          <rect x="8" y="8" width="344" height="122" rx="8" fill="#11141c" stroke="#1e222e" strokeWidth="1" />
          {/* Ambient lamp beam */}
          <motion.polygon
            points="44,44 10,128 96,128"
            fill={accentHex}
            animate={isWorking ? { opacity: [0.06, 0.14, 0.06] } : { opacity: 0.05 }}
            transition={{ duration: 2.4, repeat: Infinity }}
          />

          {/* Desk Lamp (left) */}
          <g>
            <rect x="28" y="122" width="24" height="5" rx="2" fill="#2a2f3d" />
            <path d="M40 122 L32 82 L48 48" fill="none" stroke="#3f4659" strokeWidth="3.5" strokeLinecap="round" />
            <polygon points="40,42 56,50 48,58 36,52" fill="#4f5870" />
            <circle cx="48" cy="54" r="3.5" fill={accentHex} />
          </g>

          {/* Chair back (behind character) */}
          <rect x="142" y="68" width="76" height="62" rx="14" fill="#1c202b" stroke="#2c3242" strokeWidth="2" />

          {/* Employee Character (breathing / typing / inspecting animation) */}
          <motion.g
            animate={
              isUnavailableOrError
                ? { y: 3, opacity: 0.55 }
                : isWorking
                ? { y: [0, -2.5, 0] }
                : { y: [0, -1.2, 0] }
            }
            transition={{
              duration: isWorking ? 0.65 : 3.2,
              repeat: Infinity,
              ease: 'easeInOut'
            }}
          >
            {/* Torso / hoodie */}
            <path
              d="M148 128 C148 98, 212 98, 212 128 Z"
              fill={isTranslator ? '#1e3a5f' : isVerifiedPro ? '#3b1f5e' : '#3d2c14'}
              stroke={accentHex}
              strokeWidth="1.4"
              strokeOpacity="0.65"
            />
            {/* Neck */}
            <rect x="174" y="88" width="12" height="12" rx="4" fill="#e6b89c" />
            {/* Head */}
            <motion.g
              animate={isWorking ? { rotate: [-1.5, 1.5, -1.5] } : { rotate: 0 }}
              transition={{ duration: 1.4, repeat: isWorking ? Infinity : 0, ease: 'easeInOut' }}
              style={{ transformOrigin: '180px 72px' }}
            >
              <circle cx="180" cy="70" r="19" fill="#f0c4a8" />
              {/* Hair */}
              <path
                d="M161 68 C161 48, 199 48, 199 68 C196 58, 166 58, 161 68 Z"
                fill={isTranslator ? '#181b24' : '#231f2e'}
              />
              {/* Headphones */}
              <path d="M160 70 C160 46, 200 46, 200 70" fill="none" stroke="#363d4f" strokeWidth="3.5" />
              <rect x="156" y="65" width="6" height="12" rx="3" fill={accentHex} />
              <rect x="198" y="65" width="6" height="12" rx="3" fill={accentHex} />
              {/* Eyes */}
              <circle cx="173" cy="71" r="2" fill="#181b24" />
              <circle cx="187" cy="71" r="2" fill="#181b24" />
              {/* Glasses for Reviewer */}
              {!isTranslator && (
                <g stroke="#cbd5e1" strokeWidth="1.2" fill="none">
                  <rect x="167" y="67" width="11" height="8" rx="2" />
                  <rect x="182" y="67" width="11" height="8" rx="2" />
                  <line x1="178" y1="71" x2="182" y2="71" />
                </g>
              )}
              {/* Smile / focused mouth */}
              <path
                d={isUnavailableOrError ? 'M175 80 Q180 77 185 80' : 'M175 79 Q180 83 185 79'}
                fill="none"
                stroke="#7c4a34"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </motion.g>

            {/* Left & Right Typing Hands */}
            <motion.circle
              cx="162"
              cy="126"
              r="5.5"
              fill="#f0c4a8"
              animate={isWorking ? { y: [0, -4, 0, -2, 0] } : { y: 0 }}
              transition={{ duration: 0.45, repeat: isWorking ? Infinity : 0 }}
            />
            <motion.circle
              cx="198"
              cy="126"
              r="5.5"
              fill="#f0c4a8"
              animate={isWorking ? { y: [-2, 0, -4, 0, -2] } : { y: 0 }}
              transition={{ duration: 0.45, repeat: isWorking ? Infinity : 0 }}
            />
          </motion.g>

          {/* Main Studio Monitor on the Desk (centered in front of employee) */}
          <g>
            {/* Monitor Stand */}
            <rect x="172" y="118" width="16" height="10" fill="#2a2f3d" />
            <rect x="160" y="125" width="40" height="4" rx="2" fill="#3b4254" />
            {/* Monitor Frame */}
            <rect x="128" y="76" width="104" height="46" rx="5" fill="#181c26" stroke="#343b4d" strokeWidth="2" />
            {/* Screen Inner */}
            <rect x="133" y="81" width="94" height="36" rx="3" fill="#0b0e14" />

            {/* Animated Screen Content */}
            {isUnavailableOrError ? (
              <g>
                <motion.rect
                  x="133"
                  y="81"
                  width="94"
                  height="36"
                  rx="3"
                  fill="#ef4444"
                  animate={{ opacity: [0.06, 0.2, 0.06] }}
                  transition={{ duration: 1.4, repeat: Infinity }}
                />
                <text x="180" y="102" textAnchor="middle" fill="#fca5a5" fontSize="9" fontFamily="monospace">
                  {status === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'SWITCH ERROR'}
                </text>
              </g>
            ) : isWorking ? (
              <g>
                {/* Animated code / subtitle lines */}
                {[0, 1, 2, 3].map((row) => (
                  <motion.rect
                    key={row}
                    x="140"
                    y={87 + row * 7}
                    width={24 + row * 8}
                    height="3.5"
                    rx="1.5"
                    fill={row % 2 === 0 ? accentHex : '#94a3b8'}
                    animate={{ width: [24 + row * 8, 72 - row * 6, 36 + row * 5] }}
                    transition={{
                      duration: 0.9 + row * 0.2,
                      repeat: Infinity,
                      repeatType: 'reverse',
                      ease: 'easeInOut'
                    }}
                  />
                ))}
                {/* Reviewer scanning laser line */}
                {!isTranslator && (
                  <motion.line
                    x1="135"
                    x2="225"
                    y1={84}
                    y2={84}
                    stroke={accentHex}
                    strokeWidth="1.5"
                    animate={{ y1: [84, 114, 84], y2: [84, 114, 84] }}
                    transition={{ duration: 1.6, repeat: Infinity, ease: 'linear' }}
                  />
                )}
              </g>
            ) : (
              <g>
                <rect x="142" y="90" width="52" height="3.5" rx="1.5" fill={accentHex} opacity="0.65" />
                <rect x="142" y="98" width="70" height="3.5" rx="1.5" fill="#475569" opacity="0.6" />
                <rect x="142" y="106" width="38" height="3.5" rx="1.5" fill="#334155" opacity="0.6" />
              </g>
            )}
          </g>

          {/* Coffee Mug on Desk (right) with animated steam */}
          <g>
            <rect x="278" y="112" width="16" height="15" rx="3" fill="#2b3140" stroke="#475569" strokeWidth="1.2" />
            <path d="M294 115 C300 115, 300 123, 294 123" fill="none" stroke="#475569" strokeWidth="1.6" />
            <motion.path
              d="M283 108 Q285 103 283 98"
              fill="none"
              stroke="#94a3b8"
              strokeWidth="1.2"
              strokeLinecap="round"
              animate={{ opacity: [0.15, 0.55, 0.15], y: [0, -3, 0] }}
              transition={{ duration: 2.2, repeat: Infinity }}
            />
            <motion.path
              d="M289 108 Q291 103 289 98"
              fill="none"
              stroke="#94a3b8"
              strokeWidth="1.2"
              strokeLinecap="round"
              animate={{ opacity: [0.45, 0.1, 0.45], y: [-1, -4, -1] }}
              transition={{ duration: 2.2, repeat: Infinity }}
            />
          </g>

          {/* Stack of Subtitle Scripts on Desk (left of monitor) */}
          <g>
            <rect x="76" y="121" width="34" height="5" rx="1" fill="#334155" />
            <rect x="78" y="116" width="32" height="5" rx="1" fill="#475569" />
            <rect x="80" y="111" width="30" height="5" rx="1" fill={accentHex} opacity="0.7" />
          </g>

          {/* THE WORKSTATION TABLE / DESK */}
          <rect x="12" y="127" width="336" height="12" rx="4" fill="#252a36" stroke="#383f52" strokeWidth="1.5" />
          {/* Desk Front Apron & Legs */}
          <rect x="26" y="139" width="12" height="48" rx="2" fill="#1b1f29" />
          <rect x="322" y="139" width="12" height="48" rx="2" fill="#1b1f29" />
          <rect x="38" y="139" width="284" height="24" fill="#151821" />

          {/* Desk Nameplate */}
          <rect x="116" y="143" width="128" height="16" rx="4" fill="#0f1118" stroke={accentHex} strokeOpacity="0.45" />
          <text
            x="180"
            y="154"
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

      {/* Footer: Verified Model Badges (Tier, Access, Verification Source) + Independent Account Plan + Metrics */}
      <div className="relative z-10 space-y-2">
        <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
          <span className="text-zinc-500">Model:</span>
          <span className="font-mono text-zinc-100 bg-[#181b23] px-1.5 py-0.5 rounded border border-[#262b36] max-w-[160px] truncate" title={displayModel}>
            {displayModel}
          </span>
          <span
            className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold uppercase ${getTierBadgeClasses(tier, isExplicitFallback)}`}
            title="Verified model capability tier (independent of access status and account plan)"
          >
            Tier: {tier}
          </span>
          <span
            className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold uppercase ${getAccessBadgeClasses(effectiveAccessStatus)}`}
            title="Live model access and selection verification status"
          >
            Access: {formatAccessStatusLabel(effectiveAccessStatus)}
          </span>
          <span className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold uppercase ${getVerificationBadgeClasses(verSource)}`}>
            {verSource}
          </span>
          <span
            className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold ${getPlanBadgeClasses(formattedPlan)}`}
            title="Account subscription plan (independent of model tier)"
          >
            Plan: {formattedPlan}
            {formattedPlan !== 'Unknown' ? (accountPlanVerified ? ' · Verified' : ' · Unverified') : ''}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1.5 text-[10px] bg-[#161922] rounded-md p-2 border border-[#232734]">
          {isTranslator ? (
            <>
              <div>
                <span className="text-zinc-500 block">Connection</span>
                <span className={employee?.connectionStatus === 'connected' ? 'text-emerald-400' : 'text-zinc-400'}>
                  {employee?.connectionStatus || 'disconnected'}
                </span>
              </div>
              <div>
                <span className="text-zinc-500 block">Translated</span>
                <span className="font-mono text-zinc-100">{employee?.completedCount ?? 0} lines</span>
              </div>
              <div>
                <span className="text-zinc-500 block">Failed</span>
                <span className={`font-mono ${(employee?.failedCount || 0) > 0 ? 'text-red-400' : 'text-zinc-400'}`}>
                  {employee?.failedCount ?? 0}
                </span>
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
            <span className="line-clamp-2">{employee.lastError}</span>
          </div>
        )}
      </div>
    </div>
  );
}

interface WorkforceOfficeSceneProps {
  translator?: EmployeeCardData;
  translatorWorkers?: TranslatorPoolMemberData[];
  reviewer?: EmployeeCardData;
  reviewerEmail?: string | null;
  reviewerDebugPort?: number | null;
  reviewerPlanLabel?: string | null;
  reviewerPlanVerified?: boolean;
  reviewerModelAccessStatus?: AccessStatusValue | null;
  activeBatchCount?: number;
  approvedBatchCount?: number;
}

export function WorkforceOfficeScene({
  translator,
  translatorWorkers,
  reviewer,
  reviewerEmail,
  reviewerDebugPort,
  reviewerPlanLabel,
  reviewerPlanVerified = false,
  reviewerModelAccessStatus,
  activeBatchCount = 0,
  approvedBatchCount = 0
}: WorkforceOfficeSceneProps) {
  const pool = Array.isArray(translatorWorkers) && translatorWorkers.length > 0 ? translatorWorkers : null;
  const hasMultipleTranslators = Boolean(pool && pool.length > 1);

  const uniqueTranslatorPlans = pool
    ? Array.from(new Set(pool.map((w) => formatDynamicPlanDisplay(w.planLabel, w.plan))))
    : [];

  const translatorStepLabel = hasMultipleTranslators
    ? `${pool!.length} Translators (${uniqueTranslatorPlans.join(' + ')})`
    : pool && pool.length === 1
    ? `Translator · ${formatDynamicPlanDisplay(pool[0].planLabel, pool[0].plan)}`
    : translator?.connectionStatus === 'connected'
    ? 'Translator · Unknown'
    : 'Translator · No Account';

  const reviewerIsVerifiedPro =
    reviewer?.modelTier === 'PRO' &&
    !reviewer?.isExplicitFallback &&
    reviewer?.connectionStatus === 'connected' &&
    (reviewer?.verificationSource === 'LIVE' || reviewer?.verificationSource === 'CACHE');

  const reviewerStepTitle = reviewerIsVerifiedPro
    ? 'Pro Reviewer'
    : reviewer?.isExplicitFallback
    ? 'Reviewer (Standard Fallback)'
    : 'Reviewer';

  const anyTranslatorWorking =
    translator?.status === 'WORKING' ||
    Boolean(pool?.some((w) => w.status === 'WORKING'));

  const anyTranslatorCompleted =
    !anyTranslatorWorking &&
    (translator?.status === 'COMPLETED' ||
      Boolean(pool?.some((w) => w.status === 'COMPLETED')));

  const handoffActive = anyTranslatorWorking || reviewer?.status === 'REVIEWING';

  const translator1Working = Boolean(pool?.[0]?.status === 'WORKING') || (!hasMultipleTranslators && translator?.status === 'WORKING');
  const translator2Working = Boolean(pool?.[1]?.status === 'WORKING');
  const reviewerWorking = reviewer?.status === 'REVIEWING';
  const hasApproved = approvedBatchCount > 0;

  return (
    <div className="space-y-3">
      {/* Easy-to-Read Pipeline Communication Strip */}
      <div className="rounded-lg bg-[#12141a] border border-[#232732] px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border font-medium ${
              anyTranslatorWorking
                ? 'bg-blue-500/15 text-blue-300 border-blue-500/40'
                : 'bg-[#181b23] text-emerald-300 border-emerald-500/30'
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${anyTranslatorWorking ? 'bg-blue-400 animate-pulse' : 'bg-emerald-400'}`} />
            1. {translatorStepLabel}
          </span>
          <span className="text-zinc-500 font-mono">── draft cues ──▶</span>
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border font-medium ${
              reviewerWorking
                ? 'bg-purple-500/20 text-purple-200 border-purple-500/45'
                : reviewerIsVerifiedPro
                ? 'bg-[#181b23] text-purple-300 border-purple-500/30'
                : reviewer?.isExplicitFallback
                ? 'bg-[#181b23] text-amber-300 border-amber-500/30'
                : reviewer?.actualModel
                ? 'bg-[#181b23] text-zinc-200 border-zinc-600/40'
                : 'bg-[#181b23] text-red-300 border-red-500/30'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                reviewerWorking
                  ? 'bg-purple-400 animate-pulse'
                  : reviewerIsVerifiedPro
                  ? 'bg-purple-400'
                  : reviewer?.isExplicitFallback
                  ? 'bg-amber-400'
                  : reviewer?.actualModel
                  ? 'bg-zinc-400'
                  : 'bg-red-400'
              }`}
            />
            2. {reviewerStepTitle} ({reviewer?.actualModelName || reviewer?.actualModel || 'Unavailable'})
          </span>
          <span className="text-zinc-500 font-mono">── QA &amp; timing ──▶</span>
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border font-medium ${
              hasApproved
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                : 'bg-[#181b23] text-zinc-400 border-[#2a2e37]'
            }`}
          >
            3. Approved ({approvedBatchCount}/{activeBatchCount})
          </span>
        </div>
        <span className="text-[10px] text-zinc-500">
          {anyTranslatorWorking
            ? 'Translators sending Khmer drafts to Reviewer...'
            : reviewerWorking
            ? 'Reviewer checking Khmer quality & timing...'
            : anyTranslatorCompleted
            ? 'Translation complete — click "Review Drafts" to start QA'
            : hasMultipleTranslators
            ? `Ready — ${pool!.length} parallel Translators feed Reviewer`
            : 'Ready — Translator feeds Reviewer'}
        </span>
      </div>

      {/* Main Office Floor: Translator Desk(s) ──[Animated Communication Lines]──▶ Reviewer Desk */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.25fr_150px_1fr] gap-3 items-stretch">
        {/* Left: One Animated Translator Office per Connected Translator Account */}
        {hasMultipleTranslators && pool ? (
          <div className="grid grid-cols-1 gap-3">
            {pool.map((w) => {
              const planDisplay = formatDynamicPlanDisplay(w.planLabel, w.plan);
              const cardEmployee: EmployeeCardData = {
                workerId: 'gemini_translator',
                name: w.workerName,
                role: `Translator · ${planDisplay}`,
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
                unavailableReason: null
              };
              const workerAccess: AccessStatusValue = !w.actualModel
                ? 'UNAVAILABLE'
                : w.verificationSource === 'LIVE'
                ? 'SELECTION_VERIFIED'
                : w.connectionStatus === 'connected'
                ? 'AVAILABLE'
                : 'UNAVAILABLE';
              return (
                <EmployeeDesk
                  key={w.accountId}
                  employee={cardEmployee}
                  variant="translator"
                  accountEmail={w.emailMasked}
                  accountDebugPort={w.debugPort}
                  accountPlanLabel={w.planLabel || w.plan}
                  accountPlanVerified={Boolean(w.planVerified)}
                  modelAccessStatus={workerAccess}
                  compact
                />
              );
            })}
          </div>
        ) : (
          <EmployeeDesk
            employee={
              pool?.[0]
                ? {
                    ...(translator || ({} as EmployeeCardData)),
                    role: `Translator · ${formatDynamicPlanDisplay(pool[0].planLabel, pool[0].plan)}`
                  }
                : translator
            }
            variant="translator"
            accountEmail={pool?.[0]?.emailMasked ?? null}
            accountDebugPort={pool?.[0]?.debugPort ?? null}
            accountPlanLabel={pool?.[0]?.planLabel || pool?.[0]?.plan || null}
            accountPlanVerified={Boolean(pool?.[0]?.planVerified)}
            modelAccessStatus={
              !translator?.actualModel
                ? 'UNAVAILABLE'
                : translator.verificationSource === 'LIVE'
                ? 'SELECTION_VERIFIED'
                : translator.connectionStatus === 'connected'
                ? 'AVAILABLE'
                : 'UNAVAILABLE'
            }
          />
        )}

        {/* Center: Visual Animated Communication Lines (Merges Translator #1 & #2 -> Handoff Hub -> Pro Reviewer) */}
        <div className="hidden lg:flex flex-col items-center justify-center relative select-none">
          <svg
            viewBox="0 0 150 380"
            className="w-full h-full min-h-[260px]"
            role="img"
            aria-label="Communication flow from Translators to Pro Reviewer"
          >
            <defs>
              <marker
                id="arrow-forward"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="5"
                markerHeight="5"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill={reviewerWorking ? '#c084fc' : '#f59e0b'} />
              </marker>
              <marker
                id="arrow-feedback"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="4.5"
                markerHeight="4.5"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#71717a" />
              </marker>
            </defs>

            {hasMultipleTranslators ? (
              <>
                {/* Branch 1: Translator #1 (top-left) -> Hub (center) */}
                <path
                  d="M 4 95 C 48 95, 42 190, 75 190"
                  fill="none"
                  stroke={translator1Working ? '#3b82f6' : '#10b981'}
                  strokeWidth={translator1Working ? 2.6 : 1.8}
                  strokeOpacity={translator1Working ? 0.9 : 0.45}
                  strokeDasharray="5 4"
                />
                {/* Branch 2: Translator #2 (bottom-left) -> Hub (center) */}
                <path
                  d="M 4 285 C 48 285, 42 190, 75 190"
                  fill="none"
                  stroke={translator2Working ? '#3b82f6' : '#10b981'}
                  strokeWidth={translator2Working ? 2.6 : 1.8}
                  strokeOpacity={translator2Working ? 0.9 : 0.45}
                  strokeDasharray="5 4"
                />
                {/* Moving packet along Branch 1 — animates live while Translator #1 is WORKING */}
                {translator1Working && (
                  <motion.circle
                    cx={6}
                    cy={95}
                    r={4.5}
                    fill="#60a5fa"
                    animate={{
                      cx: [6, 36, 54, 75],
                      cy: [95, 115, 165, 190],
                      opacity: [0.3, 1, 1, 0.3]
                    }}
                    transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut' }}
                  />
                )}
                {/* Moving packet along Branch 2 — animates live while Translator #2 is WORKING */}
                {translator2Working && (
                  <motion.circle
                    cx={6}
                    cy={285}
                    r={4.5}
                    fill="#60a5fa"
                    animate={{
                      cx: [6, 36, 54, 75],
                      cy: [285, 265, 215, 190],
                      opacity: [0.3, 1, 1, 0.3]
                    }}
                    transition={{
                      duration: 1.1,
                      delay: 0.45,
                      repeat: Infinity,
                      ease: 'easeInOut'
                    }}
                  />
                )}
              </>
            ) : (
              <>
                {/* Single Translator -> Hub */}
                <path
                  d="M 4 190 L 75 190"
                  fill="none"
                  stroke={translator1Working ? '#3b82f6' : '#10b981'}
                  strokeWidth={translator1Working ? 2.6 : 1.8}
                  strokeOpacity={translator1Working ? 0.9 : 0.5}
                  strokeDasharray="5 4"
                />
                {translator1Working && (
                  <motion.circle
                    cx={6}
                    cy={190}
                    r={4.5}
                    fill="#60a5fa"
                    animate={{ cx: [6, 75], opacity: [0.3, 1, 0.3] }}
                    transition={{ duration: 1.0, repeat: Infinity, ease: 'easeInOut' }}
                  />
                )}
              </>
            )}

            {/* Main Output Line: Hub -> Pro Reviewer (right) */}
            <path
              d="M 75 190 L 142 190"
              fill="none"
              stroke={reviewerWorking ? '#a855f7' : '#f59e0b'}
              strokeWidth={handoffActive ? 2.8 : 2}
              strokeOpacity={handoffActive ? 0.95 : 0.55}
              markerEnd="url(#arrow-forward)"
            />
            {handoffActive && (
              <motion.circle
                cx={78}
                cy={190}
                r={4.5}
                fill={reviewerWorking ? '#c084fc' : '#fbbf24'}
                animate={{ cx: [78, 138], opacity: [0.3, 1, 0.3] }}
                transition={{ duration: 1.0, delay: 0.25, repeat: Infinity, ease: 'easeInOut' }}
              />
            )}

            {/* Subtle Return Feedback Line (QA Corrections / Recheck) */}
            <path
              d="M 142 222 C 110 236, 40 236, 10 222"
              fill="none"
              stroke="#52525b"
              strokeWidth="1.2"
              strokeDasharray="3 4"
              markerEnd="url(#arrow-feedback)"
            />
            <text x="75" y="246" textAnchor="middle" fill="#71717a" fontSize="8.5" fontFamily="sans-serif">
              QA Feedback
            </text>

            {/* Central Draft Handoff Hub */}
            <circle
              cx="75"
              cy="190"
              r="21"
              fill="#12141a"
              stroke={handoffActive ? '#f59e0b' : '#323848'}
              strokeWidth="1.8"
            />
            <text x="75" y="187" textAnchor="middle" fill="#e4e4e7" fontSize="8.5" fontWeight="600" fontFamily="sans-serif">
              DRAFTS
            </text>
            <text x="75" y="199" textAnchor="middle" fill="#a1a1aa" fontSize="8" fontFamily="monospace">
              {approvedBatchCount}/{activeBatchCount}
            </text>

            {/* Clear Top Label */}
            <text x="75" y="156" textAnchor="middle" fill="#a1a1aa" fontSize="8.5" fontWeight="600" fontFamily="sans-serif">
              HANDOFF ──▶
            </text>
          </svg>
        </div>

        {/* Mobile/Tablet Compact Connector */}
        <div className="flex lg:hidden items-center justify-center gap-2 py-1 text-[11px] text-zinc-400">
          <span className="h-px flex-1 bg-emerald-500/30" />
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#12141a] border border-[#2a2e37] text-amber-300 font-medium">
            <FileText className="w-3 h-3" />
            Draft Handoff ({approvedBatchCount}/{activeBatchCount} QA) ↓
          </span>
          <span className="h-px flex-1 bg-purple-500/30" />
        </div>

        {/* Right: Reviewer Desk */}
        <EmployeeDesk
          employee={reviewer}
          variant="reviewer"
          accountEmail={reviewerEmail ?? null}
          accountDebugPort={reviewerDebugPort ?? null}
          accountPlanLabel={reviewerPlanLabel ?? null}
          accountPlanVerified={reviewerPlanVerified}
          modelAccessStatus={reviewerModelAccessStatus ?? null}
        />
      </div>
    </div>
  );
}
