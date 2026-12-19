import React from 'react';

const words = new Intl.Segmenter('km', {granularity:'word'});

// Keep Khmer clusters whole. Highlight only the changed span between the
// common prefix and suffix, including complete replacements.
export function ChangedText({draft,text}:{draft:string; text:string}) {
  const split = (s:string) => Array.from(words.segment(s || ''), item=>item.segment);
  const a = split(draft), b = split(text);
  let left=0, right=0;
  while (left < Math.min(a.length,b.length) && a[left]===b[left]) left++;
  while (right < Math.min(a.length,b.length)-left && a[a.length-1-right]===b[b.length-1-right]) right++;
  const end=b.length-right;
  return <span lang="km" className="whitespace-pre-wrap break-words">
    {b.slice(0,left).join('')}
    {left<end && <mark className="rounded bg-teal-400/15 text-teal-200">{b.slice(left,end).join('')}</mark>}
    {b.slice(end).join('')}
  </span>;
}
