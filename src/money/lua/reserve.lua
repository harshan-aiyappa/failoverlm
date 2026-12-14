-- Reserve a hold against every budget scope at once, or against none.
--
-- Exercise 4 (S4): make holds crash-safe, so that test/budget-holds.test.ts
-- passes with its `todo` marker removed. That file is the spec.
--
-- KEYS[i]    the budget hash of scope i (a tenant's day, a feature's day):
--            fields `spent` and `held`, integer micro-dollars
-- ARGV[1]    hold id, unique per attempt
-- ARGV[2]    hold amount, micro-dollars
-- ARGV[3]    now, ms since the epoch (passed in, never read from the server,
--            so tests can move time)
-- ARGV[4]    when the hold expires if it's never settled, ms since the epoch
-- ARGV[5]    when every key this script writes may go (the day's counters and
--            the keys derived from them), ms since the epoch: PEXPIREAT
-- ARGV[5+i]  the cap of scope i, micro-dollars
--
-- Returns 0 when the hold is reserved, or i when scope i can't take it (and
-- then nothing is reserved anywhere).
--
-- Besides KEYS you may use keys derived from them (KEYS[i] .. ':holds') on
-- this single-node store. (A cluster would need every key passed in KEYS; not a
-- v1 concern.) Every key the script writes gets ARGV[5] as its expiry; until
-- then src/money/budget-store.ts sets it on KEYS with a second round trip.
--
-- Decided 11 Dec 2026 (docs/learn/05, "Holds must expire"): per scope,
-- KEYS[i]..':exp' (sorted set, hold id -> expiry) and KEYS[i]..':amt' (hash,
-- hold id -> amount, or a settled marker); sweep every hold whose expiry has
-- passed (expiry < now) before the check; the day's expiry on every key.
--
-- Called through EVALSHA by src/money/budget-store.ts. Integers only: Lua
-- numbers are doubles, exact up to 2^53 micro-dollars ($9 billion).
--
-- PLACEHOLDER until the exercise is done: the basic atomic reserve from
-- Lesson 5. No hold ids, no expiry: a hold that is never settled stays forever
-- (measured in Lesson 5: 10% of requests crashing leaked 21% of a cap).

local amount = tonumber(ARGV[2])
for i, key in ipairs(KEYS) do
  local spent = tonumber(redis.call('HGET', key, 'spent') or '0')
  local held = tonumber(redis.call('HGET', key, 'held') or '0')
  if spent + held + amount > tonumber(ARGV[5 + i]) then
    return i
  end
end
for _, key in ipairs(KEYS) do
  redis.call('HINCRBY', key, 'held', amount)
end
return 0
