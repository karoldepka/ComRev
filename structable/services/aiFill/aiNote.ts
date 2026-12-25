/**
 * The note an AI-filled value gets (the cell's value note, services/valueNote.ts): what the model said about it,
 * its sources (addresses, shown as links), and that the AI filled it, with which model. The model's words are
 * escaped: only the line breaks and the italics here are formatting.
 */

const escaped = (text: string): string => text
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function aiValueNote(note: string, sources: string[], modelName: string): string {
  const lines = [
    note.trim() ? escaped(note.trim()) : '',
    sources.length > 0 ? `Sources: ${sources.map(escaped).join(' ')}` : '',
    `<i>Filled by AI (${escaped(modelName)})</i>`,
  ];
  return lines.filter(Boolean).join('<br>');
}
