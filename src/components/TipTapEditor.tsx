import { useEditor, useEditorState, EditorContent, type Editor } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import Highlight from '@tiptap/extension-highlight';
import Placeholder from '@tiptap/extension-placeholder';
import { useEffect, useRef } from 'react';
import {
  Bold,
  Italic,
  Strikethrough,
  Highlighter,
  ImagePlus,
  Undo2,
  Redo2,
} from 'lucide-react';
import { isStorageImageUploadsEnabled } from '@/lib/featureFlags';
import { uploadCardImage, type CardImageStorageContext } from '@/lib/storageImages';
import { useToastStore } from '@/stores/useToastStore';
import { compressImage, cn, parseInertHtml } from '@/lib/utils';

interface TipTapEditorProps {
  content: string;
  onUpdate: (html: string) => void;
  placeholder?: string;
  className?: string;
  imageUploadContext?: CardImageStorageContext;
  /** Put the cursor in this editor when it opens. */
  autoFocus?: boolean;
  /** Receives an image that finished uploading after this editor closed. */
  onLateImage?: (imageHtml: string) => void;
}

interface DocRange {
  from: number;
  to: number;
}

const PASTEABLE_IMAGE_SRC = /^(https?:|data:image\/)/i;

/** Word and some sites paste images that point at local files, which would
 *  only ever show as broken pictures. */
function dropUnusableImages(html: string): string {
  if (!/<img\b/i.test(html)) return html;
  const root = parseInertHtml(html);
  root.querySelectorAll('img').forEach((img) => {
    if (!PASTEABLE_IMAGE_SRC.test(img.getAttribute('src') ?? '')) img.remove();
  });
  return root.innerHTML;
}

function hasReadableText(html: string): boolean {
  const root = parseInertHtml(html);
  root.querySelectorAll('style, script, title').forEach((el) => el.remove());
  return Boolean(root.textContent?.trim());
}

function imageFilesFrom(data: DataTransfer | null): File[] {
  return Array.from(data?.files ?? []).filter((f) => f.type.startsWith('image/'));
}

