// Shape and defaults of the site settings document. Defaults reproduce the
// site as it was before settings existed, so an empty table changes nothing.
// Image fields hold either an uploaded file URL (…/uploads/site/…) or a path
// served by the frontend itself (/images/…); null means "use the built-in one".

export interface HeroSlide {
  url:       string;
  credit:    string;        // shown in the corner while the photo is up ('' = none)
  position:  string;        // CSS object-position, e.g. "50% 50%"
}

export interface SiteSettingsData {
  brand: {
    siteName:      string;
    shortName:     string;   // compact name for the navigation bar
    arabicName:    string;
    tagline:       string;
    logoUrl:       string | null;
    faviconUrl:    string | null;
    shareImageUrl: string | null;
  };
  contact: {
    email:    string;
    phone:    string;
    whatsapp: string;       // international number, digits only, e.g. 2348012345678
    address:  string;
  };
  social: {
    facebook:  string;
    x:         string;
    instagram: string;
    youtube:   string;
    tiktok:    string;
    telegram:  string;
    whatsappChannel: string;
  };
  hero: {
    heading:          string;
    subheading:       string;
    intervalSeconds:  number;
    slides:           HeroSlide[];
  };
  announcement: {
    enabled:   boolean;
    text:      string;
    linkUrl:   string;
    linkLabel: string;
    tone:      'gold' | 'green' | 'red' | 'dark';
    endsAt:    string | null;  // ISO date; the banner hides itself after this
  };
}

export const DEFAULT_SETTINGS: SiteSettingsData = {
  brand: {
    siteName:      'CaliphateMakhtaba',
    shortName:     'CALIPHATE',
    arabicName:    'مكتبة الخلافة',
    tagline:       'Islamic Scholarly Library',
    logoUrl:       null,
    faviconUrl:    null,
    shareImageUrl: null,
  },
  contact: { email: '', phone: '', whatsapp: '', address: '' },
  social: {
    facebook: '', x: '', instagram: '', youtube: '', tiktok: '', telegram: '', whatsappChannel: '',
  },
  hero: {
    heading:    'CaliphateMakhtaba',
    subheading: 'A curated digital library preserving the works of Islamic scholars — books, manuscripts, and volumes for generations to come.',
    intervalSeconds: 8,
    slides: [
      // Gobarau Minaret, Katsina. Photo: Derric Evans, public domain (Wikimedia Commons)
      { url: '/images/hero-gobarau-minaret.jpg', credit: '', position: '62% 30%' },
      // First page of Nūr al-albāb by Shehu Usman dan Fodio, from the library's own collection
      { url: '/images/hero-manuscript.jpg', credit: '', position: '50% 50%' },
      // CC BY-SA 2.0: the licence requires the credit line
      { url: '/images/hero-conservation.jpg', credit: 'Photo: Mark Fischer, CC BY-SA 2.0, via Wikimedia Commons', position: '40% 55%' },
    ],
  },
  announcement: {
    enabled: false, text: '', linkUrl: '', linkLabel: '', tone: 'gold', endsAt: null,
  },
};

/** Stored document over the defaults, one section at a time (new fields get defaults). */
export function withDefaults(stored: any): SiteSettingsData {
  const s = stored && typeof stored === 'object' ? stored : {};
  const out: any = {};
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof SiteSettingsData)[]) {
    out[key] = { ...DEFAULT_SETTINGS[key], ...(s[key] && typeof s[key] === 'object' ? s[key] : {}) };
  }
  return out as SiteSettingsData;
}
