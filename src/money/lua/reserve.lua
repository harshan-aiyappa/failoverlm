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
-- ARGV[4+i]  the cap of scope i, micro-dollars
--
-- Returns 0 when the hold is reserved, or i when scope i can't take it (and
-- then nothing is reserved anywhere).
--
-- Besides KEYS you may use keys derived from them (KEYS[i] .. ':holds') on
-- this single-node store. (A cluster would need every key passed in KEYS; not a
-- v1 concern.) The store gives KEYS an expiry two days after their day ends
-- (src/money/budget-store.ts); a key you derive needs one too (PEXPIREAT).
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
  if spent + held + amount > tonumber(ARGV[4 + i]) then
    return i
  end
end
for _, key in ipairs(KEYS) do
  redis.call('HINCRBY', key, 'held', amount)
end
return 0
