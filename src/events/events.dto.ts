import { IsString, IsNotEmpty, IsOptional, IsDateString, MaxLength, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';

const trim = ({ value }: { value: any }) => (typeof value === 'string' ? value.trim() : value);

export class CreateEventDto {
  @IsString() @IsNotEmpty() @MinLength(1) @MaxLength(200)
  @Transform(trim)
  title: string;

  @IsOptional() @IsString() @MaxLength(2000)
  @Transform(trim)
  description?: string;

  @IsDateString({}, { message: 'date must be a valid ISO 8601 date' })
  date: string;
}
