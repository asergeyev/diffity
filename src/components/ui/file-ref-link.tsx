import type { MouseEvent, ReactNode } from 'react';
import { toast } from 'sonner';
import { errorMessage, openInEditor } from '../../lib/api';
import { jumpToCode } from '../../lib/code-jump';
import { cn } from '../../lib/cn';
import { fileRefHref, formatFileRef, type FileRef } from '../../lib/file-refs';
import { clickModKey } from '../../lib/platform';

const chip = 'px-1 py-0.5 rounded bg-bg-tertiary text-[0.9em] font-mono';

interface FileRefLinkProps {
  fileRef: FileRef;
  /** Styled as an inline code chip when the reference came from a backticked span. */
  code?: boolean;
  editorName?: string;
  className?: string;
  children: ReactNode;
}

/** A clickable file, line, or range reference that jumps into the active view (or opens the editor on ⌘/Ctrl-click). */
export function FileRefLink(props: FileRefLinkProps) {
  const { fileRef, code = false, editorName = 'editor', className, children } = props;
  const label = formatFileRef(fileRef);

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    event.stopPropagation();
    // A drag over the link's own text selects it rather than clicking it; a selection elsewhere (say, diff lines kept
    // for a chat chip) must not swallow the click.
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.containsNode(event.currentTarget, true)) {
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      openInEditor(fileRef.path, fileRef.line).catch((error) => {
        toast.error('Could not open the editor', { description: errorMessage(error) });
      });
      return;
    }
    jumpToCode(fileRef);
  };

  return (
    <a
      href={fileRefHref(fileRef, code)}
      onClick={handleClick}
      title={`Open ${label} (${clickModKey}-click for ${editorName})`}
      className={cn(
        code && chip,
        'text-accent hover:underline underline-offset-2 cursor-pointer',
        className,
      )}
    >
      {children}
    </a>
  );
}
