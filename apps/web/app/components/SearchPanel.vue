<script setup lang="ts">
/*
 * One search over everything with a place on the map: friends, rooms and other places, and
 * talks. Choosing a result shows it on the map with its card. The schedule keeps its own
 * search, which lists every matching talk.
 */
import type { FriendView } from '@event-map/positioning';
import { searchEvents, type MappedSchedule, type ScheduleEvent } from '@event-map/schedule';
import { searchLocations, type LocationMatch, type VenueModel } from '@event-map/venue-model';

const props = defineProps<{
  model: VenueModel;
  schedule: MappedSchedule | null;
  friends: FriendView[];
  now: number;
  roomNames: ReadonlyMap<string, string>;
  format: { range(event: ScheduleEvent): string; day(at: string): string };
  levelName: (levelId: string) => string;
  time: (at: number) => string;
  /** `position`: places only, to say where the user is ("I'm near…"). Default `find`. */
  purpose?: 'find' | 'position';
  /** For `position`: whether a place has a spot on the map to stand at. */
  usable?: (locationId: string) => boolean;
}>();
const emit = defineEmits<{
  location: [id: string];
  event: [event: ScheduleEvent];
  friend: [id: string];
  close: [];
}>();

/** Rows per group before "Show all", and with it. */
const FEW = 5;
const MANY = 60;
const KIND: Record<LocationMatch['kind'], string> = {
  space: 'Room',
  area: 'Area',
  poi: 'Point of interest',
};

const query = ref('');
const terms = computed(() => query.value.trim());
type Group = 'places' | 'talks';
const expanded = ref<Group | null>(null);
watch(terms, () => (expanded.value = null));
const shown = (group: Group) => (expanded.value === group ? MANY : FEW);

const forPosition = computed(() => props.purpose === 'position');
const friendMatches = computed(() => {
  const words = terms.value.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length || forPosition.value) return [];
  return props.friends.filter((friend) => {
    const name = friend.profile.name.toLocaleLowerCase();
    return words.every((word) => name.includes(word));
  });
});
const places = computed(() => {
  const found = searchLocations(props.model, terms.value, MANY);
  const usable = props.usable;
  return forPosition.value && usable ? found.filter((p) => usable(p.locationId)) : found;
});
/** Talks that have not ended first, each part in the order of the schedule. */
const talks = computed(() => {
  if (!props.schedule || !terms.value || forPosition.value) return [];
  const found = searchEvents(props.schedule, terms.value, props.roomNames);
  const over = (event: ScheduleEvent) => Date.parse(event.end) <= props.now;
  return [...found.filter((e) => !over(e)), ...found.filter(over)];
});
const total = computed(() => friendMatches.value.length + places.value.length + talks.value.length);

function chooseFirst() {
  const friend = friendMatches.value[0];
  const place = places.value[0];
  const talk = talks.value[0];
  if (friend) emit('friend', friend.profile.id);
  else if (place) emit('location', place.locationId);
  else if (talk) emit('event', talk);
}

const input = useTemplateRef<HTMLInputElement>('input');
onMounted(() => input.value?.focus());
</script>

