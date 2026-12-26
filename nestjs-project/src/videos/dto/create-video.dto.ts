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

/**
 * Matches what PostgreSQL stores: it refuses a NUL, and its length counts code
 * points, while `@MaxLength` counts an emoji with a variation selector as one.
 */
const storableText = (maxLength: number) =>
  new RegExp(`^\\P{Cc}{0,${maxLength}}$`, 'u');

const storableTextMessage = (maxLength: number) =>
  `$property must have at most ${maxLength} characters and no control characters`;

export class CreateVideoDto {
  /** Name of the file being uploaded. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_FILENAME_LENGTH)
  @Matches(storableText(MAX_FILENAME_LENGTH), {
    message: storableTextMessage(MAX_FILENAME_LENGTH),
  })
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
  @Matches(storableText(MAX_TITLE_LENGTH), {
    message: storableTextMessage(MAX_TITLE_LENGTH),
  })
  title?: string;
}
