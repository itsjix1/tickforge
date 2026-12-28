/**
 * Friendly names for accounts. They are derived and not stored, so changing
 * these lists or the numbers below would rename every account.
 */
const ADJECTIVES = (
  'Able Agile Amber Autumn Bold Brave Bright Brisk Calm Candid Careful Cheerful Clear Clever ' +
  'Coastal Copper Cosmic Curious Daring Eager Early Fair Fearless Gentle Golden Grand Happy ' +
  'Honest Humble Jolly Keen Kind Lively Loyal Lucky Lunar Mellow Merry Mighty Modest Nimble ' +
  'Noble Northern Patient Placid Polite Prudent Quick Quiet Rapid Ready Silver Sincere Solar ' +
  'Steady Sunny Swift Tidy Tranquil Upbeat Velvet Vivid Warm Wise'
).split(' ');

const ANIMALS = (
  'Badger Beaver Bison Camel Condor Coral Crane Cricket Curlew Dolphin Dove Eagle Egret Elk ' +
  'Falcon Ferret Finch Fox Gazelle Gecko Gibbon Hare Hawk Hedgehog Heron Ibex Ibis Jackdaw ' +
  'Jaguar Kestrel Kiwi Koala Lark Lemur Leopard Lynx Magpie Marten Marmot Mole Moose Narwhal ' +
  'Newt Ocelot Oriole Osprey Otter Owl Panda Pelican Penguin Puffin Quail Rabbit Raven Robin ' +
  'Salmon Seal Sparrow Starling Stork Swan Tapir Turtle'
).split(' ');

const NUMBERS = 900;
const NAMES = ADJECTIVES.length * ANIMALS.length * NUMBERS;
/** Shares no factor with `NAMES`, so that no name repeats before all are used. */
const STEP = 1_398_269;
const OFFSET = 724_291;

/** Name of the account that was opened after `index` others. */
export function accountName(index: number): string {
  const number = (OFFSET + (index % NAMES) * STEP) % NAMES;
  const pair = number % (ADJECTIVES.length * ANIMALS.length);
  const adjective = ADJECTIVES[pair % ADJECTIVES.length] ?? '';
  const animal = ANIMALS[Math.floor(pair / ADJECTIVES.length)] ?? '';
  return `${adjective} ${animal} ${100 + Math.floor(number / (ADJECTIVES.length * ANIMALS.length))}`;
}
