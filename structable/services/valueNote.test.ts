import { describe, expect, it } from 'vitest';
import { columnOfValueNoteField, storedValueNote, valueNoteField, valueNoteOf } from './valueNote';

describe('value notes', () => {
  it('are kept beside the value, in a field of the cell’s column', () => {
    expect(valueNoteField('done')).toBe('done__value_note');
    expect(columnOfValueNoteField('done__value_note')).toBe('done');
    expect(columnOfValueNoteField('done__formula')).toBeUndefined();
  });

  it('are read from the row, blank ones as none', () => {
    expect(valueNoteOf({ done: true, done__value_note: '<b>the docs</b> say so' }, 'done')).toBe('<b>the docs</b> say so');
    expect(valueNoteOf({ done: true, done__value_note: '<b> </b>&nbsp;<br>' }, 'done')).toBeUndefined();
    expect(valueNoteOf({ done: true }, 'done')).toBeUndefined();
    expect(valueNoteOf({ done: true, done__value_note: 5 }, 'done')).toBeUndefined();
  });

  it('a picture alone is a note; an emptied note is stored as none', () => {
    expect(storedValueNote('<img src="x.png">')).toBe('<img src="x.png">');
    expect(storedValueNote(' <br> ')).toBeNull();
    expect(storedValueNote('because')).toBe('because');
  });
});
