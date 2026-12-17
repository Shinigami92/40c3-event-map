import { useMediaQuery } from '@vueuse/core';

/**
 * "Tap" with a finger, "click" with a mouse: for texts that tell the user what to do. The app
 * is made for phones, but it is also used on computers, where "tap" reads wrong.
 */
export function useTapWord() {
  const coarse = useMediaQuery('(pointer: coarse)');
  return {
    tap: computed(() => (coarse.value ? 'tap' : 'click')),
    Tap: computed(() => (coarse.value ? 'Tap' : 'Click')),
  };
}
