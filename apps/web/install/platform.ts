/*
 * Which device and browser the app runs in, and how to install it there (SPEC.md §17). The
 * user agent is only a hint: Brave on iOS looks like Safari, and browsers change their
 * menus. So every guide says what to look for, and the user can pick another browser.
 */

export type Os = 'ios' | 'android' | 'mac' | 'windows' | 'linux' | 'chromeos' | 'other';
export type Browser =
  | 'safari'
  | 'chrome'
  | 'edge'
  | 'firefox'
  | 'opera'
  | 'samsung'
  | 'duckduckgo'
  | 'in-app'
  | 'other';

export interface Platform {
  os: Os;
  browser: Browser;
  /** A phone or tablet. */
  mobile: boolean;
  /** For `in-app`: the app whose built-in browser this is, when known. */
  app?: string;
}

export interface PlatformHints {
  userAgent: string;
  /** `navigator.platform`: iPadOS reports itself as a Mac, touch tells them apart. */
  platform?: string;
  maxTouchPoints?: number;
}

/** Built-in browsers of apps, by a token in their user agent. */
const IN_APP: [RegExp, string][] = [
  [/FBAN|FBAV|FB_IAB/, 'Facebook'],
  [/Instagram/, 'Instagram'],
  [/LinkedInApp/, 'LinkedIn'],
  [/Snapchat/, 'Snapchat'],
  [/musical_ly|BytedanceWebview|TikTok/, 'TikTok'],
  [/\bLine\//, 'LINE'],
  [/MicroMessenger/, 'WeChat'],
  [/Twitter/, 'X'],
  [/GSA\//, 'Google app'],
];

export function detectPlatform(hints: PlatformHints): Platform {
  const ua = hints.userAgent;
  const ios =
    /iPhone|iPad|iPod/.test(ua) ||
    (hints.platform === 'MacIntel' && (hints.maxTouchPoints ?? 0) > 1);
  const android = /Android/.test(ua);
  const os: Os = ios
    ? 'ios'
    : android
      ? 'android'
      : /CrOS/.test(ua)
        ? 'chromeos'
        : /Macintosh|Mac OS X/.test(ua)
          ? 'mac'
          : /Windows/.test(ua)
            ? 'windows'
            : /Linux|X11/.test(ua)
              ? 'linux'
              : 'other';
  const mobile = ios || android || /Mobile/.test(ua);
  const inApp = IN_APP.find(([token]) => token.test(ua));
  if (inApp) return { os, browser: 'in-app', mobile, app: inApp[1] };
  return { os, browser: browserOf(ua, os), mobile };
}

function browserOf(ua: string, os: Os): Browser {
  if (os === 'ios') {
    if (/CriOS\//.test(ua)) return 'chrome';
    if (/EdgiOS\//.test(ua)) return 'edge';
    if (/FxiOS\//.test(ua)) return 'firefox';
    if (/OPT\/|OPiOS\//.test(ua)) return 'opera';
    if (/DuckDuckGo\/|Ddg\//.test(ua)) return 'duckduckgo';
    // Safari names itself; a web view inside an app usually does not.
    return /Safari\//.test(ua) ? 'safari' : 'in-app';
  }
  if (os === 'android' && /; wv\)/.test(ua)) return 'in-app';
  if (/SamsungBrowser\//.test(ua)) return 'samsung';
  if (/OPR\/|Opera/.test(ua)) return 'opera';
  if (/Edg(A|e)?\//.test(ua)) return 'edge';
  if (/Firefox\/|FxiOS\//.test(ua)) return 'firefox';
  if (/DuckDuckGo\//.test(ua)) return 'duckduckgo';
  if (/Chrome\/|Chromium\//.test(ua)) return 'chrome';
  if (/Safari\//.test(ua) && /Version\//.test(ua)) return 'safari';
  return 'other';
}

export const browserName: Record<Browser, string> = {
  safari: 'Safari',
  chrome: 'Chrome',
  edge: 'Edge',
  firefox: 'Firefox',
  opera: 'Opera',
  samsung: 'Samsung Internet',
  duckduckgo: 'DuckDuckGo',
  'in-app': 'this browser',
  other: 'this browser',
};

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export type InstallGuide =
  /** Already running as the installed app. */
  | { kind: 'installed' }
  /** Steps in this browser. `prompt`: the browser offers its own install dialog. */
  | { kind: 'steps'; prompt: boolean; steps: string[]; note?: string }
  /** This browser cannot install: open the page in `to`. `openUrl` tries to hand it over. */
  | { kind: 'switch'; to: 'Safari' | 'Chrome'; reason: string; openUrl?: string }
  /** A computer: scan the code with the phone; `steps` install here too, where possible. */
  | { kind: 'computer'; prompt: boolean; steps: string[] };

export interface InstallContext {
  /** Running as an installed app (`display-mode: standalone`). */
  standalone: boolean;
  /** The browser fired `beforeinstallprompt`. */
  canPrompt: boolean;
  /** The page to install, `https://…`. */
  url: string;
}

const IOS_SHARE_STEPS = [
  'Tap the Share button, the square with an arrow up. Depending on the layout, it is in the toolbar, in the address bar or under ⋯.',
  'Choose Add to Home Screen. Scroll down the list if you do not see it.',
  'Keep "Open as Web App" on and tap Add.',
  'Open Event Map from your Home Screen. You can close this tab.',
];

export function installGuide(platform: Platform, context: InstallContext): InstallGuide {
  if (context.standalone) return { kind: 'installed' };
  const { os, browser } = platform;
  if (os === 'ios') {
    if (browser === 'safari') return { kind: 'steps', prompt: false, steps: IOS_SHARE_STEPS };
    if (browser === 'chrome' || browser === 'edge' || browser === 'firefox') {
      return {
        kind: 'steps',
        prompt: false,
        steps: [
          `Open ${browserName[browser]}'s Share menu: the square with an arrow up, in the address bar or the menu.`,
          'Choose Add to Home Screen.',
          'Open Event Map from your Home Screen. You can close this tab.',
        ],
        note: 'No "Add to Home Screen" in the menu? Open this page in Safari instead.',
      };
    }
    return {
      kind: 'switch',
      to: 'Safari',
      reason:
        browser === 'in-app'
          ? `This is the built-in browser of ${platform.app ?? 'an app'}, which cannot add apps to the Home Screen.`
          : `${capitalize(browserName[browser])} cannot add apps to the Home Screen.`,
      // Opens Safari from most browsers and app browsers on iOS 17 and later; not an
      // official API, so "Copy link" stays next to it.
      openUrl: `x-safari-${context.url}`,
    };
  }
  if (os === 'android') {
    if (browser === 'in-app') {
      const url = new URL(context.url);
      return {
        kind: 'switch',
        to: 'Chrome',
        reason: `This is the built-in browser of ${platform.app ?? 'an app'}, which cannot install apps.`,
        openUrl: `intent://${url.host}${url.pathname}${url.search}#Intent;scheme=https;package=com.android.chrome;end`,
      };
    }
    const menu = browser === 'samsung' ? 'menu (☰)' : 'menu (⋮)';
    return {
      kind: 'steps',
      prompt: context.canPrompt,
      steps: [
        `Open the browser's ${menu}.`,
        'Choose Install app, Add app to Home screen or Add to Home screen.',
        'Open Event Map from your home screen.',
      ],
    };
  }
  const steps =
    browser === 'safari' && os === 'mac'
      ? ['In the menu bar, choose File, then Add to Dock.']
      : browser === 'chrome' || browser === 'edge'
        ? [
            'Click the install icon at the right of the address bar, or open the menu and choose Install.',
          ]
        : [];
  return { kind: 'computer', prompt: context.canPrompt, steps };
}
