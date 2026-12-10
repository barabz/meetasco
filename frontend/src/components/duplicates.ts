import { createContext, useContext } from 'react';

export interface CardBrief {
  id: number; title: string; description: string; list_title: string; deadline: string | null;
  is_completed: boolean; is_archived: boolean; created_at: string;
  priority: { name: string; color: string; position: number } | null;
  labels: { id: number; name: string; color: string }[];
  members: { id: number; full_name: string; avatar_color: string }[];
  checklists: { title: string; items: number; done: number }[];
  comments: number; attachments: number;
}
export interface DuplicateFlag {
  id: number; score: number; reasons: string[]; status: 'pending' | 'merged' | 'dismissed';
  created_at: string; created_by: string | null; card: CardBrief; similar: CardBrief;
  breakdown?: { title_words: number; title_text: number; description: number | null };
  shared_title?: string[];
  shared_desc?: string[];
  /** card id → original words to highlight */
  highlight?: Record<string, { title: string[]; description: string[] }>;
}
export interface SimilarHit { score: number; reasons: string[]; card: CardBrief }

interface Ctx {
  /** card id → pending flags that involve it */
  flagged: Map<number, DuplicateFlag[]>;
  /** call after a card is created/renamed so the creator sees what it resembles */
  checkSimilar: (cardId: number, title: string) => void;
  /** whether the current user may merge/dismiss */
  canMerge: boolean;
  /** open the merge window for a pair */
  review: (f: DuplicateFlag) => void;
  /** open the Possible duplicates panel */
  openPanel: () => void;
}
export const DuplicatesContext = createContext<Ctx>({ flagged: new Map(), checkSimilar: () => {}, canMerge: false, review: () => {}, openPanel: () => {} });
export const useDuplicates = () => useContext(DuplicatesContext);
