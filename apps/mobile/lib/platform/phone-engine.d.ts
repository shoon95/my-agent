/**
 * Hermes, the engine the installed app runs on, has no `toSorted`, though the ES2023 types and the
 * Node that runs the tests both do. Calling it there throws and blanks the whole screen. These come
 * before the built-in declarations, so using the result is a type error: sort a copy instead.
 */
interface NotOnPhones {
  readonly useInstead: "[...items].sort()";
}

interface Array<T> {
  toSorted(compareFn?: (a: T, b: T) => number): NotOnPhones;
}

interface ReadonlyArray<T> {
  toSorted(compareFn?: (a: T, b: T) => number): NotOnPhones;
}
