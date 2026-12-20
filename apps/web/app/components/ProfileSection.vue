<script setup lang="ts">
import { AVATAR_SYMBOLS, avatarSymbol } from '@event-map/identity';

/*
 * This user's display name and avatar for their friends (SPEC.md §9; docs/CRYPTOGRAPHY.md,
 * "Profile"). Both are optional. They are encrypted on this device for each verified friend;
 * the server cannot read them.
 */
const identity = useIdentity();
const profile = useProfile();

const exists = computed(
  () => !['loading', 'creating', 'unsupported', 'none'].includes(identity.state.value),
);
const editing = ref(false);
const name = ref('');
const avatar = ref(0);
const invalid = ref(false);

function edit() {
  name.value = profile.own.value.name;
  avatar.value = profile.own.value.avatar;
  invalid.value = false;
  editing.value = true;
}

function save() {
  if (profile.save({ name: name.value, avatar: avatar.value }) === 'invalid') {
    invalid.value = true;
    return;
  }
  editing.value = false;
}
</script>

<template>
  <section v-if="exists" class="profile" aria-label="Your name for friends">
    <div v-if="!editing" class="line">
      <p v-if="profile.own.value.name || profile.own.value.avatar">
        <span class="muted">Friends see you as</span>
        {{ avatarSymbol(profile.own.value.avatar) }}
        <strong
          ><bdi>{{ profile.own.value.name || 'no name' }}</bdi></strong
        >
      </p>
      <p v-else class="muted">You have no name for friends: they see the name they gave you.</p>
      <button class="ui-link" @click="edit">
        {{ profile.own.value.name || profile.own.value.avatar ? 'Change' : 'Set a name' }}
      </button>
    </div>
    <form v-else @submit.prevent="save">
      <label for="own-name">Your name for friends (optional)</label>
      <input id="own-name" v-model="name" dir="auto" autocomplete="off" placeholder="No name" />
      <p v-if="invalid" class="warn" role="alert">
        At most 40 characters, and no invisible or control characters.
      </p>
      <fieldset>
        <legend>Symbol (optional)</legend>
        <label :class="{ chosen: avatar === 0 }">
          <input v-model="avatar" type="radio" name="avatar" :value="0" />
          None
        </label>
        <label
          v-for="(symbol, i) in AVATAR_SYMBOLS"
          :key="symbol"
          :class="{ chosen: avatar === i + 1 }"
        >
          <input v-model="avatar" type="radio" name="avatar" :value="i + 1" />
          <span :aria-label="`Symbol ${i + 1}`">{{ symbol }}</span>
        </label>
      </fieldset>
      <p class="muted">
        Goes only to friends you both verified, encrypted on this device. The server cannot read it.
        A friend who gave you a name keeps seeing that one.
      </p>
      <div class="buttons">
        <button class="ui-button primary">Save</button>
        <button type="button" class="ui-button" @click="editing = false">Cancel</button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.profile {
  font-size: var(--text-md);
}
.line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.6rem;
}
.line button {
  flex-shrink: 0;
}
p {
  margin: 0;
}
form {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
#own-name {
  font: inherit;
  font-size: var(--text-lg);
  color: inherit;
  background: var(--tint-1);
  border: 1px solid var(--tint-4);
  border-radius: calc(6px * var(--rounding));
  padding: 0.4rem 0.55rem;
}
fieldset {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
legend {
  padding: 0;
  margin-bottom: 0.2rem;
}
fieldset label {
  display: grid;
  place-items: center;
  min-width: 2.2rem;
  height: 2.2rem;
  padding: 0 0.4rem;
  border: 1px solid var(--tint-2);
  border-radius: calc(6px * var(--rounding));
  font-size: var(--text-lg);
  cursor: pointer;
}
fieldset label.chosen {
  border-color: var(--color-ok);
  background: var(--tint-1);
}
/* The symbol is the button; the radio stays for the keyboard and screen readers. */
fieldset input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}
fieldset label:has(input:focus-visible) {
  outline: 2px solid currentColor;
  outline-offset: 1px;
}
.buttons {
  display: flex;
  gap: 0.4rem;
}
.muted {
  opacity: 0.7;
}
.warn {
  color: var(--color-warn);
}
</style>
