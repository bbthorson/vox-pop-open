'use client';

import React from 'react';
import { Textarea } from '@/components/ui/textarea';

interface NotesInputProps {
  notes: string;
  setNotes: (notes: string) => void;
}

export function NotesInput({ notes, setNotes }: NotesInputProps) {
  return (
    <Textarea
      value={notes}
      onChange={(e) => setNotes(e.target.value)}
      placeholder="Add your notes here..."
    />
  );
}
