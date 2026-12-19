import { describe, expect, it } from 'vitest';
import { filterPeople, matchesPerson, searchKey } from './personSearch';

const ROSTER = ['Aboud Yousef', 'Anas Khalil', "Ya'rob Alnabelsi", 'José Núñez', 'Omar Rajab'];

describe('person search', () => {
  it('an empty or blank query keeps everyone, in order', () => {
    expect(filterPeople(ROSTER, '')).toEqual(ROSTER);
    expect(filterPeople(ROSTER, '   ')).toEqual(ROSTER);
  });

  it('is case-insensitive and partial', () => {
    expect(filterPeople(ROSTER, 'OMAR')).toEqual(['Omar Rajab']);
    expect(filterPeople(ROSTER, 'nab')).toEqual(["Ya'rob Alnabelsi"]);
    expect(filterPeople(ROSTER, 'a')).toEqual(ROSTER.filter((n) => /a/i.test(n)));
  });

  it('ignores apostrophes and accents, both ways', () => {
    expect(filterPeople(ROSTER, 'yarob')).toEqual(["Ya'rob Alnabelsi"]);
    expect(filterPeople(ROSTER, 'ya’rob')).toEqual(["Ya'rob Alnabelsi"]);
    expect(filterPeople(ROSTER, 'jose nunez')).toEqual(['José Núñez']);
    expect(matchesPerson('Jose Nunez', 'josé')).toBe(true);
  });

  it('folds letters that do not decompose, and full-width text', () => {
    expect(matchesPerson('Jörg Straße', 'strasse')).toBe(true);
    expect(matchesPerson('Søren Østergaard', 'oster')).toBe(true);
    expect(matchesPerson('Łukasz Nowak', 'lukasz')).toBe(true);
    expect(matchesPerson('Omar Rajab', 'ｏｍａｒ')).toBe(true);
  });

  it('Arabic names match however they are typed', () => {
    // shadda, harakat, tatweel
    expect(matchesPerson('عبّود يوسف', 'عبود')).toBe(true);
    expect(matchesPerson('عبود يوسف', 'عبّود')).toBe(true);
    expect(matchesPerson('مُحمد الرفاعي', 'محمد')).toBe(true);
    expect(matchesPerson('محمـــد', 'محمد')).toBe(true);
    // alef / hamza forms, alef maqsura, ta marbuta
    expect(matchesPerson('أحمد خليل', 'احمد')).toBe(true);
    expect(matchesPerson('احمد خليل', 'أحمد')).toBe(true);
    expect(matchesPerson('إبراهيم', 'ابراهيم')).toBe(true);
    expect(matchesPerson('آمنة', 'امنه')).toBe(true);
    expect(matchesPerson('ليلى حداد', 'ليلي')).toBe(true);
    // partial, and still a real filter
    expect(filterPeople(['عبّود يوسف', 'أنس خليل', 'عمر رجب'], 'خل')).toEqual(['أنس خليل']);
    expect(filterPeople(['عبّود يوسف', 'أنس خليل', 'عمر رجب'], 'سارة')).toEqual([]);
  });

  it('several words must all appear, in any order', () => {
    expect(filterPeople(ROSTER, 'yousef ab')).toEqual(['Aboud Yousef']);
    expect(filterPeople(ROSTER, 'aboud rajab')).toEqual([]);
  });

  it('no match is an empty list, and odd input is harmless', () => {
    expect(filterPeople(ROSTER, 'zzz')).toEqual([]);
    expect(filterPeople(ROSTER, '.*')).toEqual([]);
    expect(filterPeople([], 'a')).toEqual([]);
    expect(searchKey("  Ya'rob   ALNABELSI ")).toBe('yarob alnabelsi');
  });
});
