import { describe, expect, it } from 'vitest';
import { detectPlatform, installGuide, type Platform } from './platform.ts';

const UA = {
  // The user's iPhone, reporting Safari 27.2 on a frozen iOS version.
  iosSafari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1',
  iosChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.7499.92 Mobile/15E148 Safari/604.1',
  iosFirefox:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/146.0 Mobile/15E148 Safari/605.1.15',
  iosEdge:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/143.0.3650.75 Mobile/15E148 Safari/605.1.15',
  iosOpera:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1 OPT/6.2.0',
  iosInstagram:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 400.0.0.0.0 (iPhone15,2; iOS 18_7; de_DE)',
  iosWebView:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15',
  androidChrome:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
  androidSamsung:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36',
  androidFirefox: 'Mozilla/5.0 (Android 15; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0',
  androidOpera:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36 OPR/93.0.0.0',
  androidWebView:
    'Mozilla/5.0 (Linux; Android 15; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36',
  androidFacebook:
    'Mozilla/5.0 (Linux; Android 15; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/500.0.0.0;]',
  macSafari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15',
  macChrome:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  windowsEdge:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
  linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0',
};

const detect = (userAgent: string, touch = 0) =>
  detectPlatform({
    userAgent,
    platform: /Macintosh/.test(userAgent) ? 'MacIntel' : '',
    maxTouchPoints: touch,
  });

describe('detectPlatform', () => {
  it.each([
    ['iosSafari', 'ios', 'safari'],
    ['iosChrome', 'ios', 'chrome'],
    ['iosFirefox', 'ios', 'firefox'],
    ['iosEdge', 'ios', 'edge'],
    ['iosOpera', 'ios', 'opera'],
    ['iosInstagram', 'ios', 'in-app'],
    ['iosWebView', 'ios', 'in-app'],
    ['androidChrome', 'android', 'chrome'],
    ['androidSamsung', 'android', 'samsung'],
    ['androidFirefox', 'android', 'firefox'],
    ['androidOpera', 'android', 'opera'],
    ['androidWebView', 'android', 'in-app'],
    ['androidFacebook', 'android', 'in-app'],
    ['macSafari', 'mac', 'safari'],
    ['macChrome', 'mac', 'chrome'],
    ['windowsEdge', 'windows', 'edge'],
    ['linuxFirefox', 'linux', 'firefox'],
  ] as const)('%s', (name, os, browser) => {
    expect(detect(UA[name])).toMatchObject({ os, browser });
  });

  it('names the app of a built-in browser', () => {
    expect(detect(UA.iosInstagram).app).toBe('Instagram');
    expect(detect(UA.androidFacebook).app).toBe('Facebook');
  });

  it('tells an iPad from a Mac by touch', () => {
    expect(detect(UA.ipad, 5)).toMatchObject({ os: 'ios', browser: 'safari', mobile: true });
    expect(detect(UA.macSafari, 0)).toMatchObject({ os: 'mac', mobile: false });
  });
});

describe('installGuide', () => {
  const url = 'https://map.example.org/';
  const guide = (platform: Platform, canPrompt = false, standalone = false) =>
    installGuide(platform, { standalone, canPrompt, url });

  it('has nothing to do in the installed app', () => {
    expect(guide(detect(UA.iosSafari), false, true)).toEqual({ kind: 'installed' });
  });

  it('shows the Share menu steps in Safari and the browsers that can add to the Home Screen', () => {
    expect(guide(detect(UA.iosSafari))).toMatchObject({ kind: 'steps', prompt: false });
    const chrome = guide(detect(UA.iosChrome));
    expect(chrome).toMatchObject({ kind: 'steps' });
    expect(chrome.kind === 'steps' && chrome.note).toMatch(/Safari/);
  });

  it('sends Opera and app browsers on iOS to Safari', () => {
    expect(guide(detect(UA.iosOpera))).toMatchObject({
      kind: 'switch',
      to: 'Safari',
      openUrl: 'x-safari-https://map.example.org/',
    });
    const other = guide(
      detectPlatform({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1 Unknown/1.0',
      }),
    );
    expect(other.kind === 'steps').toBe(true);
    const instagram = guide(detect(UA.iosInstagram));
    expect(instagram.kind === 'switch' && instagram.reason).toMatch(/Instagram/);
  });

  it('offers the install dialog on Android when the browser has one', () => {
    expect(guide(detect(UA.androidChrome), true)).toMatchObject({ kind: 'steps', prompt: true });
    expect(guide(detect(UA.androidFirefox))).toMatchObject({ kind: 'steps', prompt: false });
  });

  it('sends app browsers on Android to Chrome', () => {
    expect(guide(detect(UA.androidFacebook))).toMatchObject({
      kind: 'switch',
      to: 'Chrome',
      openUrl: 'intent://map.example.org/#Intent;scheme=https;package=com.android.chrome;end',
    });
  });

  it('points computers to the phone, with local steps where the browser can install', () => {
    expect(guide(detect(UA.macSafari))).toMatchObject({
      kind: 'computer',
      steps: [expect.stringMatching(/Add to Dock/)],
    });
    expect(guide(detect(UA.windowsEdge), true)).toMatchObject({ kind: 'computer', prompt: true });
    expect(guide(detect(UA.linuxFirefox))).toMatchObject({ kind: 'computer', steps: [] });
  });
});