export function TipTapEditor({
  content,
  onUpdate,
  placeholder = 'Type here...',
  className,
  imageUploadContext,
  autoFocus = false,
  onLateImage,
}: TipTapEditorProps) {
  // What the parent and the editor last agreed on, plus edits already sent to
  // the parent that have not come back as `content` yet.
  const syncedHtml = useRef(content);
  const sentHtml = useRef<string[]>([]);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({}),
      Image.configure({
        inline: true,
        allowBase64: true,
      }),
      Highlight,
      Placeholder.configure({
        placeholder,
      }),
    ],
    content,
    autofocus: autoFocus ? 'end' : false,
    onUpdate: ({ editor: e }) => {
      const html = e.getHTML();
      sentHtml.current.push(html);
      onUpdate(html);
    },
    editorProps: {
      transformPastedHTML: dropUnusableImages,
      handlePaste: (view, event) => {
        const files = imageFilesFrom(event.clipboardData);
        if (files.length === 0) return false;
        // Word and Excel put a picture of the copied text on the clipboard too.
        // Only take the picture when there is no real text to paste.
        if (hasReadableText(event.clipboardData?.getData('text/html') ?? '')) return false;

        event.preventDefault();
        const { from, to } = view.state.selection;
        void insertImages(files, { from, to });
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        // Dragging a picture that is already in the card also carries a file.
        if (moved || view.dragging) return false;
        const files = imageFilesFrom(event.dataTransfer);
        if (files.length === 0) return false;

        event.preventDefault();
        const pos =
          view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ??
          view.state.selection.to;
        void insertImages(files, { from: pos, to: pos });
        return true;
      },
    },
  });

  // Preparing an image takes a moment, so `range` is mapped through any typing
  // that happens meanwhile instead of using wherever the cursor ends up.
  async function insertImages(files: File[], range: DocRange) {
    if (!editor) return;
    const target = editor;
    let { from, to } = range;
    const track = ({ transaction }: { transaction: Editor['state']['tr'] }) => {
      from = transaction.mapping.map(from, 1);
      to = Math.max(from, transaction.mapping.map(to, -1));
    };
    target.on('transaction', track);

    try {
      for (const file of files) {
        let src: string;
        try {
          src = await prepareImage(file, imageUploadContext);
        } catch {
          useToastStore
            .getState()
            .addToast('error', 'That image could not be added. Try a JPG or PNG file.');
          continue;
        }

        if (target.isDestroyed) {
          onLateImage?.(`<p><img src="${src}"></p>`);
          continue;
        }
        const { state, view } = target;
        view.dispatch(
          state.tr.replaceRangeWith(from, to, state.schema.nodes.image.create({ src })),
        );
        // The mapping collapses the replaced range, so the next image follows.
      }
    } finally {
      target.off('transaction', track);
    }
  }

  const handleImageUpload = () => {
    if (!editor) return;
    // Insert after the selection: replacing it would delete the selected words.
    const { to } = editor.state.selection;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = () => {
      if (!input.files?.length || editor.isDestroyed) return;
      editor.commands.focus();
      void insertImages(Array.from(input.files), { from: to, to });
    };
    input.click();
  };

  // Take in changes made outside this editor. Text this editor sent up can come
  // back a keystroke late, and writing that back would drop the newer typing.
  useEffect(() => {
    if (content === sentHtml.current.at(-1)) sentHtml.current = [];
    if (!editor || content === syncedHtml.current) return;
    syncedHtml.current = content;

    const echo = sentHtml.current.lastIndexOf(content);
    if (echo !== -1) {
      sentHtml.current.splice(0, echo + 1);
      return;
    }
    sentHtml.current = [];
    if (content === editor.getHTML()) return;

    const { from, to } = editor.state.selection;
    editor.commands.setContent(content, { emitUpdate: false });
    const max = editor.state.doc.content.size;
    editor.commands.setTextSelection({ from: Math.min(from, max), to: Math.min(to, max) });
  });

  // The editor does not re-render React on its own, so the toolbar subscribes.
  const toolbar = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e?.isActive('bold') ?? false,
      italic: e?.isActive('italic') ?? false,
      strike: e?.isActive('strike') ?? false,
      highlight: e?.isActive('highlight') ?? false,
      canUndo: e?.can().undo() ?? false,
      canRedo: e?.can().redo() ?? false,
    }),
  });

  if (!editor) return null;

  return (
    <div className={cn('relative', className)}>
      <BubbleMenu
        editor={editor}
        className="flex items-center gap-0.5 rounded-lg p-1"
        style={{
          background: 'var(--color-surface)',
          border: '1px solid var(--color-border)',
          boxShadow: 'var(--shadow-md)',
        }}
      >
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleBold().run()}
          active={toolbar?.bold}
          title="Bold"
        >
          <Bold size={16} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleItalic().run()}
          active={toolbar?.italic}
          title="Italic"
        >
          <Italic size={16} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleStrike().run()}
          active={toolbar?.strike}
          title="Strikethrough"
        >
          <Strikethrough size={16} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleHighlight().run()}
          active={toolbar?.highlight}
          title="Highlight"
        >
          <Highlighter size={16} />
        </ToolbarButton>
        <div
          className="w-px h-5 mx-1"
          style={{ background: 'var(--color-border)' }}
        />
        <ToolbarButton onClick={handleImageUpload} title="Insert image">
          <ImagePlus size={16} />
        </ToolbarButton>
        <div
          className="w-px h-5 mx-1"
          style={{ background: 'var(--color-border)' }}
        />
        <ToolbarButton
          onClick={() => editor.chain().focus().undo().run()}
          disabled={!toolbar?.canUndo}
          title="Undo"
        >
          <Undo2 size={16} />
        </ToolbarButton>
        <ToolbarButton
          onClick={() => editor.chain().focus().redo().run()}
          disabled={!toolbar?.canRedo}
          title="Redo"
        >
          <Redo2 size={16} />
        </ToolbarButton>
      </BubbleMenu>

      {/* The bubble menu needs selected text, so an empty side gets its own
          picture button, on the row of the Term/Definition label. */}
      <button
        type="button"
        onClick={handleImageUpload}
        title="Insert image"
        aria-label="Insert image"
        className="tap-area absolute! right-0 -top-6 flex items-center justify-center w-6 h-6 rounded cursor-pointer"
        style={{ background: 'transparent', border: 'none', color: 'var(--color-text-tertiary)' }}
      >
        <ImagePlus size={14} />
      </button>

      <EditorContent
        editor={editor}
        className="prose prose-sm max-w-none min-h-[3.75rem] break-words [overflow-wrap:anywhere] p-3 focus-within:outline-none editor-content"
        style={{
          color: 'var(--color-text)',
          fontFamily: 'var(--font-sans)',
        }}
      />
    </div>
  );
}

async function prepareImage(file: File, context?: CardImageStorageContext): Promise<string> {
  if (context && isStorageImageUploadsEnabled()) {
    try {
      return await uploadCardImage(file, context);
    } catch {
      // Offline or upload refused: keep the image inside the card instead.
    }
  }
  return compressImage(file);
}

function ToolbarButton({
  children,
  onClick,
  active,
  disabled,
  title,
}: {
  children: React.ReactNode;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={cn(
        'flex items-center justify-center w-7 h-7 rounded cursor-pointer transition-colors',
        disabled && 'opacity-30 pointer-events-none',
      )}
      style={{
        background: active ? 'var(--color-muted)' : 'transparent',
        color: active ? 'var(--color-primary)' : 'var(--color-text-secondary)',
        border: 'none',
      }}
    >
      {children}
    </button>
  );
}
