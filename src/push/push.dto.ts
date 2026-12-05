import {
  IsString, IsNotEmpty, IsOptional, IsUrl, MaxLength, ValidateNested, IsDefined,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

const trim = ({ value }: { value: any }) => (typeof value === 'string' ? value.trim() : value);

// ── Subscribe / unsubscribe ─────────────────────────────────────────────
export class PushKeysDto {
  @IsString() @IsNotEmpty() @MaxLength(200)
  p256dh: string;

  @IsString() @IsNotEmpty() @MaxLength(200)
  auth: string;
}

export class SubscribeDto {
  @IsString() @IsUrl({ protocols: ['https'], require_protocol: true, require_tld: false }) @MaxLength(1000)
  endpoint: string;

  @IsDefined() @ValidateNested() @Type(() => PushKeysDto)
  keys: PushKeysDto;
}

export class UnsubscribeDto {
  @IsString() @IsNotEmpty() @MaxLength(1000)
  endpoint: string;
}

// ── Admin broadcast ─────────────────────────────────────────────────────
// Emptiness is checked in the controller to keep the { sent, error } shape.
export class BroadcastDto {
  @IsString() @MaxLength(100)
  @Transform(trim)
  title: string;

  @IsString() @MaxLength(500)
  @Transform(trim)
  message: string;

  @IsOptional() @IsString() @MaxLength(500)
  @Transform(trim)
  url?: string;
}
