import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  Min,
} from 'class-validator';
import { MAX_PART_COUNT } from '../videos.constants';

export class CreatePartUrlsDto {
  /** Numbers of the parts to sign, starting at 1. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PART_COUNT)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  part_numbers: number[];
}
