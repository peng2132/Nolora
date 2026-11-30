/*
 * The constellation's structure: which notes link to which, and where each star sits. The note
 * titles, paths, tags and text come from the active locale (locale.notes, same order). Index 0
 * has the most links, so it is the golden star, as in Nolora's own star map.
 */
export const noteCount = 18;

export const links = [
  [0, 1], [0, 2], [0, 3], [0, 6], [0, 7], [0, 9],
  [1, 15], [1, 8],
  [2, 4], [2, 13], [2, 14], [2, 17],
  [3, 4], [3, 10],
  [10, 11], [7, 11], [7, 12],
  [9, 5], [5, 8],
  [6, 16],
];

/** Position on the constellation plane, and which side of the star its label sits on. */
export const placement = [
  [0, 0, 'b'], [0.35, -1.15, 'r'], [1.65, 0.75, 'b'], [-1.35, 1.2, 't'], [0.2, 1.75, 't'],
  [2.6, -1.25, 'r'], [-0.85, -1.45, 'l'], [-1.6, -0.35, 'b'], [1.25, -2.0, 'b'], [1.55, -0.55, 'r'],
  [-2.55, 1.25, 'l'], [-2.75, 0.2, 'l'], [-2.45, -1.3, 'l'], [2.9, 0.35, 'r'], [1.9, 1.95, 'r'],
  [0.15, -2.25, 'b'], [-1.4, -2.3, 'b'], [3.0, 1.45, 'r'],
];

export const neighbours = Array.from({ length: noteCount }, (_, i) => links.filter(([a, b]) => a === i || b === i).map(([a, b]) => (a === i ? b : a)));
