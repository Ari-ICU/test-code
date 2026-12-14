import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center p-6 text-center bg-[#090b10] text-zinc-100">
      <h2 className="text-2xl font-bold mb-2">Page Not Found</h2>
      <p className="text-sm text-zinc-400 mb-4">Could not find requested resource</p>
      <Link href="/" className="px-4 py-2 rounded-md bg-blue-600 text-white text-xs hover:bg-blue-500 transition-colors">
        Return to Studio
      </Link>
    </div>
  );
}

