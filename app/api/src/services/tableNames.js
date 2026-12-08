import { randomInt } from 'node:crypto';

const ADJECTIVES = ['Hungry', 'Spicy', 'Crispy', 'Cheesy', 'Saucy', 'Midnight', 'Golden', 'Masala', 'Tandoori', 'Sizzling',
  'Butter', 'Tangy', 'Chilli', 'Royal', 'Smoky', 'Zesty', 'Peckish', 'Toasty', 'Crunchy', 'Fiery'];
const GROUPS = ['Avengers', 'Pandas', 'Mavericks', 'Legends', 'Tigers', 'Rockstars', 'Wizards', 'Ninjas', 'Pirates', 'Champions',
  'Rebels', 'Squad', 'Gang', 'Crew', 'Dragons', 'Owls', 'Foxes', 'Titans', 'Bandits', 'Knights'];
const ANIMALS = ['Panda', 'Tiger', 'Otter', 'Koala', 'Falcon', 'Fox', 'Owl', 'Penguin', 'Dolphin', 'Llama', 'Panther',
  'Hedgehog', 'Peacock', 'Rabbit', 'Lion', 'Yak'];

// The only avatars a player can pick
export const AVATARS = ['🍕', '🍔', '🌮', '🍜', '🍣', '🥟', '🍩', '🍦', '🧁', '🥭', '🍉', '🌶️', '🥑', '🍪', '🍿', '🧋'];

const pick = (list) => list[randomInt(list.length)];

export const randomTableName = () => `The ${pick(ADJECTIVES)} ${pick(GROUPS)}`;
export const randomPlayerName = () => `${pick(ADJECTIVES)} ${pick(ANIMALS)}`;