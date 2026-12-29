import { memo, useMemo } from 'react';
import { cn } from '@/lib/utils';
import { sanitizeHtml } from '@/lib/sanitize';

interface StudyContentProps {
  html: string;
  className?: string;
}

function StudyContentInner({ html, className }: StudyContentProps) {
  // One object per text: React rewrites the HTML when it gets a new object.
  const safeHtml = useMemo(() => ({ __html: sanitizeHtml(html) }), [html]);
  return (
    <div
      dir="auto"
      className={cn('study-content', className)}
      dangerouslySetInnerHTML={safeHtml}
    />
  );
}

const StudyContent = memo(StudyContentInner);
export default StudyContent;
