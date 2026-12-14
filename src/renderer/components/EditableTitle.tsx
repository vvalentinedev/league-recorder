import { useState, type ReactNode } from 'react';

interface Props {
  /** The current name ('' when there is none). */
  value: string;
  /** Shown greyed in the box while it's empty: what shows without a name. */
  placeholder?: string;
  /** Saves the new name; '' clears it. Rejecting keeps the box open. */
  onRename: (title: string) => Promise<void>;
  className?: string;
  children: ReactNode;
}

/** Shows `children`; double-click turns it into a text box. Enter or leaving the box saves, Esc cancels. */
export function EditableTitle({ value, placeholder, onRename, className, children }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const commit = async () => {
    if (draft === null || saving) return;
    if (draft.trim() === value.trim()) {
      setDraft(null);
      return;
    }
    setSaving(true);
    try {
      await onRename(draft.trim());
      setDraft(null);
    } catch {
      /* the caller shows the error; keep the box open */
    } finally {
      setSaving(false);
    }
  };

  if (draft === null) {
    return (
      <span
        className={`editable${className ? ` ${className}` : ''}`}
        title="Double-click to rename"
        onDoubleClick={(e) => {
          e.stopPropagation();
          setDraft(value);
        }}
      >
        {children}
      </span>
    );
  }

  return (
    <input
      className="rename-input"
      autoFocus
      value={draft}
      maxLength={100}
      placeholder={placeholder}
      disabled={saving}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') void commit();
        else if (e.key === 'Escape') setDraft(null);
      }}
    />
  );
}
