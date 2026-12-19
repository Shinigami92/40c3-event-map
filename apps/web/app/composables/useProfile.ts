import { NO_PROFILE, changedProfile, type OwnProfile } from '@event-map/identity';

/*
 * This user's own display name and avatar (SPEC.md §9; docs/CRYPTOGRAPHY.md, "Profile").
 * Both are optional. They are kept on this device and go, end to end encrypted, only to
 * friends verified on both sides (`useLocationFeed` sends them).
 */

const KEY = 'event-map:profile';

function read(): OwnProfile {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? 'null') as unknown;
    if (
      value &&
      typeof value === 'object' &&
      'version' in value &&
      Number.isSafeInteger(value.version) &&
      (value.version as number) > 0 &&
      'name' in value &&
      typeof value.name === 'string' &&
      'avatar' in value &&
      Number.isSafeInteger(value.avatar)
    ) {
      return {
        version: value.version as number,
        name: value.name,
        avatar: value.avatar as number,
      };
    }
  } catch {
    // Unreadable: as if never set.
  }
  return NO_PROFILE;
}

function setup() {
  const own = shallowRef<OwnProfile>(read());

  function store(profile: OwnProfile) {
    own.value = profile;
    localStorage.setItem(KEY, JSON.stringify(profile));
  }

  /** `invalid`: a name friends' devices would refuse; nothing was changed. */
  function save(change: { name: string; avatar: number }): 'saved' | 'unchanged' | 'invalid' {
    const next = changedProfile(own.value, change);
    if (!next) return 'invalid';
    if (next === own.value) return 'unchanged';
    store(next);
    return 'saved';
  }

  /** After the identity was deleted. */
  function forget() {
    localStorage.removeItem(KEY);
    own.value = NO_PROFILE;
  }

  return { own: readonly(own), save, replace: store, forget };
}

let shared: ReturnType<typeof setup> | null = null;

export function useProfile() {
  shared ??= setup();
  return shared;
}
