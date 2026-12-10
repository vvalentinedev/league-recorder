// A few line icons (16px, currentColor) so the UI needs no icon font or image assets.
import type { ReactNode } from 'react';

function Icon({ children, size = 16 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const BookmarkIcon = ({ filled = false }: { filled?: boolean }) => (
  <Icon>
    <path d="M4 2.5h8v11l-4-2.75-4 2.75z" fill={filled ? 'currentColor' : 'none'} />
  </Icon>
);

export const FolderIcon = () => (
  <Icon>
    <path d="M2 4.5v8h12v-7H7.5L6 4H2.5" />
  </Icon>
);

export const TrashIcon = () => (
  <Icon>
    <path d="M2.5 4h11M6 4V2.5h4V4M4 4l.75 9.5h6.5L12 4" />
  </Icon>
);

export const RefreshIcon = () => (
  <Icon>
    <path d="M13 8a5 5 0 1 1-1.5-3.55M13 2.5v3h-3" />
  </Icon>
);
