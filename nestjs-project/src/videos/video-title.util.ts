import { parse } from 'path';
import { MAX_TITLE_LENGTH } from './videos.constants';

export function titleFromFilename(filename: string): string {
  // Counts whole characters, as PostgreSQL and the DTO do, so none is cut in half.
  return Array.from(parse(filename).name).slice(0, MAX_TITLE_LENGTH).join('');
}
