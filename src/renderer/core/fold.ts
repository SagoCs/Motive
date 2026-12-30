const NON_ASCII = /[^\x00-\x7f]/;

const EXTRA_FOLDS: Array<[RegExp, string]> = [
  [/\u00df/g, 'ss'],
  [/\u00e6/g, 'ae'],
  [/\u0153/g, 'oe'],
  [/\u00f8/g, 'o'],
  [/\u0111/g, 'd'],
  [/\u0142/g, 'l'],
  [/\u00fe/g, 'th'],
  [/\u00f0/g, 'd'],
];

export function fold(text: string): string {
  const lower = text.toLowerCase();
  if (!NON_ASCII.test(lower)) return lower;
  let out = lower;
  for (const [pattern, replacement] of EXTRA_FOLDS) {
    out = out.replace(pattern, replacement);
  }
  return out.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
