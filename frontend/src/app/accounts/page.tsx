'use client';

import React from 'react';
import AccountPoolVisualizer from '@/components/AccountPoolVisualizer';

export default function AccountsPage() {
  return (
    <div className="min-h-screen bg-[#08090c] text-zinc-100 flex flex-col font-sans">
      <AccountPoolVisualizer />
    </div>
  );
}
