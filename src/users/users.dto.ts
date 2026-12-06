import { IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

// Either link an existing scholar profile (scholarId) or create/approve one (name, biography)
export class MakeScholarDto {
  @IsOptional() @IsUUID('4', { message: 'Invalid scholar ID' })
  scholarId?: string;

  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) @trim()
  name?: string;

  @IsOptional() @IsString() @MaxLength(2000) @trim()
  biography?: string;
}
