import { PART_SIZE_BYTES } from './videos.constants';

export function partCount(sizeBytes: number): number {
  return Math.ceil(sizeBytes / PART_SIZE_BYTES);
}

/** Every part has the full size except the last, which holds the remainder. */
export function partSize(sizeBytes: number, partNumber: number): number {
  return partNumber < partCount(sizeBytes)
    ? PART_SIZE_BYTES
    : sizeBytes - PART_SIZE_BYTES * (partCount(sizeBytes) - 1);
}
