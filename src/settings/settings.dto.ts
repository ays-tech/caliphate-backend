import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsISO8601, IsOptional, IsString,
  IsUrl, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested,
} from 'class-validator';

// '' clears a field; anything else must be a full http(s) link (never javascript: etc.)
const OptionalLink = () => (target: object, key: string) => {
  ValidateIf((o) => o[key] !== '')(target, key);
  IsUrl({ protocols: ['http', 'https'], require_protocol: true }, { message: `${key} must be a full link starting with https://` })(target, key);
  MaxLength(300)(target, key);
};

// Image fields: checked against the allowed locations in SettingsService
const ImageRef = () => (target: object, key: string) => {
  IsOptional()(target, key);
  IsString()(target, key);
  MaxLength(500)(target, key);
};

class BrandDto {
  @IsString() @MaxLength(60)  siteName!: string;
  @IsString() @MaxLength(24)  shortName!: string;
  @IsString() @MaxLength(60)  arabicName!: string;
  @IsString() @MaxLength(120) tagline!: string;
  @ImageRef() logoUrl!: string | null;
  @ImageRef() faviconUrl!: string | null;
  @ImageRef() shareImageUrl!: string | null;
}

class ContactDto {
  @ValidateIf((o) => o.email !== '') @IsEmail({}, { message: 'Contact email is not a valid address' }) @MaxLength(120)
  email!: string;
  @IsString() @MaxLength(40) @Matches(/^[0-9+()\-\s]*$/, { message: 'Phone may contain only digits, spaces, +, - and brackets' })
  phone!: string;
  @IsString() @Matches(/^(\d{7,15})?$/, { message: 'WhatsApp number: digits only with country code, e.g. 2348012345678' })
  whatsapp!: string;
  @IsString() @MaxLength(300) address!: string;
}

class SocialDto {
  @OptionalLink() facebook!: string;
  @OptionalLink() x!: string;
  @OptionalLink() instagram!: string;
  @OptionalLink() youtube!: string;
  @OptionalLink() tiktok!: string;
  @OptionalLink() telegram!: string;
  @OptionalLink() whatsappChannel!: string;
}

class HeroSlideDto {
  @IsString() @MaxLength(500) url!: string;
  @IsString() @MaxLength(200) credit!: string;
  @Matches(/^\d{1,3}% \d{1,3}%$/, { message: 'Slide position must look like "50% 50%"' }) position!: string;
}

class HeroDto {
  @IsString() @MaxLength(80)  heading!: string;
  @IsString() @MaxLength(300) subheading!: string;
  @Type(() => Number) @IsInt() @Min(3) @Max(60) intervalSeconds!: number;
  @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => HeroSlideDto)
  slides!: HeroSlideDto[];
}

class AnnouncementDto {
  @IsBoolean() enabled!: boolean;
  @IsString() @MaxLength(200) text!: string;
  // A page on this site (/books) or a full https link
  @ValidateIf((o) => o.linkUrl !== '')
  @Matches(/^(\/(?!\/)[^\s]*|https?:\/\/[^\s]+)$/, { message: 'Announcement link must start with / or https://' })
  @MaxLength(300)
  linkUrl!: string;
  @IsString() @MaxLength(40) linkLabel!: string;
  @IsIn(['gold', 'green', 'red', 'dark']) tone!: 'gold' | 'green' | 'red' | 'dark';
  @IsOptional() @IsISO8601() endsAt!: string | null;
}

export class UpdateSettingsDto {
  @ValidateNested() @Type(() => BrandDto)        brand!: BrandDto;
  @ValidateNested() @Type(() => ContactDto)      contact!: ContactDto;
  @ValidateNested() @Type(() => SocialDto)       social!: SocialDto;
  @ValidateNested() @Type(() => HeroDto)         hero!: HeroDto;
  @ValidateNested() @Type(() => AnnouncementDto) announcement!: AnnouncementDto;
}

export const UPLOAD_KINDS = ['logo', 'favicon', 'share', 'hero'] as const;
export type UploadKind = (typeof UPLOAD_KINDS)[number];
