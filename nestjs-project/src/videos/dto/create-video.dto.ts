import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  ACCEPTED_CONTENT_TYPES,
  MAX_FILENAME_LENGTH,
  MAX_TITLE_LENGTH,
  MAX_VIDEO_SIZE_BYTES,
} from '../videos.constants';

// PostgreSQL refuses a NUL in text, which would surface as a 500.
const NO_CONTROL_CHARACTERS = /^\P{Cc}*$/u;

export class CreateVideoDto {
  /** Name of the file being uploaded. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_FILENAME_LENGTH)
  @Matches(NO_CONTROL_CHARACTERS)
  filename: string;

  /** Exact size of the file in bytes. */
  @IsInt()
  @Min(1)
  @Max(MAX_VIDEO_SIZE_BYTES)
  size_bytes: number;

  /** Type of the file. */
  @IsIn(ACCEPTED_CONTENT_TYPES)
  content_type: string;

  /** Title of the video. Defaults to the filename without its extension. */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_TITLE_LENGTH)
  @Matches(NO_CONTROL_CHARACTERS)
  title?: string;
}
