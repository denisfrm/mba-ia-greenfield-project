import { titleFromFilename } from './video-title.util';

describe('titleFromFilename', () => {
  it.each([
    ['holiday.mp4', 'holiday'],
    ['trip.part.1.webm', 'trip.part.1'],
    ['no extension', 'no extension'],
    ['.mp4', '.mp4'],
  ])('UP-07 turns %s into %s', (filename, title) => {
    expect(titleFromFilename(filename)).toBe(title);
  });

  it('UP-07 cuts the title to 100 characters', () => {
    expect(titleFromFilename(`${'a'.repeat(150)}.mp4`)).toBe('a'.repeat(100));
  });

  it('UP-07 never cuts a character in half', () => {
    expect(titleFromFilename(`${'🎬'.repeat(150)}.mp4`)).toBe('🎬'.repeat(100));
  });
});
