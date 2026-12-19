// Search inside the assignee / person pickers (Aboud 2026-12-19: "the list is
// now getting bigger and bigger since we are adding more people. So let's add
// a small search bar there … for any assignee column that we add").
//
// ONE matcher for the web pickers (board/PersonPicker) and the phone sheets
// (mobile/MobilePersonList), so the two layouts can never disagree about who
// a query finds (CLAUDE.md "Phone app parity").
//
// Forgiving on purpose — the roster has names like "Ya'rob Alnabelsi":
//   - case-insensitive;
//   - partial: "nab" finds "Alnabelsi";
//   - accents and apostrophes are ignored, both ways ("yarob" finds "Ya'rob",
//     "jose" finds "José", "strasse" finds "Straße");
//   - Arabic names match however they are typed: short-vowel marks, shadda
//     and tatweel are ignored, and the alef / hamza forms (أ إ آ ٱ → ا), alef
//     maqsura (ى → ي) and ta marbuta (ة → ه) are treated as the same letter;
//   - several words must ALL appear, in any order ("al ya" finds him too).

/** A name or a query, reduced to what the match compares. */
export function searchKey(text: string): string {
  return (
    text
      // Arabic letter forms first: ى and ة do not decompose, so all the
      // folding is done explicitly, in one place.
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      // Compatibility forms too (full-width letters, ligatures).
      .normalize('NFKD')
      // Latin combining accents; Arabic harakat, shadda, sukun, dagger alef;
      // tatweel (the stretch character).
      .replace(/[̀-ًͯ-ٰٟـ]/g, '')
      .toLowerCase()
      // Letters that are one sound but do not decompose.
      .replace(/ß/g, 'ss')
      .replace(/ø/g, 'o')
      .replace(/ł/g, 'l')
      .replace(/đ/g, 'd')
      .replace(/æ/g, 'ae')
      .replace(/œ/g, 'oe')
      .replace(/['’‘`ʼ]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** Does this person match the query? An empty query matches everyone. */
export function matchesPerson(name: string, query: string): boolean {
  const words = searchKey(query).split(' ').filter(Boolean);
  if (words.length === 0) return true;
  const key = searchKey(name);
  return words.every((w) => key.includes(w));
}

/** The people a query leaves, in their original order. */
export function filterPeople(names: readonly string[], query: string): string[] {
  return names.filter((n) => matchesPerson(n, query));
}
