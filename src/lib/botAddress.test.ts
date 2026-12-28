import { describe, expect, it } from 'vitest';
import { adoptBotAddress, effectiveAddress, humanSiteAddress, sameAddress } from './botAddress';

const rec = (siteAddress?: string, extra: { botAddress?: string; botAddressAt?: string } = {}) => ({
  id: 'r1',
  sf: { customerName: 'X', ...(siteAddress !== undefined ? { siteAddress } : {}) },
  ...extra,
});

describe('botAddress — the card address rule', () => {
  it('sameAddress ignores spacing and case; humanSiteAddress ignores an adopted value', () => {
    expect(sameAddress(' 12  Oak St ', '12 oak st')).toBe(true);
    expect(sameAddress('12 Oak St', '14 Oak St')).toBe(false);
    expect(humanSiteAddress(rec(''))).toBe('');
    expect(humanSiteAddress(rec('12 Oak St'))).toBe('12 Oak St');
    expect(humanSiteAddress(rec('12 Oak St', { botAddress: '12 Oak St' }))).toBe('');
  });

  it('fills an empty Site address and remembers it as the bot value', () => {
    const out = adoptBotAddress(rec(''), { address: '12 Oak St' })!;
    expect(out.sf.siteAddress).toBe('12 Oak St');
    expect(out.botAddress).toBe('12 Oak St');
    expect(out.sf.customerName).toBe('X'); // nothing else touched
  });

  it('no bot address, or already adopted → null (no write)', () => {
    expect(adoptBotAddress(rec(''), {})).toBeNull();
    expect(adoptBotAddress(rec(''), undefined)).toBeNull();
    expect(adoptBotAddress(rec('12 Oak St', { botAddress: '12 Oak St' }), { address: '12 Oak St' })).toBeNull();
  });

  it('follows a later bot correction while the field still holds the bot value', () => {
    const out = adoptBotAddress(rec('12 Oak St', { botAddress: '12 Oak St' }), { address: '14 Oak St' })!;
    expect(out.sf.siteAddress).toBe('14 Oak St');
    expect(out.botAddress).toBe('14 Oak St');
  });

  it('never replaces a typed address without an overwrite stamp', () => {
    expect(adoptBotAddress(rec('99 Typed Rd'), { address: '14 Oak St' })).toBeNull();
    // typed over an adopted value → it is the person's now
    expect(adoptBotAddress(rec('99 Typed Rd', { botAddress: '12 Oak St' }), { address: '14 Oak St' })).toBeNull();
  });

  it('an overwrite stamp replaces a typed address ONCE', () => {
    const row = { address: '14 Oak St', addressOverwriteAt: '2026-12-20T10:00:00.000Z' };
    const took = adoptBotAddress(rec('99 Typed Rd'), row)!;
    expect(took.sf.siteAddress).toBe('14 Oak St');
    expect(took.botAddressAt).toBe(row.addressOverwriteAt);
    // the person corrects it afterwards: the same stamp does not fire again
    const corrected = { ...took, sf: { ...took.sf, siteAddress: '16 Oak St' } };
    expect(adoptBotAddress(corrected, row)).toBeNull();
    // a NEW stamp does
    expect(adoptBotAddress(corrected, { ...row, addressOverwriteAt: '2026-12-21T10:00:00.000Z' })!.sf.siteAddress).toBe('14 Oak St');
  });

  it('a typed address equal to the bot one marks the stamp as taken, so it cannot fire over a later edit', () => {
    const row = { address: '14 Oak St', addressOverwriteAt: 'S1' };
    const marked = adoptBotAddress(rec('14 oak st'), row)!;
    expect(marked.sf.siteAddress).toBe('14 oak st'); // spelling kept
    expect(marked.botAddressAt).toBe('S1');
  });

  it('effectiveAddress: posted (frozen) > draft after adoption > row', () => {
    const row = { address: '14 Oak St' };
    expect(effectiveAddress(null, null, row)).toEqual({ address: '14 Oak St', source: 'bot' });
    expect(effectiveAddress(null, null, {})).toEqual({ address: null, source: null });
    expect(effectiveAddress(null, rec(''), row)).toEqual({ address: '14 Oak St', source: 'bot' });
    expect(effectiveAddress(null, rec('99 Typed Rd'), row)).toEqual({ address: '99 Typed Rd', source: 'compose' });
    expect(effectiveAddress(rec('1 Posted Ln'), rec(''), row)).toEqual({ address: '1 Posted Ln', source: 'compose' });
    // a posted record never adopts: its empty address falls through
    expect(effectiveAddress(rec(''), null, row)).toEqual({ address: '14 Oak St', source: 'bot' });
  });
});
