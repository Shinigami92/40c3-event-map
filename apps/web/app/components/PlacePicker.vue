<script setup lang="ts">
/*
 * "Choose a place": the user says where they are by picking a place from a list, instead of
 * finding their spot on the map. Unlike the search it only sets the position, and it looks the
 * part: a title that asks, the blue of the own position, and "I'm here" on every row. Before
 * anything is typed it offers the places around the last position, or the large rooms of the
 * floor shown.
 */
import {
  anchorRadius,
  nearbyLocations,
  searchLocations,
  type LocationIndex,
  type LocationMatch,
  type Point2D,
  type VenueModel,
} from '@event-map/venue-model';
import IconPin from '~icons/lucide/map-pin';

const props = defineProps<{
  model: VenueModel;
  locations: LocationIndex;
  /** The floor shown on the map. */
  floorId: string | null;
  floorIdOf: (levelId: string) => string;
  /** The current position, if there is one. */
  origin: { levelId: string; point: Point2D } | null;
  /** The place the user already chose and still is at: not suggested again. */
  currentPlace: string | null;
  levelName: (levelId: string) => string;
  /** A route waits for the position. */
  routing: boolean;
}>();
const emit = defineEmits<{ choose: [locationId: string]; tap: []; close: [] }>();

const SUGGESTED = 12;
const FOUND = 60;
const KIND: Record<LocationMatch['kind'], string> = {
  space: 'Room',
  area: 'Area',
  poi: 'Point of interest',
};

const { Tap } = useTapWord();
const sharing = useSharing();
const audience = computed(() => (sharing.active.value ? sharing.audience.value.length : 0));

const query = ref('');
const terms = computed(() => query.value.trim());

/** Large rooms first, then by name: a dozen of them is a list one reads, not a ranking. */
const largeRooms = computed(() =>
  props.model.spaces
    .flatMap((space): (LocationMatch & { radius: number })[] => {
      const anchor = props.locations.anchor(space.id);
      const radius = anchor && anchorRadius(anchor);
      if (!space.name || !radius || props.floorIdOf(space.levelId) !== props.floorId) return [];
      return [
        {
          locationId: space.id,
          kind: 'space',
          name: space.name,
          group: undefined,
          levelId: space.levelId,
          radius,
        },
      ];
    })
    .sort((a, b) => b.radius - a.radius)
    .slice(0, SUGGESTED)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
);
const suggestions = computed(() => {
  const origin = props.origin;
  if (!origin) return largeRooms.value;
  const floor = props.floorIdOf(origin.levelId);
  return nearbyLocations(
    props.model,
    props.locations,
    (levelId) => props.floorIdOf(levelId) === floor,
    origin.point,
    SUGGESTED + 1,
  )
    .filter((place) => place.locationId !== props.currentPlace)
    .slice(0, SUGGESTED);
});
const places = computed(() =>
  terms.value
    ? searchLocations(props.model, terms.value, FOUND).filter((place) =>
        props.locations.anchor(place.locationId),
      )
    : suggestions.value,
);
const heading = computed(() => {
  if (terms.value) return 'Places found';
  if (props.origin) return 'Around your last position';
  return props.floorId ? `Rooms on ${props.levelName(props.floorId)}` : 'Rooms';
});

/** Only for a typed name: Enter on the empty field must not move the user. */
function chooseFirst() {
  const first = places.value[0];
  if (terms.value && first) emit('choose', first.locationId);
}
</script>

<template>
  <section class="picker" aria-labelledby="picker-title" @keydown.esc="emit('close')">
    <header>
      <span class="pin" aria-hidden="true"><IconPin /></span>
      <h2 id="picker-title">Where are you?</h2>
      <button class="close" aria-label="Close" @click="emit('close')">×</button>
    </header>
    <p class="hint">
      {{ routing ? 'The route starts at the place you choose.' : 'Choose the place you are at.' }}
      <template v-if="audience">
        {{ audience === 1 ? '1 friend sees' : `${audience} friends see` }} your new position.
      </template>
    </p>
    <input
      v-model="query"
      type="search"
      enterkeyhint="done"
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      placeholder="I'm at… (room, hall, assembly)"
      aria-label="Name of the place you are at"
      @keydown.enter.prevent="chooseFirst"
    />
    <div class="results">
      <p v-if="terms && !places.length" class="hint" role="status">
        No place found for “{{ terms }}”.
      </p>
      <template v-else-if="places.length">
        <h3>{{ heading }}</h3>
        <ul>
          <li v-for="place in places" :key="place.locationId">
            <button class="row" @click="emit('choose', place.locationId)">
              <span class="text">
                <span class="name">{{ place.name }}</span>
                <span class="detail"
                  >{{ place.group ?? KIND[place.kind] }} · {{ levelName(place.levelId) }}</span
                >
              </span>
              <span class="here"><IconPin aria-hidden="true" />I'm here</span>
            </button>
          </li>
        </ul>
      </template>
    </div>
    <button class="tap" @click="emit('tap')">{{ Tap }} my spot on the map instead</button>
  </section>
</template>

<style scoped>
/* As high as its list, up to the column. */
.picker {
  flex: 0 1 auto;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-color: var(--color-self);
  border-top-width: 3px;
}
header {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.pin {
  display: grid;
  place-items: center;
  flex: none;
  width: 1.9rem;
  height: 1.9rem;
  border-radius: 50%;
  background: var(--color-self);
  color: var(--color-white);
}
h2 {
  flex: 1;
  margin: 0;
  font-size: var(--text-xl);
}
.close {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: var(--text-2xl);
  cursor: pointer;
}
.hint {
  margin: 0.3rem 0 0.5rem;
  font-size: var(--text-md);
  opacity: 0.8;
}
input {
  flex: none;
  min-width: 0;
  font: inherit;
  padding: 0.4rem 0.6rem;
  border-radius: calc(6px * var(--rounding));
  border: 1px solid var(--color-self);
  background: var(--color-well);
  color: inherit;
}
.results {
  margin-top: 0.4rem;
  min-height: 0;
  overflow-y: auto;
}
h3 {
  margin: 0.2rem 0 0.15rem;
  font-size: var(--text-xs);
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  opacity: 0.6;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
li + li {
  border-top: 1px solid var(--tint-1);
}
.row {
  width: 100%;
  display: flex;
  gap: 0.6rem;
  align-items: center;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  padding: 0.4rem 0.2rem;
  cursor: pointer;
}
@media (hover: hover) {
  .row:hover {
    background: var(--tint-1);
  }
}
.text {
  flex: 1;
  display: grid;
  min-width: 0;
  overflow-wrap: anywhere;
}
.name {
  font-weight: 500;
}
.detail {
  font-size: var(--text-sm);
  opacity: 0.65;
}
.here {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  border: 1px solid color-mix(in srgb, var(--color-self) 70%, transparent);
  border-radius: calc(6px * var(--rounding));
  padding: 0.25rem 0.5rem;
  color: var(--color-link);
  font-size: var(--text-sm);
  white-space: nowrap;
}
.tap {
  flex: none;
  margin-top: 0.5rem;
  border: 1px solid var(--tint-4);
  border-radius: calc(6px * var(--rounding));
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--text-base);
  padding: 0.35rem 0.8rem;
  cursor: pointer;
}
</style>
