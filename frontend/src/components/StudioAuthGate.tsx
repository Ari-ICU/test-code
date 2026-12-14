'use client';

import React, { useEffect, useState } from 'react';

export function StudioAuthGate() {
  const [authRequired, setAuthRequired] = useState(false);
  const [authenticated, setAuthenticated] = useState(true);
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/auth/status', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setAuthRequired(Boolean(data.authRequired));
        setAuthenticated(Boolean(data.authenticated));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  if (!authRequired || authenticated) {
    return null;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ token: token.trim() })
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setError(errData?.message || 'Invalid studio access token');
        return;
      }
      setAuthenticated(true);
      window.location.reload();
    } catch (_) {
      setError('Could not connect to Studio backend');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 backdrop-blur-md p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm rounded-2xl border border-white/15 bg-[#10131a] p-6 shadow-2xl space-y-4"
      >
        <div>
          <h2 className="text-base font-semibold text-white">Donghua Studio Access</h2>
          <p className="text-xs text-zinc-400 mt-1">
            Remote access requires your Studio access token (configured via{' '}
            <code className="text-zinc-300">STUDIO_AUTH_TOKEN</code> or{' '}
            <code className="text-zinc-300">backend/data/.studio_token</code>).
          </p>
        </div>

        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="Enter Studio access token..."
          autoFocus
          className="w-full rounded-lg border border-white/15 bg-[#090b10] px-3 py-2 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-amber-400"
        />

        {error && <p className="text-xs text-red-400">{error}</p>}

        <button
          type="submit"
          disabled={submitting || !token.trim()}
          className="w-full rounded-lg bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-black font-semibold text-sm py-2 transition-colors"
        >
          {submitting ? 'Verifying…' : 'Sign In'}
        </button>
      </form>
    </div>
  );
}
