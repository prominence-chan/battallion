import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore: plain JS module shipped with the Lambda
import { addrKey, nyDay, signToken, verifyToken, judgeMode } from '../api/lib.mjs';
import { nyDate } from '../src/lib/core.ts';

test('battallion day is the New York date, same as the game', () => {
  for (const iso of ['2026-11-29T04:59:59Z', '2026-11-29T05:00:00Z', '2026-07-01T03:30:00Z', '2026-07-01T04:00:00Z', '2027-03-14T06:30:00Z']) {
    assert.equal(nyDay(new Date(iso)), nyDate(new Date(iso)), iso);
  }
  assert.equal(nyDay(new Date('2026-11-29T04:59:59Z')), '2026-11-28'); // 23:59 in New York
  assert.equal(nyDay(new Date('2026-11-29T05:00:00Z')), '2026-11-29');
});

test('address buckets: IPv4 whole, IPv6 by /64', () => {
  assert.equal(addrKey('203.0.113.7'), '203.0.113.7');
  assert.equal(addrKey('203.0.113.8'), '203.0.113.8');
  assert.equal(addrKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64');
  assert.equal(addrKey('2001:0DB8:0001:0002::1'), '2001:db8:1:2::/64');
  assert.equal(addrKey('2001:db8:1:2::ffff'), addrKey('2001:db8:1:2:1234::'));
  assert.notEqual(addrKey('2001:db8:1:2::1'), addrKey('2001:db8:1:3::1'));
  assert.equal(addrKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(addrKey('::1'), '0:0:0:0::/64');
  assert.equal(addrKey('fe80::1%en0'), 'fe80:0:0:0::/64');
  assert.equal(addrKey('::ffff:198.51.100.4'), '198.51.100.4');
  assert.equal(addrKey('::ffff:c633:6404'), '198.51.100.4');
  for (const bad of ['', 'nope', '1.2.3', '1.2.3.256', '1::2::3', '1:2:3:4:5:6:7:8:9', '12345::', undefined, null]) {
    assert.equal(addrKey(bad as string), 'unknown', String(bad));
  }
});

test('session tokens: valid only for the same address bucket, day, and before expiry', () => {
  const secret = 'test-secret';
  const now = Date.parse('2026-11-29T15:00:00Z');
  const exp = now / 1000 + 7200;
  const ctx = { addr: '2001:db8:1:2::/64', day: '2026-11-29', now };
  const tok = signToken(secret, { addr: ctx.addr, day: ctx.day, mode: 'daily', exp, id: 'abc' });
  const ok = verifyToken(secret, tok, ctx);
  assert.equal(ok.ok, true);
  assert.equal(ok.t.i, 'abc');
  assert.equal(verifyToken(secret, signToken(secret, { addr: ctx.addr, day: ctx.day, mode: 'archive', exp }), ctx).ok, true);

  assert.equal(verifyToken(secret, undefined, ctx).reason, 'missing');
  assert.equal(verifyToken(secret, '', ctx).reason, 'missing');
  assert.equal(verifyToken(secret, 'garbage', ctx).reason, 'invalid');
  assert.equal(verifyToken('other-secret', tok, ctx).reason, 'invalid');
  assert.equal(verifyToken('', tok, ctx).reason, 'invalid');
  // tampering with the payload breaks the signature
  const [v, body, sig] = tok.split('.');
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), a: '9.9.9.9' })).toString('base64url');
  assert.equal(verifyToken(secret, `${v}.${forged}.${sig}`, { ...ctx, addr: '9.9.9.9' }).reason, 'invalid');
  assert.equal(verifyToken(secret, `${v}.${body}.${sig.slice(0, -2)}`, ctx).reason, 'invalid');

  assert.equal(verifyToken(secret, tok, { ...ctx, now: exp * 1000 }).reason, 'expired');
  assert.equal(verifyToken(secret, tok, { ...ctx, day: '2026-11-30' }).reason, 'day');
  assert.equal(verifyToken(secret, tok, { ...ctx, addr: '2001:db8:1:3::/64' }).reason, 'address');
  const unl = signToken(secret, { addr: ctx.addr, day: ctx.day, mode: 'unlimited', exp });
  assert.equal(verifyToken(secret, unl, ctx).reason, 'mode');
});

test('only daily and archive may use the judge', () => {
  assert.equal(judgeMode('daily'), true);
  assert.equal(judgeMode('archive'), true);
  assert.equal(judgeMode('unlimited'), false);
  assert.equal(judgeMode(undefined), false);
});
