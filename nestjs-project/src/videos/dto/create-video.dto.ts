import { IsInt, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class CreateVideoDto {
  /** Name of the file being uploaded. */
  @IsString()
  @IsNotEmpty()
  filename: string;

  /** Exact size of the file in bytes. */
  @IsInt()
  size_bytes: number;

  /** Type of the file. */
  @IsString()
  content_type: string;

  /** Title of the video. Defaults to the filename without its extension. */
  @IsOptional()
  @IsString()
  title?: string;
}
