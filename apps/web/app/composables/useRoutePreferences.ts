import { ref, watch } from 'vue';

/*
 * How routes are computed: step-free, and whether elevators may be used. An accessibility
 * preference, not location data, so it stays on this device (`localStorage`) across visits
 * and is never sent anywhere.
 */

export interface RoutePreferences {
  /** No stairs at all, including steps within a floor. */
  stepFree: boolean;
  /** Elevators are inferred from public map data and may be locked: opt-in. */
  elevators: boolean;
}

const KEY = 'event-map:route-preferences';
const DEFAULTS: RoutePreferences = { stepFree: false, elevators: false };

function load(): RoutePreferences {
  try {
    const value = JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as unknown;
    if (typeof value !== 'object' || value === null) return { ...DEFAULTS };
    const { stepFree, elevators } = value as Record<string, unknown>;
    return { stepFree: stepFree === true, elevators: elevators === true };
  } catch {
    return { ...DEFAULTS };
  }
}

export function useRoutePreferences() {
  const preferences = ref<RoutePreferences>(load());
  watch(
    preferences,
    (value) => {
      try {
        window.localStorage.setItem(KEY, JSON.stringify(value));
      } catch {
        // Storage can be unavailable (private mode); the preference then lasts this visit.
      }
    },
    { deep: true },
  );
  return preferences;
}