<template>
  <section class="search" aria-label="Search">
    <div class="head">
      <input
        ref="input"
        v-model="query"
        type="search"
        enterkeyhint="search"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        :placeholder="
          forPosition ? 'Where are you? A room, a hall…' : 'Search places, talks, friends…'
        "
        :aria-label="
          forPosition ? 'Search the place you are at' : 'Search places, talks and friends'
        "
        @keydown.enter.prevent="chooseFirst"
        @keydown.esc="emit('close')"
      />
      <button class="close" aria-label="Close search" @click="emit('close')">×</button>
    </div>
    <p v-if="!terms" class="hint">
      <template v-if="forPosition">
        Name a room or place you are at or next to. Your position is set there, to about 20 m, only
        on this device.
      </template>
      <template v-else>
        Find a room, a place, a talk, a speaker or a friend and see it on the map.
      </template>
    </p>
    <p v-else-if="!total" class="hint" role="status">Nothing found for “{{ terms }}”.</p>
    <div v-else class="results">
      <section v-if="friendMatches.length" aria-label="Friends found">
        <h3>Friends</h3>
        <ul>
          <li v-for="friend in friendMatches.slice(0, MANY)" :key="friend.profile.id">
            <button class="row" :class="friend.status" @click="emit('friend', friend.profile.id)">
              <i class="swatch" :style="{ background: hexColor(friend.profile.color) }" />
              <span class="text">
                <span class="name" dir="auto">{{ friend.profile.name }}</span>
                <span class="detail">{{ friendStatusText(friend, { levelName, time }) }}</span>
              </span>
            </button>
          </li>
        </ul>
      </section>
      <section v-if="places.length" aria-label="Places found">
        <h3>{{ forPosition ? 'I am near' : 'Places' }}</h3>
        <ul>
          <li v-for="place in places.slice(0, shown('places'))" :key="place.locationId">
            <button class="row" @click="emit('location', place.locationId)">
              <span class="text">
                <span class="name">{{ place.name }}</span>
                <span class="detail"
                  >{{ place.group ?? KIND[place.kind] }} · {{ levelName(place.levelId) }}</span
                >
              </span>
            </button>
          </li>
        </ul>
        <button v-if="places.length > shown('places')" class="more" @click="expanded = 'places'">
          Show {{ places.length === MANY ? `the first ${MANY}` : `all ${places.length}` }} places
        </button>
      </section>
      <section v-if="talks.length" aria-label="Talks found">
        <h3>Talks</h3>
        <ul>
          <EventListItem
            v-for="event in talks.slice(0, shown('talks'))"
            :key="event.guid"
            :event="event"
            :now="now"
            :format="format"
            show-day
            :detail="roomNames.get(event.roomGuid)"
            :unmapped="!schedule?.roomLocations[event.roomGuid]"
            @select="emit('event', $event)"
          />
        </ul>
        <button v-if="talks.length > shown('talks')" class="more" @click="expanded = 'talks'">
          Show
          {{ talks.length > MANY ? `the first ${MANY} of ${talks.length}` : `all ${talks.length}` }}
          talks
        </button>
      </section>
    </div>
  </section>
</template>

<style scoped>
/* As high as its results, up to the column: the rest of the map stays free. */
.search {
  flex: 0 1 auto;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.head {
  display: flex;
  gap: 0.4rem;
}
input {
  flex: 1;
  min-width: 0;
  font: inherit;
  padding: 0.4rem 0.6rem;
  border-radius: calc(6px * var(--rounding));
  border: 1px solid var(--tint-3);
  background: var(--color-well);
  color: inherit;
}
.close {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: var(--text-2xl);
  cursor: pointer;
}
.hint {
  margin: 0.5rem 0 0.15rem;
  font-size: var(--text-md);
  opacity: 0.75;
}
.results {
  margin-top: 0.4rem;
  min-height: 0;
  overflow-y: auto;
}
h3 {
  margin: 0.5rem 0 0.15rem;
  font-size: var(--text-xs);
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  opacity: 0.6;
}
section:first-child > h3 {
  margin-top: 0.1rem;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
.row {
  width: 100%;
  display: flex;
  gap: 0.6rem;
  align-items: center;
  border: 0;
  border-radius: calc(6px * var(--rounding));
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  padding: 0.35rem 0.4rem;
  cursor: pointer;
}
@media (hover: hover) {
  .row:hover {
    background: var(--tint-1);
  }
}
.text {
  display: grid;
  min-width: 0;
}
.name {
  font-weight: 500;
}
.detail {
  font-size: var(--text-sm);
  opacity: 0.65;
}
.swatch {
  width: 0.8rem;
  height: 0.8rem;
  border-radius: 50%;
  flex: none;
}
.last-known .swatch {
  opacity: 0.45;
}
.hidden .swatch {
  background: transparent !important;
  border: 1px solid var(--tint-5);
}
.more {
  border: 0;
  padding: 0.3rem 0.4rem;
  background: none;
  color: var(--color-link);
  font: inherit;
  font-size: var(--text-md);
  cursor: pointer;
}
</style>
